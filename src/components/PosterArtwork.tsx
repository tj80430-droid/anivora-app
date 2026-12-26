import React, { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from 'react';
import { Film } from 'lucide-react';
import {
  buildTmdbPosterUrl,
  buildTmdbBannerUrl,
  getCachedSmartTmdbMetadata,
  resolveSmartTmdbMetadata,
  isBrokenOrGenericPoster,
} from '../services/tmdbService';
import { isMalformedJsonFragmentTitle } from '../utils/bulkImportParser';
import { normalizeCloudImageUrl } from '../services/googleDriveAssetService';
import {
  getNetworkSnapshot,
  reportNetworkSample,
  subscribeNetworkReconnect,
} from '../hooks/useNetworkStatus';

interface PosterArtworkProps {
  id?: string;
  title: string;
  posterUrl?: string;
  posterPath?: string;
  bannerUrl?: string;
  variant?: 'poster' | 'banner';
  size?: 'w185' | 'w342' | 'w500';
  alt?: string;
  className?: string;
  imgClassName?: string;
  loading?: 'lazy' | 'eager';
  decoding?: 'async' | 'sync' | 'auto';
  releaseYear?: number | string;
  mediaType?: string;
  compact?: boolean;
  priority?: boolean;
  skipSmartResolve?: boolean;
}

const posterViewportCallbacks = new WeakMap<Element, () => void>();
let sharedPosterViewportObserver: IntersectionObserver | null = null;

function observePosterViewportEntry(el: Element, onVisible: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    onVisible();
    return () => {};
  }
  if (!sharedPosterViewportObserver) {
    sharedPosterViewportObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting || entry.intersectionRatio > 0) {
            const cb = posterViewportCallbacks.get(entry.target);
            posterViewportCallbacks.delete(entry.target);
            sharedPosterViewportObserver?.unobserve(entry.target);
            cb?.();
          }
        }
      },
      { rootMargin: '700px 220px' }
    );
  }
  posterViewportCallbacks.set(el, onVisible);
  sharedPosterViewportObserver.observe(el);
  return () => {
    posterViewportCallbacks.delete(el);
    sharedPosterViewportObserver?.unobserve(el);
  };
}

function isLocalAppAssetPath(url: string): boolean {
  return (
    url.startsWith('/src/assets/') ||
    url.startsWith('/assets/') ||
    url.startsWith('/icon') ||
    url.startsWith('/pwa-') ||
    url.startsWith('/apple-touch-icon')
  );
}

function normalizeArtworkUrl(
  raw?: string | null,
  variant: 'poster' | 'banner' = 'poster',
  size: 'w185' | 'w342' | 'w500' = 'w342'
): string {
  if (!raw || typeof raw !== 'string') return '';
  let trimmed = raw.trim();
  if (!trimmed || trimmed === 'null' || trimmed === 'undefined' || trimmed === 'N/A' || trimmed === '[object Object]') {
    return '';
  }

  if (trimmed.startsWith('data:') || trimmed.startsWith('blob:') || isLocalAppAssetPath(trimmed)) {
    return trimmed;
  }

  if (trimmed.startsWith('//')) {
    trimmed = `https:${trimmed}`;
  } else if (/^image\.tmdb\.org\//i.test(trimmed)) {
    trimmed = `https://${trimmed}`;
  }

  // If it's a relative TMDB poster_path/backdrop_path (e.g. "/abc123.jpg" or "abc123.jpg") or partial "/t/p/..."
  if (!/^https?:\/\//i.test(trimmed)) {
    if (variant === 'banner') {
      return buildTmdbBannerUrl(trimmed).replace(/\/t\/p\/(?:w1280|original)\//i, '/t/p/w780/');
    }
    const baseUrl = buildTmdbPosterUrl(trimmed, size === 'w185' ? 'w342' : size);
    return size === 'w185' ? baseUrl.replace('/t/p/w342/', '/t/p/w185/') : baseUrl;
  }

  trimmed = trimmed.replace(/^http:\/\//i, 'https://');

  // Fix accidental double slashes inside image.tmdb.org/t/p/<size>//... and downscale oversized TMDB widths
  if (trimmed.includes('image.tmdb.org/t/p/')) {
    trimmed = trimmed.replace(/^(https:\/\/image\.tmdb\.org\/t\/p\/[^/]+)\/+/, '$1/');
    if (variant === 'poster') {
      if (size === 'w185') {
        trimmed = trimmed.replace(/\/t\/p\/(?:w342|w500|w780|w1280|original)\//i, '/t/p/w185/');
      } else if (size === 'w342') {
        trimmed = trimmed.replace(/\/t\/p\/(?:w500|w780|w1280|original)\//i, '/t/p/w342/');
      } else {
        trimmed = trimmed.replace(/\/t\/p\/(?:w780|w1280|original)\//i, '/t/p/w500/');
      }
    } else if (variant === 'banner') {
      trimmed = trimmed.replace(/\/t\/p\/(?:w1280|original)\//i, '/t/p/w780/');
    }
  }

  const targetWidth = variant === 'banner' ? 780 : size === 'w185' ? 200 : size === 'w342' ? 360 : 500;
  trimmed = normalizeCloudImageUrl(trimmed, targetWidth);

  return trimmed;
}

// Persistent session-wide caches so posters stay cached across tabs/scrolls without permanently blacklisting valid URLs on transient aborts
const loadedPosterUrlCache = new Set<string>();
const failedPosterCooldownMap = new Map<string, { count: number; until: number }>();
const resolvedPosterMetaCache = new Map<string, { posterUrl?: string; bannerUrl?: string }>();
const workingPosterByIdentityCache = new Map<string, string>();
const prewarmingPosterUrls = new Set<string>();

function isPosterTemporarilyBlocked(url: string): boolean {
  if (!url) return false;
  const entry = failedPosterCooldownMap.get(url);
  if (!entry) return false;
  if (entry.count < 2 || Date.now() > entry.until) {
    if (Date.now() > entry.until) {
      failedPosterCooldownMap.delete(url);
    }
    return false;
  }
  return true;
}

function rememberLoadedPosterUrl(url: string, identityKey?: string): void {
  if (!url) return;
  failedPosterCooldownMap.delete(url);
  if (loadedPosterUrlCache.size > 4000) {
    const first = loadedPosterUrlCache.values().next().value;
    if (first) loadedPosterUrlCache.delete(first);
  }
  loadedPosterUrlCache.add(url);
  if (identityKey) {
    if (workingPosterByIdentityCache.size > 3000) {
      const firstKey = workingPosterByIdentityCache.keys().next().value;
      if (firstKey) workingPosterByIdentityCache.delete(firstKey);
    }
    workingPosterByIdentityCache.set(identityKey, url);
  }
}

function rememberFailedPosterUrl(url: string): void {
  if (!url) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return;
  }
  const existing = failedPosterCooldownMap.get(url);
  const nextCount = (existing?.count || 0) + 1;
  // Require at least 2 independent failures before temporarily cooling down for 45s
  // so single aborted loads on rapid category switching never permanently hide valid posters
  if (failedPosterCooldownMap.size > 1500) {
    const first = failedPosterCooldownMap.keys().next().value;
    if (first) failedPosterCooldownMap.delete(first);
  }
  failedPosterCooldownMap.set(url, {
    count: nextCount,
    until: Date.now() + (nextCount >= 2 ? 45_000 : 8_000),
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    failedPosterCooldownMap.clear();
  });
}

export function isPosterUrlCached(url?: string | null): boolean {
  if (!url || typeof url !== 'string') return false;
  return loadedPosterUrlCache.has(url.trim());
}

export function rememberExternalLoadedArtworkUrl(url?: string | null): void {
  if (!url || typeof url !== 'string') return;
  rememberLoadedPosterUrl(url.trim());
}

export function prewarmAvatarUrls(
  urls: Array<string | undefined | null>,
  options?: { maxCount?: number }
): void {
  if (typeof window === 'undefined' || typeof Image === 'undefined') return;
  const netSnap = getNetworkSnapshot();
  if (netSnap.tier === 'offline' || netSnap.saveData) return;

  const maxCount = Math.min(24, Math.max(4, options?.maxCount ?? 14));
  const queue: string[] = [];
  for (const raw of urls) {
    if (!raw || typeof raw !== 'string') continue;
    let clean = raw.trim();
    if (!clean || !/^https?:\/\//i.test(clean) || clean.includes('ui-avatars.com')) continue;
    if (clean.includes('image.tmdb.org/t/p/')) {
      clean = clean.replace(/\/t\/p\/(?:w342|w500|w780|w1280|original)\//i, '/t/p/w185/');
    }
    if (
      !loadedPosterUrlCache.has(clean) &&
      !isPosterTemporarilyBlocked(clean) &&
      !prewarmingPosterUrls.has(clean)
    ) {
      queue.push(clean);
      if (queue.length >= maxCount) break;
    }
  }
  if (queue.length === 0) return;

  let cursor = 0;
  const loadNext = () => {
    while (cursor < queue.length) {
      const idx = cursor++;
      const url = queue[idx];
      if (!url || loadedPosterUrlCache.has(url) || prewarmingPosterUrls.has(url)) continue;
      prewarmingPosterUrls.add(url);
      const img = new Image();
      img.referrerPolicy = 'no-referrer';
      img.decoding = 'async';
      img.fetchPriority = idx < 8 ? 'high' : 'auto';
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        prewarmingPosterUrls.delete(url);
        if (ok) rememberLoadedPosterUrl(url);
        loadNext();
      };
      const timer = window.setTimeout(() => finish(false), 3000);
      img.onload = () => {
        rememberLoadedPosterUrl(url);
        if (typeof img.decode === 'function') {
          img.decode().catch(() => {}).finally(() => finish(true));
        } else {
          finish(true);
        }
      };
      img.onerror = () => finish(false);
      img.src = url;
      return;
    }
  };

  const concurrency = Math.min(netSnap.tier === 'fast' ? 6 : 4, queue.length);
  for (let i = 0; i < concurrency; i++) {
    loadNext();
  }
}

export function prewarmPosterUrls(
  urls: Array<string | undefined | null>,
  size: 'w185' | 'w342' | 'w500' = 'w342',
  options?: { maxCount?: number; immediate?: boolean }
): void {
  if (typeof window === 'undefined' || typeof Image === 'undefined') return;
  const netSnap = getNetworkSnapshot();
  if (netSnap.tier === 'offline' || netSnap.saveData) {
    return;
  }
  if (netSnap.tier === 'slow' && !options?.immediate) {
    return;
  }

  const maxCount = Math.min(36, Math.max(6, options?.maxCount ?? (netSnap.tier === 'slow' ? 8 : 24)));
  const queue: string[] = [];
  for (const raw of urls) {
    const clean = normalizeArtworkUrl(raw, 'poster', size);
    if (
      clean &&
      !loadedPosterUrlCache.has(clean) &&
      !isPosterTemporarilyBlocked(clean) &&
      !prewarmingPosterUrls.has(clean) &&
      !clean.startsWith('data:')
    ) {
      queue.push(clean);
      if (queue.length >= maxCount) break;
    }
  }
  if (queue.length === 0) return;

  let cursor = 0;
  const loadNextWorker = () => {
    while (cursor < queue.length) {
      const url = queue[cursor++];
      if (!url || loadedPosterUrlCache.has(url) || isPosterTemporarilyBlocked(url) || prewarmingPosterUrls.has(url)) {
        continue;
      }
      prewarmingPosterUrls.add(url);
      const img = new Image();
      img.referrerPolicy = 'no-referrer';
      img.decoding = 'async';
      img.fetchPriority = options?.immediate ? 'auto' : 'low';
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(guardTimer);
        prewarmingPosterUrls.delete(url);
        if (ok) {
          rememberLoadedPosterUrl(url);
        }
        loadNextWorker();
      };
      const guardTimer = window.setTimeout(() => finish(false), 3200);
      img.onload = () => {
        if (typeof img.decode === 'function') {
          img.decode().catch(() => {}).finally(() => finish(true));
        } else {
          finish(true);
        }
      };
      img.onerror = () => finish(false);
      img.src = url;
      return;
    }
  };

  // Run 4 lightweight HTTP/2 workers on fast networks (1 on slow immediate) so poster rows decode fast without blocking scroll frames
  const startWorkers = () => {
    const maxWorkers = netSnap.tier === 'fast' ? 4 : 1;
    const concurrency = Math.min(maxWorkers, queue.length);
    for (let i = 0; i < concurrency; i++) {
      loadNextWorker();
    }
  };
  if (options?.immediate) {
    startWorkers();
    return;
  }
  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  };
  if (typeof win.requestIdleCallback === 'function') {
    win.requestIdleCallback(startWorkers, { timeout: 120 });
  } else {
    window.setTimeout(startWorkers, 16);
  }
}

export const PosterArtwork: React.FC<PosterArtworkProps> = React.memo(({
  id,
  title,
  posterUrl,
  posterPath,
  bannerUrl,
  variant = 'poster',
  size = 'w342',
  alt,
  className = 'w-full h-full relative overflow-hidden bg-[#141418]',
  imgClassName = 'w-full h-full object-cover',
  loading = 'lazy',
  decoding = 'async',
  mediaType,
  compact = false,
  priority = false,
  skipSmartResolve = false,
}) => {
  const netSnapshot = getNetworkSnapshot();
  const isMobileViewport = typeof window !== 'undefined' && window.innerWidth < 768;
  const effectiveSize: 'w185' | 'w342' | 'w500' =
    (compact && variant === 'poster') ||
    (variant === 'poster' && !priority && (netSnapshot.saveData || netSnapshot.effectiveType === '2g' || netSnapshot.effectiveType === 'slow-2g'))
      ? 'w185'
      : variant === 'poster' && isMobileViewport && size === 'w500'
        ? 'w342'
        : size;
  const safeTitle = (title || id || 'AniVora').trim();
  const metaCacheKey = `${id || ''}|${safeTitle.toLowerCase()}`;

  const [dynamicMetaState, setDynamicMetaState] = useState<{
    key: string;
    meta: { posterUrl?: string; bannerUrl?: string } | null;
  }>(() => ({
    key: metaCacheKey,
    meta: resolvedPosterMetaCache.get(metaCacheKey) || null,
  }));

  const normalizedPrimary = useMemo(
    () => normalizeArtworkUrl(posterUrl, variant, effectiveSize),
    [posterUrl, variant, effectiveSize]
  );
  const normalizedPath = useMemo(() => {
    if (!posterPath) return '';
    if (variant === 'banner') return buildTmdbBannerUrl(posterPath).replace(/\/t\/p\/(?:w1280|original)\//i, '/t/p/w780/');
    const base = buildTmdbPosterUrl(posterPath, effectiveSize === 'w185' ? 'w342' : effectiveSize);
    return effectiveSize === 'w185' ? base.replace('/t/p/w342/', '/t/p/w185/') : base;
  }, [posterPath, variant, effectiveSize]);

  const hasValidPrimary = useMemo(
    () => Boolean(normalizedPrimary && !isBrokenOrGenericPoster(normalizedPrimary, safeTitle)),
    [normalizedPrimary, safeTitle]
  );
  const hasValidPath = useMemo(
    () => Boolean(normalizedPath && !isBrokenOrGenericPoster(normalizedPath, safeTitle)),
    [normalizedPath, safeTitle]
  );

  // Scope artwork identity strictly to the active variant's primary source so updating bannerUrl never blinks posters
  const artworkIdentityKey =
    variant === 'banner'
      ? `${id || ''}|b|${bannerUrl || ''}|${normalizedPrimary}|${normalizedPath}`
      : `${id || ''}|p|${normalizedPrimary}|${normalizedPath}|${effectiveSize}`;

  const initialPrimaryDead =
    (hasValidPrimary && isPosterTemporarilyBlocked(normalizedPrimary)) ||
    (!hasValidPrimary && hasValidPath && isPosterTemporarilyBlocked(normalizedPath));

  const [primaryFailedState, setPrimaryFailedState] = useState<{ key: string; failed: boolean }>(() => ({
    key: artworkIdentityKey,
    failed: initialPrimaryDead,
  }));
  const primaryFailed =
    primaryFailedState.key === artworkIdentityKey ? primaryFailedState.failed : initialPrimaryDead;

  const [candidateState, setCandidateState] = useState<{ key: string; idx: number; failedAll: boolean }>(() => ({
    key: artworkIdentityKey,
    idx: 0,
    failedAll: false,
  }));
  const candidateIdx = candidateState.key === artworkIdentityKey ? candidateState.idx : 0;
  const hasFailedAll = candidateState.key === artworkIdentityKey ? candidateState.failedAll : false;

  const [smartResolveSettledState, setSmartResolveSettledState] = useState<{
    key: string;
    settled: boolean;
  }>(() => ({
    key: artworkIdentityKey,
    settled: false,
  }));
  const smartResolveSettled =
    smartResolveSettledState.key === artworkIdentityKey ? smartResolveSettledState.settled : false;

  const hasLookupTitle = Boolean(
    safeTitle && safeTitle !== 'AniVora' && !isMalformedJsonFragmentTitle(safeTitle)
  );

  const activeDynamicMeta =
    (dynamicMetaState.key === metaCacheKey ? dynamicMetaState.meta : null) ??
    resolvedPosterMetaCache.get(metaCacheKey) ??
    null;

  // Resolve this title's real TMDB poster dynamically if missing OR if the stored primary URL 404s
  useEffect(() => {
    if ((hasValidPrimary || hasValidPath) && !primaryFailed) {
      return;
    }
    if (skipSmartResolve) {
      setSmartResolveSettledState({ key: artworkIdentityKey, settled: true });
      return;
    }
    let active = true;

    const memCachedMeta = resolvedPosterMetaCache.get(metaCacheKey);
    if (!primaryFailed && memCachedMeta?.posterUrl) {
      setDynamicMetaState({ key: metaCacheKey, meta: memCachedMeta });
      setSmartResolveSettledState({ key: artworkIdentityKey, settled: true });
      return;
    }

    if (!primaryFailed) {
      const cached = getCachedSmartTmdbMetadata(id || safeTitle, safeTitle);
      if (cached?.posterUrl) {
        const metaObj = { posterUrl: cached.posterUrl, bannerUrl: cached.bannerUrl };
        resolvedPosterMetaCache.set(metaCacheKey, metaObj);
        setDynamicMetaState({ key: metaCacheKey, meta: metaObj });
        setSmartResolveSettledState({ key: artworkIdentityKey, settled: true });
        return;
      }
    }

    if (!hasLookupTitle) {
      setSmartResolveSettledState({ key: artworkIdentityKey, settled: true });
      return;
    }

    setSmartResolveSettledState({ key: artworkIdentityKey, settled: false });

    const idLower = String(id || '').toLowerCase();
    const tmdbMatch = idLower.match(/(?:^|[-_])tmdb-(?:[a-z0-9_-]+-)?(\d+)$/);
    const extractedTmdbId = tmdbMatch ? Number(tmdbMatch[1]) : undefined;
    const safeResolvedType =
      idLower.startsWith('series-') || idLower.startsWith('tmdb-tv-')
        ? 'TV Series'
        : idLower.startsWith('tmdb-anime-movie-') || idLower.startsWith('tmdb-movie-') || idLower.startsWith('tmdb-crowd-') || idLower.startsWith('tmdb-bollywood-') || idLower.startsWith('tmdb-hollywood-') || idLower.startsWith('tmdb-srk-')
          ? 'Movie'
          : mediaType;

    const settleTimer = window.setTimeout(() => {
      if (active) {
        setSmartResolveSettledState({ key: artworkIdentityKey, settled: true });
      }
    }, 4500);

    const excludedSet = new Set<string>();
    if (primaryFailed) {
      if (normalizedPrimary) excludedSet.add(normalizedPrimary);
      if (normalizedPath) excludedSet.add(normalizedPath);
    }

    void resolveSmartTmdbMetadata(
      {
        id: id || safeTitle,
        title: safeTitle,
        tmdbId: extractedTmdbId,
        type: safeResolvedType,
      },
      {
        forceFreshLookup: primaryFailed,
        excludeUrls: excludedSet.size > 0 ? excludedSet : undefined,
      }
    )
      .then((meta) => {
        if (active && meta?.posterUrl) {
          const metaObj = { posterUrl: meta.posterUrl, bannerUrl: meta.bannerUrl };
          resolvedPosterMetaCache.set(metaCacheKey, metaObj);
          setDynamicMetaState({ key: metaCacheKey, meta: metaObj });
          setCandidateState({ key: artworkIdentityKey, idx: 0, failedAll: false });
        }
      })
      .finally(() => {
        window.clearTimeout(settleTimer);
        if (active) {
          setSmartResolveSettledState({ key: artworkIdentityKey, settled: true });
        }
      });

    return () => {
      active = false;
      window.clearTimeout(settleTimer);
    };
  }, [
    id,
    safeTitle,
    metaCacheKey,
    artworkIdentityKey,
    mediaType,
    hasValidPrimary,
    hasValidPath,
    hasLookupTitle,
    primaryFailed,
    skipSmartResolve,
  ]);

  const rememberedWorkingSrc = workingPosterByIdentityCache.get(artworkIdentityKey) || '';

  const fallbackCandidates = useMemo(() => {
    const urls: string[] = [];
    const seen = new Set<string>();

    const pushCandidate = (url: string) => {
      if (url && !seen.has(url) && !isPosterTemporarilyBlocked(url)) {
        seen.add(url);
        urls.push(url);
      }
    };

    if (rememberedWorkingSrc) {
      pushCandidate(rememberedWorkingSrc);
    }

    const hasDirectArtwork = (hasValidPrimary || hasValidPath) && !primaryFailed;
    const cachedSmart =
      skipSmartResolve || hasDirectArtwork
        ? null
        : resolvedPosterMetaCache.get(metaCacheKey) || getCachedSmartTmdbMetadata(id || safeTitle, safeTitle);
    const normalizedBanner = normalizeArtworkUrl(bannerUrl, variant, effectiveSize);
    const normalizedDynPoster =
      skipSmartResolve || hasDirectArtwork
        ? ''
        : normalizeArtworkUrl(activeDynamicMeta?.posterUrl || cachedSmart?.posterUrl, variant, effectiveSize);
    const normalizedDynBanner =
      skipSmartResolve || hasDirectArtwork
        ? ''
        : normalizeArtworkUrl(activeDynamicMeta?.bannerUrl || cachedSmart?.bannerUrl, variant, effectiveSize);

    const rawList =
      variant === 'banner'
        ? [normalizedBanner, normalizedDynBanner, normalizedPrimary, normalizedPath, normalizedDynPoster]
        : primaryFailed
          ? [normalizedDynPoster, normalizedDynBanner, normalizedBanner, normalizedPath, normalizedPrimary]
          : [normalizedPrimary, normalizedPath, normalizedDynPoster, normalizedBanner, normalizedDynBanner];

    for (const clean of rawList) {
      if (!clean || isBrokenOrGenericPoster(clean, safeTitle)) continue;

      pushCandidate(clean);

      const driveMatch = clean.match(/googleusercontent\.com\/d\/([a-zA-Z0-9_-]{15,})/i);
      if (driveMatch && driveMatch[1]) {
        const driveId = driveMatch[1];
        const thumbW = variant === 'banner' ? 'w1200' : 'w600';
        pushCandidate(`https://drive.google.com/thumbnail?id=${driveId}&sz=${thumbW}`);
        pushCandidate(`https://drive.google.com/uc?export=view&id=${driveId}`);
      }

      // Add fast TMDB size fallback if direct URL is TMDB
      if (clean.includes('image.tmdb.org/t/p/w185/') && variant === 'poster') {
        pushCandidate(clean.replace('/t/p/w185/', '/t/p/w342/'));
      } else if (clean.includes('image.tmdb.org/t/p/w342/') && variant === 'poster') {
        pushCandidate(clean.replace('/t/p/w342/', '/t/p/w185/'));
        pushCandidate(clean.replace('/t/p/w342/', '/t/p/w500/'));
      } else if (clean.includes('image.tmdb.org/t/p/w500/') && variant === 'poster') {
        pushCandidate(clean.replace('/t/p/w500/', '/t/p/w342/'));
        pushCandidate(clean.replace('/t/p/w500/', '/t/p/w185/'));
      } else if (clean.includes('image.tmdb.org/t/p/w780/')) {
        pushCandidate(clean.replace('/t/p/w780/', variant === 'banner' ? '/t/p/w500/' : '/t/p/w342/'));
      }

      if (clean.includes('ytimg.com') && clean.includes('/maxresdefault.jpg')) {
        pushCandidate(clean.replace('/maxresdefault.jpg', '/hqdefault.jpg'));
      }
    }

    return urls;
  }, [
    rememberedWorkingSrc,
    id,
    safeTitle,
    metaCacheKey,
    variant,
    effectiveSize,
    hasValidPrimary,
    hasValidPath,
    normalizedPrimary,
    normalizedPath,
    bannerUrl,
    activeDynamicMeta?.posterUrl,
    activeDynamicMeta?.bannerUrl,
    primaryFailed,
    skipSmartResolve,
  ]);

  const activeSrc = fallbackCandidates[candidateIdx] || fallbackCandidates[0] || '';
  const isAlreadyCached = Boolean(activeSrc && loadedPosterUrlCache.has(activeSrc));
  const [loadedSrc, setLoadedSrc] = useState<string>(() => (isAlreadyCached ? activeSrc : ''));
  const wasFreshLoadRef = useRef<boolean>(!isAlreadyCached);
  const loadStartAtRef = useRef<number>(
    !isAlreadyCached && typeof performance !== 'undefined' ? performance.now() : 0
  );
  const isLoaded = Boolean(activeSrc && (isAlreadyCached || loadedSrc === activeSrc));
  const [hasEnteredViewport, setHasEnteredViewport] = useState<boolean>(() => loading === 'eager' || priority);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  // Synchronously detect already-cached browser images BEFORE paint so scrolling back / switching tabs NEVER flickers
  useLayoutEffect(() => {
    if (!activeSrc) return;
    if (loadedPosterUrlCache.has(activeSrc)) {
      wasFreshLoadRef.current = false;
      loadStartAtRef.current = 0;
      setLoadedSrc((prev) => (prev === activeSrc ? prev : activeSrc));
      return;
    }
    const imgEl = imgRef.current;
    if (imgEl && imgEl.complete) {
      if (imgEl.naturalWidth > 0) {
        wasFreshLoadRef.current = false;
        loadStartAtRef.current = 0;
        rememberLoadedPosterUrl(activeSrc, artworkIdentityKey);
        setLoadedSrc((prev) => (prev === activeSrc ? prev : activeSrc));
        return;
      }
      // Cached 0-width broken image: immediately step to next candidate
      if (activeSrc) {
        rememberFailedPosterUrl(activeSrc);
      }
      if (candidateIdx + 1 < fallbackCandidates.length) {
        setCandidateState({
          key: artworkIdentityKey,
          idx: candidateIdx + 1,
          failedAll: false,
        });
      } else {
        setCandidateState({
          key: artworkIdentityKey,
          idx: candidateIdx,
          failedAll: true,
        });
      }
      return;
    }
    wasFreshLoadRef.current = true;
    loadStartAtRef.current = typeof performance !== 'undefined' ? performance.now() : Date.now();
  }, [activeSrc, artworkIdentityKey, candidateIdx, fallbackCandidates.length]);

  const handleImageLoad = useCallback(() => {
    if (loadStartAtRef.current > 0) {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      reportNetworkSample(now - loadStartAtRef.current, true);
      loadStartAtRef.current = 0;
    }
    if (activeSrc) {
      rememberLoadedPosterUrl(activeSrc, artworkIdentityKey);
      setLoadedSrc((prev) => (prev === activeSrc ? prev : activeSrc));
    }
    if (hasFailedAll) {
      setCandidateState((prev) => ({
        key: artworkIdentityKey,
        idx: prev.key === artworkIdentityKey ? prev.idx : 0,
        failedAll: false,
      }));
    }
  }, [activeSrc, artworkIdentityKey, hasFailedAll]);

  const handleImageError = useCallback((isStallTimeout = false) => {
    if (loadStartAtRef.current > 0) {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      reportNetworkSample(now - loadStartAtRef.current, false);
      loadStartAtRef.current = 0;
    }
    if (activeSrc && !isStallTimeout) {
      rememberFailedPosterUrl(activeSrc);
    }
    if (candidateIdx + 1 < fallbackCandidates.length) {
      setLoadedSrc('');
      if (!primaryFailed && !skipSmartResolve && candidateIdx === 0) {
        setPrimaryFailedState({ key: artworkIdentityKey, failed: true });
      }
      setCandidateState({
        key: artworkIdentityKey,
        idx: candidateIdx + 1,
        failedAll: false,
      });
      return;
    }
    if (isStallTimeout) {
      if (!primaryFailed && !skipSmartResolve) {
        setPrimaryFailedState({ key: artworkIdentityKey, failed: true });
      }
      setCandidateState({ key: artworkIdentityKey, idx: candidateIdx, failedAll: true });
      return;
    }
    setLoadedSrc('');
    if (!primaryFailed && !skipSmartResolve) {
      setPrimaryFailedState({ key: artworkIdentityKey, failed: true });
    }
    setCandidateState({ key: artworkIdentityKey, idx: candidateIdx, failedAll: true });
  }, [activeSrc, artworkIdentityKey, candidateIdx, fallbackCandidates.length, primaryFailed, skipSmartResolve]);

  const handleImgErrorEvent = useCallback(() => {
    handleImageError(false);
  }, [handleImageError]);

  const isActivelySmartResolving = Boolean(
    !skipSmartResolve &&
      hasLookupTitle &&
      (primaryFailed || (!hasValidPrimary && !hasValidPath)) &&
      !smartResolveSettled
  );

  const effectiveShowFallback = Boolean(
    !isActivelySmartResolving &&
      (hasFailedAll || (!activeSrc && (skipSmartResolve || smartResolveSettled || !hasLookupTitle)))
  );
  const showImg = Boolean(activeSrc && (!effectiveShowFallback || isActivelySmartResolving));

  // Track viewport entry for lazy cards so Android WebView switches near-viewport posters to eager loading well ahead of scroll
  useEffect(() => {
    if (loading === 'eager' || priority || isLoaded || effectiveShowFallback || !showImg) {
      if (!hasEnteredViewport && (loading === 'eager' || priority)) {
        setHasEnteredViewport(true);
      }
      return;
    }
    if (hasEnteredViewport) return;
    const el = containerRef.current;
    if (!el) return;
    return observePosterViewportEntry(el, () => {
      setHasEnteredViewport(true);
    });
  }, [loading, priority, isLoaded, effectiveShowFallback, showImg, hasEnteredViewport]);

  // Automatically retry any poster that failed while offline once connectivity returns
  useEffect(() => {
    if (!effectiveShowFallback) return;
    return subscribeNetworkReconnect(() => {
      failedPosterCooldownMap.clear();
      setPrimaryFailedState({ key: artworkIdentityKey, failed: false });
      setSmartResolveSettledState({ key: artworkIdentityKey, settled: false });
      setCandidateState({ key: artworkIdentityKey, idx: 0, failedAll: false });
    });
  }, [effectiveShowFallback, artworkIdentityKey]);

  // Fast bounded stall recovery so broken/throttled poster URLs never stay stuck shimmering
  useEffect(() => {
    if (!showImg || !activeSrc || isLoaded || effectiveShowFallback || !hasEnteredViewport) return;
    const isSlowNet = getNetworkSnapshot().tier === 'slow';
    const timeoutMs =
      variant === 'banner'
        ? isSlowNet
          ? 6400
          : 4400
        : isSlowNet
          ? 6200
          : candidateIdx === 0
            ? 4200
            : 3600;
    const timer = window.setTimeout(() => {
      const el = imgRef.current;
      if (el && el.complete && el.naturalWidth > 0) {
        handleImageLoad();
      } else {
        handleImageError(true);
      }
    }, timeoutMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [showImg, activeSrc, isLoaded, effectiveShowFallback, hasEnteredViewport, variant, candidateIdx, handleImageLoad, handleImageError]);

  const bannerSrcSet = useMemo(() => {
    if (variant !== 'banner' || !activeSrc || !activeSrc.includes('image.tmdb.org/t/p/')) {
      return undefined;
    }
    if (/\/t\/p\/(?:w780|w1280|original)\//i.test(activeSrc)) {
      const w780Url = activeSrc.replace(/\/t\/p\/(?:w780|w1280|original)\//i, '/t/p/w780/');
      const w1280Url = activeSrc.replace(/\/t\/p\/(?:w780|w1280|original)\//i, '/t/p/w1280/');
      return `${w780Url} 780w, ${w1280Url} 1280w`;
    }
    return undefined;
  }, [variant, activeSrc]);

  const effectiveLoading: 'eager' | 'lazy' =
    priority || loading === 'eager' || hasEnteredViewport ? 'eager' : 'lazy';

  const hasPositionClass = /\b(?:absolute|fixed|sticky|relative)\b/.test(className || '');

  return (
    <div
      ref={containerRef}
      className={`${hasPositionClass ? '' : 'relative '}overflow-hidden ${className} pointer-events-none select-none bg-[#12141b] [contain:layout_style_paint]`}
    >
      {/* Full-card iOS diagonal shimmer sits BEHIND img (z-0) while loading and unmounts immediately once loaded */}
      {!effectiveShowFallback && !isLoaded && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 w-full h-full z-[0] ios-frosted-skeleton skeleton-shimmer"
        />
      )}

      {showImg && (
        <img
          ref={imgRef}
          src={activeSrc}
          srcSet={bannerSrcSet}
          sizes={bannerSrcSet ? '(max-width: 640px) 100vw, 1024px' : undefined}
          alt={alt || safeTitle}
          loading={effectiveLoading}
          decoding={decoding}
          fetchPriority={priority ? 'high' : hasEnteredViewport ? 'auto' : 'low'}
          referrerPolicy="no-referrer"
          draggable={false}
          onLoad={handleImageLoad}
          onError={handleImgErrorEvent}
          className={`${imgClassName} pointer-events-none select-none absolute inset-0 z-[1] block w-full h-full text-transparent ${
            isAlreadyCached
              ? 'opacity-100'
              : isLoaded
                ? 'transition-opacity duration-150 ease-out opacity-100'
                : 'opacity-0'
          }`}
        />
      )}

      {effectiveShowFallback && (
        <div
          className="pointer-events-none absolute inset-0 z-[3] flex flex-col items-center justify-center p-2.5 text-center bg-gradient-to-b from-[#211319] via-[#15161e] to-[#0e0f15]"
        >
          <div className="w-8 h-8 rounded-full bg-[#E50914]/18 border border-[#E50914]/35 flex items-center justify-center mb-1.5">
            <Film className="w-3.5 h-3.5 text-[#E50914]" />
          </div>
          <span className="text-[10.5px] font-semibold text-white/85 line-clamp-2 leading-tight">
            {safeTitle}
          </span>
          <span className="text-[9px] font-medium text-neutral-400 mt-1 uppercase tracking-wider">
            {mediaType || 'Cinema'}
          </span>
        </div>
      )}
    </div>
  );
}, (prev, next) => (
  prev.id === next.id &&
  prev.title === next.title &&
  prev.posterUrl === next.posterUrl &&
  prev.posterPath === next.posterPath &&
  prev.bannerUrl === next.bannerUrl &&
  prev.variant === next.variant &&
  prev.size === next.size &&
  prev.loading === next.loading &&
  prev.compact === next.compact &&
  prev.priority === next.priority &&
  prev.className === next.className &&
  prev.imgClassName === next.imgClassName
));

PosterArtwork.displayName = 'PosterArtwork';
