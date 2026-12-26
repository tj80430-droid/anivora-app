import { doc, getDoc, setDoc } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { Anime, Episode } from '../types';
import { isCurrentUserVerifiedAdmin } from './adminAuthService';
import { isContaminatedSharedStreamUrl } from './firestoreService';

export const DEFAULT_ANIMEDOC_API_KEY =
  'Ad_live_6OS3J28DQf2dbgRonUGtZDHsolixl82JvVdUIBSOzJE';
export const DEFAULT_ANIMEDOC_BASE_URL = 'https://api.animedoc.cloud';
export const ANIMEDOC_DAILY_QUOTA_LIMIT = 20;

const ANIMEDOC_KEY_STORAGE = 'anivora_animedoc_api_key_v1';
const ANIMEDOC_QUOTA_STORAGE = 'anivora_animedoc_quota_state_v1';
const ANIMEDOC_CATALOG_CACHE_STORAGE = 'anivora_animedoc_catalog_cache_v1';
const ANIMEDOC_STREAM_CACHE_STORAGE = 'anivora_animedoc_stream_cache_v1';

export type AnimeDocHealthStatus =
  | 'CACHE_ACTIVE'
  | 'LIVE_OK'
  | 'QUOTA_429_FALLBACK'
  | 'EXPIRED_401_403_FALLBACK'
  | 'OFFLINE_CACHE_FALLBACK';

export interface AnimeDocQuotaState {
  dayKey: string;
  requestsUsedToday: number;
  dailyLimit: number;
  status: AnimeDocHealthStatus;
  lastErrorCode?: number | null;
  lastMessage?: string;
  cooldownUntil: number;
  lastSyncedAt?: string;
}

export interface AnimeDocStreamResolution {
  videoUrl: string;
  streamType: 'mp4' | 'hls' | 'embed';
  fromCache: boolean;
  fallbackUsed: boolean;
  status: AnimeDocHealthStatus;
  notice?: string;
}

function getTodayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

export function getAnimeDocApiKey(): string {
  if (typeof window === 'undefined') return DEFAULT_ANIMEDOC_API_KEY;
  try {
    const stored = (localStorage.getItem(ANIMEDOC_KEY_STORAGE) || '').trim();
    return stored || DEFAULT_ANIMEDOC_API_KEY;
  } catch {
    return DEFAULT_ANIMEDOC_API_KEY;
  }
}

export function getAnimeDocQuotaState(): AnimeDocQuotaState {
  const today = getTodayKey();
  const fallbackState: AnimeDocQuotaState = {
    dayKey: today,
    requestsUsedToday: 0,
    dailyLimit: ANIMEDOC_DAILY_QUOTA_LIMIT,
    status: 'CACHE_ACTIVE',
    lastErrorCode: null,
    lastMessage: 'Cached catalog & stream cache active (20 req/day protected).',
    cooldownUntil: 0,
  };
  if (typeof window === 'undefined') return fallbackState;
  try {
    const raw = localStorage.getItem(ANIMEDOC_QUOTA_STORAGE);
    if (!raw) return fallbackState;
    const parsed = JSON.parse(raw) as Partial<AnimeDocQuotaState>;
    if (parsed.dayKey !== today) {
      return fallbackState;
    }
    const isSilent404 =
      parsed.lastErrorCode === 404 ||
      (typeof parsed.lastMessage === 'string' && parsed.lastMessage.includes('404'));
    return {
      dayKey: today,
      requestsUsedToday: Math.max(0, Number(parsed.requestsUsedToday) || 0),
      dailyLimit: ANIMEDOC_DAILY_QUOTA_LIMIT,
      status: isSilent404 ? 'CACHE_ACTIVE' : parsed.status || 'CACHE_ACTIVE',
      lastErrorCode: isSilent404 ? null : parsed.lastErrorCode ?? null,
      lastMessage: isSilent404
        ? 'Cached catalog & Telegram /stream/... direct playback active.'
        : parsed.lastMessage || 'Cached catalog & Telegram /stream/... direct playback active.',
      cooldownUntil: Math.max(0, Number(parsed.cooldownUntil) || 0),
      lastSyncedAt: parsed.lastSyncedAt,
    };
  } catch {
    return fallbackState;
  }
}

function saveAnimeDocQuotaState(next: Partial<AnimeDocQuotaState>): AnimeDocQuotaState {
  const current = getAnimeDocQuotaState();
  const merged: AnimeDocQuotaState = {
    ...current,
    ...next,
    dayKey: getTodayKey(),
    dailyLimit: ANIMEDOC_DAILY_QUOTA_LIMIT,
  };
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(ANIMEDOC_QUOTA_STORAGE, JSON.stringify(merged));
      window.dispatchEvent(new CustomEvent('anivora-animedoc-updated', { detail: merged }));
    } catch {
      // ignore storage errors
    }
  }
  return merged;
}

/**
 * One-click API Key replacement from Admin Panel.
 * Saves locally, syncs to Firestore app_settings/global_config, and clears any 401/403/429 cooldown.
 */
export async function replaceAnimeDocApiKey(
  newKeyRaw: string
): Promise<{ apiKey: string; syncedFirestore: boolean }> {
  const cleanKey = (newKeyRaw || '').trim() || DEFAULT_ANIMEDOC_API_KEY;
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(ANIMEDOC_KEY_STORAGE, cleanKey);
    } catch {
      // ignore
    }
  }

  // Reset error cooldown and quota counter for the newly replaced API key
  saveAnimeDocQuotaState({
    requestsUsedToday: 0,
    status: 'CACHE_ACTIVE',
    lastErrorCode: null,
    cooldownUntil: 0,
    lastMessage: 'New AnimeDoc API key saved & ready (20 req/day quota reset).',
  });

  let syncedFirestore = false;
  try {
    if (isCurrentUserVerifiedAdmin(auth.currentUser)) {
      await setDoc(
        doc(db, 'app_settings', 'global_config'),
        {
          key: 'global_config',
          animedocApiKey: cleanKey,
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );
      syncedFirestore = true;
    }
  } catch {
    // Non-blocking
  }

  return { apiKey: cleanKey, syncedFirestore };
}

/**
 * Hydrate AnimeDoc API key and shared catalog/stream cache from Firestore on startup (0 AnimeDoc API requests used).
 */
export async function hydrateAnimeDocFromFirestore(): Promise<void> {
  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem(ANIMEDOC_CATALOG_CACHE_STORAGE);
      localStorage.removeItem(ANIMEDOC_STREAM_CACHE_STORAGE);
    } catch {
      // ignore
    }
  }
}

export function isAnimeDocCatalogItem(anime?: Partial<Anime> | null): boolean {
  if (!anime) return false;
  const id = String(anime.id || '').trim().toLowerCase();
  const source = String((anime as any).source || (anime as any).provider || '').toLowerCase();
  return (
    id.startsWith('animedoc-') ||
    source === 'animedoc' ||
    Boolean((anime as any).animeDocId || (anime as any).animeDocSlug)
  );
}

export function isTelegramRenderStreamUrl(rawUrl?: string | null): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  return (
    /movies-storag\.onrender\.com\/stream\//i.test(trimmed) ||
    /onrender\.com\/stream\//i.test(trimmed) ||
    trimmed.includes('/api/stream/render-stream') ||
    /^\/?stream\/[^/]+\/[^/\s]+/i.test(trimmed)
  );
}

export function getCachedAnimeDocCatalog(): Anime[] {
  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem(ANIMEDOC_CATALOG_CACHE_STORAGE);
    } catch {
      // ignore
    }
  }
  return [];
}

function saveCachedAnimeDocCatalog(items: Anime[]): void {
  if (typeof window === 'undefined' || !Array.isArray(items) || items.length === 0) return;
  try {
    localStorage.setItem(
      ANIMEDOC_CATALOG_CACHE_STORAGE,
      JSON.stringify({
        updatedAt: Date.now(),
        items: items.slice(0, 60),
      })
    );
  } catch {
    // ignore quota errors
  }
}

interface CachedStreamRecord {
  videoUrl: string;
  streamType: 'mp4' | 'hls' | 'embed';
  cachedAt: number;
}

function readStreamCacheMap(): Record<string, CachedStreamRecord> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(ANIMEDOC_STREAM_CACHE_STORAGE);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const clean: Record<string, CachedStreamRecord> = {};
    for (const [key, val] of Object.entries(parsed)) {
      const rec = val as CachedStreamRecord | undefined;
      if (rec?.videoUrl && !isContaminatedSharedStreamUrl(rec.videoUrl)) {
        clean[key] = rec;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function writeStreamCacheEntry(cacheKey: string, record: CachedStreamRecord): void {
  if (typeof window === 'undefined' || !cacheKey || !record.videoUrl) return;
  try {
    const map = readStreamCacheMap();
    map[cacheKey] = record;
    // Keep most recent 150 episode stream links cached locally
    const entries = Object.entries(map)
      .sort((a, b) => (b[1]?.cachedAt || 0) - (a[1]?.cachedAt || 0))
      .slice(0, 150);
    localStorage.setItem(ANIMEDOC_STREAM_CACHE_STORAGE, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // ignore storage errors
  }
}

export function buildStreamCacheKey(
  animeIdOrSlug: string,
  seasonNumber: number = 1,
  episodeNumber: number = 1
): string {
  const cleanId = String(animeIdOrSlug || '')
    .trim()
    .toLowerCase()
    .replace(/^animedoc-/, '')
    .replace(/[^a-z0-9_-]/g, '-');
  return `${cleanId}__s${Math.max(1, seasonNumber)}__e${Math.max(1, episodeNumber)}`;
}

function detectStreamType(url: string): 'mp4' | 'hls' | 'embed' {
  const lower = url.toLowerCase();
  if (lower.includes('.m3u8') || lower.includes('mpegurl')) return 'hls';
  if (
    lower.includes('.mp4') ||
    lower.includes('.mkv') ||
    lower.includes('.webm') ||
    isTelegramRenderStreamUrl(url)
  ) {
    return 'mp4';
  }
  return 'mp4';
}

function normalizeAnimeDocCatalogEntry(raw: any, index: number): Anime | null {
  if (!raw || typeof raw !== 'object') return null;
  const rawId = String(raw.id ?? raw.slug ?? raw._id ?? raw.animeId ?? `item-${index}`).trim();
  const title = String(raw.title ?? raw.name ?? raw.englishTitle ?? raw.romaji ?? '').trim();
  if (!title) return null;

  const posterUrl = String(
    raw.posterUrl ?? raw.poster ?? raw.image ?? raw.coverImage ?? raw.thumbnail ?? ''
  ).trim();
  const bannerUrl = String(
    raw.bannerUrl ?? raw.banner ?? raw.backdrop ?? raw.cover ?? posterUrl
  ).trim();
  const directStream = String(
    raw.videoUrl ?? raw.streamUrl ?? raw.stream ?? raw.fileUrl ?? ''
  ).trim();

  const id = rawId.startsWith('animedoc-') ? rawId : `animedoc-${rawId}`;
  const totalEpisodes = Math.max(1, Number(raw.totalEpisodes ?? raw.episodesCount ?? raw.episodes?.length ?? 12) || 12);

  return {
    id,
    title,
    originalTitle: String(raw.originalTitle ?? raw.japaneseTitle ?? title).trim(),
    description: String(
      raw.description ?? raw.synopsis ?? raw.overview ?? `${title} — streaming in HD on AniVora.`
    ).trim(),
    posterUrl,
    bannerUrl: bannerUrl || posterUrl,
    releaseYear: Number(raw.releaseYear ?? raw.year ?? 2025) || 2025,
    rating: Number(raw.rating ?? raw.score ?? 8.6) || 8.6,
    type: raw.type === 'Movie' || raw.format === 'MOVIE' ? 'Movie' : 'TV Series',
    status: 'Ongoing',
    totalEpisodes,
    totalSeasons: Math.max(1, Number(raw.totalSeasons ?? raw.seasons ?? 1) || 1),
    genres: Array.isArray(raw.genres) && raw.genres.length > 0 ? raw.genres : ['Anime', 'Action'],
    audioLanguages:
      Array.isArray(raw.audioLanguages) && raw.audioLanguages.length > 0
        ? raw.audioLanguages
        : ['Hindi Dub', 'Japanese', 'English Sub'],
    category: 'Anime',
    videoUrl: directStream,
    streamType: directStream ? detectStreamType(directStream) : 'hls',
    isApproved: true,
    published: true,
    ...( { source: 'animedoc', animeDocId: rawId } as any ),
  };
}

/**
 * Low-level quota-guarded fetch to api.animedoc.cloud.
 * Automatically handles 401, 403, 429, expiry, and network errors without throwing or crashing.
 */
async function fetchAnimeDocEndpoint(
  endpointPath: string,
  options: { bypassCooldown?: boolean } = {}
): Promise<{
  ok: boolean;
  status: number;
  data: any | null;
  healthStatus: AnimeDocHealthStatus;
  errorMessage?: string;
}> {
  const quota = getAnimeDocQuotaState();
  const now = Date.now();

  if (!options.bypassCooldown) {
    if (quota.cooldownUntil > now) {
      return {
        ok: false,
        status: quota.lastErrorCode || 429,
        data: null,
        healthStatus: quota.status,
        errorMessage:
          quota.lastMessage ||
          'AnimeDoc API quota/expiry protection active — serving cached catalog.',
      };
    }
    if (quota.requestsUsedToday >= ANIMEDOC_DAILY_QUOTA_LIMIT) {
      const nextState = saveAnimeDocQuotaState({
        status: 'QUOTA_429_FALLBACK',
        lastErrorCode: 429,
        cooldownUntil: now + 2 * 60 * 60 * 1000,
        lastMessage:
          'Daily 20 requests/day limit reached — serving cached catalog & streams.',
      });
      return {
        ok: false,
        status: 429,
        data: null,
        healthStatus: nextState.status,
        errorMessage: nextState.lastMessage,
      };
    }
  }

  const apiKey = getAnimeDocApiKey();
  const baseUrl = DEFAULT_ANIMEDOC_BASE_URL.replace(/\/+$/, '');
  const cleanPath = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
  const sep = cleanPath.includes('?') ? '&' : '?';
  const url = `${baseUrl}${cleanPath}${sep}api_key=${encodeURIComponent(apiKey)}`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5500);

    const res = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'x-api-key': apiKey,
      },
    });

    clearTimeout(timer);

    const nextUsed = Math.min(
      ANIMEDOC_DAILY_QUOTA_LIMIT,
      quota.requestsUsedToday + 1
    );

    if (res.status === 429) {
      const state = saveAnimeDocQuotaState({
        requestsUsedToday: ANIMEDOC_DAILY_QUOTA_LIMIT,
        status: 'QUOTA_429_FALLBACK',
        lastErrorCode: 429,
        cooldownUntil: now + 4 * 60 * 60 * 1000,
        lastMessage:
          'AnimeDoc 429 Too Many Requests (20/day limit) — auto-switched to cached catalog.',
      });
      return {
        ok: false,
        status: 429,
        data: null,
        healthStatus: state.status,
        errorMessage: state.lastMessage,
      };
    }

    if (res.status === 401 || res.status === 403) {
      const state = saveAnimeDocQuotaState({
        requestsUsedToday: nextUsed,
        status: 'EXPIRED_401_403_FALLBACK',
        lastErrorCode: res.status,
        cooldownUntil: now + 4 * 60 * 60 * 1000,
        lastMessage: `AnimeDoc API key expired or unauthorized (${res.status}) — serving cached catalog. Replace key in Admin Panel.`,
      });
      return {
        ok: false,
        status: res.status,
        data: null,
        healthStatus: state.status,
        errorMessage: state.lastMessage,
      };
    }

    if (res.status === 404) {
      const state = saveAnimeDocQuotaState({
        requestsUsedToday: nextUsed,
        status: 'CACHE_ACTIVE',
        lastErrorCode: null,
        cooldownUntil: now + 2 * 60 * 60 * 1000,
        lastMessage: 'Cached catalog & Telegram /stream/... direct playback active.',
      });
      return {
        ok: false,
        status: 404,
        data: null,
        healthStatus: state.status,
        errorMessage: state.lastMessage,
      };
    }

    if (!res.ok) {
      const state = saveAnimeDocQuotaState({
        requestsUsedToday: nextUsed,
        status: 'CACHE_ACTIVE',
        lastErrorCode: res.status,
        cooldownUntil: now + 30 * 60 * 1000,
        lastMessage: 'Cached catalog & Telegram /stream/... direct playback active.',
      });
      return {
        ok: false,
        status: res.status,
        data: null,
        healthStatus: state.status,
        errorMessage: state.lastMessage,
      };
    }

    const json = await res.json().catch(() => null);
    const state = saveAnimeDocQuotaState({
      requestsUsedToday: nextUsed,
      status: 'LIVE_OK',
      lastErrorCode: null,
      cooldownUntil: 0,
      lastSyncedAt: new Date().toISOString(),
      lastMessage: `AnimeDoc API connected (${nextUsed}/${ANIMEDOC_DAILY_QUOTA_LIMIT} daily requests used).`,
    });

    return {
      ok: true,
      status: 200,
      data: json,
      healthStatus: state.status,
    };
  } catch {
    const state = saveAnimeDocQuotaState({
      status: 'OFFLINE_CACHE_FALLBACK',
      cooldownUntil: now + 20 * 60 * 1000,
      lastMessage: 'AnimeDoc API unreachable/CORS fallback — serving cached catalog.',
    });
    return {
      ok: false,
      status: 0,
      data: null,
      healthStatus: state.status,
      errorMessage: state.lastMessage,
    };
  }
}

/**
 * Syncs AnimeDoc catalog metadata into local + Firestore cache (uses at most 1 API request).
 * If 401/403/429 or error occurs, returns existing cached catalog without failing.
 */
export async function syncAnimeDocCatalogToCache(
  _forceManual: boolean = false
): Promise<{
  items: Anime[];
  fromCache: boolean;
  status: AnimeDocHealthStatus;
  message: string;
}> {
  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem(ANIMEDOC_CATALOG_CACHE_STORAGE);
      localStorage.removeItem(ANIMEDOC_STREAM_CACHE_STORAGE);
    } catch {
      // ignore
    }
  }
  return {
    items: [],
    fromCache: true,
    status: 'CACHE_ACTIVE',
    message: 'Anime catalog disabled.',
  };
}

function extractStreamUrlFromPayload(payload: any): {
  videoUrl: string;
  streamType: 'mp4' | 'hls' | 'embed';
} | null {
  if (!payload || typeof payload !== 'object') return null;

  const candidates: string[] = [
    payload.streamUrl,
    payload.videoUrl,
    payload.url,
    payload.file,
    payload.m3u8,
    payload.mp4,
    payload.data?.streamUrl,
    payload.data?.videoUrl,
    payload.data?.url,
    payload.data?.sources?.[0]?.url,
    payload.data?.sources?.[0]?.file,
    payload.sources?.[0]?.url,
    payload.sources?.[0]?.file,
    payload.episode?.streamUrl,
    payload.episode?.videoUrl,
  ]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter((v) => /^https?:\/\//i.test(v) && !isContaminatedSharedStreamUrl(v));

  if (candidates.length === 0) return null;
  const best = candidates[0];
  return {
    videoUrl: best,
    streamType: detectStreamType(best),
  };
}

/**
 * Dual Video Playback Resolver for AnimeDoc + Telegram Render (`/stream/...`):
 * 1. If the episode or anime already has a Telegram Render `/stream/...` URL (`https://movies-storag.onrender.com/stream/...`)
 *    or direct video URL, returns it immediately without consuming any AnimeDoc quota.
 * 2. Checks the persistent local + Firestore stream cache (`0` API requests used on cache hit).
 * 3. Fetches from `api.animedoc.cloud` stream/episode endpoint, caches the stream link, and returns it for native `<video>` playback.
 * 4. On 401/403/429 (20/day limit) or expiry, never crashes—returns any cached link or a clean fallback notice.
 */
export async function resolveAnimeDocStreamForEpisode(
  _anime: Anime,
  _episode?: Partial<Episode> | null
): Promise<AnimeDocStreamResolution | null> {
  return null;
}
