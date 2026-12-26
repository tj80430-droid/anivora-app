import Hls, {
  type HlsConfig,
  type LoaderCallbacks,
  type LoaderConfiguration,
  type LoaderContext,
} from 'hls.js';
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import {
  getBackendApiOrigin,
  isNativeCapacitorApk,
  isValidJsonResponse,
  resolveBackendApiUrl,
} from './apiBaseUrl';

export interface NetworkBufferProfile {
  isSlowNetwork: boolean;
  saveData: boolean;
  downlinkMbps: number;
  maxBufferLength: number;
  maxMaxBufferLength: number;
  maxBufferSize: number;
  abrDefaultEstimate: number;
  prefetchAheadSeconds: number;
  prefetchChunkBytes: number;
  prefetchConcurrency: number;
}

export interface BufferedMetrics {
  /** End timestamp (seconds) of the contiguous buffered range around currentTime */
  contiguousEnd: number;
  /** Seconds buffered strictly ahead of currentTime in the current range */
  bufferedAhead: number;
  /** Furthest buffered end across all TimeRanges (for seekbar UI) */
  furthestEnd: number;
}

/**
 * Detects whether the app is running inside the native Android Capacitor APK WebView.
 * Desktop and mobile web browsers return false
 * so their generous VoD buffer caps remain completely untouched.
 */
export function isAndroidNativeWebView(): boolean {
  try {
    if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
      return true;
    }
  } catch {
    // ignore Capacitor bridge errors
  }
  try {
    if (typeof window !== 'undefined' && typeof navigator !== 'undefined') {
      const hasNativeBridge = Boolean((window as unknown as { AniVoraNative?: unknown }).AniVoraNative);
      const ua = navigator.userAgent || '';
      if (hasNativeBridge && /Android/i.test(ua)) return true;
    }
  } catch {
    // ignore
  }
  return false;
}

/**
 * Inspects Navigator NetworkInformation safely to adapt HLS & MP4 buffering
 * dynamically for slow 2G/3G/throttled connections vs broadband, while enforcing
 * safe memory ceilings on Android Capacitor WebView to prevent OOM renderer kills.
 */
export function getNetworkBufferProfile(): NetworkBufferProfile {
  let effectiveType = '4g';
  let downlinkMbps = 8;
  let saveData = false;

  try {
    const nav = typeof navigator !== 'undefined' ? (navigator as any) : null;
    const conn = nav?.connection || nav?.mozConnection || nav?.webkitConnection;
    if (conn) {
      if (typeof conn.effectiveType === 'string') effectiveType = conn.effectiveType.toLowerCase();
      if (typeof conn.downlink === 'number' && Number.isFinite(conn.downlink)) {
        downlinkMbps = Math.max(0.25, conn.downlink);
      }
      if (typeof conn.saveData === 'boolean') saveData = conn.saveData;
    }
  } catch {
    // Ignore browser privacy restrictions on NetworkInformation
  }

  const isSlowNetwork =
    effectiveType === 'slow-2g' ||
    effectiveType === '2g' ||
    effectiveType === '3g' ||
    downlinkMbps < 2.2;

  if (isAndroidNativeWebView()) {
    // Ultra Pro Max Android WebView memory-safe buffer profile:
    // Strictly bounded (15s forward / 30s ceiling) to eliminate WebView OOM crashes
    // on low-to-mid-range Android devices while maintaining instant startup & zero stutter.
    return {
      isSlowNetwork,
      saveData,
      downlinkMbps,
      maxBufferLength: 15,
      maxMaxBufferLength: 30,
      maxBufferSize: 32 * 1000 * 1000,
      abrDefaultEstimate: isSlowNetwork ? 800_000 : 2_600_000,
      prefetchAheadSeconds: 0,
      prefetchChunkBytes: 512 * 1024,
      prefetchConcurrency: 0,
    };
  }

  return {
    isSlowNetwork,
    saveData,
    downlinkMbps,
    // Deep VoD forward buffer runway (120s-150s) so slow external origins never stall playback
    maxBufferLength: isSlowNetwork ? 150 : 120,
    maxMaxBufferLength: isSlowNetwork ? 380 : 300,
    // Generous MSE budget prevents stalling on large movies
    maxBufferSize: 240 * 1000 * 1000,
    abrDefaultEstimate: isSlowNetwork ? 850_000 : 3_000_000,
    prefetchAheadSeconds: isSlowNetwork ? 120 : 90,
    prefetchChunkBytes: 3 * 1024 * 1024,
    prefetchConcurrency: isSlowNetwork ? 2 : 3,
  };
}

// ============================================================================
// CLIENT-SIDE BOUNDED LOCAL CHUNK & SEGMENT CACHE (RAM LRU + CACHE STORAGE)
// Adaptive ceiling: 10 MB on Android WebView (OOM-safe), 96 MB on desktop/web.
// ============================================================================
interface LocalCachedEntry {
  data: ArrayBuffer | string;
  byteLength: number;
  contentType: string;
  expiresAt: number;
}

const LOCAL_CACHE_MAX_BYTES_WEB = 96 * 1024 * 1024;
const LOCAL_CACHE_MAX_BYTES_ANDROID = 10 * 1024 * 1024;
const LOCAL_CACHE_MAX_ITEM_BYTES = 8 * 1024 * 1024;
const LOCAL_CACHE_MAX_ITEM_BYTES_ANDROID = 2 * 1024 * 1024;
const STREAM_PERSISTENT_CACHE_NAME = 'anivora-stream-cache-v1';
/** Unified 15-minute TTL for in-memory resolved stream URLs & VoD HLS manifests */
export const STREAM_RESOLUTION_CACHE_TTL_MS = 15 * 60 * 1000;
const STREAM_RESOLUTION_CACHE_MAX_ENTRIES = 200;

/**
 * Determines whether an HLS manifest text is static/VoD (safe for 15-min caching)
 * vs a live sliding-window media playlist (must stay fresh).
 */
function isCacheableVodHlsManifest(text: string): boolean {
  if (!text || typeof text !== 'string') return false;
  return (
    text.includes('#EXT-X-ENDLIST') ||
    text.includes('#EXT-X-STREAM-INF') ||
    text.includes('#EXT-X-PLAYLIST-TYPE:VOD')
  );
}

/**
 * Parallel Fastest-Wins resolver using Promise.any + per-task AbortController.
 * Immediately aborts all slower competing requests the millisecond the first valid
 * non-null result resolves.
 */
export async function raceFastestValid<T>(
  resolvers: Array<(signal: AbortSignal) => Promise<T | null | undefined>>,
  parentSignal?: AbortSignal
): Promise<T | null> {
  if (!resolvers.length || parentSignal?.aborted) return null;

  const controllers = resolvers.map(() =>
    typeof AbortController !== 'undefined' ? new AbortController() : null
  );

  const abortAll = (exceptIdx?: number) => {
    controllers.forEach((ctrl, idx) => {
      if (ctrl && idx !== exceptIdx && !ctrl.signal.aborted) {
        try {
          ctrl.abort();
        } catch {
          // ignore abort errors
        }
      }
    });
  };

  const onParentAbort = () => abortAll();
  if (parentSignal) {
    if (parentSignal.aborted) {
      abortAll();
      return null;
    }
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }

  try {
    const racedPromises = resolvers.map(async (resolver, idx) => {
      const ctrl = controllers[idx];
      const sig = ctrl ? ctrl.signal : (parentSignal as AbortSignal);
      const val = await resolver(sig);
      if (val !== null && val !== undefined) {
        abortAll(idx);
        return val;
      }
      throw new Error('empty_resolver_result');
    });

    if (typeof Promise.any === 'function') {
      return await Promise.any(racedPromises);
    }

    // Fallback for any older WebView lacking Promise.any
    return await new Promise<T | null>((resolve) => {
      let pending = racedPromises.length;
      let settled = false;
      racedPromises.forEach((p) => {
        p.then((val) => {
          if (!settled) {
            settled = true;
            resolve(val);
          }
        }).catch(() => {
          pending -= 1;
          if (!settled && pending <= 0) {
            settled = true;
            resolve(null);
          }
        });
      });
    });
  } catch {
    return null;
  } finally {
    if (parentSignal) {
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  }
}

class LocalMediaChunkCache {
  private entries = new Map<string, LocalCachedEntry>();
  private totalBytes = 0;

  private getMaxBytes(): number {
    return isAndroidNativeWebView() ? LOCAL_CACHE_MAX_BYTES_ANDROID : LOCAL_CACHE_MAX_BYTES_WEB;
  }

  private getMaxItemBytes(): number {
    return isAndroidNativeWebView() ? LOCAL_CACHE_MAX_ITEM_BYTES_ANDROID : LOCAL_CACHE_MAX_ITEM_BYTES;
  }

  public get(key: string): LocalCachedEntry | null {
    const existing = this.entries.get(key);
    if (!existing) return null;
    if (existing.expiresAt <= Date.now()) {
      this.totalBytes = Math.max(0, this.totalBytes - existing.byteLength);
      this.entries.delete(key);
      return null;
    }
    // Refresh LRU order
    this.entries.delete(key);
    this.entries.set(key, existing);
    return existing;
  }

  public set(
    key: string,
    data: ArrayBuffer | string,
    contentType: string,
    ttlMs: number = 8 * 60 * 1000
  ) {
    const byteLength = typeof data === 'string' ? data.length * 2 : data.byteLength;
    const maxItemBytes = this.getMaxItemBytes();
    const maxBytes = this.getMaxBytes();
    if (byteLength <= 0 || byteLength > maxItemBytes) return;

    const now = Date.now();
    for (const [k, v] of this.entries.entries()) {
      if (v.expiresAt <= now) {
        this.totalBytes = Math.max(0, this.totalBytes - v.byteLength);
        this.entries.delete(k);
      }
    }

    const prev = this.entries.get(key);
    if (prev) {
      this.totalBytes = Math.max(0, this.totalBytes - prev.byteLength);
      this.entries.delete(key);
    }

    while (this.entries.size > 0 && this.totalBytes + byteLength > maxBytes) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) break;
      const oldest = this.entries.get(oldestKey);
      if (oldest) {
        this.totalBytes = Math.max(0, this.totalBytes - oldest.byteLength);
      }
      this.entries.delete(oldestKey);
    }

    this.entries.set(key, {
      data,
      byteLength,
      contentType,
      expiresAt: now + ttlMs,
    });
    this.totalBytes += byteLength;
  }

  public has(key: string): boolean {
    return this.get(key) !== null;
  }

  public clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }
}

export const localStreamMediaCache = new LocalMediaChunkCache();
const inflightSegmentPrefetches = new Set<string>();
const persistentCacheKeys = new Set<string>();

function toSyntheticCacheUrl(key: string): string {
  // Valid https URL key inside browser CacheStorage without colliding with app routes
  return `https://anivora-cache.local/v1?k=${encodeURIComponent(key)}`;
}

async function putInPersistentCache(
  key: string,
  data: ArrayBuffer | string,
  contentType: string
) {
  if (typeof window === 'undefined' || !('caches' in window) || isAndroidNativeWebView()) return;
  const size = typeof data === 'string' ? data.length * 2 : data.byteLength;
  if (size <= 0 || size > 4 * 1024 * 1024) return;
  try {
    const cache = await window.caches.open(STREAM_PERSISTENT_CACHE_NAME);
    const cacheUrl = toSyntheticCacheUrl(key);
    persistentCacheKeys.add(cacheUrl);
    if (persistentCacheKeys.size > 28) {
      const oldest = persistentCacheKeys.values().next().value;
      if (oldest) {
        persistentCacheKeys.delete(oldest);
        void cache.delete(oldest).catch(() => {});
      }
    }
    const resp = new Response(data, {
      status: 200,
      headers: {
        'Content-Type': contentType || 'application/octet-stream',
        'X-AniVora-Cached-At': String(Date.now()),
      },
    });
    await cache.put(cacheUrl, resp);
  } catch {
    // Ignore storage quota or private browsing CacheStorage limits
  }
}

async function getFromPersistentCache(
  key: string,
  asText: boolean,
  maxAgeMs: number = 10 * 60 * 1000
): Promise<{ data: ArrayBuffer | string; contentType: string } | null> {
  if (typeof window === 'undefined' || !('caches' in window)) return null;
  try {
    const cachePromise = (async () => {
      const cache = await window.caches.open(STREAM_PERSISTENT_CACHE_NAME);
      const match = await cache.match(toSyntheticCacheUrl(key));
      if (!match) return null;
      const cachedAt = Number(match.headers.get('X-AniVora-Cached-At') || '0');
      if (cachedAt > 0 && Date.now() - cachedAt > maxAgeMs) {
        void cache.delete(toSyntheticCacheUrl(key)).catch(() => {});
        return null;
      }
      const ct = match.headers.get('Content-Type') || 'application/octet-stream';
      const data = asText ? await match.text() : await match.arrayBuffer();
      return { data, contentType: ct };
    })();

    // Strict 70ms cap so slow disk Cache API never adds latency over network
    return await Promise.race([
      cachePromise,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 70)),
    ]);
  } catch {
    return null;
  }
}

function buildHlsCacheKey(url: string, rangeStart?: number, rangeEnd?: number): string {
  const cleanUrl = (url || '').trim();
  if (typeof rangeStart === 'number' && typeof rangeEnd === 'number' && rangeEnd > rangeStart) {
    return `hls:${cleanUrl}|${rangeStart}-${rangeEnd}`;
  }
  return `hls:${cleanUrl}`;
}

/**
 * Custom HLS.js Loader backed by AniVora's local RAM LRU + CacheStorage so
 * pre-fetched segments, retries, quality flips, and back-seeks serve in ~0ms.
 */
const BaseHlsLoader = (Hls as any)?.DefaultConfig?.loader;

class CachedHlsLoader extends (BaseHlsLoader || Object) {
  private aborted = false;

  public load(
    context: LoaderContext,
    config: LoaderConfiguration,
    callbacks: LoaderCallbacks<LoaderContext>
  ) {
    this.aborted = false;
    const isPlaylist =
      context.responseType === 'text' ||
      context.type === 'manifest' ||
      context.type === 'level' ||
      context.type === 'audioTrack' ||
      context.type === 'subtitleTrack' ||
      /\.m3u8(\?|$)/i.test(context.url || '');

    const cacheKey = buildHlsCacheKey(context.url, context.rangeStart, context.rangeEnd);
    const maxAgeMs = STREAM_RESOLUTION_CACHE_TTL_MS;

    const completeFromCache = (payload: ArrayBuffer | string) => {
      if (this.aborted) return;
      const byteLength = typeof payload === 'string' ? payload.length : payload.byteLength;
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const statsObj = (this as any).stats || { loading: {}, parsing: {}, buffering: {} };
      statsObj.aborted = false;
      statsObj.loaded = byteLength;
      statsObj.total = byteLength;
      if (statsObj.loading) {
        statsObj.loading.start = now;
        statsObj.loading.first = now;
        statsObj.loading.end = now;
      }
      statsObj.trequest = now;
      statsObj.tfirst = now;
      statsObj.tload = now;
      callbacks.onSuccess(
        { url: context.url, data: payload },
        statsObj,
        context,
        null
      );
    };

    const ramHit = localStreamMediaCache.get(cacheKey);
    if (ramHit) {
      queueMicrotask(() => completeFromCache(ramHit.data));
      return;
    }

    if (!isPlaylist && !context.rangeStart && BaseHlsLoader) {
      void getFromPersistentCache(cacheKey, false, maxAgeMs).then((diskHit) => {
        if (this.aborted) return;
        if (diskHit) {
          localStreamMediaCache.set(cacheKey, diskHit.data, diskHit.contentType, maxAgeMs);
          completeFromCache(diskHit.data);
          return;
        }
        this.loadFromNetwork(context, config, callbacks, cacheKey, isPlaylist, maxAgeMs);
      });
      return;
    }

    this.loadFromNetwork(context, config, callbacks, cacheKey, isPlaylist, maxAgeMs);
  }

  private loadFromNetwork(
    context: LoaderContext,
    config: LoaderConfiguration,
    callbacks: LoaderCallbacks<LoaderContext>,
    cacheKey: string,
    isPlaylist: boolean,
    maxAgeMs: number
  ) {
    if (!BaseHlsLoader) return;
    const wrappedCallbacks: LoaderCallbacks<LoaderContext> = {
      ...callbacks,
      onSuccess: (response, stats, ctx, networkDetails) => {
        try {
          if (response?.data) {
            const payload =
              response.data instanceof ArrayBuffer
                ? response.data.slice(0)
                : typeof response.data === 'string'
                  ? response.data
                  : null;
            if (payload) {
              const ct = isPlaylist ? 'application/vnd.apple.mpegurl' : 'video/mp2t';
              // Cache VoD/master manifests for 15 minutes; keep live sliding-window playlists fresh (5s)
              const effectiveTtl =
                isPlaylist && typeof payload === 'string'
                  ? isCacheableVodHlsManifest(payload)
                    ? STREAM_RESOLUTION_CACHE_TTL_MS
                    : 5_000
                  : maxAgeMs;
              localStreamMediaCache.set(cacheKey, payload, ct, effectiveTtl);
              if (!isPlaylist && !context.rangeStart) {
                void putInPersistentCache(cacheKey, payload, ct);
              }
            }
          }
        } catch {
          // ignore cache write issues
        }
        callbacks.onSuccess(response, stats, ctx, networkDetails);
      },
    };
    super.load(context, config, wrappedCallbacks);
  }

  public abort() {
    this.aborted = true;
    if (typeof super.abort === 'function') {
      super.abort();
    }
  }

  public destroy() {
    this.aborted = true;
    if (typeof super.destroy === 'function') {
      super.destroy();
    }
  }
}

/**
 * Builds a clean cache-busted / force-refreshed reconnect URL without breaking blob: URLs
 * or duplicating query parameters.
 */
export function buildReconnectUrl(rawUrl: string, forceRefresh = true): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed || trimmed.startsWith('blob:') || trimmed.startsWith('data:')) return trimmed;
  // If it's a Render stream URL, NEVER append query parameters!
  if (/onrender\.com/i.test(trimmed) || /^\/?(?:stream|watch)\//i.test(trimmed)) {
    return cleanDirectStreamUrl(trimmed);
  }
  try {
    const base = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
    const parsed = new URL(trimmed, base);
    if (parsed.pathname.startsWith('/api/stream/')) {
      parsed.searchParams.set('t', String(Date.now()));
      if (forceRefresh) {
        parsed.searchParams.set('force', '1');
        parsed.searchParams.set('retry', '1');
      }
      return parsed.toString();
    }
    return trimmed;
  } catch {
    return trimmed;
  }
}

/**
 * Returns optimized HLS.js VoD configuration:
 * - Disables lowLatencyMode (which otherwise starves buffers on slow/cloud links)
 * - Uses CachedHlsLoader for 0ms local RAM + CacheStorage fragment hits
 * - Enables parallel startFragPrefetch & web worker demuxing
 * - Tunes deep forward buffering & resilient retries for slow external servers
 */
export function createOptimizedHlsConfig(): Partial<HlsConfig> {
  const profile = getNetworkBufferProfile();
  const isAndroidApk = isAndroidNativeWebView();

  return {
    enableWorker: true,
    lowLatencyMode: false,
    // Instant Playback Boost: start immediately on lightest rendition (level 0) for fastest first frame,
    // then let ABR smoothly upgrade to HD/1080p on the very next fragment without stalling
    startLevel: 0,
    capLevelToPlayerSize: true,
    // Enable parallel opening fragment prefetch & bounded RAM cache loader on both Web and Android
    startFragPrefetch: true,
    ...(BaseHlsLoader ? { loader: CachedHlsLoader as any } : {}),

    // Adaptive VoD forward buffer runway & strict eviction (15s / 30s / 10s on Android WebView)
    maxBufferLength: isAndroidApk ? 15 : profile.maxBufferLength,
    maxMaxBufferLength: isAndroidApk ? 30 : profile.maxMaxBufferLength,
    maxBufferSize: profile.maxBufferSize,
    maxBufferHole: 0.5,
    maxFragLookUpTolerance: 0.2,
    highBufferWatchdogPeriod: 1,
    backBufferLength: isAndroidApk ? 10 : 45,

    // Automatic gap/stall nudging instead of freezing on Waiting
    nudgeOffset: 0.25,
    nudgeMaxRetry: isAndroidApk ? 8 : 12,
    maxStarvationDelay: 1.2,
    maxLoadingDelay: 1.8,

    // Rapid smooth ABR upgrade from fast-start chunk to HD/1080p
    abrEwmaDefaultEstimate: profile.abrDefaultEstimate,
    abrEwmaFastVoD: 1.5,
    abrEwmaSlowVoD: 4.5,
    abrBandWidthFactor: 0.9,
    abrBandWidthUpFactor: 0.78,

    // Ultra-fast fragment retry (250ms) & crisp 8s timeout to eliminate dead waits on mobile networks
    manifestLoadingTimeOut: 8000,
    manifestLoadingMaxRetry: isAndroidApk ? 4 : 8,
    manifestLoadingRetryDelay: 250,
    manifestLoadingMaxRetryTimeout: 6000,

    levelLoadingTimeOut: 8000,
    levelLoadingMaxRetry: isAndroidApk ? 4 : 8,
    levelLoadingRetryDelay: 250,
    levelLoadingMaxRetryTimeout: 6000,

    fragLoadingTimeOut: 8000,
    fragLoadingMaxRetry: isAndroidApk ? 5 : 10,
    fragLoadingRetryDelay: 250,
    fragLoadingMaxRetryTimeout: 8000,

    xhrSetup: (xhr) => {
      xhr.withCredentials = false;
    },
  };
}

/**
 * Aggressively pre-fetches upcoming HLS fragments into `localStreamMediaCache`
 * ahead of HLS.js's active playback queue so slow HLS servers never cause mid-stream stalls.
 * Uses a strict 1-segment bounded lookahead on Android WebView (2 MB cap) and 3-4 segments on Web.
 */
export function attachHlsAggressivePrefetch(hls: Hls | null | undefined): () => void {
  if (!hls || typeof window === 'undefined') return () => {};
  const isAndroidApk = isAndroidNativeWebView();
  const profile = getNetworkBufferProfile();
  if (profile.saveData) return () => {};

  let destroyed = false;
  const controller = new AbortController();
  const maxItemBytes = isAndroidApk ? LOCAL_CACHE_MAX_ITEM_BYTES_ANDROID : LOCAL_CACHE_MAX_ITEM_BYTES;

  const warmUpcomingFragments = (fromFragSn?: number) => {
    if (destroyed || document.hidden) return;
    const lvlIdx = hls.currentLevel >= 0 ? hls.currentLevel : hls.loadLevel;
    const activeLvl = hls.levels?.[lvlIdx];
    const frags = activeLvl?.details?.fragments;
    if (!frags || frags.length === 0) return;

    let startIndex = 0;
    if (typeof fromFragSn === 'number') {
      const idx = frags.findIndex((f) => f && f.sn === fromFragSn);
      startIndex = idx >= 0 ? idx + 1 : 0;
    }

    const lookaheadCount = isAndroidApk ? 1 : profile.isSlowNetwork ? 4 : 3;
    for (let offset = 0; offset < lookaheadCount; offset += 1) {
      const targetFrag = frags[startIndex + offset];
      if (!targetFrag || !targetFrag.url) continue;

      const byteRange = (targetFrag as any).byteRange as [number, number] | undefined;
      const rangeStart = Array.isArray(byteRange) && byteRange.length === 2 ? byteRange[0] : undefined;
      const rangeEnd =
        Array.isArray(byteRange) && byteRange.length === 2 ? byteRange[1] - 1 : undefined;
      const cacheKey = buildHlsCacheKey(targetFrag.url, rangeStart, rangeEnd);

      if (localStreamMediaCache.has(cacheKey) || inflightSegmentPrefetches.has(cacheKey)) {
        continue;
      }

      inflightSegmentPrefetches.add(cacheKey);
      const headers: Record<string, string> = {};
      if (typeof rangeStart === 'number' && typeof rangeEnd === 'number' && rangeEnd > rangeStart) {
        headers.Range = `bytes=${rangeStart}-${rangeEnd}`;
      }

      void fetch(targetFrag.url, {
        method: 'GET',
        headers,
        signal: controller.signal,
      })
        .then(async (res) => {
          if (!res.ok) return;
          const buf = await res.arrayBuffer();
          if (buf && buf.byteLength > 0 && buf.byteLength <= maxItemBytes) {
            const ct = res.headers.get('content-type') || 'video/mp2t';
            localStreamMediaCache.set(cacheKey, buf, ct, 8 * 60_000);
            if (!rangeStart && !isAndroidApk) {
              void putInPersistentCache(cacheKey, buf, ct);
            }
          }
        })
        .catch(() => {})
        .finally(() => {
          inflightSegmentPrefetches.delete(cacheKey);
        });
    }
  };

  const onLevelLoaded = () => warmUpcomingFragments();
  const onFragLoaded = (_evt: any, data: any) => {
    const sn = typeof data?.frag?.sn === 'number' ? data.frag.sn : undefined;
    warmUpcomingFragments(sn);
  };
  const onFragBuffered = (_evt: any, data: any) => {
    const sn = typeof data?.frag?.sn === 'number' ? data.frag.sn : undefined;
    warmUpcomingFragments(sn);
  };

  hls.on(Hls.Events.LEVEL_LOADED, onLevelLoaded);
  hls.on(Hls.Events.FRAG_LOADED, onFragLoaded);
  hls.on(Hls.Events.FRAG_BUFFERED, onFragBuffered);

  return () => {
    destroyed = true;
    hls.off(Hls.Events.LEVEL_LOADED, onLevelLoaded);
    hls.off(Hls.Events.FRAG_LOADED, onFragLoaded);
    hls.off(Hls.Events.FRAG_BUFFERED, onFragBuffered);
    try {
      controller.abort();
    } catch {
      // ignore
    }
  };
}

/**
 * Reads exact contiguous buffered runway around video.currentTime as well as furthest buffered end.
 */
export function getBufferedMetrics(video: HTMLVideoElement | null | undefined): BufferedMetrics {
  if (!video) return { contiguousEnd: 0, bufferedAhead: 0, furthestEnd: 0 };

  const cur = Number.isFinite(video.currentTime) ? video.currentTime : 0;
  const ranges = video.buffered;
  if (!ranges || ranges.length === 0) {
    return { contiguousEnd: cur, bufferedAhead: 0, furthestEnd: 0 };
  }

  let contiguousEnd = cur;
  let furthestEnd = 0;

  for (let i = 0; i < ranges.length; i += 1) {
    const start = ranges.start(i);
    const end = ranges.end(i);
    if (end > furthestEnd) furthestEnd = end;
    if (cur >= start - 0.35 && cur <= end + 0.1) {
      if (end > contiguousEnd) contiguousEnd = end;
    }
  }

  const bufferedAhead = Math.max(0, contiguousEnd - cur);
  return { contiguousEnd, bufferedAhead, furthestEnd };
}

/**
 * Finds if there is a buffered TimeRange starting slightly ahead of a timestamp hole
 * (e.g. a 0.1s–3.0s gap after seeking or muxing glitch) so we can auto-bridge over it.
 */
function findNextBufferedRangeStart(video: HTMLVideoElement, curTime: number): number | null {
  const ranges = video.buffered;
  if (!ranges || ranges.length === 0) return null;
  for (let i = 0; i < ranges.length; i += 1) {
    const start = ranges.start(i);
    if (start > curTime && start - curTime <= 3.0) {
      return start + 0.05;
    }
  }
  return null;
}

const corsBlockedPrefetchUrls = new Set<string>();

function isRangePrefetchEligibleUrl(url: string): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  if (corsBlockedPrefetchUrls.has(trimmed)) return false;
  const lower = trimmed.toLowerCase();
  if (!trimmed || lower.startsWith('blob:') || lower.startsWith('data:')) return false;
  if (lower.includes('.m3u8')) return false;

  // Render / Telegram bot / Archive.org streams are pre-cached in backend RAM (/api/stream/render-stream);
  // never fire competing browser JS Range fetches that starve the <video> element or rate-limit CDN connections.
  if (
    lower.includes('/api/stream/render-stream') ||
    lower.includes('onrender.com') ||
    lower.includes('archive.org') ||
    lower.includes('.us.archive.org')
  ) {
    return false;
  }

  // Same-origin cloud/media proxies & local uploaded videos benefit maximally from aligned block warming
  if (
    lower.includes('/api/stream/mega') ||
    lower.includes('/api/stream/gdrive') ||
    lower.includes('/api/stream/blob-proxy') ||
    lower.includes('/api/stream/extract') ||
    lower.includes('/api/stream/uploaded-video/')
  ) {
    return true;
  }

  // Known non-CORS third-party page hosts should never be directly Range-fetched from browser JS
  if (
    /drive\.google\.com|docs\.google\.com|drive\.usercontent\.google\.com|mega\.nz|mega\.io|youtube\.com|youtu\.be|onrender\.com|archive\.org/i.test(
      lower
    )
  ) {
    return false;
  }

  // Also warm direct CORS-friendly MP4/WebM/MOV/CDN files (e.g., Firebase Storage, R2, S3, bunnycdn, same-origin)
  if (/^https?:\/\//i.test(lower)) {
    return (
      /\.(mp4|webm|mov|m4v)(\?|$)/i.test(lower) ||
      lower.includes('firebasestorage.googleapis.com') ||
      (typeof window !== 'undefined' && lower.startsWith(window.location.origin.toLowerCase()))
    );
  }

  return false;
}

const totalSizeCache = new Map<string, number>();

export interface RecoverContext {
  attempt: number;
  currentTime: number;
  reason: 'stall' | 'network-online' | 'stalled-event' | 'abort';
}

export interface SmartBufferEngineOptions {
  video: HTMLVideoElement;
  activeUrl: string;
  isHls: boolean;
  initialBuffering?: boolean;
  onBufferingChange: (buffering: boolean) => void;
  onBufferedEndChange?: (furthestEnd: number) => void;
  onAttemptRecover?: (ctx: RecoverContext) => void;
}

/**
 * Coordinates:
 * 1. Anti-flicker hysteresis on "BUFFERING..." (prevents sub-280ms flashes or phantom stalls when buffer >= 0.6s)
 * 2. Periodic watchdog that bridges micro-holes, resumes paused/stalled frames & clears phantom spinners
 * 3. Infinite Stream Auto-Reconnect Handler: detects frozen playback (~4.2s) or browser `online` events
 *    and triggers cyclic recovery with capped backoff until stream playback resumes
 * 4. Aggressive multi-chunk rolling HTTP Range pre-fetcher & local chunk cacher (head + MOOV tail + rolling ahead blocks)
 */
export class SmartStreamBufferEngine {
  private video: HTMLVideoElement;
  private activeUrl: string;
  private isHls: boolean;
  private onBufferingChange: (buffering: boolean) => void;
  private onBufferedEndChange?: (furthestEnd: number) => void;
  private onAttemptRecover?: (ctx: RecoverContext) => void;

  private destroyed = false;
  private bufferingShown = false;
  private waitingDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private prefetchTimer: ReturnType<typeof setInterval> | null = null;
  private abortController = new AbortController();

  private lastObservedTime = 0;
  private lastProgressTimestamp = Date.now();
  private lastNudgeTimestamp = 0;
  private lastRecoverTimestamp = 0;
  private recoveryAttempt = 0;
  private userPausedIntent = false;

  private activePrefetchCount = 0;
  private prefetchedRanges = new Set<string>();
  private resolvedContentLength: number | null = null;
  private warmedOpeningBytes = false;

  private handleOnlineEvent = () => {
    if (this.destroyed || this.userPausedIntent) return;
    const vid = this.video;
    if (!vid || vid.ended) return;
    if (this.bufferingShown || vid.readyState < 3 || Date.now() - this.lastProgressTimestamp > 2000) {
      this.recoveryAttempt += 1;
      this.lastRecoverTimestamp = Date.now();
      this.onAttemptRecover?.({
        attempt: this.recoveryAttempt,
        currentTime: Number(vid.currentTime || 0),
        reason: 'network-online',
      });
    }
  };

  constructor(opts: SmartBufferEngineOptions) {
    this.video = opts.video;
    this.activeUrl = opts.activeUrl;
    this.isHls = opts.isHls;
    this.onBufferingChange = opts.onBufferingChange;
    this.onBufferedEndChange = opts.onBufferedEndChange;
    this.onAttemptRecover = opts.onAttemptRecover;

    this.lastObservedTime = Number(opts.video.currentTime || 0);
    this.bufferingShown = opts.initialBuffering ?? opts.video.readyState < 3;
    this.resolvedContentLength = totalSizeCache.get(opts.activeUrl) ?? null;

    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.handleOnlineEvent);
    }

    this.startWatchdog();
    // On Android native WebView, disable aggressive JS background Range prefetching so
    // the browser/WebView native media pipeline handles HTTP Range streaming without OOM.
    if (!this.isHls && !isAndroidNativeWebView() && isRangePrefetchEligibleUrl(this.activeUrl)) {
      this.startBackgroundRangePrefetch();
    }
  }

  private setBuffering(next: boolean) {
    if (this.destroyed || this.bufferingShown === next) return;
    this.bufferingShown = next;
    this.onBufferingChange(next);
  }

  public setUserPaused(paused: boolean) {
    this.userPausedIntent = paused;
    if (!paused) {
      this.lastProgressTimestamp = Date.now();
    }
  }

  public clearWaitingDebounce() {
    if (this.waitingDebounceTimer) {
      clearTimeout(this.waitingDebounceTimer);
      this.waitingDebounceTimer = null;
    }
  }

  /** Called on HTMLVideoElement `waiting` / `loadstart` */
  public notifyWaiting(delayMs = 280) {
    if (this.destroyed) return;
    this.userPausedIntent = false;
    const metrics = getBufferedMetrics(this.video);
    // Do NOT flash buffering spinner if we already have healthy forward runway
    if (
      (this.video.readyState >= 3 && metrics.bufferedAhead >= 0.3) ||
      (this.video.readyState >= 2 && metrics.bufferedAhead >= 0.45)
    ) {
      this.clearWaitingDebounce();
      this.setBuffering(false);
      return;
    }

    this.clearWaitingDebounce();
    this.waitingDebounceTimer = setTimeout(() => {
      if (this.destroyed) return;
      const latest = getBufferedMetrics(this.video);
      if (this.video.paused && this.video.readyState >= 2) {
        this.setBuffering(false);
        return;
      }
      if (this.video.readyState >= 3 && latest.bufferedAhead >= 0.25) {
        this.setBuffering(false);
        return;
      }
      this.setBuffering(true);
    }, delayMs);
  }

  /** Called on HTMLVideoElement `stalled` / `abort` */
  public notifyStalled() {
    if (this.destroyed || this.userPausedIntent) return;
    const metrics = getBufferedMetrics(this.video);
    if (metrics.bufferedAhead >= 0.4 || this.video.readyState >= 3) {
      this.clearWaitingDebounce();
      this.setBuffering(false);
      return;
    }

    const lowerActive = (this.activeUrl || '').toLowerCase();
    const isRenderOrMkv =
      lowerActive.includes('/api/stream/render-stream') ||
      lowerActive.includes('onrender.com') ||
      lowerActive.includes('/stream/') ||
      lowerActive.includes('.mkv');

    this.notifyWaiting(220);
    const now = Date.now();
    // Do NOT abort an active initial NETWORK_LOADING handshake immediately on transient stalled events,
    // but trigger recovery once initial stall exceeds 5.5s so dead URLs fall back cleanly at 6s.
    if (this.video.readyState === 0 && !this.video.error && this.video.networkState === 2) {
      if (now - this.lastProgressTimestamp < 5_500) {
        return;
      }
    }
    // Silent 2.5s auto-resume/retry recovery when stream stalls mid-playback without freezing on a spinner
    const stallThresholdMs = isRenderOrMkv ? 2500 : 2500;
    if (now - this.lastProgressTimestamp >= stallThresholdMs && now - this.lastRecoverTimestamp >= 2800) {
      this.recoveryAttempt += 1;
      this.lastRecoverTimestamp = now;
      this.onAttemptRecover?.({
        attempt: this.recoveryAttempt,
        currentTime: Number(this.video.currentTime || 0),
        reason: 'stalled-event',
      });
    }
  }

  /** Called on `seeking`: wait briefly so already-buffered instant seeks show zero spinner */
  public notifySeeking() {
    this.notifyWaiting(220);
    if (!this.isHls && !isAndroidNativeWebView() && isRangePrefetchEligibleUrl(this.activeUrl)) {
      void this.prefetchNextWindow();
    }
  }

  /** Called on `playing`, `canplay`, `canplaythrough`, `seeked`, `loadeddata` */
  public notifyReady() {
    if (this.destroyed) return;
    this.clearWaitingDebounce();
    this.recoveryAttempt = 0;
    this.lastProgressTimestamp = Date.now();
    this.bufferingShown = false;
    this.onBufferingChange(false);
    this.syncBufferBar();
  }

  /** Called on `progress` or `timeupdate` */
  public notifyProgress() {
    if (this.destroyed) return;
    this.syncBufferBar();
    const cur = Number(this.video.currentTime || 0);
    if (Math.abs(cur - this.lastObservedTime) > 0.02) {
      this.lastObservedTime = cur;
      this.lastProgressTimestamp = Date.now();
      this.recoveryAttempt = 0;
      if (this.bufferingShown) {
        this.clearWaitingDebounce();
        this.setBuffering(false);
      }
    }
  }

  private syncBufferBar() {
    if (!this.onBufferedEndChange) return;
    const { furthestEnd } = getBufferedMetrics(this.video);
    if (furthestEnd > 0) {
      this.onBufferedEndChange(furthestEnd);
    }
  }

  private startWatchdog() {
    this.watchdogTimer = setInterval(() => {
      if (this.destroyed) return;
      this.syncBufferBar();

      const vid = this.video;
      const cur = Number(vid.currentTime || 0);
      const metrics = getBufferedMetrics(vid);

      if (Math.abs(cur - this.lastObservedTime) > 0.02) {
        this.lastObservedTime = cur;
        this.lastProgressTimestamp = Date.now();
        this.recoveryAttempt = 0;
        if (this.bufferingShown) {
          this.clearWaitingDebounce();
          this.setBuffering(false);
        }
        return;
      }

      if (vid.ended || this.userPausedIntent) {
        if (this.bufferingShown && vid.readyState >= 2) {
          this.clearWaitingDebounce();
          this.setBuffering(false);
        }
        return;
      }

      // If browser silently paused during stall recovery (not user-paused) & buffered data exists, resume!
      if (vid.paused && !this.userPausedIntent && (vid.readyState >= 3 || metrics.bufferedAhead >= 0.75)) {
        this.clearWaitingDebounce();
        this.setBuffering(false);
        vid.play().catch(() => {});
        return;
      }

      // If frames are actually ready in buffer, clear phantom spinner immediately
      if (this.bufferingShown && (vid.readyState >= 3 || (vid.readyState >= 2 && metrics.bufferedAhead >= 0.35))) {
        this.clearWaitingDebounce();
        this.setBuffering(false);
        if (!vid.paused) {
          vid.play().catch(() => {});
        }
        return;
      }

      // Genuine stall detection while attempting playback (>2.5s silent auto-recovery)
      const now = Date.now();
      const stalledMs = now - this.lastProgressTimestamp;
      if (stalledMs >= 2500 && !document.hidden) {
        // Stage 1: Immediately nudge across timestamp holes or micro-advance stuck decoded frame
        if (now - this.lastNudgeTimestamp > 2400) {
          const bridgeTarget = findNextBufferedRangeStart(vid, cur);
          if (bridgeTarget !== null && Number.isFinite(bridgeTarget)) {
            this.lastNudgeTimestamp = now;
            try {
              vid.currentTime = bridgeTarget;
              vid.play().catch(() => {});
              return;
            } catch {
              // ignore seek exceptions
            }
          } else if (metrics.bufferedAhead >= 0.15 && !vid.paused) {
            this.lastNudgeTimestamp = now;
            try {
              if (Number.isFinite(vid.duration) && cur + 0.08 < vid.duration) {
                vid.currentTime = cur + 0.06;
              }
            } catch {
              // ignore micro-nudge seek error
            }
            vid.play().catch(() => {});
          }
        }

        // Stage 2: Silent automatic recovery at >2.5s mid-playback stall (never freeze on spinner)
        const lowerActive = (this.activeUrl || '').toLowerCase();
        const isRenderStream =
          lowerActive.includes('/api/stream/render-stream') ||
          lowerActive.includes('onrender.com') ||
          lowerActive.includes('/stream/');
        const isInitialHandshake = vid.readyState < 2 && cur < 0.5;
        const isBrokenOrIdle = Boolean(vid.error) || vid.networkState === 3 || vid.networkState === 0;

        const minStallMs = isInitialHandshake
          ? isBrokenOrIdle
            ? 2000
            : isRenderStream
              ? 5500
              : 5500
          : 2500;
        const backoffMs = Math.min(9000, minStallMs + Math.min(this.recoveryAttempt, 3) * 1200);
        if (stalledMs >= minStallMs && now - this.lastRecoverTimestamp >= backoffMs && this.onAttemptRecover) {
          this.recoveryAttempt += 1;
          this.lastRecoverTimestamp = now;
          this.onAttemptRecover({
            attempt: this.recoveryAttempt,
            currentTime: cur,
            reason: 'stall',
          });
        }
      }
    }, 300);
  }

  private captureContentLengthFromHeaders(headers: Headers) {
    const cr = headers.get('content-range');
    if (cr) {
      const m = cr.match(/\/(\d+)\s*$/);
      if (m?.[1]) {
        const parsedTotal = parseInt(m[1], 10);
        if (Number.isFinite(parsedTotal) && parsedTotal > 0) {
          this.resolvedContentLength = parsedTotal;
          totalSizeCache.set(this.activeUrl, parsedTotal);
          return;
        }
      }
    }
    const cl = headers.get('content-length');
    if (cl && !cr) {
      const parsed = parseInt(cl, 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        this.resolvedContentLength = parsed;
        totalSizeCache.set(this.activeUrl, parsed);
      }
    }
  }

  private async ensureContentLength(): Promise<number | null> {
    if (this.resolvedContentLength && this.resolvedContentLength > 0) {
      return this.resolvedContentLength;
    }
    const cached = totalSizeCache.get(this.activeUrl);
    if (cached && cached > 0) {
      this.resolvedContentLength = cached;
      return cached;
    }

    try {
      const res = await fetch(this.activeUrl, {
        method: 'HEAD',
        signal: this.abortController.signal,
      });
      if (res.ok) {
        const lenHeader = res.headers.get('content-length');
        const acceptRanges = (res.headers.get('accept-ranges') || '').toLowerCase();
        const parsedLen = lenHeader ? parseInt(lenHeader, 10) : 0;
        if (
          Number.isFinite(parsedLen) &&
          parsedLen > 0 &&
          (acceptRanges.includes('bytes') || this.activeUrl.includes('/api/stream/'))
        ) {
          this.resolvedContentLength = parsedLen;
          totalSizeCache.set(this.activeUrl, parsedLen);
          return parsedLen;
        }
      }
    } catch (err: any) {
      if (err?.name === 'TypeError' && !this.activeUrl.includes('/api/stream/')) {
        corsBlockedPrefetchUrls.add(this.activeUrl);
        return null;
      }
    }

    // Probe byte 0..0 fallback when HEAD is blocked by CDN
    if (!corsBlockedPrefetchUrls.has(this.activeUrl)) {
      try {
        const probeRes = await fetch(this.activeUrl, {
          method: 'GET',
          headers: { Range: 'bytes=0-1' },
          signal: this.abortController.signal,
        });
        if (probeRes.ok) {
          this.captureContentLengthFromHeaders(probeRes.headers);
          await probeRes.arrayBuffer().catch(() => {});
          if (this.resolvedContentLength) return this.resolvedContentLength;
        }
      } catch (err: any) {
        if (err?.name === 'TypeError' && !this.activeUrl.includes('/api/stream/')) {
          corsBlockedPrefetchUrls.add(this.activeUrl);
        }
      }
    }
    return null;
  }

  private async fetchAndCacheRange(startByte: number, endByte: number): Promise<void> {
    if (this.destroyed || corsBlockedPrefetchUrls.has(this.activeUrl)) return;
    if (endByte <= startByte) return;
    const rangeKey = `${startByte}-${endByte}`;
    if (this.prefetchedRanges.has(rangeKey)) return;

    const localCacheKey = `range:${this.activeUrl}:${rangeKey}`;
    if (localStreamMediaCache.has(localCacheKey)) {
      this.prefetchedRanges.add(rangeKey);
      return;
    }

    this.prefetchedRanges.add(rangeKey);
    if (this.prefetchedRanges.size > 60) {
      const firstKey = this.prefetchedRanges.values().next().value;
      if (firstKey) this.prefetchedRanges.delete(firstKey);
    }

    this.activePrefetchCount += 1;
    try {
      const res = await fetch(this.activeUrl, {
        method: 'GET',
        headers: {
          Range: `bytes=${startByte}-${endByte}`,
        },
        signal: this.abortController.signal,
      });
      if (!res.ok) return;
      this.captureContentLengthFromHeaders(res.headers);
      const buf = await res.arrayBuffer();
      if (buf && buf.byteLength > 0 && buf.byteLength <= LOCAL_CACHE_MAX_ITEM_BYTES) {
        const ct = res.headers.get('content-type') || 'video/mp4';
        localStreamMediaCache.set(localCacheKey, buf, ct, 6 * 60_000);
        if (startByte < 4 * 1024 * 1024) {
          void putInPersistentCache(localCacheKey, buf, ct);
        }
      }
    } catch (err: any) {
      if (err?.name === 'TypeError' && !this.activeUrl.includes('/api/stream/')) {
        corsBlockedPrefetchUrls.add(this.activeUrl);
      }
    } finally {
      this.activePrefetchCount = Math.max(0, this.activePrefetchCount - 1);
    }
  }

  private async warmOpeningChunksIfNeeded() {
    if (this.destroyed || this.warmedOpeningBytes || corsBlockedPrefetchUrls.has(this.activeUrl)) {
      return;
    }
    this.warmedOpeningBytes = true;
    const totalBytes = await this.ensureContentLength();
    if (this.destroyed || !totalBytes || totalBytes < 256 * 1024) return;

    const blockBytes = getNetworkBufferProfile().prefetchChunkBytes;
    const jobs: Array<Promise<void>> = [
      this.fetchAndCacheRange(0, Math.min(totalBytes - 1, blockBytes - 1)),
    ];
    if (totalBytes > blockBytes) {
      jobs.push(
        this.fetchAndCacheRange(blockBytes, Math.min(totalBytes - 1, blockBytes * 2 - 1))
      );
    }
    // Warm EOF MOOV atom tail bytes so MP4 duration/seek table initializes instantaneously
    if (totalBytes > blockBytes * 2) {
      const tailStart = Math.max(blockBytes * 2, totalBytes - 1024 * 1024);
      jobs.push(this.fetchAndCacheRange(tailStart, totalBytes - 1));
    }
    await Promise.allSettled(jobs);
  }

  private startBackgroundRangePrefetch() {
    if (isAndroidNativeWebView()) return;
    const profile = getNetworkBufferProfile();
    if (profile.saveData || profile.prefetchConcurrency <= 0) return;

    // Immediate opening head + MOOV tail chunk warmup on mount (100ms)
    const kickOffTimer = setTimeout(() => {
      if (this.destroyed) return;
      void this.warmOpeningChunksIfNeeded().then(() => {
        if (!this.destroyed) void this.prefetchNextWindow();
      });
    }, 100);

    // Fast rolling prefetch ticker (750ms cadence) to keep runway 65s-90s ahead on slow links
    this.prefetchTimer = setInterval(() => {
      if (!this.destroyed) void this.prefetchNextWindow();
    }, 750);

    this.abortController.signal.addEventListener(
      'abort',
      () => {
        clearTimeout(kickOffTimer);
      },
      { once: true }
    );
  }

  private async prefetchNextWindow() {
    if (
      this.destroyed ||
      document.hidden ||
      isAndroidNativeWebView() ||
      corsBlockedPrefetchUrls.has(this.activeUrl)
    ) {
      return;
    }
    const vid = this.video;
    const dur = Number(vid.duration || 0);
    if (!Number.isFinite(dur) || dur <= 0) return;

    const profile = getNetworkBufferProfile();
    if (
      profile.saveData ||
      profile.prefetchConcurrency <= 0 ||
      this.activePrefetchCount >= profile.prefetchConcurrency
    ) {
      return;
    }

    const { bufferedAhead, contiguousEnd } = getBufferedMetrics(vid);
    // Keep pulling consecutive blocks aggressively until forward buffer reaches target runway
    if (bufferedAhead >= profile.prefetchAheadSeconds) return;

    try {
      const totalBytes = await this.ensureContentLength();
      if (this.destroyed || !totalBytes || totalBytes < 512 * 1024) return;

      const lookaheadTime = Math.min(dur, Math.max(vid.currentTime, contiguousEnd) + 2);
      const ratio = Math.max(0, Math.min(0.995, lookaheadTime / dur));
      const gridSize = profile.prefetchChunkBytes; // 2 MB aligned grid matching server LRU blocks
      const rawByteStart = Math.floor(ratio * totalBytes);
      const firstBlockIdx = Math.floor(rawByteStart / gridSize);

      // Pull up to 2 upcoming blocks ahead per cycle (bounded by prefetchConcurrency)
      const tasks: Array<Promise<void>> = [];
      for (let step = 0; step < 3; step += 1) {
        if (this.activePrefetchCount + tasks.length >= profile.prefetchConcurrency) break;
        const blkStart = (firstBlockIdx + step) * gridSize;
        if (blkStart >= totalBytes - 1) break;
        const blkEnd = Math.min(totalBytes - 1, blkStart + gridSize - 1);
        const key = `${blkStart}-${blkEnd}`;
        if (!this.prefetchedRanges.has(key)) {
          tasks.push(this.fetchAndCacheRange(blkStart, blkEnd));
        }
      }
      if (tasks.length > 0) {
        await Promise.allSettled(tasks);
      }
    } catch {
      // Ignore abort / transient prefetch errors silently
    }
  }

  public destroy() {
    this.destroyed = true;
    try {
      this.clearWaitingDebounce();
    } catch {
      // ignore
    }
    try {
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', this.handleOnlineEvent);
      }
    } catch {
      // ignore
    }
    try {
      if (this.watchdogTimer) {
        clearInterval(this.watchdogTimer);
        this.watchdogTimer = null;
      }
    } catch {
      this.watchdogTimer = null;
    }
    try {
      if (this.prefetchTimer) {
        clearInterval(this.prefetchTimer);
        this.prefetchTimer = null;
      }
    } catch {
      this.prefetchTimer = null;
    }
    try {
      this.abortController.abort();
    } catch {
      // ignore
    }
    try {
      this.prefetchedRanges.clear();
    } catch {
      // ignore
    }
  }
}

const prewarmedEpisodeUrls = new Map<string, number>();
const PREWARM_DEDUPE_TTL_MS = 3 * 60_000;

let activePrewarmVideoEl: HTMLVideoElement | null = null;
let activePrewarmVideoUrl = '';
let activePrewarmCleanupTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Releases any detached detail-screen media prebuffer slot immediately so
 * active VideoPlayer playback gets 100% of network sockets and decoder RAM.
 */
export function releasePrewarmedVideoElement() {
  if (activePrewarmCleanupTimer) {
    clearTimeout(activePrewarmCleanupTimer);
    activePrewarmCleanupTimer = null;
  }
  if (activePrewarmVideoEl) {
    try {
      activePrewarmVideoEl.pause();
      activePrewarmVideoEl.removeAttribute('src');
      activePrewarmVideoEl.load();
    } catch {
      // ignore teardown errors
    }
    activePrewarmVideoEl = null;
    activePrewarmVideoUrl = '';
  }
}

/**
 * Silently warms opening MP4 headers (moov atom + initial keyframes) in the browser/WebView
 * HTTP cache using a single bounded detached <video preload="auto" muted> element.
 * Skips Render MTProto links, HLS playlists, and Save-Data connections.
 */
function prebufferDirectVideoInHttpCache(directMediaUrl: string) {
  if (typeof document === 'undefined' || !directMediaUrl) return;
  const clean = directMediaUrl.trim();
  const lower = clean.toLowerCase();
  if (
    !/^https?:\/\//i.test(clean) ||
    lower.includes('.m3u8') ||
    isRenderStreamUrl(clean) ||
    /youtube\.com|youtu\.be/i.test(lower)
  ) {
    return;
  }

  const profile = getNetworkBufferProfile();
  if (profile.saveData) return;
  if (activePrewarmVideoUrl === clean && activePrewarmVideoEl) return;

  releasePrewarmedVideoElement();

  try {
    const preVideo = document.createElement('video');
    preVideo.muted = true;
    preVideo.volume = 0;
    preVideo.playsInline = true;
    preVideo.preload = 'auto';
    preVideo.src = clean;

    const checkPrebufferTargetMet = () => {
      if (activePrewarmVideoEl !== preVideo) return;
      const metrics = getBufferedMetrics(preVideo);
      // Pre-buffer the first ~3.5-5 seconds cleanly into HTTP cache before releasing the slot
      if (metrics.bufferedAhead >= 3.5 || preVideo.readyState >= 4) {
        if (activePrewarmCleanupTimer) clearTimeout(activePrewarmCleanupTimer);
        activePrewarmCleanupTimer = setTimeout(() => {
          if (activePrewarmVideoEl === preVideo) {
            releasePrewarmedVideoElement();
          }
        }, 350);
      }
    };

    preVideo.addEventListener('progress', checkPrebufferTargetMet);
    preVideo.addEventListener('canplaythrough', checkPrebufferTargetMet, { once: true });
    preVideo.addEventListener('error', () => {
      if (activePrewarmVideoEl === preVideo) {
        releasePrewarmedVideoElement();
      }
    }, { once: true });

    activePrewarmVideoEl = preVideo;
    activePrewarmVideoUrl = clean;
    preVideo.load();

    // Hard 7.5s ceiling so detail-page prebuffering warms first few seconds without unbounded background download
    activePrewarmCleanupTimer = setTimeout(() => {
      if (activePrewarmVideoEl === preVideo) {
        releasePrewarmedVideoElement();
      }
    }, 7500);
  } catch {
    releasePrewarmedVideoElement();
  }
}

async function warmProxyByteStream(streamUrl: string, includeSecondBlock: boolean) {
  try {
    const res0 = await fetch(streamUrl, {
      method: 'GET',
      headers: { Range: 'bytes=0-2097151' },
    });
    if (res0.ok) {
      const cr = res0.headers.get('content-range');
      const totalMatch = cr?.match(/\/(\d+)\s*$/);
      if (totalMatch?.[1]) {
        const total = parseInt(totalMatch[1], 10);
        if (Number.isFinite(total) && total > 0) {
          totalSizeCache.set(streamUrl, total);
        }
      }
      const buf0 = await res0.arrayBuffer().catch(() => null);
      if (buf0 && buf0.byteLength > 0 && buf0.byteLength <= LOCAL_CACHE_MAX_ITEM_BYTES) {
        const ct = res0.headers.get('content-type') || 'video/mp4';
        const cacheKey = `range:${streamUrl}:0-${buf0.byteLength - 1}`;
        localStreamMediaCache.set(cacheKey, buf0, ct, 6 * 60_000);
        void putInPersistentCache(cacheKey, buf0, ct);
      }
    }
    if (includeSecondBlock) {
      await fetch(streamUrl, {
        method: 'GET',
        headers: { Range: 'bytes=2097152-4194303' },
      })
        .then((r) => (r.ok ? r.arrayBuffer() : null))
        .catch(() => {});
    }
  } catch {
    // ignore background byte warmup errors
  }
}

async function warmHlsPlaylistAndOpeningSegments(playlistUrl: string, maxOpeningSegments: number = 2) {
  try {
    const cacheKey = buildHlsCacheKey(playlistUrl);
    let text = '';
    const existing = localStreamMediaCache.get(cacheKey);
    if (existing && typeof existing.data === 'string' && existing.data.includes('#EXTM3U')) {
      text = existing.data;
    } else {
      const res = await fetch(playlistUrl);
      if (!res.ok) return;
      text = await res.text();
      localStreamMediaCache.set(
        cacheKey,
        text,
        'application/vnd.apple.mpegurl',
        isCacheableVodHlsManifest(text) ? STREAM_RESOLUTION_CACHE_TTL_MS : 5_000
      );
    }

    const originBase =
      typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
    const baseResolved = new URL(playlistUrl, originBase).toString();
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));

    if (lines.length === 0) return;

    // Master playlist -> recurse into first variant playlist
    const firstTarget = new URL(lines[0], baseResolved).toString();
    if (/\.m3u8(\?|$)/i.test(firstTarget) || firstTarget.includes('/api/stream/extract')) {
      const subKey = buildHlsCacheKey(firstTarget);
      let subText = '';
      const existingSub = localStreamMediaCache.get(subKey);
      if (existingSub && typeof existingSub.data === 'string' && existingSub.data.includes('#EXTM3U')) {
        subText = existingSub.data;
      } else {
        const subRes = await fetch(firstTarget);
        if (!subRes.ok) return;
        subText = await subRes.text();
      }
      if (subText.includes('#EXTM3U')) {
        localStreamMediaCache.set(
          subKey,
          subText,
          'application/vnd.apple.mpegurl',
          isCacheableVodHlsManifest(subText) ? STREAM_RESOLUTION_CACHE_TTL_MS : 5_000
        );
        const subSegs = subText
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith('#'))
          .slice(0, Math.max(1, maxOpeningSegments));
        await Promise.allSettled(
          subSegs.map(async (segLine) => {
            const absSeg = new URL(segLine, firstTarget).toString();
            const key = buildHlsCacheKey(absSeg);
            if (localStreamMediaCache.has(key)) return;
            const sRes = await fetch(absSeg);
            if (!sRes.ok) return;
            const sBuf = await sRes.arrayBuffer();
            if (sBuf && sBuf.byteLength > 0 && sBuf.byteLength <= LOCAL_CACHE_MAX_ITEM_BYTES) {
              const ct = sRes.headers.get('content-type') || 'video/mp2t';
              localStreamMediaCache.set(key, sBuf, ct, 8 * 60_000);
              void putInPersistentCache(key, sBuf, ct);
            }
          })
        );
        return;
      }
    }

    // Media playlist -> pre-warm first 2 segments directly into RAM + CacheStorage
    await Promise.allSettled(
      lines.slice(0, 2).map(async (segLine) => {
        const absSeg = new URL(segLine, baseResolved).toString();
        const key = buildHlsCacheKey(absSeg);
        if (localStreamMediaCache.has(key)) return;
        const sRes = await fetch(absSeg);
        if (!sRes.ok) return;
        const sBuf = await sRes.arrayBuffer();
        if (sBuf && sBuf.byteLength > 0 && sBuf.byteLength <= LOCAL_CACHE_MAX_ITEM_BYTES) {
          const ct = sRes.headers.get('content-type') || 'video/mp2t';
          localStreamMediaCache.set(key, sBuf, ct, 8 * 60_000);
          void putInPersistentCache(key, sBuf, ct);
        }
      })
    );
  } catch {
    // ignore HLS prewarm failures
  }
}

export const PRIMARY_RENDER_STREAM_HOST = 'https://movies-storag.onrender.com';

export function extractRenderTargetUrl(rawStreamUrl: string): string {
  const trimmed = (rawStreamUrl || '').trim();
  if (!trimmed) return '';
  if (trimmed.toLowerCase().includes('/api/stream/render-stream')) {
    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
      const parsed = new URL(trimmed, origin);
      const inner = (parsed.searchParams.get('url') || '').trim();
      if (inner) return inner;
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

/**
 * Ensures direct stream links (especially Telegram bot /stream/... on movies-storag.onrender.com
 * and CDN files) are pristine with zero corrupted, extra, or malformed query parameters.
 * Passes direct video streams straight to the <video> element.
 */
export function cleanDirectStreamUrl(rawUrl?: string | null): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  let trimmed = rawUrl.trim();
  if (!trimmed) return '';

  // Strip wrapping quotes and escaped slashes
  trimmed = trimmed.replace(/^["']|["']$/g, '').replace(/\\u002F/gi, '/').replace(/\\\//g, '/');

  // Blob or data URLs are local browser memory handles: preserve as-is
  if (trimmed.startsWith('blob:') || trimmed.startsWith('data:')) {
    return trimmed;
  }

  // If wrapped in internal proxy route (?url=...), unwrap the inner URL cleanly
  if (
    trimmed.includes('/api/stream/render-stream') ||
    trimmed.includes('/api/stream/render-resolve') ||
    trimmed.includes('/api/stream/blob-proxy')
  ) {
    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
      const parsed = new URL(trimmed, origin);
      const innerUrl = (parsed.searchParams.get('url') || '').trim();
      if (innerUrl && /^https?:\/\//i.test(innerUrl)) {
        trimmed = innerUrl;
      }
    } catch {
      // keep trimmed
    }
  }

  // Render routing removed — direct built-in Archive & CDN stream playback used exclusively
  if (/onrender\.com/i.test(trimmed) || /^\/?(?:stream|watch)\/[^/]+\/[^/\s]+/i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed, typeof window !== 'undefined' ? window.location.origin : 'https://archive.org');
      const inner = parsed.searchParams.get('url') || parsed.searchParams.get('file');
      if (inner && /^https?:\/\//i.test(inner)) {
        return inner.trim();
      }
    } catch {
      // fallback
    }
    return '';
  }

  // 2. Internet Archive (archive.org) details / embed / download URLs
  const archiveInfo = parseArchiveOrgVideoLink(trimmed);
  if (archiveInfo) {
    if (!archiveInfo.isDirectFile) {
      trimmed = archiveInfo.directDownloadUrl;
    } else {
      try {
        const parsedArchive = new URL(trimmed);
        ['slot', 'lang', 'audio', 'audio_lang', 'language', 'dub', 'sub', 'quality', 'prefer', 'autoplay'].forEach(
          (param) => parsedArchive.searchParams.delete(param)
        );
        trimmed = parsedArchive.toString();
      } catch {
        // keep trimmed
      }
    }
    return trimmed;
  }

  // 3. Direct external CDN / media URLs
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      let hasArtificialParam = false;
      for (const bad of ['retry', 'force', 'remux', '_nonce']) {
        if (parsed.searchParams.has(bad) && !parsed.hostname.includes('google.com')) {
          parsed.searchParams.delete(bad);
          hasArtificialParam = true;
        }
      }
      if (parsed.searchParams.has('t') && !parsed.hostname.includes('google.com') && !parsed.hostname.includes('youtube.com')) {
        const val = parsed.searchParams.get('t') || '';
        if (/^\d{10,}$/.test(val)) {
          parsed.searchParams.delete('t');
          hasArtificialParam = true;
        }
      }
      if (hasArtificialParam) {
        trimmed = parsed.toString();
      }
    } catch {
      // keep trimmed
    }
  }

  return trimmed;
}

export interface ArchiveOrgVideoInfo {
  identifier: string;
  directDownloadUrl: string;
  metadataApiUrl: string;
  embedUrl: string;
  isDirectFile: boolean;
}

export function buildArchiveOrgDownloadUrl(identifier: string, fileName: string): string {
  const cleanId = (identifier || '').trim();
  const cleanPath = (fileName || '')
    .trim()
    .replace(/^https?:\/\/[^/]+\/(?:download|items)\/[^/]+\/?/i, '')
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(decodeURIComponent(seg)))
    .join('/');
  return `https://archive.org/download/${encodeURIComponent(cleanId)}/${cleanPath}`;
}

export function pickBestArchiveOrgVideoFile(files: any[]): { name: string; format: string } | null {
  if (!Array.isArray(files) || files.length === 0) return null;

  const scored: Array<{ name: string; format: string; score: number }> = [];

  for (const f of files) {
    const name = String(f?.name || '').trim();
    if (!name) continue;
    // Skip metadata, thumbnails, derivative audio, and non-playable files
    if (
      name.startsWith('.') ||
      name.startsWith('__') ||
      /\.(?:xml|sqlite|txt|torrent|torrent_meta|jpg|jpeg|png|gif|json|csv|pdf)$/i.test(name)
    ) {
      continue;
    }

    const format = String(f?.format || '').toLowerCase();
    if (
      format.includes('vorbis') ||
      format.includes('audio') ||
      format.includes('subtitle') ||
      format.includes('metadata') ||
      format.includes('thumbnail') ||
      format.includes('wave')
    ) {
      continue;
    }

    const extMatch = name.match(/\.([a-zA-Z0-9]+)$/);
    const ext = extMatch ? extMatch[1].toLowerCase() : '';
    if (!['mp4', 'm4v', 'webm', 'ogv', 'ogg', 'mkv', 'mov'].includes(ext)) {
      continue;
    }

    let baseScore = 0;
    // Strict priority hierarchy: .mp4 / .h264 > .webm > .ogv > other
    if (ext === 'mp4' || ext === 'm4v') {
      if (format.includes('h.264') || format.includes('h264') || format.includes('avc')) {
        baseScore = 1000;
      } else if (format.includes('mpeg4') || format.includes('512kb')) {
        baseScore = 900;
      } else {
        baseScore = 800;
      }
    } else if (ext === 'webm' || format.includes('webm')) {
      baseScore = 600;
    } else if (ext === 'ogv' || (ext === 'ogg' && format.includes('video'))) {
      baseScore = 400;
    } else if (ext === 'mkv' || ext === 'mov') {
      baseScore = 200;
    } else {
      continue;
    }

    const nameLower = name.toLowerCase();
    if (nameLower.includes('1080p') || nameLower.includes('720p') || nameLower.includes('hd')) {
      baseScore += 30;
    }
    const isIaDerivative =
      nameLower.endsWith('.ia.mp4') ||
      format.includes('h.264 ia') ||
      (String(f?.source || '').toLowerCase() === 'derivative' &&
        (format.includes('h.264') || format.includes('h264')));
    if (isIaDerivative) {
      baseScore += 80;
    } else if (String(f?.source || '').toLowerCase() === 'original') {
      baseScore += 20;
    }
    // Strongly penalize preview/sample/trailer/bonus clips so full movies always win
    if (
      /sample|trailer|teaser|preview|promo|bonus|featurette|deleted|behind|tv[\s._-]*spot|opening|closing/i.test(
        nameLower
      )
    ) {
      baseScore -= 600;
    }

    const rawLen = f?.length;
    let durationSec = 0;
    if (rawLen !== undefined && rawLen !== null && rawLen !== '') {
      const s = String(rawLen).trim();
      if (/^\d+(?:\.\d+)?$/.test(s)) {
        durationSec = Math.round(Number(s));
      } else {
        const parts = s.split(':').map(Number);
        if (parts.length === 3 && parts.every(Number.isFinite)) {
          durationSec = parts[0] * 3600 + parts[1] * 60 + parts[2];
        } else if (parts.length === 2 && parts.every(Number.isFinite)) {
          durationSec = parts[0] * 60 + parts[1];
        }
      }
    }
    if (durationSec >= 2400) {
      baseScore += 120;
    } else if (durationSec > 0 && durationSec < 600) {
      baseScore -= 500;
    }

    const size = Number(f?.size || 0);
    if (size > 0) {
      baseScore += Math.min(40, Math.round(size / 15_000_000));
    }

    scored.push({ name, format, score: baseScore });
  }

  if (scored.length === 0) return null;
  scored.sort((a, b) => b.score - a.score);
  return { name: scored[0].name, format: scored[0].format };
}

const archiveOrgResolvedCache = new Map<string, { url: string; updatedAt: number }>();

function setArchiveOrgResolvedCache(identifier: string, url: string): void {
  const key = identifier.trim();
  if (!key || !url) return;
  archiveOrgResolvedCache.delete(key);
  archiveOrgResolvedCache.set(key, { url, updatedAt: Date.now() });
  while (archiveOrgResolvedCache.size > STREAM_RESOLUTION_CACHE_MAX_ENTRIES) {
    const oldest = archiveOrgResolvedCache.keys().next().value;
    if (!oldest) break;
    archiveOrgResolvedCache.delete(oldest);
  }
}

export function getCachedArchiveOrgStreamUrl(identifier: string): string | undefined {
  if (!identifier) return undefined;
  const key = identifier.trim();
  const hit = archiveOrgResolvedCache.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.updatedAt >= STREAM_RESOLUTION_CACHE_TTL_MS) {
    archiveOrgResolvedCache.delete(key);
    return undefined;
  }
  return hit.url;
}

export function parseArchiveOrgVideoLink(rawUrl?: string | null): ArchiveOrgVideoInfo | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  if (!/(?:^https?:\/\/)?(?:[a-zA-Z0-9-]+\.)?archive\.org/i.test(trimmed)) {
    return null;
  }

  try {
    const parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    const pathname = parsed.pathname;

    let identifier = '';
    let explicitSubFile = '';

    // Pattern 1: /details/<identifier> or /details/<identifier>/<subfile>
    const detailsMatch = pathname.match(/^\/details\/([^/?#\s]+)(?:\/([^?#\s]+))?/i);
    if (detailsMatch) {
      identifier = decodeURIComponent(detailsMatch[1]);
      explicitSubFile = detailsMatch[2] ? decodeURIComponent(detailsMatch[2]) : '';
    }

    // Pattern 2: /embed/<identifier>
    const embedMatch = pathname.match(/^\/embed\/([^/?#\s]+)/i);
    if (!identifier && embedMatch) {
      identifier = decodeURIComponent(embedMatch[1]);
    }

    // Pattern 3: /download/<identifier>/<subfile> or /download/<identifier>
    const downloadMatch = pathname.match(/^\/download\/([^/?#\s]+)(?:\/(.+))?$/i);
    if (!identifier && downloadMatch) {
      identifier = decodeURIComponent(downloadMatch[1]);
      explicitSubFile = downloadMatch[2] ? decodeURIComponent(downloadMatch[2]) : '';
    }

    // Pattern 4: /items/<identifier>/<subfile> (ia600...us.archive.org/items/...)
    const itemsMatch = pathname.match(/\/items\/([^/?#\s]+)(?:\/(.+))?$/i);
    if (!identifier && itemsMatch) {
      identifier = decodeURIComponent(itemsMatch[1]);
      explicitSubFile = itemsMatch[2] ? decodeURIComponent(itemsMatch[2]) : '';
    }

    // Pattern 5: /metadata/<identifier>
    const metadataMatch = pathname.match(/^\/metadata\/([^/?#\s]+)/i);
    if (!identifier && metadataMatch) {
      identifier = decodeURIComponent(metadataMatch[1]);
    }

    if (!identifier) return null;

    // Check if subfile is an explicit real video file rather than guessed <id>.mp4
    const hasMediaExt = Boolean(explicitSubFile && /\.(?:mp4|mkv|webm|m4v|mov|ogv|ogg)$/i.test(explicitSubFile));
    const isGenericGuessedFilename = explicitSubFile.toLowerCase() === `${identifier.toLowerCase()}.mp4`;
    const isDirectFile = hasMediaExt && !isGenericGuessedFilename;

    const cachedResolved = getCachedArchiveOrgStreamUrl(identifier);
    const directDownloadUrl = cachedResolved || (
      isDirectFile
        ? buildArchiveOrgDownloadUrl(identifier, explicitSubFile)
        : buildArchiveOrgDownloadUrl(identifier, `${identifier}.mp4`)
    );

    return {
      identifier,
      directDownloadUrl,
      metadataApiUrl: '',
      embedUrl: '',
      isDirectFile: Boolean(cachedResolved || isDirectFile),
    };
  } catch {
    return null;
  }
}

/**
 * Returns a direct playable stream URL without making any live archive.org metadata API calls.
 */
export async function resolveArchiveOrgDirectStreamUrl(
  rawUrl: string,
  _signal?: AbortSignal,
  _forceMetadataLookup: boolean = false
): Promise<string> {
  const archiveInfo = parseArchiveOrgVideoLink(rawUrl);
  if (!archiveInfo) return rawUrl;
  if (archiveInfo.isDirectFile && /\.(?:mp4|mkv|webm|m4v|mov|ogv)$/i.test(rawUrl)) {
    setArchiveOrgResolvedCache(archiveInfo.identifier, rawUrl);
    return rawUrl;
  }
  return rawUrl;
}

/**
 * Resolves Telegram "AniVora Official" bot `/stream/<id>/<hash>` and Render links directly
 * to `https://movies-storag.onrender.com/stream/...` with zero proxy wrapper and zero malformed query params.
 */
export function resolveDirectRenderStreamUrl(rawStreamUrl: string): string {
  return cleanDirectStreamUrl(rawStreamUrl);
}

export function isRenderStreamUrl(rawStreamUrl?: string): boolean {
  const clean = (rawStreamUrl || '').trim();
  if (!clean) return false;
  const lower = clean.toLowerCase();
  return (
    lower.includes('/api/stream/render-stream') ||
    /onrender\.com/i.test(lower) ||
    /^\/?(?:stream|watch)\/[^/]+\/[^/\s]+/i.test(lower)
  );
}

function resolveCandidateUrlAgainstPage(candidate: string, pageUrl: string): string {
  const cleaned = (candidate || '')
    .trim()
    .replace(/\\u002F/gi, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/\\\//g, '/')
    .replace(/&amp;/gi, '&')
    .replace(/^["']|["']$/g, '');
  if (
    !cleaned ||
    cleaned === '#' ||
    /^(?:javascript:|data:|blob:|mailto:|about:)/i.test(cleaned)
  ) {
    return '';
  }
  try {
    const abs = new URL(cleaned, pageUrl).toString();
    return /^https?:\/\//i.test(abs) ? abs : '';
  } catch {
    return '';
  }
}

export function extractDirectVideoUrlFromHtml(
  html: string,
  pageUrl: string,
  preferDownload: boolean = false
): { streamUrl: string; downloadUrl: string; isBooting: boolean } {
  if (!html || typeof html !== 'string') {
    return { streamUrl: '', downloadUrl: '', isBooting: false };
  }

  const streamCandidates: string[] = [];
  const downloadCandidates: string[] = [];

  const pushStream = (raw?: string) => {
    const abs = raw ? resolveCandidateUrlAgainstPage(raw, pageUrl) : '';
    if (abs && !streamCandidates.includes(abs)) streamCandidates.push(abs);
  };
  const pushDownload = (raw?: string) => {
    const abs = raw ? resolveCandidateUrlAgainstPage(raw, pageUrl) : '';
    if (abs && !downloadCandidates.includes(abs)) downloadCandidates.push(abs);
  };

  // DOMParser pass when running in browser/WebView for resilient attribute extraction
  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      doc.querySelectorAll('video, video source, source').forEach((el) => {
        const src =
          el.getAttribute('src') ||
          el.getAttribute('data-src') ||
          el.getAttribute('data-url');
        if (src) pushStream(src);
      });
      doc.querySelectorAll('a[href]').forEach((a) => {
        const href = a.getAttribute('href') || '';
        const cls = (a.getAttribute('class') || '').toLowerCase();
        const text = (a.textContent || '').toLowerCase();
        const isDl =
          a.hasAttribute('download') ||
          cls.includes('btn-dl') ||
          text.includes('download') ||
          /\/(?:dl|download)\//i.test(href);
        const isMedia =
          /\/stream\/[^/]+\/[^/\s"']+/i.test(href) ||
          /\.(?:mp4|mkv|webm|m3u8|mov|m4v)(?:$|[?#&])/i.test(href);
        if (isDl) pushDownload(href);
        else if (isMedia) pushStream(href);
      });
    } catch {
      // fall through to regex extraction
    }
  }

  // Regex extraction fallback / JS script & inline button handlers
  for (const m of html.matchAll(/<(?:video|source)[^>]+?(?:src|data-src)\s*=\s*["']([^"']+)["']/gi)) {
    pushStream(m[1]);
  }
  for (const m of html.matchAll(/clipboard\.writeText\(\s*["']([^"']+)["']\s*\)/gi)) {
    pushStream(m[1]);
  }
  for (const m of html.matchAll(
    /(?:streamUrl|stream_url|videoUrl|video_url|playUrl|play_url|mediaUrl|fileUrl|file_url|directUrl)\s*[:=]\s*["']([^"']+)["']/gi
  )) {
    pushStream(m[1]);
  }
  for (const m of html.matchAll(/(?:downloadUrl|download_url|dlUrl|dl_url)\s*[:=]\s*["']([^"']+)["']/gi)) {
    pushDownload(m[1]);
  }
  for (const m of html.matchAll(
    /<meta[^>]+(?:property|name)\s*=\s*["'](?:og:video:secure_url|og:video:url|og:video|twitter:player:stream)["'][^>]+content\s*=\s*["']([^"']+)["']/gi
  )) {
    pushStream(m[1]);
  }
  for (const m of html.matchAll(
    /(https?:\/\/[^\s"'<>\\]+(?:\/stream\/[^\s"'<>\\]+|\.(?:mp4|mkv|webm|m3u8)(?:\?[^\s"'<>\\]*)?))/gi
  )) {
    if (m[1] && !/t\.me\/htmlmovievg/i.test(m[1])) {
      pushStream(m[1]);
    }
  }
  for (const m of html.matchAll(/(https?:\/\/[^\s"'<>\\]+\/dl\/[^\s"'<>\\]+)/gi)) {
    pushDownload(m[1]);
  }

  const normalizedPage = pageUrl.split('#')[0];
  const pickNonSelf = (list: string[]): string =>
    list.find((u) => u.split('#')[0] !== normalizedPage) || list[0] || '';

  const primaryStream = pickNonSelf(streamCandidates);
  const primaryDownload = pickNonSelf(downloadCandidates);
  const bestStream = preferDownload
    ? primaryDownload || primaryStream
    : primaryStream || primaryDownload;
  const bestDownload = primaryDownload || primaryStream;

  const lowerHtml = html.toLowerCase();
  const isBooting =
    !bestStream &&
    (lowerHtml.includes('application is loading') ||
      lowerHtml.includes('service is waking') ||
      lowerHtml.includes('waking up') ||
      lowerHtml.includes('bad gateway'));

  return {
    streamUrl: bestStream,
    downloadUrl: bestDownload,
    isBooting,
  };
}

export interface RenderPlayableResolution {
  resolvedUrl: string;
  downloadUrl: string;
  isHtml: boolean;
  awake: boolean;
  fromCache: boolean;
}

const resolvedRenderPlayableCache = new Map<
  string,
  { streamUrl: string; downloadUrl: string; isHtml: boolean; updatedAt: number }
>();
const inFlightRenderPlayableResolutions = new Map<string, Promise<RenderPlayableResolution>>();

function setResolvedRenderPlayableCache(
  targetUrl: string,
  entry: { streamUrl: string; downloadUrl: string; isHtml: boolean }
): void {
  resolvedRenderPlayableCache.delete(targetUrl);
  resolvedRenderPlayableCache.set(targetUrl, { ...entry, updatedAt: Date.now() });
  while (resolvedRenderPlayableCache.size > STREAM_RESOLUTION_CACHE_MAX_ENTRIES) {
    const oldest = resolvedRenderPlayableCache.keys().next().value;
    if (!oldest) break;
    resolvedRenderPlayableCache.delete(oldest);
  }
}

export function getCachedResolvedRenderStreamUrl(rawUrl: string): string {
  const normalized = resolveDirectRenderStreamUrl(rawUrl);
  if (!normalized) return '';
  const hit = resolvedRenderPlayableCache.get(normalized);
  if (hit && Date.now() - hit.updatedAt < STREAM_RESOLUTION_CACHE_TTL_MS) {
    return hit.streamUrl || '';
  }
  if (hit) resolvedRenderPlayableCache.delete(normalized);
  return '';
}

function getHeaderCaseInsensitive(
  headers: Record<string, any> | undefined,
  targetName: string
): string {
  if (!headers) return '';
  const targetLower = targetName.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === targetLower && v !== undefined && v !== null) {
      return String(v);
    }
  }
  return '';
}

function isMediaContentTypeHeader(ct: string): boolean {
  const lower = (ct || '').toLowerCase();
  return (
    lower.startsWith('video/') ||
    lower.includes('application/octet-stream') ||
    lower.includes('mpegurl') ||
    lower.startsWith('audio/')
  );
}

/**
 * Inspects a Render `/stream/...` or `/watch/...` URL and resolves its real playable direct
 * video stream URL using a 15-minute in-memory TTL cache + parallel fastest-wins racing
 * (`Promise.any` with `AbortController`) across eligible internal resolvers.
 */
export async function resolveRenderPlayableStreamUrl(
  rawStreamUrl: string,
  opts?: {
    signal?: AbortSignal;
    forceRefresh?: boolean;
    preferDownload?: boolean;
  }
): Promise<RenderPlayableResolution> {
  const targetUrl = resolveDirectRenderStreamUrl(rawStreamUrl);
  if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
    return {
      resolvedUrl: targetUrl || rawStreamUrl,
      downloadUrl: targetUrl || rawStreamUrl,
      isHtml: false,
      awake: false,
      fromCache: false,
    };
  }

  const preferDownload = Boolean(opts?.preferDownload);
  if (!opts?.forceRefresh) {
    const cached = resolvedRenderPlayableCache.get(targetUrl);
    if (cached && Date.now() - cached.updatedAt < STREAM_RESOLUTION_CACHE_TTL_MS) {
      const chosen = preferDownload
        ? cached.downloadUrl || cached.streamUrl
        : cached.streamUrl || cached.downloadUrl;
      return {
        resolvedUrl: chosen || targetUrl,
        downloadUrl: cached.downloadUrl || chosen || targetUrl,
        isHtml: cached.isHtml,
        awake: true,
        fromCache: true,
      };
    }
  }

  // Trigger non-blocking Render wake ping in parallel
  pingRenderKeepAlive(targetUrl);

  const cacheKey = `${targetUrl}:${preferDownload ? 'dl' : 'play'}`;
  const existingFlight = !opts?.forceRefresh ? inFlightRenderPlayableResolutions.get(cacheKey) : undefined;
  if (existingFlight) {
    return existingFlight;
  }

  const job = (async (): Promise<RenderPlayableResolution> => {
    if (opts?.signal?.aborted) {
      return {
        resolvedUrl: targetUrl,
        downloadUrl: targetUrl,
        isHtml: false,
        awake: false,
        fromCache: false,
      };
    }

    const resolvers: Array<(sig: AbortSignal) => Promise<RenderPlayableResolution | null>> = [];

    // Resolver A: Web Express backend resolver (CORS-free server-side inspection of HTML vs video/*)
    if (
      typeof window !== 'undefined' &&
      !Capacitor.isNativePlatform() &&
      /^https?:/i.test(window.location.protocol)
    ) {
      resolvers.push(async (sig) => {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const onAbort = () => ctrl?.abort();
        sig?.addEventListener('abort', onAbort, { once: true });
        const timer = ctrl ? setTimeout(() => ctrl.abort(), 14_000) : null;
        try {
          const qs = new URLSearchParams({ url: targetUrl });
          if (preferDownload) qs.set('mode', 'download');
          if (opts?.forceRefresh) qs.set('force', '1');
          const res = await fetch(resolveBackendApiUrl(`/api/stream/render-resolve?${qs.toString()}`), {
            method: 'GET',
            ...(ctrl ? { signal: ctrl.signal } : {}),
          });
          if (isValidJsonResponse(res)) {
            const data = await res.json().catch(() => null);
            if (data?.ok && data?.streamUrl) {
              const streamUrl = String(data.streamUrl).trim();
              const downloadUrl = String(data.downloadUrl || streamUrl).trim();
              const isHtml = Boolean(data.isHtml);
              setResolvedRenderPlayableCache(targetUrl, { streamUrl, downloadUrl, isHtml });
              return {
                resolvedUrl: preferDownload ? downloadUrl || streamUrl : streamUrl,
                downloadUrl: downloadUrl || streamUrl,
                isHtml,
                awake: true,
                fromCache: false,
              };
            }
            if (data && data.awake === false) {
              return {
                resolvedUrl: targetUrl,
                downloadUrl: targetUrl,
                isHtml: Boolean(data.isHtml),
                awake: false,
                fromCache: false,
              };
            }
          }
          return null;
        } catch {
          return null;
        } finally {
          if (timer) clearTimeout(timer);
          sig?.removeEventListener('abort', onAbort);
        }
      });
    }

    // Resolver B1 & B2: Capacitor Android Native HTTP inspection (race HEAD & bounded Range GET in parallel!)
    if (Capacitor.isNativePlatform()) {
      resolvers.push(async () => {
        try {
          const headRes = await CapacitorHttp.request({
            url: targetUrl,
            method: 'HEAD',
            connectTimeout: 10_000,
            readTimeout: 10_000,
            headers: {
              Accept: 'text/html,application/xhtml+xml,video/*;q=0.9,*/*;q=0.8',
            },
          });
          const headCt = getHeaderCaseInsensitive(headRes.headers, 'content-type');
          const finalHeadUrl = headRes.url || targetUrl;
          if (headRes.status >= 200 && headRes.status < 400 && isMediaContentTypeHeader(headCt)) {
            setResolvedRenderPlayableCache(targetUrl, {
              streamUrl: finalHeadUrl,
              downloadUrl: finalHeadUrl,
              isHtml: false,
            });
            return {
              resolvedUrl: finalHeadUrl,
              downloadUrl: finalHeadUrl,
              isHtml: false,
              awake: true,
              fromCache: false,
            };
          }
          return null;
        } catch {
          return null;
        }
      });

      resolvers.push(async () => {
        try {
          const getRes = await CapacitorHttp.get({
            url: targetUrl,
            connectTimeout: 14_000,
            readTimeout: 14_000,
            responseType: 'text',
            headers: {
              Accept: 'text/html,application/xhtml+xml,video/*;q=0.9,*/*;q=0.8',
              Range: 'bytes=0-131071',
            },
          });
          const getCt = getHeaderCaseInsensitive(getRes.headers, 'content-type');
          const finalUrl = getRes.url || targetUrl;
          if (getRes.status === 502 || getRes.status === 503 || getRes.status === 504) {
            return {
              resolvedUrl: targetUrl,
              downloadUrl: targetUrl,
              isHtml: true,
              awake: false,
              fromCache: false,
            };
          }
          if (isMediaContentTypeHeader(getCt)) {
            setResolvedRenderPlayableCache(targetUrl, {
              streamUrl: finalUrl,
              downloadUrl: finalUrl,
              isHtml: false,
            });
            return {
              resolvedUrl: finalUrl,
              downloadUrl: finalUrl,
              isHtml: false,
              awake: true,
              fromCache: false,
            };
          }
          const htmlBody = typeof getRes.data === 'string' ? getRes.data : '';
          if (htmlBody && (getCt.toLowerCase().includes('text/html') || /<!doctype|<html|<video/i.test(htmlBody))) {
            const extracted = extractDirectVideoUrlFromHtml(htmlBody, finalUrl, preferDownload);
            if (extracted.streamUrl || extracted.downloadUrl) {
              const streamUrl = extracted.streamUrl || extracted.downloadUrl;
              const downloadUrl = extracted.downloadUrl || streamUrl;
              setResolvedRenderPlayableCache(targetUrl, {
                streamUrl,
                downloadUrl,
                isHtml: true,
              });
              return {
                resolvedUrl: preferDownload ? downloadUrl : streamUrl,
                downloadUrl,
                isHtml: true,
                awake: true,
                fromCache: false,
              };
            }
            if (extracted.isBooting) {
              return {
                resolvedUrl: targetUrl,
                downloadUrl: targetUrl,
                isHtml: true,
                awake: false,
                fromCache: false,
              };
            }
          }
          return null;
        } catch {
          return null;
        }
      });
    }

    // Resolver C: Direct browser fetch (raced in parallel on Web for CORS-enabled origins)
    if (!Capacitor.isNativePlatform()) {
      resolvers.push(async (sig) => {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const onAbort = () => ctrl?.abort();
        sig?.addEventListener('abort', onAbort, { once: true });
        const timer = ctrl ? setTimeout(() => ctrl.abort(), 10_000) : null;
        try {
          const res = await fetch(targetUrl, {
            method: 'GET',
            headers: {
              Accept: 'text/html,video/*;q=0.9,*/*;q=0.8',
              Range: 'bytes=0-131071',
            },
            ...(ctrl ? { signal: ctrl.signal } : {}),
          });

          const ct = (res.headers.get('content-type') || '').toLowerCase();
          const finalUrl = res.url || targetUrl;
          if (res.status === 502 || res.status === 503 || res.status === 504) {
            try {
              await res.body?.cancel();
            } catch {
              // ignore
            }
            return {
              resolvedUrl: targetUrl,
              downloadUrl: targetUrl,
              isHtml: true,
              awake: false,
              fromCache: false,
            };
          }
          if ((res.ok || res.status === 206) && isMediaContentTypeHeader(ct)) {
            try {
              await res.body?.cancel();
            } catch {
              // ignore
            }
            setResolvedRenderPlayableCache(targetUrl, {
              streamUrl: finalUrl,
              downloadUrl: finalUrl,
              isHtml: false,
            });
            return {
              resolvedUrl: finalUrl,
              downloadUrl: finalUrl,
              isHtml: false,
              awake: true,
              fromCache: false,
            };
          }
          if (ct.includes('text/html')) {
            const htmlBody = await res.text().catch(() => '');
            const extracted = extractDirectVideoUrlFromHtml(htmlBody, finalUrl, preferDownload);
            if (extracted.streamUrl || extracted.downloadUrl) {
              const streamUrl = extracted.streamUrl || extracted.downloadUrl;
              const downloadUrl = extracted.downloadUrl || streamUrl;
              setResolvedRenderPlayableCache(targetUrl, {
                streamUrl,
                downloadUrl,
                isHtml: true,
              });
              return {
                resolvedUrl: preferDownload ? downloadUrl : streamUrl,
                downloadUrl,
                isHtml: true,
                awake: true,
                fromCache: false,
              };
            }
          } else {
            try {
              await res.body?.cancel();
            } catch {
              // ignore
            }
          }
          return null;
        } catch {
          return null;
        } finally {
          if (timer) clearTimeout(timer);
          sig?.removeEventListener('abort', onAbort);
        }
      });
    }

    const fastestWin = await raceFastestValid(resolvers, opts?.signal);
    if (fastestWin) {
      return fastestWin;
    }

    return {
      resolvedUrl: targetUrl,
      downloadUrl: targetUrl,
      isHtml: false,
      awake: true,
      fromCache: false,
    };
  })().finally(() => {
    inFlightRenderPlayableResolutions.delete(cacheKey);
  });

  inFlightRenderPlayableResolutions.set(cacheKey, job);
  return job;
}

export interface RenderWarmupResult {
  awake: boolean;
  needsRemux: boolean;
  isMatroska: boolean;
  proxyUrl: string;
  remuxUrl: string;
  totalSize?: number;
}

const warmedRenderCache = new Map<string, { result: RenderWarmupResult; updatedAt: number }>();

const renderPingTimestamps = new Map<string, number>();
const inFlightRenderPings = new Set<string>();

function ensurePreconnectLink(hostOrigin: string) {
  if (typeof document === 'undefined' || !hostOrigin) return;
  try {
    if (!document.head.querySelector(`link[rel="dns-prefetch"][href="${hostOrigin}"]`)) {
      const dnsLink = document.createElement('link');
      dnsLink.rel = 'dns-prefetch';
      dnsLink.href = hostOrigin;
      document.head.appendChild(dnsLink);
    }
    if (!document.head.querySelector(`link[rel="preconnect"][href="${hostOrigin}"]`)) {
      const link = document.createElement('link');
      link.rel = 'preconnect';
      link.href = hostOrigin;
      link.crossOrigin = 'anonymous';
      document.head.appendChild(link);
    }
  } catch {
    // ignore DOM errors
  }
}

const DISCONTINUED_RENDER_HOST_RE =
  /(?:movies-storag\.onrender\.com|anivora-backend-r5zw\.onrender\.com)/i;

/**
 * Fires a lightweight, non-blocking keep-alive ping ONLY for an explicit, active
 * custom `.onrender.com` stream host (discontinued legacy Render hosts are skipped).
 */
export function pingRenderKeepAlive(
  targetUrlOrHost: string = '',
  force: boolean = false
) {
  if (typeof window === 'undefined') return;
  const trimmedInput = String(targetUrlOrHost || '').trim();
  if (!trimmedInput || DISCONTINUED_RENDER_HOST_RE.test(trimmedInput)) return;

  const directTarget = resolveDirectRenderStreamUrl(trimmedInput);
  if (!directTarget || DISCONTINUED_RENDER_HOST_RE.test(directTarget)) return;

  let hostKey = '';
  try {
    const parsed = new URL(directTarget);
    if (/\.onrender\.com$/i.test(parsed.hostname) && !DISCONTINUED_RENDER_HOST_RE.test(parsed.hostname)) {
      hostKey = parsed.origin;
    }
  } catch {
    return;
  }
  if (!hostKey) return;

  ensurePreconnectLink(hostKey);

  const now = Date.now();
  const prevPing = renderPingTimestamps.get(hostKey) || 0;
  if (!force && now - prevPing < 15_000) return;
  renderPingTimestamps.set(hostKey, now);

  const fireBoundedPing = (url: string) => {
    if (inFlightRenderPings.has(url)) return;
    inFlightRenderPings.add(url);
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 18_000) : null;
    void fetch(url, {
      method: 'GET',
      mode: 'no-cors',
      cache: 'no-store',
      keepalive: true,
      ...(ctrl ? { signal: ctrl.signal } : {}),
    })
      .catch(() => {})
      .finally(() => {
        if (timer) clearTimeout(timer);
        inFlightRenderPings.delete(url);
      });
  };

  fireBoundedPing(`${hostKey}/`);
  fireBoundedPing(`${hostKey}/health`);

  if (!Capacitor.isNativePlatform() && /^https?:/i.test(window.location.protocol)) {
    const serverPingKey = `server:${directTarget}`;
    if (!inFlightRenderPings.has(serverPingKey)) {
      inFlightRenderPings.add(serverPingKey);
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 8_000) : null;
      void fetch(
        resolveBackendApiUrl(`/api/stream/render-ping?health=1&url=${encodeURIComponent(directTarget)}`),
        {
          method: 'GET',
          keepalive: true,
          ...(ctrl ? { signal: ctrl.signal } : {}),
        }
      )
        .catch(() => {})
        .finally(() => {
          if (timer) clearTimeout(timer);
          inFlightRenderPings.delete(serverPingKey);
        });
    }
  }
}

export interface RenderHealthCheckResult {
  ok: boolean;
  awake: boolean;
  origin: string;
  healthStatus: string;
  workersOnline: number | null;
}

/**
 * Performs an active `/health` check ONLY for an explicit, non-discontinued Render host.
 */
export async function checkRenderServerHealth(
  targetUrlOrHost: string = '',
  signal?: AbortSignal
): Promise<RenderHealthCheckResult> {
  const trimmed = (targetUrlOrHost || '').trim();
  if (typeof window === 'undefined' || !trimmed || DISCONTINUED_RENDER_HOST_RE.test(trimmed)) {
    return { ok: false, awake: false, origin: '', healthStatus: 'disabled', workersOnline: null };
  }

  const pingTarget = extractRenderTargetUrl(trimmed);
  let targetOrigin = '';
  try {
    const parsed = new URL(pingTarget, window.location.origin);
    if (!/\.onrender\.com$/i.test(parsed.hostname) || DISCONTINUED_RENDER_HOST_RE.test(parsed.hostname)) {
      return { ok: false, awake: false, origin: '', healthStatus: 'disabled', workersOnline: null };
    }
    targetOrigin = parsed.origin;
  } catch {
    return { ok: false, awake: false, origin: '', healthStatus: 'disabled', workersOnline: null };
  }

  try {
    const res = await fetch(
      resolveBackendApiUrl(`/api/stream/render-ping?health=1&url=${encodeURIComponent(pingTarget)}`),
      { method: 'GET', keepalive: true, signal }
    );
    const data = isValidJsonResponse(res) ? await res.json().catch(() => null) : null;
    if (data && data.ok) {
      return {
        ok: true,
        awake: Boolean(data.awake),
        origin: String(data.origin || targetOrigin),
        healthStatus: String(data.healthStatus || (data.awake ? 'ok' : 'waking')),
        workersOnline: typeof data.workersOnline === 'number' ? data.workersOnline : null,
      };
    }
  } catch {
    // non-fatal
  }

  return { ok: false, awake: false, origin: targetOrigin, healthStatus: 'unreachable', workersOnline: null };
}

/**
 * Ensures sleeping Render/Telegram servers are awake and initial MKV/MP4 bytes are cached
 * before mounting HTMLMediaElement, without trapping the UI loader for slow MKV downloads.
 */
export async function waitForRenderStreamWarmup(
  rawStreamUrl: string,
  opts?: {
    signal?: AbortSignal;
    onStatus?: (message: string) => void;
    maxWaitMs?: number;
  }
): Promise<RenderWarmupResult> {
  const targetUrl = extractRenderTargetUrl(rawStreamUrl);
  const apiOrigin = getBackendApiOrigin();
  const isNative = isNativeCapacitorApk();
  // On native Capacitor APK, NEVER build https://localhost/api/stream/render-stream;
  // use direct upstream Render URL or deployed HTTPS backend.
  const fallbackProxy = isNative
    ? targetUrl
    : `${apiOrigin}/api/stream/render-stream?url=${encodeURIComponent(targetUrl)}`;
  const fallbackRemux = `${apiOrigin}/api/stream/render-stream?url=${encodeURIComponent(targetUrl)}&remux=1`;

  if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
    return {
      awake: false,
      needsRemux: false,
      isMatroska: /\.mkv/i.test(rawStreamUrl),
      proxyUrl: rawStreamUrl,
      remuxUrl: fallbackRemux,
    };
  }

  const cached = warmedRenderCache.get(targetUrl);
  if (cached && Date.now() - cached.updatedAt < 4 * 60_000) {
    return cached.result;
  }

  // Always trigger instant origin wake ping + health check first
  pingRenderKeepAlive(targetUrl);

  // On Android APK, feed direct Render URL immediately without blocking on Express warmup proxy
  if (isNative) {
    const directRes: RenderWarmupResult = {
      awake: true,
      needsRemux: false,
      isMatroska: /\.mkv/i.test(rawStreamUrl),
      proxyUrl: targetUrl,
      remuxUrl: fallbackRemux,
    };
    warmedRenderCache.set(targetUrl, { result: directRes, updatedAt: Date.now() });
    return directRes;
  }

  const deadline = Date.now() + (opts?.maxWaitMs ?? 8_000);
  let attempt = 0;

  while (Date.now() < deadline) {
    if (opts?.signal?.aborted) break;
    attempt += 1;
    if (attempt === 1) {
      opts?.onStatus?.('Connecting to stream server...');
    } else {
      opts?.onStatus?.('Waking Render server...');
    }

    try {
      const remaining = Math.max(2500, Math.min(7000, deadline - Date.now()));
      const res = await fetch(
        resolveBackendApiUrl(`/api/stream/render-warmup?url=${encodeURIComponent(targetUrl)}&waitMs=${remaining}`),
        { signal: opts?.signal }
      );
      const data = isValidJsonResponse(res) ? await res.json().catch(() => null) : null;
      if (data?.totalSize && Number(data.totalSize) > 0) {
        totalSizeCache.set(rawStreamUrl, Number(data.totalSize));
        totalSizeCache.set(fallbackProxy, Number(data.totalSize));
      }
      if (data?.awake) {
        const result: RenderWarmupResult = {
          awake: true,
          needsRemux: Boolean(data.needsRemux),
          isMatroska: Boolean(data.isMatroska),
          proxyUrl: data.proxyUrl ? new URL(data.proxyUrl, apiOrigin).toString() : fallbackProxy,
          remuxUrl: data.remuxUrl ? new URL(data.remuxUrl, apiOrigin).toString() : fallbackRemux,
          totalSize: Number(data.totalSize) || undefined,
        };
        warmedRenderCache.set(targetUrl, { result, updatedAt: Date.now() });
        return result;
      }
    } catch {
      if (opts?.signal?.aborted) break;
    }

    if (Date.now() + 1200 >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 1200));
  }

  return {
    awake: false,
    needsRemux: false,
    isMatroska: /\.mkv/i.test(targetUrl),
    proxyUrl: fallbackProxy,
    remuxUrl: fallbackRemux,
  };
}

/**
 * Pre-warms stream resolution, TCP/TLS preconnect, silent Render wake-up,
 * Archive.org metadata resolution, opening HLS manifests, and HTTP-cache media prebuffering
 * as soon as a movie detail page opens or before episode switches occur.
 */
export function prewarmStreamUrl(
  rawUrl?: string,
  options?: { prebufferMedia?: boolean; force?: boolean }
) {
  if (!rawUrl || typeof window === 'undefined') return;
  const trimmed = rawUrl.trim();
  if (!trimmed) return;

  const now = Date.now();
  const prevAt = prewarmedEpisodeUrls.get(trimmed) || 0;
  if (!options?.force && now - prevAt < PREWARM_DEDUPE_TTL_MS) {
    // Still allow single-slot media prebuffer if caller explicitly requested detail-screen prebuffer
    if (options?.prebufferMedia) {
      const archiveInfo = parseArchiveOrgVideoLink(trimmed);
      const cachedArchive = archiveInfo ? getCachedArchiveOrgStreamUrl(archiveInfo.identifier) : '';
      const mediaTarget = cachedArchive || (archiveInfo?.isDirectFile ? archiveInfo.directDownloadUrl : trimmed);
      if (mediaTarget && !isRenderStreamUrl(mediaTarget) && !/\.m3u8(\?|$)/i.test(mediaTarget)) {
        prebufferDirectVideoInHttpCache(mediaTarget);
      }
    }
    return;
  }
  prewarmedEpisodeUrls.set(trimmed, now);
  if (prewarmedEpisodeUrls.size > 48) {
    const first = prewarmedEpisodeUrls.keys().next().value;
    if (first) prewarmedEpisodeUrls.delete(first);
  }

  const profile = getNetworkBufferProfile();
  if (profile.saveData) return;

  const lower = trimmed.toLowerCase();
  if (/^(?:blob:|data:)/i.test(lower)) return;
  if (/youtube\.com|youtu\.be/i.test(lower)) return;

  try {
    const isAndroidApk = isAndroidNativeWebView();

    // 1. Render Telegram Bot streams: wake dyno silently AND pre-resolve HTML/direct stream URL into cache
    if (
      lower.includes('/api/stream/render-stream') ||
      lower.includes('onrender.com') ||
      /^\/?(?:stream|watch)\/[^/]+\/[^/\s]+/i.test(lower)
    ) {
      const targetRenderUrl = resolveDirectRenderStreamUrl(trimmed);
      if (/^https?:\/\//i.test(targetRenderUrl)) {
        pingRenderKeepAlive(targetRenderUrl, Boolean(options?.force));
        // Pre-resolve into resolvedRenderPlayableCache so tapping Play skips the 1-14s resolver wait
        if (!getCachedResolvedRenderStreamUrl(targetRenderUrl)) {
          void resolveRenderPlayableStreamUrl(targetRenderUrl).catch(() => {});
        }
      }
      return;
    }

    // 2. Preconnect to external stream host origin immediately on both Web and Android WebView
    if (/^https?:\/\//i.test(trimmed)) {
      try {
        ensurePreconnectLink(new URL(trimmed).origin);
      } catch {
        // ignore URL parse issues
      }
    }

    // On Android native WebView, warm opening HLS playlists/segments into the bounded 10 MB RAM cache,
    // and pre-buffer direct MP4 opening seconds into Chromium's native HTTP cache
    if (isAndroidApk) {
      if (/\.m3u8(\?|$)/i.test(lower)) {
        void warmHlsPlaylistAndOpeningSegments(trimmed);
      } else if (options?.prebufferMedia) {
        prebufferDirectVideoInHttpCache(trimmed);
      }
      return;
    }

    const apiOrigin = getBackendApiOrigin();
    if (lower.includes('/api/stream/mega')) {
      const u = new URL(trimmed, apiOrigin);
      const id = u.searchParams.get('id') || '';
      const folderId = u.searchParams.get('folderId') || '';
      const key = u.searchParams.get('key') || '';
      if ((id || folderId) && key) {
        const qs = new URLSearchParams();
        if (folderId) qs.set('folderId', folderId);
        if (id) qs.set('id', id);
        qs.set('key', key);
        void fetch(resolveBackendApiUrl(`/api/stream/mega/resolve?${qs.toString()}`))
          .then((r) => (isValidJsonResponse(r) ? r.json() : null))
          .then((info) => {
            if (info?.ok && info?.proxyUrl) {
              void warmProxyByteStream(
                new URL(info.proxyUrl, apiOrigin).toString(),
                !profile.isSlowNetwork
              );
            }
          })
          .catch(() => {});
      }
    } else if (/mega(?:\.co)?\.(?:nz|io)/i.test(lower)) {
      void fetch(resolveBackendApiUrl(`/api/stream/mega/resolve?url=${encodeURIComponent(trimmed)}`))
        .then((r) => (isValidJsonResponse(r) ? r.json() : null))
        .then((info) => {
          if (info?.ok && info?.proxyUrl) {
            void warmProxyByteStream(
              new URL(info.proxyUrl, apiOrigin).toString(),
              !profile.isSlowNetwork
            );
          }
        })
        .catch(() => {});
    } else if (lower.includes('/api/stream/uploaded-video/')) {
      void warmProxyByteStream(
        resolveBackendApiUrl(trimmed),
        !profile.isSlowNetwork
      );
    } else if (/\.m3u8(\?|$)/i.test(lower)) {
      void warmHlsPlaylistAndOpeningSegments(trimmed);
    } else if (isRangePrefetchEligibleUrl(trimmed)) {
      void warmProxyByteStream(trimmed, false);
      if (options?.prebufferMedia) {
        prebufferDirectVideoInHttpCache(trimmed);
      }
    } else if (options?.prebufferMedia && /^https?:\/\//i.test(trimmed)) {
      prebufferDirectVideoInHttpCache(trimmed);
    }
  } catch {
    // ignore prewarm failures
  }
}

interface TouchPrewarmMediaLike {
  id?: string;
  videoUrl?: string;
  video_url?: string;
  streamUrl?: string;
  stream_url?: string;
  servers?: Array<{ url?: string }>;
  episodes?: Array<{ videoUrl?: string; streamUrl?: string; servers?: Array<{ url?: string }> }>;
}

let lastTouchPrewarmKey = '';
let lastTouchPrewarmAt = 0;

/**
 * Zero-Millisecond Touch-Start Pre-Warming (`onPointerDown` / `onTouchStart`):
 * Fires DNS/TLS preconnect + silent stream URL resolution the exact millisecond a finger
 * touches any movie/episode card, before the click event finishes opening the detail view.
 */
export function prewarmAnimeCardOnTouch(
  media: TouchPrewarmMediaLike | null | undefined,
  options?: { prebufferMedia?: boolean }
): void {
  if (!media || typeof window === 'undefined') return;
  const key = String(media.id || media.videoUrl || media.streamUrl || '');
  const now = Date.now();
  // Deduplicate simultaneous pointerdown + touchstart on the same card within 200ms
  if (key && key === lastTouchPrewarmKey && now - lastTouchPrewarmAt < 200) {
    return;
  }
  lastTouchPrewarmKey = key;
  lastTouchPrewarmAt = now;

  const candidateUrls: string[] = [];
  const pushUrl = (raw?: string) => {
    const clean = typeof raw === 'string' ? raw.trim() : '';
    if (clean && !candidateUrls.includes(clean)) candidateUrls.push(clean);
  };

  pushUrl(media.videoUrl);
  pushUrl(media.video_url);
  pushUrl(media.streamUrl);
  pushUrl(media.stream_url);
  if (Array.isArray(media.servers)) {
    for (const s of media.servers) {
      if (s?.url) {
        pushUrl(s.url);
        break;
      }
    }
  }
  if (candidateUrls.length === 0 && Array.isArray(media.episodes) && media.episodes.length > 0) {
    const firstEp = media.episodes[0];
    pushUrl(firstEp?.videoUrl);
    pushUrl(firstEp?.streamUrl);
    if (candidateUrls.length === 0 && Array.isArray(firstEp?.servers) && firstEp.servers[0]?.url) {
      pushUrl(firstEp.servers[0].url);
    }
  }

  // Always keep primary streaming origin warm on touch intent if card has no inline URL yet
  if (candidateUrls.length === 0) {
    ensurePreconnectLink(PRIMARY_RENDER_STREAM_HOST);
    return;
  }

  const primaryUrl = candidateUrls[0];
  try {
    if (/^https?:\/\//i.test(primaryUrl)) {
      ensurePreconnectLink(new URL(primaryUrl).origin);
    }
  } catch {
    // ignore URL parse errors
  }

  prewarmStreamUrl(primaryUrl, { prebufferMedia: Boolean(options?.prebufferMedia) });
}

/**
 * 70% Next-Episode Background Prefetch:
 * Silently resolves the next episode's stream URL into the 15-min cache and pre-buffers
 * ONLY the opening segment / initial seconds in the background for gapless Auto-Next playback
 * without disturbing the currently playing video decoder.
 */
export function prewarmNextEpisodeFirstSegment(rawUrl?: string): void {
  if (!rawUrl || typeof window === 'undefined') return;
  const trimmed = rawUrl.trim();
  if (!trimmed || /^(?:blob:|data:)/i.test(trimmed) || /youtube\.com|youtu\.be/i.test(trimmed)) {
    return;
  }

  const profile = getNetworkBufferProfile();
  if (profile.saveData) return;

  try {
    // 1. Render stream: resolve into 15-min cache + wake origin
    if (isRenderStreamUrl(trimmed)) {
      const targetRenderUrl = resolveDirectRenderStreamUrl(trimmed);
      if (/^https?:\/\//i.test(targetRenderUrl)) {
        ensurePreconnectLink(new URL(targetRenderUrl).origin);
        pingRenderKeepAlive(targetRenderUrl);
        void resolveRenderPlayableStreamUrl(targetRenderUrl).catch(() => {});
      }
      return;
    }

    if (/^https?:\/\//i.test(trimmed)) {
      try {
        ensurePreconnectLink(new URL(trimmed).origin);
      } catch {
        // ignore
      }
    }

    // 3. HLS stream: cache VoD manifest + prefetch ONLY the first opening segment into bounded RAM cache
    if (/\.m3u8(\?|$)/i.test(trimmed)) {
      void warmHlsPlaylistAndOpeningSegments(trimmed, 1);
      return;
    }

    // 4. Direct HTTP/Range MP4: fetch opening 1 MB range / light HTTP cache warm
    if (isRangePrefetchEligibleUrl(trimmed) && !isAndroidNativeWebView()) {
      void warmProxyByteStream(trimmed, false);
    } else if (/^https?:\/\//i.test(trimmed)) {
      prebufferDirectVideoInHttpCache(trimmed);
    }
  } catch {
    // ignore background prefetch errors
  }
}

