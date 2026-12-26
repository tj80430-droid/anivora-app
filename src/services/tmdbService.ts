// ==========================================================
// TMDB INSTANT FETCH, SMART AUTO-POSTER & CREDITS SERVICE
// ==========================================================

import { CapacitorHttp } from '@capacitor/core';
import { Anime } from '../types';
import {
  isNativeCapacitorApk,
  isValidJsonResponse,
  resolveBackendApiUrl,
} from '../utils/apiBaseUrl';
import { CURATED_ANIME_AVATARS, getAnimeAvatarForSeed } from '../utils/avatar';
import { workerFetchJsonBatch, workerPrepareMetadata } from './workerBridge';
import { BIGG_BOSS_EXCLUDED_TMDB_IDS, isExcludedBiggBossItem } from './blockedMoviesService';

export const TMDB_API_KEY = '3a9faa0be96dc0e751bac7f6be5c4732';
export const TMDB_BASE_URL = 'https://api.themoviedb.org/3';
export const TMDB_ALT_BASE_URL = 'https://api.tmdb.org/3';

const CACHE_TTL_MS = 15 * 60 * 1000;
const DISCOVERY_CACHE_TTL_MS = 20 * 60 * 1000;

async function fetchUrlWithTimeout(
  url: string,
  timeoutMs: number = 5500,
  init?: RequestInit
): Promise<Response> {
  if (typeof AbortController === 'undefined') {
    return fetch(url, init);
  }
  const controller = new AbortController();
  const externalSignal = init?.signal;
  if (externalSignal?.aborted) {
    controller.abort();
  }
  const onAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onAbort, { once: true });
  const timer = typeof window !== 'undefined'
    ? window.setTimeout(() => controller.abort(), timeoutMs)
    : setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    if (typeof window !== 'undefined') {
      window.clearTimeout(timer as number);
    } else {
      clearTimeout(timer);
    }
    externalSignal?.removeEventListener('abort', onAbort);
  }
}
const SMART_CACHE_STORAGE_KEY = 'anivora_tmdb_resolved_v6';
const LEGACY_SMART_CACHE_KEYS = [
  'anivora_tmdb_resolved',
  'anivora_tmdb_resolved_v1',
  'anivora_tmdb_resolved_v2',
  'anivora_tmdb_resolved_v3',
  'anivora_tmdb_resolved_v4',
  'anivora_tmdb_resolved_v5',
];
const SMART_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

let staleCachesPurgedOnce = false;

export function purgeStaleTmdbCaches(): void {
  if (typeof window === 'undefined' || staleCachesPurgedOnce) return;
  staleCachesPurgedOnce = true;
  try {
    for (const legacyKey of LEGACY_SMART_CACHE_KEYS) {
      localStorage.removeItem(legacyKey);
    }
  } catch {
    // ignore storage errors
  }
}

export interface PlaceholderTheme {
  from: string;
  via: string;
  to: string;
  accent: string;
}

const PLACEHOLDER_THEMES: PlaceholderTheme[] = [
  { from: '#1a1026', via: '#12121a', to: '#0b0b10', accent: '#8b5cf6' },
  { from: '#241016', via: '#151218', to: '#0b0b0f', accent: '#e50914' },
  { from: '#0f1c2e', via: '#111520', to: '#0a0b10', accent: '#3b82f6' },
  { from: '#0e221d', via: '#101816', to: '#090c0b', accent: '#10b981' },
  { from: '#25190f', via: '#161312', to: '#0b0a0a', accent: '#f59e0b' },
  { from: '#1e1329', via: '#15121c', to: '#0a0a10', accent: '#ec4899' },
];

export function getDynamicPlaceholderTheme(seedKey: string): PlaceholderTheme {
  const idx = hashSeed(seedKey) % PLACEHOLDER_THEMES.length;
  return PLACEHOLDER_THEMES[idx];
}

export const TMDB_IMAGE_BASE_URL = 'https://image.tmdb.org/t/p/w500';
export const TMDB_BANNER_BASE_URL = 'https://image.tmdb.org/t/p/w1280';

function normalizeTmdbRelativeOrFullUrl(
  rawPath?: string | null,
  size: 'w185' | 'w300' | 'w342' | 'w500' | 'w780' | 'w1280' | 'original' = 'w500'
): string {
  if (!rawPath || typeof rawPath !== 'string') return '';
  let trimmed = rawPath.trim();
  if (!trimmed || trimmed === 'null' || trimmed === 'undefined' || trimmed === 'N/A') return '';

  if (
    trimmed.startsWith('/src/assets/') ||
    trimmed.startsWith('/assets/') ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:')
  ) {
    return trimmed;
  }

  if (trimmed.startsWith('//')) {
    trimmed = `https:${trimmed}`;
  } else if (/^image\.tmdb\.org\//i.test(trimmed)) {
    trimmed = `https://${trimmed}`;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed
      .replace(/^http:\/\//i, 'https://')
      .replace(/^(https:\/\/image\.tmdb\.org\/t\/p\/[^/]+)\/+/, '$1/');
  }

  // Strip any partial /t/p/<size>/ prefix if stored without host
  let cleanPath = trimmed.replace(
    /^\/?t\/p\/(?:w92|w154|w185|w300|w342|w500|w780|w1280|original)\/+/i,
    ''
  );
  cleanPath = cleanPath.replace(/^\/+/, '');
  if (!cleanPath) return '';
  return `https://image.tmdb.org/t/p/${size}/${cleanPath}`;
}

export function buildTmdbPosterUrl(
  posterPath?: string | null,
  size: 'w342' | 'w500' | 'w780' | 'original' = 'w500'
): string {
  return normalizeTmdbRelativeOrFullUrl(posterPath, size);
}

export function buildTmdbBannerUrl(backdropPath?: string | null): string {
  return normalizeTmdbRelativeOrFullUrl(backdropPath, 'w1280');
}

export interface VerifiedArtwork {
  posterUrl: string;
  bannerUrl: string;
  label: string;
  tmdbId: number;
}

// Curated pool of verified TMDB w500/w1280 anime & movie artwork so every unmatched/custom item gets a UNIQUE high-res image (no duplicates, no black boxes)
export const VERIFIED_ANIME_ARTWORK_POOL: VerifiedArtwork[] = [
  {
    posterUrl: 'https://image.tmdb.org/t/p/w500/uZUtoVChBGhNj9OfrM2LYpwBm8E.jpg',
    bannerUrl: 'https://image.tmdb.org/t/p/w1280/qu9epTZh29fGUkY7ZYc9PVsv0Ig.jpg',
    label: 'Black Clover',
    tmdbId: 73223,
  },
  {
    posterUrl: 'https://image.tmdb.org/t/p/w500/geCRueV3ElhRTr0xtJuEWJt6dJ1.jpg',
    bannerUrl: 'https://image.tmdb.org/t/p/w1280/xMNH87maNLt9n2bMDYeI6db5VFm.jpg',
    label: 'Solo Leveling',
    tmdbId: 127532,
  },
  {
    posterUrl: 'https://image.tmdb.org/t/p/w500/fWVSwgjpT2D78VUh6X8UBd2rorW.jpg',
    bannerUrl: 'https://image.tmdb.org/t/p/w1280/1RgPyOhN4DRs225BGTlHJqCudII.jpg',
    label: 'Demon Slayer',
    tmdbId: 85937,
  },
  {
    posterUrl: 'https://image.tmdb.org/t/p/w500/6qQzMJG27XOJsyAEEIisoJB45j2.jpg',
    bannerUrl: 'https://image.tmdb.org/t/p/w1280/rcEDPOOOUTLFxLLQJggfLffbofe.jpg',
    label: 'Jujutsu Kaisen',
    tmdbId: 95479,
  },
  {
    posterUrl: 'https://image.tmdb.org/t/p/w500/39wmItIWsg5sZMyRUHLkWBcuVCM.jpg',
    bannerUrl: 'https://image.tmdb.org/t/p/w1280/m4TUa2ciEWSlk37rOsjiSIvZDXE.jpg',
    label: 'Spirited Away',
    tmdbId: 129,
  },
  {
    posterUrl: 'https://image.tmdb.org/t/p/w500/vfJFJPepRKapMd5G2ro7klIRysq.jpg',
    bannerUrl: 'https://image.tmdb.org/t/p/w1280/mMtUybQ6hL24FXo0F3Z4j2KG7kZ.jpg',
    label: 'Your Name.',
    tmdbId: 372058,
  },
  {
    posterUrl: 'https://image.tmdb.org/t/p/w500/v3JuB15WybKmxDeT1hWdK3j6eSJ.jpg',
    bannerUrl: 'https://image.tmdb.org/t/p/w1280/bknKZO7DWVYKeByuJMnGI46PFZg.jpg',
    label: 'Cyberpunk: Edgerunners',
    tmdbId: 105248,
  },
  {
    posterUrl: 'https://image.tmdb.org/t/p/w500/kV27j3Nz4d5z8u6mN3EJw9RiLg2.jpg',
    bannerUrl: 'https://image.tmdb.org/t/p/w1280/z0YhJvomqedHF85bplUJEotkN5l.jpg',
    label: 'Naruto Shippūden',
    tmdbId: 31910,
  },
  {
    posterUrl: 'https://image.tmdb.org/t/p/w500/dB4EDhre2dsC2kxYDavyKWqLQwi.jpg',
    bannerUrl: 'https://image.tmdb.org/t/p/w1280/2rmK7mnchw9Xr3XdiTFSxTTLXqv.jpg',
    label: 'One Piece',
    tmdbId: 37854,
  },
  {
    posterUrl: 'https://image.tmdb.org/t/p/w500/2EewmxXe72ogD0EaWM8gqa0ccIw.jpg',
    bannerUrl: 'https://image.tmdb.org/t/p/w1280/o0NsbcIvsllg6CJX0FBFY8wWbsn.jpg',
    label: 'Bleach: TYBW',
    tmdbId: 30984,
  },
  {
    posterUrl: 'https://image.tmdb.org/t/p/w500/tCZFfYTIwrR7n94J6G14Y4hAFU6.jpg',
    bannerUrl: 'https://image.tmdb.org/t/p/w1280/koBa94NxTaGe2FoDzlXMuJptsv0.jpg',
    label: 'Death Note',
    tmdbId: 13916,
  },
  {
    posterUrl: 'https://image.tmdb.org/t/p/w500/hTP1DtLGFamjfu8WqjnuQdP1n4i.jpg',
    bannerUrl: 'https://image.tmdb.org/t/p/w1280/rqbCbjB19amtOtFQbb3K2lgm2zv.jpg',
    label: 'Attack on Titan',
    tmdbId: 1429,
  },
];

// Reliable core fallback poster (verified Attack on Titan / Demon Slayer / Solo Leveling paths)
export const SAFE_FALLBACK_POSTER = 'https://image.tmdb.org/t/p/w500/geCRueV3ElhRTr0xtJuEWJt6dJ1.jpg';
export const SAFE_FALLBACK_BANNER = 'https://image.tmdb.org/t/p/w1280/xMNH87maNLt9n2bMDYeI6db5VFm.jpg';

const GENERIC_PLACEHOLDER_POSTERS = new Set([
  'https://image.tmdb.org/t/p/w500/v3JuB15WybKmxDeT1hWdK3j6eSJ.jpg',
  'https://image.tmdb.org/t/p/w342/v3JuB15WybKmxDeT1hWdK3j6eSJ.jpg',
  'https://image.tmdb.org/t/p/w500/xlaY2zyzMfkhk0HSC5VUwzoZPU1.jpg',
  'https://image.tmdb.org/t/p/w342/xlaY2zyzMfkhk0HSC5VUwzoZPU1.jpg',
]);

export function hashSeed(input: string): number {
  const s = (input || 'anivora').toLowerCase().trim();
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function normalizePosterKey(url?: string): string {
  if (!url || typeof url !== 'string') return '';
  return url
    .trim()
    .replace(/\/t\/p\/(?:w92|w154|w185|w300|w342|w500|w780|w1280|original)\//i, '/t/p/w500/');
}

let dynamicDiscoveryCache: CacheEntry<VerifiedArtwork[]> | null = null;
let dynamicDiscoveryInFlight: Promise<VerifiedArtwork[]> | null = null;

export async function fetchDynamicTmdbDiscoveryPool(): Promise<VerifiedArtwork[]> {
  if (dynamicDiscoveryCache && Date.now() - dynamicDiscoveryCache.timestamp < DISCOVERY_CACHE_TTL_MS) {
    return dynamicDiscoveryCache.data;
  }
  if (dynamicDiscoveryInFlight) return dynamicDiscoveryInFlight;

  const task = (async (): Promise<VerifiedArtwork[]> => {
    const endpoints = [
      `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_genres=16&with_original_language=ja&sort_by=popularity.desc&page=1`,
      `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_genres=16&sort_by=popularity.desc&page=1`,
      `${TMDB_BASE_URL}/trending/all/week?api_key=${TMDB_API_KEY}&page=1`,
    ];

    const batchRes = await workerFetchJsonBatch<{ results?: any[] }>(
      endpoints.map((url) => ({ url, timeoutMs: 5500, cacheTtlMs: DISCOVERY_CACHE_TTL_MS })),
      { group: 'showcase', timeoutMs: 8500 }
    );
    const seenIds = new Set<number>();
    const seenPosters = new Set<string>();
    const pool: VerifiedArtwork[] = [];

    for (const res of batchRes) {
      if (!res?.ok || !res.data) continue;
      try {
        const data = res.data;
        const rows: any[] = data?.results || [];
        for (const r of rows) {
          if (!r || r.media_type === 'person' || !r.poster_path || !r.id) continue;
          const posterUrl = `https://image.tmdb.org/t/p/w500${r.poster_path}`;
          const posterKey = normalizePosterKey(posterUrl);
          if (seenIds.has(Number(r.id)) || seenPosters.has(posterKey)) continue;
          seenIds.add(Number(r.id));
          seenPosters.add(posterKey);
          pool.push({
            tmdbId: Number(r.id),
            label: r.title || r.name || r.original_title || r.original_name || 'Anime Feature',
            posterUrl,
            bannerUrl: r.backdrop_path
              ? `https://image.tmdb.org/t/p/w1280${r.backdrop_path}`
              : posterUrl,
          });
        }
      } catch {
        // ignore parse error on individual endpoint
      }
    }

    const merged = pool.length > 0 ? pool : VERIFIED_ANIME_ARTWORK_POOL;
    dynamicDiscoveryCache = { data: merged, timestamp: Date.now() };
    return merged;
  })().finally(() => {
    dynamicDiscoveryInFlight = null;
  });

  dynamicDiscoveryInFlight = task;
  return task;
}

export function getUniqueFallbackArtwork(seedKey: string, excludeUrls?: Set<string>): VerifiedArtwork {
  const lower = (seedKey || '').toLowerCase();
  const isExcluded = (art: VerifiedArtwork) =>
    Boolean(excludeUrls && (excludeUrls.has(art.posterUrl) || excludeUrls.has(normalizePosterKey(art.posterUrl))));

  const combinedPool: VerifiedArtwork[] = [...VERIFIED_ANIME_ARTWORK_POOL];
  if (dynamicDiscoveryCache?.data?.length) {
    const existingKeys = new Set(combinedPool.map((a) => normalizePosterKey(a.posterUrl)));
    for (const item of dynamicDiscoveryCache.data) {
      if (!existingKeys.has(normalizePosterKey(item.posterUrl))) {
        existingKeys.add(normalizePosterKey(item.posterUrl));
        combinedPool.push(item);
      }
    }
  }

  if (
    (lower.includes('episode_55') || lower.includes('black clover') || lower.includes('mond56869')) &&
    !isExcluded(VERIFIED_ANIME_ARTWORK_POOL[0])
  ) {
    return VERIFIED_ANIME_ARTWORK_POOL[0];
  }

  const startIdx = hashSeed(seedKey) % combinedPool.length;
  for (let offset = 0; offset < combinedPool.length; offset++) {
    const candidate = combinedPool[(startIdx + offset) % combinedPool.length];
    if (!isExcluded(candidate)) {
      return candidate;
    }
  }
  return combinedPool[startIdx];
}

export function isBrokenOrGenericPoster(url?: string, title?: string): boolean {
  if (!url || typeof url !== 'string' || !url.trim()) return true;
  const trimmed = url.trim();
  const lower = trimmed.toLowerCase();
  if (lower.includes('telesco.pe/file/')) return true;
  if (lower.includes('unsplash.com/photo-1534447677768')) return true;
  if (
    lower.includes('3ub7lz7sfj5yulhehyd3oxhispc') ||
    lower.includes('2zmtngn1tyc1avfnndbpqiavbk8')
  ) {
    return true;
  }
  if (
    lower.includes('via.placeholder.com') ||
    lower.includes('placeholder.com') ||
    lower.includes('picsum.photos')
  ) {
    return true;
  }
  if (GENERIC_PLACEHOLDER_POSTERS.has(trimmed)) {
    // Only treat Cyberpunk poster as valid if the title itself is actually Cyberpunk
    const lowerTitle = (title || '').toLowerCase();
    if (!lowerTitle.includes('cyberpunk')) return true;
  }
  return false;
}

interface CacheEntry<T> {
  data: T;
  timestamp: number;
}

export interface SmartTmdbResolvedMeta {
  title?: string;
  posterUrl: string;
  bannerUrl: string;
  tmdbId?: number;
  description?: string;
  rating?: number;
  releaseYear?: number;
  genres?: string[];
  type?: 'TV Series' | 'Movie';
  ts: number;
}

const instantFetchCache = new Map<string, CacheEntry<TmdbInstantResult | null>>();
const creditsCache = new Map<string, CacheEntry<TmdbCreditsResult | null>>();
const creditsInFlight = new Map<string, Promise<TmdbCreditsResult | null>>();
const CREDITS_L2_STORAGE_KEY = 'anivora_credits_l2_v1';
const CREDITS_L2_TTL_MS = 24 * 60 * 60 * 1000;
let creditsL2Hydrated = false;

function hydrateCreditsL2Once(): void {
  if (creditsL2Hydrated || typeof window === 'undefined') return;
  creditsL2Hydrated = true;
  const now = Date.now();
  const hydrateFrom = (storage: Storage | null | undefined) => {
    if (!storage) return;
    try {
      const raw = storage.getItem(CREDITS_L2_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Record<string, { ts: number; data: TmdbCreditsResult }>;
      if (!parsed || typeof parsed !== 'object') return;
      for (const [k, entry] of Object.entries(parsed)) {
        if (!entry || !entry.data || now - Number(entry.ts || 0) > CREDITS_L2_TTL_MS) continue;
        if (!creditsCache.has(k)) {
          creditsCache.set(k, { data: entry.data, timestamp: entry.ts });
        }
      }
    } catch {
      // ignore storage errors
    }
  };
  try {
    hydrateFrom(window.sessionStorage);
  } catch {
    // ignore
  }
  try {
    hydrateFrom(window.localStorage);
  } catch {
    // ignore
  }
}

function persistCreditsL2Entry(keys: string[], result: TmdbCreditsResult): void {
  if (typeof window === 'undefined') return;
  if ((!result.cast || result.cast.length === 0) && (!result.crewMembers || result.crewMembers.length === 0)) {
    return;
  }
  const now = Date.now();
  const compact: TmdbCreditsResult = {
    tmdbId: result.tmdbId,
    mediaType: result.mediaType,
    directorName: result.directorName,
    directorProfileUrl: result.directorProfileUrl,
    producerName: result.producerName,
    overview: result.overview,
    voteAverage: result.voteAverage,
    runtimeMinutes: result.runtimeMinutes,
    releaseYear: result.releaseYear,
    genres: result.genres,
    trailerUrl: result.trailerUrl,
    posterUrl: result.posterUrl,
    backdropUrl: result.backdropUrl,
    cast: (result.cast || []).slice(0, 18),
    crewMembers: (result.crewMembers || []).slice(0, 8),
    studios: (result.studios || []).slice(0, 5),
  };
  const uniqueKeys = Array.from(new Set(keys.filter(Boolean))).slice(0, 2);
  if (uniqueKeys.length === 0) return;

  const writeTo = (storage: Storage | null | undefined, maxItems: number) => {
    if (!storage) return;
    try {
      const raw = storage.getItem(CREDITS_L2_STORAGE_KEY);
      const store: Record<string, { ts: number; data: TmdbCreditsResult }> =
        raw ? JSON.parse(raw) || {} : {};
      for (const k of uniqueKeys) {
        store[k] = { ts: now, data: compact };
      }
      const entries = Object.entries(store)
        .filter(([, v]) => v && now - Number(v.ts || 0) <= CREDITS_L2_TTL_MS)
        .sort((a, b) => Number(b[1].ts || 0) - Number(a[1].ts || 0))
        .slice(0, maxItems);
      storage.setItem(CREDITS_L2_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
    } catch {
      // ignore quota errors
    }
  };
  try {
    writeTo(window.sessionStorage, 80);
  } catch {
    // ignore
  }
  try {
    writeTo(window.localStorage, 80);
  } catch {
    // ignore
  }
}
const seasonEpisodesCache = new Map<
  string,
  CacheEntry<{ totalSeasons: number; episodes: TmdbEpisodeItem[]; tmdbId?: number } | null>
>();
const seasonEpisodesInFlight = new Map<
  string,
  Promise<{ totalSeasons: number; episodes: TmdbEpisodeItem[]; tmdbId?: number } | null>
>();
const smartResolvedInFlight = new Map<string, Promise<SmartTmdbResolvedMeta | null>>();
let trendingCache: CacheEntry<TmdbTrendingItem[]> | null = null;
let trendingInFlight: Promise<TmdbTrendingItem[]> | null = null;

function isFresh<T>(entry?: CacheEntry<T> | null): entry is CacheEntry<T> {
  return Boolean(entry && Date.now() - entry.timestamp < CACHE_TTL_MS);
}

let smartCacheMemoryMap: Record<string, SmartTmdbResolvedMeta> | null = null;

function readSmartCacheMap(): Record<string, SmartTmdbResolvedMeta> {
  if (typeof window === 'undefined') return {};
  if (smartCacheMemoryMap) return smartCacheMemoryMap;
  purgeStaleTmdbCaches();
  try {
    const raw = localStorage.getItem(SMART_CACHE_STORAGE_KEY);
    if (!raw) {
      smartCacheMemoryMap = {};
      return smartCacheMemoryMap;
    }
    const parsed = JSON.parse(raw);
    const resolved: Record<string, SmartTmdbResolvedMeta> =
      parsed && typeof parsed === 'object' ? (parsed as Record<string, SmartTmdbResolvedMeta>) : {};
    smartCacheMemoryMap = resolved;
    return resolved;
  } catch {
    const empty: Record<string, SmartTmdbResolvedMeta> = {};
    smartCacheMemoryMap = empty;
    return empty;
  }
}

function writeSmartCacheEntry(key: string, meta: SmartTmdbResolvedMeta) {
  if (typeof window === 'undefined' || !key) return;
  try {
    const map = readSmartCacheMap();
    map[key] = meta;
    // Cap stored keys to prevent storage bloat
    const keys = Object.keys(map);
    if (keys.length > 200) {
      keys
        .sort((a, b) => (map[a]?.ts || 0) - (map[b]?.ts || 0))
        .slice(0, keys.length - 200)
        .forEach((oldKey) => delete map[oldKey]);
    }
    smartCacheMemoryMap = map;
    localStorage.setItem(SMART_CACHE_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function clearSmartCacheEntry(id?: string, title?: string): void {
  if (typeof window === 'undefined') return;
  try {
    const map = readSmartCacheMap();
    let modified = false;
    for (const k of [id, title?.toLowerCase().trim()]) {
      if (k && k in map) {
        delete map[k];
        modified = true;
      }
    }
    if (modified) {
      smartCacheMemoryMap = map;
      localStorage.setItem(SMART_CACHE_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // ignore
  }
}

export function getCachedSmartTmdbMetadata(id: string, title?: string): SmartTmdbResolvedMeta | null {
  const map = readSmartCacheMap();
  const candidates = [id, title?.toLowerCase().trim()].filter(Boolean) as string[];
  const hasMeaningfulTitle = Boolean(title && title.trim() && title.trim() !== id);
  for (const key of candidates) {
    const entry = map[key];
    if (
      entry &&
      entry.posterUrl &&
      !isBrokenOrGenericPoster(entry.posterUrl, title || entry.title) &&
      Date.now() - entry.ts < SMART_CACHE_TTL_MS
    ) {
      if (
        hasMeaningfulTitle &&
        entry.title &&
        !doesTmdbCandidateMatchTitle([entry.title], title!)
      ) {
        continue;
      }
      return entry;
    }
  }
  return null;
}

export interface TmdbCastMember {
  id: number | string;
  name: string;
  character: string;
  profileUrl: string;
  hasRealPhoto?: boolean;
  isDirector?: boolean;
}

export interface TmdbCreditsResult {
  tmdbId?: number;
  mediaType?: 'movie' | 'tv';
  directorName: string;
  directorProfileUrl?: string;
  producerName?: string;
  starcastNames?: string[];
  overview?: string;
  voteAverage?: number;
  runtimeMinutes?: number;
  releaseYear?: number;
  genres?: string[];
  trailerUrl?: string;
  posterUrl?: string;
  backdropUrl?: string;
  galleryPosters?: string[];
  galleryBackdrops?: string[];
  similarItems?: Anime[];
  cast: TmdbCastMember[];
  crewMembers?: TmdbCastMember[];
  studios?: string[];
}

export interface TmdbEpisodeItem {
  id: string;
  episodeNumber: number;
  seasonNumber: number;
  title: string;
  overview: string;
  duration: string;
  thumbnailUrl: string;
  airDate?: string;
}

export interface TmdbInstantResult {
  title: string;
  overview: string;
  poster_url: string;
  backdrop_url: string;
  year: string;
  rating: string;
  type: 'Movie' | 'Series';
  genres?: string;
  trailerUrl?: string;
  tmdbId?: number;
  category?: string;
  originalLanguage?: string;
  totalSeasons?: number;
  totalEpisodes?: number;
}

function extractNumericTmdbId(rawQuery: string): number | null {
  const cleaned = String(rawQuery || '').trim();
  const match = cleaned.match(/^(?:tmdb(?:-ep)?-|id[:\s-]*|#)?(\d{1,9})$/i);
  if (match && match[1]) {
    const num = Number(match[1]);
    if (Number.isFinite(num) && num > 0) return num;
  }
  return null;
}

function extractCleanSearchQuery(rawQuery: string): string {
  const numericId = extractNumericTmdbId(rawQuery);
  if (numericId) return String(numericId);
  const cleaned = (rawQuery || '')
    .replace(/[_-]+/g, ' ')
    .replace(/\b(?:s\d+e\d+|season\s*\d+|episode\s*\d+|ep\s*\d+|part\s*\d+|movie\s*\d+)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const alphaCount = cleaned.replace(/[^a-zA-Z\u3040-\u30ff\u4e00-\u9faf\u0900-\u097f]/g, '').length;
  return alphaCount >= 2 ? cleaned : '';
}

const TMDB_TITLE_STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'with', 'in', 'on', 'to', 'and', 'or', 'for', 'from', 'at', 'by', 'is', 'it', 'as',
]);

function scoreTmdbTitleRelevance(query: string, candidate: any): number {
  const q = normalizeTitleForSeriesMatch(query);
  const title = normalizeTitleForSeriesMatch(String(candidate?.title || candidate?.name || ''));
  const orig = normalizeTitleForSeriesMatch(String(candidate?.original_title || candidate?.original_name || ''));
  if (!q || (!title && !orig)) return 0;
  if (title === q || orig === q) return 100;
  if (title.startsWith(q) || orig.startsWith(q)) return 85;
  if (title.includes(q) || orig.includes(q)) return 75;

  const allWords = q.split(/\s+/).filter((w) => w.length >= 2);
  const contentWords = allWords.filter((w) => !TMDB_TITLE_STOPWORDS.has(w));
  const checkWords = contentWords.length > 0 ? contentWords : allWords;
  if (checkWords.length === 0) return 0;
  const hayWords = new Set(`${title} ${orig}`.split(/\s+/).filter(Boolean));
  let matched = 0;
  for (const w of checkWords) {
    if (hayWords.has(w) || title.includes(w) || orig.includes(w)) matched++;
  }
  if (matched === 0) return 0;
  const ratio = matched / checkWords.length;
  return ratio >= 0.7 ? Math.round(55 + ratio * 25) : Math.round(ratio * 45);
}

export async function handleTmdbInstantFetch(
  query: string,
  options?: {
    allowFallback?: boolean;
    mediaType?: 'movie' | 'tv' | 'multi';
    language?: 'en-US' | 'hi-IN';
  }
): Promise<TmdbInstantResult | null> {
  const clean = query?.trim();
  if (!clean) return null;

  const mediaType = options?.mediaType || 'multi';
  const language = options?.language || 'en-US';
  const numericTmdbId = extractNumericTmdbId(clean);

  // Direct TMDB ID lookup (Movie / TV Show) with Hindi & English metadata support
  if (numericTmdbId) {
    const idCacheKey = `id:${numericTmdbId}:${mediaType}:${language}`;
    const cachedById = instantFetchCache.get(idCacheKey);
    if (isFresh(cachedById)) return cachedById.data;

    const typesToTry: Array<'movie' | 'tv'> =
      mediaType === 'movie'
        ? ['movie']
        : mediaType === 'tv'
          ? ['tv']
          : ['movie', 'tv'];

    for (const mType of typesToTry) {
      try {
        const res = await fetchUrlWithTimeout(
          `${TMDB_BASE_URL}/${mType}/${numericTmdbId}?api_key=${TMDB_API_KEY}&language=${language}&append_to_response=videos`,
          5500
        );
        if (!res.ok) continue;
        const data = await res.json();
        if (!data || !data.id) continue;

        let enData: any = null;
        if (language === 'hi-IN' && (!data.overview || !data.poster_path)) {
          try {
            const enRes = await fetchUrlWithTimeout(
              `${TMDB_BASE_URL}/${mType}/${numericTmdbId}?api_key=${TMDB_API_KEY}&language=en-US&append_to_response=videos`,
              5000
            );
            if (enRes.ok) enData = await enRes.json();
          } catch {
            // ignore fallback error
          }
        }

        const resolvedTitle =
          data.title ||
          data.name ||
          enData?.title ||
          enData?.name ||
          data.original_title ||
          data.original_name ||
          `TMDB #${numericTmdbId}`;
        const resolvedOverview = data.overview || enData?.overview || '';
        const posterPath = data.poster_path || enData?.poster_path;
        const backdropPath = data.backdrop_path || enData?.backdrop_path;
        const genresArr = Array.isArray(data.genres) && data.genres.length > 0 ? data.genres : enData?.genres || [];
        const genresStr = genresArr
          .map((g: any) => String(g?.name || '').trim())
          .filter(Boolean)
          .join(', ');
        const videosList: any[] = data?.videos?.results || enData?.videos?.results || [];
        const ytTrailer =
          videosList.find((v) => v.site === 'YouTube' && v.type === 'Trailer') ||
          videosList.find((v) => v.site === 'YouTube');

        const result: TmdbInstantResult = {
          title: resolvedTitle,
          overview: resolvedOverview,
          poster_url: posterPath ? `https://image.tmdb.org/t/p/w500${posterPath}` : '',
          backdrop_url: backdropPath
            ? `https://image.tmdb.org/t/p/w1280${backdropPath}`
            : posterPath
              ? `https://image.tmdb.org/t/p/w500${posterPath}`
              : '',
          year: (data.release_date || data.first_air_date || '').split('-')[0] || '2025',
          rating: data.vote_average ? Number(data.vote_average).toFixed(1) : '7.8',
          type: mType === 'tv' ? 'Series' : 'Movie',
          genres: genresStr || (mType === 'tv' ? 'TV Series, Drama' : 'Action, Movie'),
          trailerUrl: ytTrailer?.key ? `https://www.youtube.com/watch?v=${ytTrailer.key}` : '',
          tmdbId: Number(data.id),
          originalLanguage: data.original_language || 'en',
          totalSeasons: mType === 'tv' ? Number(data.number_of_seasons) || 1 : 1,
          totalEpisodes: mType === 'tv' ? Number(data.number_of_episodes) || 12 : 1,
        };
        instantFetchCache.set(idCacheKey, { data: result, timestamp: Date.now() });
        return result;
      } catch {
        // try next mediaType
      }
    }
    return null;
  }

  const cleanSearch = extractCleanSearchQuery(clean);
  if (!cleanSearch) return null;

  const key = `${cleanSearch.toLowerCase()}:${mediaType}:${language}:exact`;
  const cached = instantFetchCache.get(key);
  if (isFresh(cached)) return cached.data;

  // 1. Try server proxy endpoint on Web when default multi/en-US is used (APK goes straight to direct https://api.themoviedb.org/3)
  if (!isNativeCapacitorApk() && mediaType === 'multi' && language === 'en-US') {
    try {
      const proxyRes = await fetchUrlWithTimeout(
        resolveBackendApiUrl(`/api/tmdb/instant-fetch?query=${encodeURIComponent(cleanSearch)}`),
        3200
      );
      if (isValidJsonResponse(proxyRes)) {
        const data = await proxyRes.json();
        if (
          data.success &&
          (data.poster_url || data.title) &&
          doesTmdbCandidateMatchTitle([data.title], cleanSearch)
        ) {
          const result: TmdbInstantResult = {
            title: data.title || '',
            overview: data.overview || '',
            poster_url: data.poster_url || '',
            backdrop_url: data.backdrop_url || '',
            year: data.year || '2025',
            rating: data.rating || '4.8',
            type: data.type === 'Series' ? 'Series' : 'Movie',
            genres: data.genres || '',
            trailerUrl: data.trailerUrl || '',
            tmdbId: data.tmdbId,
            category: data.category,
            originalLanguage: data.originalLanguage,
          };
          instantFetchCache.set(key, { data: result, timestamp: Date.now() });
          return result;
        }
      }
    } catch {
      // Fallback cleanly to direct TMDB lookup
    }
  }

  // 2. Direct client TMDB API search with mediaType & language support
  try {
    const searchEndpoint = mediaType === 'movie' ? 'movie' : mediaType === 'tv' ? 'tv' : 'multi';
    const directRes = await fetchUrlWithTimeout(
      `${TMDB_BASE_URL}/search/${searchEndpoint}?api_key=${TMDB_API_KEY}&language=${language}&query=${encodeURIComponent(cleanSearch)}`,
      5500
    );
    if (directRes.ok) {
      const data = await directRes.json();
      const candidates = (data.results || [])
        .filter((r: any) => r && r.media_type !== 'person' && (r.poster_path || r.backdrop_path))
        .map((r: any) => ({
          item: r,
          titleMatches: doesTmdbCandidateMatchTitle(
            [r.title, r.name, r.original_title, r.original_name],
            cleanSearch
          ),
          score: scoreTmdbTitleRelevance(cleanSearch, r),
        }))
        .filter((entry: any) => entry.titleMatches || entry.score >= 60)
        .sort(
          (a: any, b: any) =>
            Number(b.titleMatches) - Number(a.titleMatches) || b.score - a.score
        );

      const item = candidates[0]?.item;
      if (item && (item.poster_path || item.title || item.name)) {
        const resolvedMediaType =
          mediaType === 'movie'
            ? 'movie'
            : mediaType === 'tv'
              ? 'tv'
              : item.media_type === 'tv'
                ? 'tv'
                : 'movie';
        let overviewText = item.overview || '';
        let totalSeasons = 1;
        let totalEpisodes = resolvedMediaType === 'tv' ? 12 : 1;

        if ((language === 'hi-IN' && !overviewText) || resolvedMediaType === 'tv') {
          try {
            const detailLang = language === 'hi-IN' && !overviewText ? 'en-US' : language;
            const detRes = await fetchUrlWithTimeout(
              `${TMDB_BASE_URL}/${resolvedMediaType}/${item.id}?api_key=${TMDB_API_KEY}&language=${detailLang}`,
              4500
            );
            if (detRes.ok) {
              const det = await detRes.json();
              if (!overviewText && det?.overview) overviewText = det.overview;
              if (resolvedMediaType === 'tv') {
                totalSeasons = Number(det?.number_of_seasons) || 1;
                totalEpisodes = Number(det?.number_of_episodes) || 12;
              }
            }
          } catch {
            // ignore detail enrichment error
          }
        }

        const genreIds: number[] = Array.isArray(item.genre_ids) ? item.genre_ids : [];
        const mappedGenres = genreIds.map((gid) => TMDB_CLIENT_GENRE_MAP[gid]).filter(Boolean).join(', ');

        const result: TmdbInstantResult = {
          title: item.title || item.name || '',
          overview: overviewText,
          poster_url: item.poster_path ? `https://image.tmdb.org/t/p/w500${item.poster_path}` : '',
          backdrop_url: item.backdrop_path
            ? `https://image.tmdb.org/t/p/w1280${item.backdrop_path}`
            : item.poster_path
              ? `https://image.tmdb.org/t/p/w500${item.poster_path}`
              : '',
          year: (item.release_date || item.first_air_date || '').split('-')[0] || '2025',
          rating: item.vote_average ? Number(item.vote_average).toFixed(1) : '7.8',
          type: resolvedMediaType === 'tv' ? 'Series' : 'Movie',
          genres: mappedGenres || undefined,
          tmdbId: item.id,
          originalLanguage: item.original_language || 'en',
          totalSeasons,
          totalEpisodes,
        };
        instantFetchCache.set(key, { data: result, timestamp: Date.now() });
        return result;
      }
    }
  } catch {
    // ignore network failure
  }

  return null;
}

const CUSTOM_ID_KEYWORD_HINTS: Array<{ match: RegExp; query: string; displayPrefix?: string }> = [
  { match: /episode[_\s-]*55|mond56869\/221/i, query: 'Black Clover', displayPrefix: 'Black Clover • Episode 55' },
  { match: /black[_\s-]*clover/i, query: 'Black Clover' },
  { match: /solo[_\s-]*leveling/i, query: 'Solo Leveling' },
  { match: /demon[_\s-]*slayer|kimetsu/i, query: 'Demon Slayer Kimetsu no Yaiba' },
  { match: /jujutsu|jjk/i, query: 'Jujutsu Kaisen' },
  { match: /one[_\s-]*piece/i, query: 'One Piece' },
  { match: /naruto/i, query: 'Naruto Shippuden' },
  { match: /bleach/i, query: 'Bleach' },
  { match: /attack[_\s-]*on[_\s-]*titan|shingeki/i, query: 'Attack on Titan' },
  { match: /chainsaw/i, query: 'Chainsaw Man' },
  { match: /death[_\s-]*note/i, query: 'Death Note' },
];

/**
 * Intelligently resolves an item's OWN TMDB poster_path, banner, tmdbId, and readable title.
 * NEVER injects a random/unrelated poster when no match exists (returning empty posterUrl instead
 * so the UI displays a dynamic per-title placeholder).
 */
export async function resolveSmartTmdbMetadata(
  item: {
    id: string;
    title?: string;
    originalTitle?: string;
    videoUrl?: string;
    posterUrl?: string;
    bannerUrl?: string;
    tmdbId?: number;
    type?: string;
  },
  options?: { excludeUrls?: Set<string>; forceFreshLookup?: boolean }
): Promise<SmartTmdbResolvedMeta | null> {
  const cacheKey = item.id || item.title || '';
  if (!cacheKey) return null;

  const excludeUrls = options?.excludeUrls;
  const isPosterExcluded = (url?: string) => {
    if (!url || !excludeUrls) return false;
    return excludeUrls.has(url.trim()) || excludeUrls.has(normalizePosterKey(url));
  };

  if (!options?.forceFreshLookup) {
    const existingCached = getCachedSmartTmdbMetadata(item.id, item.title);
    if (existingCached && !isPosterExcluded(existingCached.posterUrl)) {
      return existingCached;
    }
  }

  const inflight = !excludeUrls && !options?.forceFreshLookup ? smartResolvedInFlight.get(cacheKey) : undefined;
  if (inflight) return inflight;

  const task = (async (): Promise<SmartTmdbResolvedMeta | null> => {
    try {
      // 1. If item already has a tmdbId, fetch its OWN exact poster & backdrop from TMDB (title-verified to prevent movie/tv ID collisions)
      if (item.tmdbId && Number(item.tmdbId) > 0) {
        const isExplicitMovie =
          item.type === 'Movie' && !String(item.id || '').toLowerCase().startsWith('series-');
        const primaryType = isExplicitMovie ? 'movie' : 'tv';
        const fallbackType = primaryType === 'movie' ? 'tv' : 'movie';
        const hasTitleToCheck = Boolean(
          item.title &&
            item.title !== item.id &&
            !/^(?:ep(?:isode)?|vid(?:eo)?|clip|part|movie|file)[_\s-]*\d+$/i.test(item.title.trim())
        );
        for (const mediaType of [primaryType, fallbackType]) {
          const res = await fetchUrlWithTimeout(`${TMDB_BASE_URL}/${mediaType}/${item.tmdbId}?api_key=${TMDB_API_KEY}`, 5000);
          if (res.ok) {
            const data = await res.json();
            if (
              hasTitleToCheck &&
              !doesTmdbCandidateMatchTitle(
                [data?.title, data?.name, data?.original_title, data?.original_name],
                item.title!
              )
            ) {
              continue;
            }
            if (data?.poster_path) {
              const candidatePoster = `https://image.tmdb.org/t/p/w500${data.poster_path}`;
              if (!isPosterExcluded(candidatePoster)) {
                const meta: SmartTmdbResolvedMeta = {
                  title: item.title || data.title || data.name,
                  posterUrl: candidatePoster,
                  bannerUrl: data.backdrop_path
                    ? `https://image.tmdb.org/t/p/w1280${data.backdrop_path}`
                    : candidatePoster,
                  tmdbId: Number(item.tmdbId),
                  description: data.overview || undefined,
                  rating: data.vote_average ? Number((data.vote_average / 2).toFixed(1)) : undefined,
                  releaseYear: Number((data.release_date || data.first_air_date || '').split('-')[0]) || undefined,
                  type: mediaType === 'tv' ? 'TV Series' : 'Movie',
                  ts: Date.now(),
                };
                writeSmartCacheEntry(item.id, meta);
                return meta;
              }
            }
          }
        }
      }

      // 2. Check Telegram metadata for generic IDs like episode_55 or t.me links
      let searchCandidate = (item.title || item.id || '').trim();
      let preferredTitle: string | undefined;

      const isGenericCodeTitle =
        /^(?:ep(?:isode)?|vid(?:eo)?|clip|part|movie|file)[_\s-]*\d+$/i.test(searchCandidate) ||
        searchCandidate === item.id;

      if (item.videoUrl && /(?:t\.me|telegram\.me)\//i.test(item.videoUrl) && isGenericCodeTitle) {
        try {
          const tgRes = await fetchUrlWithTimeout(
            resolveBackendApiUrl(`/api/telegram/meta?url=${encodeURIComponent(item.videoUrl)}`),
            3200
          );
          if (isValidJsonResponse(tgRes)) {
            const tgData = await tgRes.json();
            const tgText = `${tgData?.text || ''} ${tgData?.authorName || ''}`.trim();
            if (tgText && tgText.length >= 3) {
              const firstWords = tgText
                .replace(/https?:\/\/\S+/gi, '')
                .replace(/[@#]\S+/g, '')
                .replace(/\b(?:hindi|dub|sub|dual|audio|hd|1080p|720p|480p|episode\s*\d+|ep\s*\d+)\b/gi, ' ')
                .replace(/[•|]+/g, ' ')
                .replace(/\s+/g, ' ')
                .trim();
              if (firstWords.length >= 3) {
                searchCandidate = firstWords.split(' ').slice(0, 4).join(' ');
                const epMatch = item.id.match(/(\d+)/);
                preferredTitle = epMatch ? `${searchCandidate} • Episode ${epMatch[1]}` : searchCandidate;
              }
            }
          }
        } catch {
          // ignore Telegram meta timeout
        }
      }

      // 3. Check smart keyword hints (e.g., episode_55 / mond56869 -> Black Clover)
      const combinedHintSource = `${item.id} ${item.title || ''} ${item.videoUrl || ''} ${searchCandidate}`;
      for (const hint of CUSTOM_ID_KEYWORD_HINTS) {
        if (hint.match.test(combinedHintSource)) {
          searchCandidate = hint.query;
          if (!preferredTitle && hint.displayPrefix && isGenericCodeTitle) {
            preferredTitle = hint.displayPrefix;
          }
          break;
        }
      }

      // 4. Clean underscores/dashes and search TMDB strictly matching Movie vs TV Series for THIS title
      const cleanedQuery = extractCleanSearchQuery(searchCandidate);
      if (!cleanedQuery) {
        // Generic code without recognizable title -> no TMDB match; dynamic per-title placeholder will render cleanly
        return null;
      }

      const idLower = String(item.id || '').toLowerCase();
      const typeLower = String(item.type || '').toLowerCase();
      const preferredMediaType: 'movie' | 'tv' | 'multi' =
        idLower.startsWith('tmdb-tv-') || idLower.startsWith('series-') || typeLower.includes('series') || typeLower === 'tv'
          ? 'tv'
          : idLower.startsWith('tmdb-anime-movie-') || idLower.startsWith('tmdb-movie-') || typeLower === 'movie'
            ? 'movie'
            : 'multi';

      const tmdbHit =
        (await handleTmdbInstantFetch(cleanedQuery, { mediaType: preferredMediaType })) ||
        (preferredMediaType !== 'multi' ? await handleTmdbInstantFetch(cleanedQuery, { mediaType: 'multi' }) : null);
      if (tmdbHit && tmdbHit.poster_url && !isPosterExcluded(tmdbHit.poster_url)) {
        const meta: SmartTmdbResolvedMeta = {
          title:
            preferredTitle ||
            (isGenericCodeTitle && tmdbHit.title
              ? `${tmdbHit.title} (${item.id})`
              : item.title || tmdbHit.title),
          posterUrl: tmdbHit.poster_url,
          bannerUrl: tmdbHit.backdrop_url || tmdbHit.poster_url,
          tmdbId: tmdbHit.tmdbId,
          description: tmdbHit.overview || undefined,
          rating: tmdbHit.rating
            ? Math.min(5, Math.max(3.5, Number((Number(tmdbHit.rating) / 2).toFixed(1))))
            : undefined,
          releaseYear: Number(tmdbHit.year) || undefined,
          genres: tmdbHit.genres ? tmdbHit.genres.split(',').map((g) => g.trim()).filter(Boolean) : undefined,
          type: tmdbHit.type === 'Series' ? 'TV Series' : 'Movie',
          ts: Date.now(),
        };
        writeSmartCacheEntry(item.id, meta);
        return meta;
      }

      // 5. Secondary Jikan API fallback for anime titles when TMDB cannot supply a non-excluded poster
      const looksLikeAnimeQuery =
        idLower.includes('anime') ||
        typeLower.includes('anime') ||
        /\b(?:demon slayer|kimetsu|jujutsu|naruto|dragon ball|one piece|suzume|your name|gachiakuta|sakamoto|kaiju|dandadan|dan da dan|wind breaker|ninja kamui|shin-?chan|solo leveling|bleach|black clover|spirited away|howl|chainsaw|attack on titan|haikyu|blue lock|frieren)\b/i.test(
          cleanedQuery
        );
      if (looksLikeAnimeQuery) {
        try {
          const jRes = await fetchUrlWithTimeout(
            `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(cleanedQuery)}&limit=1`,
            4200
          );
          if (jRes.ok) {
            const jJson = await jRes.json();
            const jTop = Array.isArray(jJson?.data) ? jJson.data[0] : null;
            const jImg =
              jTop?.images?.jpg?.large_image_url ||
              jTop?.images?.webp?.large_image_url ||
              jTop?.images?.jpg?.image_url ||
              '';
            if (jImg && !isPosterExcluded(jImg)) {
              const meta: SmartTmdbResolvedMeta = {
                title: item.title || jTop?.title_english || jTop?.title,
                posterUrl: jImg,
                bannerUrl: jImg,
                description: jTop?.synopsis || undefined,
                ts: Date.now(),
              };
              writeSmartCacheEntry(item.id, meta);
              return meta;
            }
          }
        } catch {
          // ignore Jikan fallback errors
        }
      }

      return null;
    } catch {
      return null;
    }
  })().finally(() => {
    if (!excludeUrls && !options?.forceFreshLookup) {
      smartResolvedInFlight.delete(cacheKey);
    }
  });

  if (!excludeUrls && !options?.forceFreshLookup) {
    smartResolvedInFlight.set(cacheKey, task);
  }
  return task;
}

/**
 * Detects anomalous repeated posters across unrelated titles AND individually resolves each item's
 * own TMDB `poster_path` (clearing corrupted repeated posters so dynamic per-title placeholders render
 * instead of showing "Aashiqui 2" or any single recycled image everywhere).
 */
export async function enrichCatalogWithTmdbPosters(items: Anime[]): Promise<{
  updatedList: Anime[];
  changed: boolean;
}> {
  if (!Array.isArray(items) || items.length === 0) {
    return { updatedList: items, changed: false };
  }

  purgeStaleTmdbCaches();
  let changed = false;

  // Step A: Count how many distinct normalized titles share each poster URL
  const posterToTitles = new Map<string, Set<string>>();
  for (const item of items) {
    const normPoster = normalizePosterKey(item.posterUrl);
    if (!normPoster || isBrokenOrGenericPoster(item.posterUrl, item.title)) continue;
    const baseTitle = (item.title || item.id || '')
      .toLowerCase()
      .replace(/•.*$/, '')
      .replace(/\s*\([^)]*\)/g, '')
      .trim();
    if (!posterToTitles.has(normPoster)) {
      posterToTitles.set(normPoster, new Set());
    }
    posterToTitles.get(normPoster)!.add(baseTitle);
  }

  // Any poster URL assigned to >= 2 completely different titles is a repeated-poster glitch!
  const corruptedRepeatedPosters = new Set<string>();
  posterToTitles.forEach((titlesSet, posterKey) => {
    if (titlesSet.size >= 2) {
      corruptedRepeatedPosters.add(posterKey);
    }
  });

  const targetIds = new Set<string>();
  const cleanedItems = items.map((item) => {
    const rawPoster =
      item.posterUrl ||
      (item as any).poster_url ||
      ((item as any).poster_path ? buildTmdbPosterUrl((item as any).poster_path, 'w500') : '');
    const normPoster = normalizePosterKey(rawPoster);
    const broken = isBrokenOrGenericPoster(rawPoster, item.title);
    const isCorruptedRepeat = Boolean(normPoster && corruptedRepeatedPosters.has(normPoster));

    if (broken || isCorruptedRepeat || !item.tmdbId) {
      targetIds.add(item.id);
    }

    if (isCorruptedRepeat || broken) {
      if (item.posterUrl) {
        clearSmartCacheEntry(item.id, item.title);
        changed = true;
      }
      const bannerCorrupt =
        isBrokenOrGenericPoster(item.bannerUrl, item.title) ||
        Boolean(item.bannerUrl && corruptedRepeatedPosters.has(normalizePosterKey(item.bannerUrl)));
      return {
        ...item,
        posterUrl: '',
        bannerUrl: bannerCorrupt ? '' : item.bannerUrl,
      };
    }

    return rawPoster && rawPoster !== item.posterUrl ? { ...item, posterUrl: rawPoster } : item;
  });

  if (targetIds.size === 0) {
    return { updatedList: cleanedItems, changed };
  }

  const enrichedMap = new Map<string, SmartTmdbResolvedMeta>();
  const targetItems = cleanedItems.filter((i) => targetIds.has(i.id));

  // Resolve each target item INDIVIDUALLY using its own tmdbId/title (excluding corrupted repeated URLs)
  const BATCH_SIZE = 6;
  for (let start = 0; start < targetItems.length; start += BATCH_SIZE) {
    const batch = targetItems.slice(start, start + BATCH_SIZE);
    const results = await Promise.all(
      batch.map(async (item) => {
        const meta = await resolveSmartTmdbMetadata(
          {
            id: item.id,
            title: item.title,
            originalTitle: item.originalTitle,
            videoUrl: item.videoUrl,
            posterUrl: item.posterUrl,
            bannerUrl: item.bannerUrl,
            tmdbId: item.tmdbId,
            type: item.type,
          },
          {
            excludeUrls: corruptedRepeatedPosters,
            forceFreshLookup: !item.posterUrl,
          }
        );
        return { item, meta };
      })
    );

    for (const { item, meta } of results) {
      if (!meta || !meta.posterUrl) continue;
      enrichedMap.set(item.id, meta);
    }
  }

  const updatedList = cleanedItems.map((item) => {
    const meta = enrichedMap.get(item.id);
    if (!meta) return item;

    const currentValid =
      Boolean(item.posterUrl) &&
      !isBrokenOrGenericPoster(item.posterUrl, item.title) &&
      !corruptedRepeatedPosters.has(normalizePosterKey(item.posterUrl));

    const nextPoster = currentValid ? item.posterUrl : meta.posterUrl;
    const nextBanner =
      item.bannerUrl && !isBrokenOrGenericPoster(item.bannerUrl, item.title)
        ? item.bannerUrl
        : meta.bannerUrl || nextPoster;

    const isRawIdTitle =
      item.title === item.id ||
      /^(?:ep(?:isode)?|vid(?:eo)?|clip|part|movie|file)[_\s-]*\d+$/i.test(item.title || '');
    const nextTitle = isRawIdTitle && meta.title ? meta.title : item.title;
    const nextTmdbId = item.tmdbId || meta.tmdbId;

    if (
      nextPoster !== item.posterUrl ||
      nextBanner !== item.bannerUrl ||
      nextTitle !== item.title ||
      nextTmdbId !== item.tmdbId
    ) {
      changed = true;
      return {
        ...item,
        title: nextTitle,
        originalTitle: item.originalTitle || item.id,
        posterUrl: nextPoster,
        bannerUrl: nextBanner,
        tmdbId: nextTmdbId,
        description:
          item.description && !item.description.startsWith('Telegram Direct Stream') && !item.description.startsWith('Stream:')
            ? item.description
            : meta.description || item.description,
      };
    }
    return item;
  });

  return { updatedList, changed };
}

function normalizeCreditsSearchTitle(title: string): string {
  return (title || '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((?:[^)]*\b(?:hindi|dub|dubbed|sub|tamil|telugu|full\s*movie|hd|4k)\b[^)]*)\)/gi, ' ')
    .replace(/\s*[|｜].*$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function resolveKnownTmdbIdForCredits(
  cleanTitleLower: string,
  isMovie: boolean = true,
  tmdbId?: number
): number {
  const explicit = Number(tmdbId) > 0 ? Number(tmdbId) : 0;
  if (explicit > 0) return explicit;
  if (!cleanTitleLower) return 0;
  const stripped = cleanTitleLower
    .replace(/\b(?:season\s*\d+|s\d+|part\s*\d+|cour\s*\d+|episode\s*\d+|ep\.?\s*\d+)\b/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (isMovie) {
    return (
      KNOWN_MOVIE_TMDB_IDS[cleanTitleLower] ||
      KNOWN_MOVIE_TMDB_IDS[stripped] ||
      KNOWN_TV_TMDB_IDS[cleanTitleLower] ||
      KNOWN_TV_TMDB_IDS[stripped] ||
      0
    );
  }
  return (
    KNOWN_TV_TMDB_IDS[cleanTitleLower] ||
    KNOWN_TV_TMDB_IDS[stripped] ||
    KNOWN_MOVIE_TMDB_IDS[cleanTitleLower] ||
    KNOWN_MOVIE_TMDB_IDS[stripped] ||
    0
  );
}

const PRESEEDED_SOLO_LEVELING_CREDITS: TmdbCreditsResult = {
  tmdbId: 127532,
  mediaType: 'tv',
  directorName: 'Shunsuke Nakashige',
  starcastNames: [
    'Taito Ban',
    'Genta Nakamura',
    'Haruna Mikawa',
    'Reina Ueda',
    'Daisuke Hirakawa',
    'Hiroki Touchi',
    'Banjo Ginga',
    'Makoto Furukawa',
  ],
  overview:
    'They say whatever doesn’t kill you makes you stronger, but that’s not the case for the world’s weakest hunter Sung Jinwoo. After being brutally slaughtered by monsters in a high-ranking dungeon, Jinwoo came back with the System, a program only he could see, that’s leveling him up in every way.',
  voteAverage: 8.6,
  runtimeMinutes: 24,
  releaseYear: 2024,
  genres: ['Action & Adventure', 'Animation', 'Sci-Fi & Fantasy'],
  posterUrl: 'https://image.tmdb.org/t/p/w500/geCRueV3ElhRTr0xtJuEWJt6dJ1.jpg',
  backdropUrl: 'https://image.tmdb.org/t/p/w780/odVlTMqPPiMksmxpN9cCbPCjUPP.jpg',
  studios: ['A-1 Pictures'],
  cast: [
    {
      id: 2563954,
      name: 'Taito Ban',
      character: 'Shun Mizushino (voice)',
      profileUrl: 'https://image.tmdb.org/t/p/w185/pSExEOVmjAujKUyJJJSxC1WEzOM.jpg',
      hasRealPhoto: true,
    },
    {
      id: 3067608,
      name: 'Genta Nakamura',
      character: 'Kenta Morobishi (voice)',
      profileUrl: 'https://image.tmdb.org/t/p/w185/bl3pu2fsaNfHqnZQSDugY4V1CE0.jpg',
      hasRealPhoto: true,
    },
    {
      id: 3440615,
      name: 'Haruna Mikawa',
      character: 'Aoi Mizushino (voice)',
      profileUrl: 'https://image.tmdb.org/t/p/w185/nsrFjmDDzo4FDMhxyvuVk4mPEH3.jpg',
      hasRealPhoto: true,
    },
    {
      id: 1325025,
      name: 'Reina Ueda',
      character: 'Shizuku Kousaka (voice)',
      profileUrl: 'https://image.tmdb.org/t/p/w185/2WV61uVU7y6XGYqNHLMpP0sApdu.jpg',
      hasRealPhoto: true,
    },
    {
      id: 90569,
      name: 'Daisuke Hirakawa',
      character: 'Shin Mogami (voice)',
      profileUrl: 'https://image.tmdb.org/t/p/w185/8uDi5NxFdxFvfVyo4n5CeOSLWEf.jpg',
      hasRealPhoto: true,
    },
    {
      id: 81856,
      name: 'Hiroki Touchi',
      character: 'Taiga Shirakawa (voice)',
      profileUrl: 'https://image.tmdb.org/t/p/w185/bU2vogWmnTWiQEwUADWlnBqAPhJ.jpg',
      hasRealPhoto: true,
    },
    {
      id: 553362,
      name: 'Banjo Ginga',
      character: 'Kiyoomi Goto (voice)',
      profileUrl: 'https://image.tmdb.org/t/p/w185/qiXnKaZheMiVyA1U2mX9tPdNA3T.jpg',
      hasRealPhoto: true,
    },
    {
      id: 1252998,
      name: 'Makoto Furukawa',
      character: 'Akira Inukai (voice)',
      profileUrl: 'https://image.tmdb.org/t/p/w185/inLmBZhrqXeE9wlViyK28ocKJSw.jpg',
      hasRealPhoto: true,
    },
  ],
  crewMembers: [
    {
      id: 'tmdb-crew-shunsuke-nakashige-director',
      name: 'Shunsuke Nakashige',
      character: 'Director',
      profileUrl: '',
      hasRealPhoto: false,
      isDirector: true,
    },
    {
      id: 'tmdb-crew-hiroyuki-sawano-music',
      name: 'Hiroyuki Sawano',
      character: 'Original Music Composer',
      profileUrl: 'https://image.tmdb.org/t/p/w185/4c1k5C4aK7t1V2U1x3R6x5C6k1.jpg',
      hasRealPhoto: false,
    },
  ],
};

const PRESEEDED_COSMIC_PRINCESS_KAGUYA_CREDITS: TmdbCreditsResult = {
  tmdbId: 1575337,
  mediaType: 'movie',
  directorName: 'Shingo Yamashita',
  starcastNames: [
    'Yuko Natsuyoshi',
    'Anna Nagase',
    'Saori Hayami',
    'Miyu Irino',
    'Yuma Uchida',
    'Yoshitsugu Matsuoka',
    'Yoshino Aoyama',
    'Konomi Kohara',
  ],
  voteAverage: 8.4,
  runtimeMinutes: 141,
  releaseYear: 2026,
  genres: ['Animation', 'Music', 'Sci-Fi & Fantasy'],
  studios: ['Studio Colorido', 'Studio Chromato'],
  cast: [
    {
      id: 2407519,
      name: 'Yuko Natsuyoshi',
      character: 'Kaguya',
      profileUrl: 'https://image.tmdb.org/t/p/w185/62JhZDG70JAzht71e1B0Y7Ny14r.jpg',
      hasRealPhoto: true,
    },
    {
      id: 2925190,
      name: 'Anna Nagase',
      character: 'Iroha Sakayori',
      profileUrl: 'https://image.tmdb.org/t/p/w185/heDlgzYufLmyYdlLoiwXeJDiX8H.jpg',
      hasRealPhoto: true,
    },
    {
      id: 221773,
      name: 'Saori Hayami',
      character: 'Yachiyo Runami',
      profileUrl: 'https://image.tmdb.org/t/p/w185/gLv9lO7dlUbIsmyJUvgegqAAXki.jpg',
      hasRealPhoto: true,
    },
    {
      id: 19588,
      name: 'Miyu Irino',
      character: 'Akira Mikado',
      profileUrl: 'https://image.tmdb.org/t/p/w185/8qEEhHUObNvGQr4e6eqLu5z4qTz.jpg',
      hasRealPhoto: true,
    },
    {
      id: 1383709,
      name: 'Yuma Uchida',
      character: 'Rai Komazawa',
      profileUrl: 'https://image.tmdb.org/t/p/w185/2otstbLfQ7MXuFt1X8MFOb4OIgd.jpg',
      hasRealPhoto: true,
    },
    {
      id: 1164931,
      name: 'Yoshitsugu Matsuoka',
      character: 'Noi Komazawa',
      profileUrl: 'https://image.tmdb.org/t/p/w185/ugDwdWEXnmv43jcbnfAi4XwiQ8C.jpg',
      hasRealPhoto: true,
    },
    {
      id: 1505832,
      name: 'Yoshino Aoyama',
      character: 'Roka Ayatsumugi',
      profileUrl: 'https://image.tmdb.org/t/p/w185/yPOprcT7tPKR3p79RMYtogTEXGr.jpg',
      hasRealPhoto: true,
    },
    {
      id: 1785966,
      name: 'Konomi Kohara',
      character: 'Mami Isayama',
      profileUrl: 'https://image.tmdb.org/t/p/w185/3wjTzpJpBiTkLexdMmo9a3wfgRT.jpg',
      hasRealPhoto: true,
    },
  ],
  crewMembers: [],
};

let hasPrewarmedSeededPortraits = false;
function ensureSeededPortraitsPrewarmed(): void {
  if (hasPrewarmedSeededPortraits || typeof window === 'undefined' || typeof Image === 'undefined') return;
  hasPrewarmedSeededPortraits = true;
  const members = [
    ...(PRESEEDED_SOLO_LEVELING_CREDITS.cast || []),
    ...(PRESEEDED_COSMIC_PRINCESS_KAGUYA_CREDITS.cast || []),
  ];
  for (const member of members) {
    if (!member.profileUrl) continue;
    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    img.decoding = 'async';
    img.fetchPriority = 'high';
    img.src = member.profileUrl;
  }
}

if (typeof window !== 'undefined') {
  window.setTimeout(() => ensureSeededPortraitsPrewarmed(), 40);
}

function buildCreditsCacheKey(title: string, isMovie: boolean = true, tmdbId?: number): {
  cleanSearchTitle: string;
  resolvedNumericId: number;
  cacheKey: string;
  titleOnlyKey: string;
  altTitleOnlyKey: string;
  idOnlyKey: string;
  altIdOnlyKey: string;
} {
  const cleanSearchTitle = normalizeCreditsSearchTitle(title);
  const titleLower = cleanSearchTitle.toLowerCase();
  const numericId = resolveKnownTmdbIdForCredits(titleLower, isMovie, tmdbId);
  return {
    cleanSearchTitle,
    resolvedNumericId: numericId,
    cacheKey: `${isMovie ? 'm' : 't'}:${numericId || ''}:${titleLower}:v4`,
    titleOnlyKey: titleLower ? `${isMovie ? 'm' : 't'}::${titleLower}:v4` : '',
    altTitleOnlyKey: titleLower ? `${!isMovie ? 'm' : 't'}::${titleLower}:v4` : '',
    idOnlyKey: numericId ? `${isMovie ? 'mid' : 'tid'}:${numericId}` : '',
    altIdOnlyKey: numericId ? `${!isMovie ? 'mid' : 'tid'}:${numericId}` : '',
  };
}

export function getCachedTmdbCredits(
  title: string,
  isMovie: boolean = true,
  tmdbId?: number
): TmdbCreditsResult | null {
  hydrateCreditsL2Once();
  const { cleanSearchTitle, resolvedNumericId, cacheKey, titleOnlyKey, altTitleOnlyKey, idOnlyKey, altIdOnlyKey } =
    buildCreditsCacheKey(title, isMovie, tmdbId);

  const candidates = [
    creditsCache.get(cacheKey),
    idOnlyKey ? creditsCache.get(idOnlyKey) : undefined,
    titleOnlyKey ? creditsCache.get(titleOnlyKey) : undefined,
    altIdOnlyKey ? creditsCache.get(altIdOnlyKey) : undefined,
    resolvedNumericId ? creditsCache.get(buildCreditsCacheKey(title, !isMovie, resolvedNumericId).cacheKey) : undefined,
    !resolvedNumericId && altTitleOnlyKey ? creditsCache.get(altTitleOnlyKey) : undefined,
  ];

  for (const entry of candidates) {
    if (entry?.data && Date.now() - entry.timestamp < CREDITS_L2_TTL_MS) {
      return entry.data;
    }
  }

  if (
    resolvedNumericId === 127532 ||
    /\bsolo\s+leveling\b/i.test(cleanSearchTitle)
  ) {
    ensureSeededPortraitsPrewarmed();
    return PRESEEDED_SOLO_LEVELING_CREDITS;
  }

  if (
    resolvedNumericId === 1575337 ||
    /\bcosmic\s+princess\s+kaguya\b/i.test(cleanSearchTitle)
  ) {
    ensureSeededPortraitsPrewarmed();
    return PRESEEDED_COSMIC_PRINCESS_KAGUYA_CREDITS;
  }

  return null;
}

function prewarmCastPortraitsFromResult(res: TmdbCreditsResult | null, maxPortraits = 8): void {
  if (!res || typeof window === 'undefined' || typeof Image === 'undefined') return;
  const urls: string[] = [];
  for (const c of (res.cast || []).slice(0, maxPortraits)) {
    if (c.hasRealPhoto && c.profileUrl) urls.push(c.profileUrl);
  }
  for (const crew of (res.crewMembers || []).slice(0, 3)) {
    if (crew.hasRealPhoto && crew.profileUrl) urls.push(crew.profileUrl);
  }
  for (let i = 0; i < urls.length; i++) {
    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    img.decoding = 'async';
    img.fetchPriority = i < 6 ? 'high' : 'auto';
    img.src = urls[i];
  }
}

export function prewarmTmdbCredits(
  title: string,
  isMovie: boolean = true,
  tmdbId?: number,
  options?: { background?: boolean }
): void {
  if (!title && !tmdbId) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  const existing = getCachedTmdbCredits(title, isMovie, tmdbId);
  if (existing) {
    prewarmCastPortraitsFromResult(existing, 6);
    return;
  }
  void fetchTmdbCredits(title, isMovie, tmdbId, {
    background: options?.background ?? true,
  }).then((res) => {
    prewarmCastPortraitsFromResult(res, 8);
  });
}

export function inferIsMovieForCredits(item?: {
  type?: string;
  title?: string;
  originalTitle?: string;
  totalSeasons?: number;
  totalEpisodes?: number;
  youtubePlaylistId?: string;
  id?: string;
} | null): boolean {
  if (!item) return true;
  const rt = String(item.type || '').trim().toLowerCase();
  const rawTitle = `${item.title || ''} ${item.originalTitle || ''}`;
  const hasSeriesMarker =
    /\b(?:season\s*\d+|episode\s*\d+|ep\.?\s*\d+|s\d{1,2}\s*e\d{1,3})\b/i.test(rawTitle) ||
    Boolean(item.youtubePlaylistId) ||
    Number(item.totalSeasons || 0) > 1 ||
    Number(item.totalEpisodes || 0) > 1 ||
    String(item.id || '').toLowerCase().startsWith('series-') ||
    String(item.id || '').toLowerCase().startsWith('tmdb-tv-');
  if (hasSeriesMarker) return false;
  if (
    rt === 'tv series' ||
    rt === 'web series' ||
    rt === 'webseries' ||
    rt === 'anime series' ||
    rt === 'series' ||
    rt === 'tv' ||
    rt === 'anime' ||
    rt === 'ova' ||
    rt === 'ona' ||
    rt === 'special' ||
    rt === 'show' ||
    rt === 'kdrama' ||
    rt === 'k-drama'
  ) {
    return false;
  }
  return true;
}

export async function prefetchTmdbCreditsBatch(
  items: Array<{
    id?: string;
    title?: string;
    originalTitle?: string;
    type?: string;
    tmdbId?: number;
    totalSeasons?: number;
    totalEpisodes?: number;
    youtubePlaylistId?: string;
  }>,
  options?: { maxCount?: number; concurrency?: number; signal?: AbortSignal }
): Promise<void> {
  if (!Array.isArray(items) || items.length === 0) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  const maxCount = Math.max(1, options?.maxCount ?? 18);
  const concurrency = Math.max(1, Math.min(4, options?.concurrency ?? 3));
  const queue: Array<{ title: string; isMovie: boolean; tmdbId?: number }> = [];
  const seenKeys = new Set<string>();

  for (const item of items) {
    if (queue.length >= maxCount) break;
    const rawTitle = String(item?.title || item?.originalTitle || '').trim();
    const cleanTitle = normalizeCreditsSearchTitle(rawTitle);
    const tmdbId = Number(item?.tmdbId) > 0 ? Number(item?.tmdbId) : undefined;
    if (!cleanTitle && !tmdbId) continue;
    const isMovie = inferIsMovieForCredits(item);
    const dedupKey = `${isMovie ? 'm' : 't'}:${tmdbId || cleanTitle.toLowerCase()}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);
    if (getCachedTmdbCredits(cleanTitle, isMovie, tmdbId)) continue;
    queue.push({ title: cleanTitle, isMovie, tmdbId });
  }

  if (queue.length === 0) return;

  let cursor = 0;
  const runWorker = async () => {
    while (cursor < queue.length) {
      if (options?.signal?.aborted) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const job = queue[cursor++];
      if (!job) return;
      try {
        const res = await fetchTmdbCredits(job.title, job.isMovie, job.tmdbId, {
          background: true,
        });
        if (!options?.signal?.aborted) {
          prewarmCastPortraitsFromResult(res, 6);
        }
      } catch {
        // ignore background prefetch failures cleanly
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, () => runWorker()));
}

// Fetch Cast (up to 20 with character names), Director, Producer, Runtime, Rating, Genres, Trailer & Similar from TMDB API (cached)
export async function fetchTmdbCredits(
  title: string,
  isMovie: boolean = true,
  tmdbId?: number,
  options?: { background?: boolean }
): Promise<TmdbCreditsResult | null> {
  const { cleanSearchTitle, resolvedNumericId, cacheKey, idOnlyKey, titleOnlyKey } = buildCreditsCacheKey(
    title,
    isMovie,
    tmdbId
  );
  const existingCached = getCachedTmdbCredits(title, isMovie, tmdbId);
  if (
    existingCached &&
    existingCached !== PRESEEDED_SOLO_LEVELING_CREDITS &&
    existingCached !== PRESEEDED_COSMIC_PRINCESS_KAGUYA_CREDITS
  ) {
    return existingCached;
  }

  const existingInFlight =
    creditsInFlight.get(cacheKey) ||
    (idOnlyKey ? creditsInFlight.get(idOnlyKey) : undefined) ||
    (titleOnlyKey ? creditsInFlight.get(titleOnlyKey) : undefined);
  if (existingInFlight) return existingInFlight;

  const pending = (async (): Promise<TmdbCreditsResult | null> => {
  try {
    let resolvedId = resolvedNumericId || tmdbId;
    let mediaType: 'movie' | 'tv' = isMovie ? 'movie' : 'tv';
    let matchedOverview = '';
    let detailsData: any = null;

    const fetchTmdbJsonRace = async (pathAndQuery: string, timeoutMs = 3400): Promise<any | null> => {
      const normalized = pathAndQuery.startsWith('/') ? pathAndQuery : `/${pathAndQuery}`;
      const urls = [`${TMDB_BASE_URL}${normalized}`, `${TMDB_ALT_BASE_URL}${normalized}`];
      const controllers = urls.map(() => new AbortController());
      let settled = false;

      const attemptHost = async (url: string, idx: number): Promise<any> => {
        const ctrl = controllers[idx];
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
          const res = await fetch(url, { signal: ctrl.signal });
          if (res.status === 404) {
            return { __notFound: true };
          }
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = await res.json();
          if (!data || typeof data !== 'object') throw new Error('Invalid JSON');
          return data;
        } finally {
          clearTimeout(timer);
        }
      };

      try {
        const winner = await Promise.any(urls.map((u, i) => attemptHost(u, i)));
        settled = true;
        controllers.forEach((c) => {
          try {
            c.abort();
          } catch {
            // ignore
          }
        });
        if (winner && (winner as any).__notFound) return null;
        return winner;
      } catch {
        if (!settled) {
          controllers.forEach((c) => {
            try {
              c.abort();
            } catch {
              // ignore
            }
          });
        }
        return null;
      }
    };

    const isVerifiedDetailsForTitle = (d: any): boolean => {
      if (!d) return false;
      if (!cleanSearchTitle) return true;
      return doesTmdbCandidateMatchTitle(
        [d.name, d.title, d.original_name, d.original_title],
        cleanSearchTitle
      );
    };

    const fetchDetailsJson = async (mType: 'movie' | 'tv', idNum: number): Promise<any | null> => {
      const appendList =
        mType === 'tv'
          ? 'credits,aggregate_credits,videos,similar,images'
          : 'credits,videos,similar,images';
      return fetchTmdbJsonRace(
        `/${mType}/${idNum}?api_key=${TMDB_API_KEY}&append_to_response=${appendList}&include_image_language=en,hi,ja,null`,
        4500
      );
    };

    const searchVerifiedTmdbId = async (): Promise<{ id: number; mType: 'movie' | 'tv'; overview: string } | null> => {
      if (!cleanSearchTitle) return null;
      const pickBestTitleMatch = (hits: any[]) => {
        const candidates = hits
          .filter((r: any) => r && r.id)
          .map((r: any) => {
            const titleMatch = doesTmdbCandidateMatchTitle(
              [r.name, r.title, r.original_name, r.original_title],
              cleanSearchTitle
            );
            const relScore = scoreTmdbTitleRelevance(cleanSearchTitle, r);
            return { row: r, titleMatch, relScore };
          })
          .filter((entry) => entry.titleMatch || entry.relScore >= 65)
          .sort(
            (a, b) =>
              Number(b.titleMatch) - Number(a.titleMatch) ||
              b.relScore - a.relScore ||
              (Number(b.row.popularity) || 0) - (Number(a.row.popularity) || 0)
          );
        return candidates[0]?.row || null;
      };

      const preferredEndpoint: 'movie' | 'tv' = isMovie ? 'movie' : 'tv';
      const prefData = await fetchTmdbJsonRace(
        `/search/${preferredEndpoint}?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(cleanSearchTitle)}`,
        4000
      );
      if (prefData) {
        const prefHits = (prefData.results || []).filter((r: any) => r && r.id);
        const matched = pickBestTitleMatch(prefHits);
        if (matched) {
          return {
            id: Number(matched.id),
            mType: preferredEndpoint,
            overview: typeof matched.overview === 'string' && matched.overview.trim().length > 20 ? matched.overview.trim() : '',
          };
        }
      }

      const searchData = await fetchTmdbJsonRace(
        `/search/multi?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(cleanSearchTitle)}`,
        4000
      );
      if (searchData) {
        const validHits = (searchData.results || []).filter(
          (r: any) => r && (r.media_type === 'movie' || r.media_type === 'tv')
        );
        const preferredHits = validHits.filter((r: any) => r.media_type === (isMovie ? 'movie' : 'tv'));
        const matched = pickBestTitleMatch(preferredHits) || pickBestTitleMatch(validHits);
        if (matched) {
          return {
            id: Number(matched.id),
            mType: matched.media_type === 'tv' ? 'tv' : 'movie',
            overview: typeof matched.overview === 'string' && matched.overview.trim().length > 20 ? matched.overview.trim() : '',
          };
        }
      }
      return null;
    };

    const tryProxyPath = async (): Promise<{ id: number; mType: 'movie' | 'tv'; data: any } | null> => {
      if (isNativeCapacitorApk() && !resolveBackendApiUrl('/api/tmdb/credits').startsWith('http')) {
        return null;
      }
      try {
        const params = new URLSearchParams();
        if (resolvedId && resolvedId > 0) params.set('tmdbId', String(resolvedId));
        params.set('mediaType', mediaType);
        if (cleanSearchTitle) params.set('title', cleanSearchTitle);
        const proxyUrl = resolveBackendApiUrl(`/api/tmdb/credits?${params.toString()}`);
        const proxyController = new AbortController();
        const proxyTimer = setTimeout(() => proxyController.abort(), 3500);
        try {
          const proxyRes = await fetch(proxyUrl, { signal: proxyController.signal });
          if (proxyRes.ok && isValidJsonResponse(proxyRes)) {
            const proxyJson = await proxyRes.json();
            if (proxyJson?.success && proxyJson?.details) {
              return {
                id: Number(proxyJson.tmdbId) || Number(resolvedId) || 0,
                mType: proxyJson.mediaType === 'tv' ? 'tv' : 'movie',
                data: proxyJson.details,
              };
            }
          }
        } finally {
          clearTimeout(proxyTimer);
        }
      } catch {
        // ignore proxy failure
      }
      return null;
    };

    const tryDirectPath = async (): Promise<{ id: number; mType: 'movie' | 'tv'; data: any; overview?: string } | null> => {
      let localId = resolvedId;
      let localType: 'movie' | 'tv' = mediaType;
      let localOverview = '';
      let localDetails: any = null;
      let unverifiedDirectFallback: { id: number; mType: 'movie' | 'tv'; data: any } | null = null;

      if (localId && localId > 0) {
        const candidateDetails = await fetchDetailsJson(localType, localId);
        if (isVerifiedDetailsForTitle(candidateDetails)) {
          localDetails = candidateDetails;
        } else {
          const otherType: 'movie' | 'tv' = localType === 'movie' ? 'tv' : 'movie';
          const altDetails = await fetchDetailsJson(otherType, localId);
          if (isVerifiedDetailsForTitle(altDetails)) {
            localType = otherType;
            localDetails = altDetails;
          } else {
            if (candidateDetails && (candidateDetails.title || candidateDetails.name)) {
              unverifiedDirectFallback = { id: localId, mType: localType, data: candidateDetails };
            }
            localId = undefined;
            localDetails = null;
          }
        }
      }

      if (!localId) {
        const searched = await searchVerifiedTmdbId();
        if (searched) {
          localId = searched.id;
          localType = searched.mType;
          localOverview = searched.overview;
          localDetails = await fetchDetailsJson(localType, localId);
        } else if (unverifiedDirectFallback) {
          localId = unverifiedDirectFallback.id;
          localType = unverifiedDirectFallback.mType;
          localDetails = unverifiedDirectFallback.data;
        } else {
          return null;
        }
      }

      if (!localId || !localDetails) return null;
      if (!unverifiedDirectFallback && !isVerifiedDetailsForTitle(localDetails)) {
        return null;
      }
      return { id: localId, mType: localType, data: localDetails, overview: localOverview };
    };

    // Race server proxy and direct multi-host TMDB (api.tmdb.org + api.themoviedb.org) in parallel
    // so whichever responds first with valid details wins immediately with zero 5s sequential stall.
    const proxyEligible =
      !isNativeCapacitorApk() || Boolean(resolveBackendApiUrl('/api/tmdb/credits').startsWith('http'));

    if (proxyEligible) {
      const firstWinner = await new Promise<{ id: number; mType: 'movie' | 'tv'; data: any; overview?: string } | null>(
        (resolve) => {
          let settled = false;
          let finishedCount = 0;
          const finish = (val: { id: number; mType: 'movie' | 'tv'; data: any; overview?: string } | null) => {
            finishedCount += 1;
            if (!settled && val && val.data) {
              settled = true;
              resolve(val);
            } else if (!settled && finishedCount >= 2) {
              settled = true;
              resolve(null);
            }
          };
          void tryProxyPath().then(finish).catch(() => finish(null));
          void tryDirectPath().then(finish).catch(() => finish(null));
        }
      );
      if (firstWinner) {
        resolvedId = firstWinner.id || resolvedId;
        mediaType = firstWinner.mType;
        detailsData = firstWinner.data;
        if (firstWinner.overview) matchedOverview = firstWinner.overview;
      }
    } else {
      const directWinner = await tryDirectPath();
      if (directWinner) {
        resolvedId = directWinner.id || resolvedId;
        mediaType = directWinner.mType;
        detailsData = directWinner.data;
        if (directWinner.overview) matchedOverview = directWinner.overview;
      }
    }

    if (!detailsData || !resolvedId) return null;

    let creditsData = detailsData?.credits;
    let aggregateCreditsData = detailsData?.aggregate_credits;
    const hasEmbeddedCast =
      (Array.isArray(creditsData?.cast) && creditsData.cast.length > 0) ||
      (Array.isArray(aggregateCreditsData?.cast) && aggregateCreditsData.cast.length > 0);
    if (!hasEmbeddedCast) {
      const fetchedCredits = await fetchTmdbJsonRace(
        `/${mediaType}/${resolvedId}/credits?api_key=${TMDB_API_KEY}`,
        4000
      );
      if (fetchedCredits) {
        creditsData = fetchedCredits;
      }
      if (
        mediaType === 'tv' &&
        (!Array.isArray(creditsData?.cast) || creditsData.cast.length === 0) &&
        (!Array.isArray(aggregateCreditsData?.cast) || aggregateCreditsData.cast.length === 0)
      ) {
        const fetchedAgg = await fetchTmdbJsonRace(
          `/tv/${resolvedId}/aggregate_credits?api_key=${TMDB_API_KEY}`,
          4000
        );
        if (fetchedAgg) {
          aggregateCreditsData = fetchedAgg;
        }
      }
    }

    if (!creditsData && !aggregateCreditsData && !detailsData) return null;

    let prodCompanyFallback = '';
    let voteAverage: number | undefined;
    let runtimeMinutes: number | undefined;
    let releaseYear: number | undefined;
    let genres: string[] | undefined;
    let trailerUrl: string | undefined;
    let posterUrl: string | undefined;
    let backdropUrl: string | undefined;
    let galleryPosters: string[] | undefined;
    let galleryBackdrops: string[] | undefined;
    let similarItems: Anime[] | undefined;

    if (detailsData) {
      if (!matchedOverview && typeof detailsData?.overview === 'string' && detailsData.overview.trim().length > 20) {
        matchedOverview = detailsData.overview.trim();
      }
      if (Array.isArray(detailsData?.production_companies) && detailsData.production_companies.length > 0) {
        prodCompanyFallback = detailsData.production_companies
          .slice(0, 2)
          .map((p: any) => p?.name)
          .filter(Boolean)
          .join(', ');
      }
      if (typeof detailsData.vote_average === 'number' && detailsData.vote_average > 0) {
        voteAverage = Number(detailsData.vote_average.toFixed(1));
      }
      const rt =
        typeof detailsData.runtime === 'number' && detailsData.runtime > 0
          ? detailsData.runtime
          : Array.isArray(detailsData.episode_run_time) && detailsData.episode_run_time[0] > 0
            ? detailsData.episode_run_time[0]
            : undefined;
      if (rt) runtimeMinutes = rt;

      const yrStr = (detailsData.release_date || detailsData.first_air_date || '').split('-')[0];
      if (yrStr && /^\d{4}$/.test(yrStr)) {
        releaseYear = Number(yrStr);
      }

      if (Array.isArray(detailsData.genres) && detailsData.genres.length > 0) {
        genres = detailsData.genres.map((g: any) => String(g?.name || '').trim()).filter(Boolean);
      }

      if (detailsData.poster_path) {
        posterUrl = `https://image.tmdb.org/t/p/w500${detailsData.poster_path}`;
      }
      if (detailsData.backdrop_path) {
        backdropUrl = `https://image.tmdb.org/t/p/w780${detailsData.backdrop_path}`;
      }

      // Extract strictly same-movie alternate posters & cinematic backdrops/stills from TMDB images (right-sized for 3D side cards)
      const primaryPosterPath = String(detailsData.poster_path || '').trim();
      const rawPosters: any[] = Array.isArray(detailsData?.images?.posters)
        ? detailsData.images.posters
        : [];
      if (rawPosters.length > 0) {
        const seenPosterPaths = new Set<string>(primaryPosterPath ? [primaryPosterPath] : []);
        const sortedPosters = [...rawPosters]
          .filter((img) => img && typeof img.file_path === 'string' && img.file_path.startsWith('/'))
          .sort(
            (a, b) =>
              (Number(b.vote_count) || 0) - (Number(a.vote_count) || 0) ||
              (Number(b.vote_average) || 0) - (Number(a.vote_average) || 0)
          );
        const pickedPosters: string[] = [];
        for (const img of sortedPosters) {
          const fp = String(img.file_path).trim();
          if (seenPosterPaths.has(fp)) continue;
          seenPosterPaths.add(fp);
          pickedPosters.push(`https://image.tmdb.org/t/p/w342${fp}`);
          if (pickedPosters.length >= 6) break;
        }
        if (pickedPosters.length > 0) {
          galleryPosters = pickedPosters;
        }
      }

      const rawBackdrops: any[] = Array.isArray(detailsData?.images?.backdrops)
        ? detailsData.images.backdrops
        : [];
      if (rawBackdrops.length > 0 || detailsData.backdrop_path) {
        const seenBackdropPaths = new Set<string>();
        const pickedBackdrops: string[] = [];
        const sortedBackdrops = [...rawBackdrops]
          .filter((img) => img && typeof img.file_path === 'string' && img.file_path.startsWith('/'))
          .sort(
            (a, b) =>
              (Number(b.vote_count) || 0) - (Number(a.vote_count) || 0) ||
              (Number(b.vote_average) || 0) - (Number(a.vote_average) || 0)
          );
        for (const img of sortedBackdrops) {
          const fp = String(img.file_path).trim();
          if (seenBackdropPaths.has(fp)) continue;
          seenBackdropPaths.add(fp);
          pickedBackdrops.push(`https://image.tmdb.org/t/p/w500${fp}`);
          if (pickedBackdrops.length >= 6) break;
        }
        if (detailsData.backdrop_path && !seenBackdropPaths.has(String(detailsData.backdrop_path).trim())) {
          pickedBackdrops.unshift(`https://image.tmdb.org/t/p/w500${detailsData.backdrop_path}`);
        }
        if (pickedBackdrops.length > 0) {
          galleryBackdrops = pickedBackdrops.slice(0, 6);
        }
      }

      const vids: any[] = detailsData?.videos?.results || [];
      const ytTrailer =
        vids.find((v) => v.site === 'YouTube' && v.type === 'Trailer' && v.official) ||
        vids.find((v) => v.site === 'YouTube' && v.type === 'Trailer') ||
        vids.find((v) => v.site === 'YouTube');
      if (ytTrailer?.key) {
        trailerUrl = `https://www.youtube.com/watch?v=${ytTrailer.key}`;
      }

      const simRows: any[] = detailsData?.similar?.results || [];
      if (simRows.length > 0) {
        similarItems = simRows
          .filter((r) => r && r.poster_path && r.id)
          .slice(0, 9)
          .map((r) =>
            mapDirectTmdbResultToItem({
              ...r,
              media_type: mediaType,
            }) as Anime
          );
      }
    }

    const crew: any[] = [
      ...(Array.isArray(creditsData?.crew) ? creditsData.crew : []),
      ...(Array.isArray(aggregateCreditsData?.crew)
        ? aggregateCreditsData.crew.map((c: any) => ({
            ...c,
            job: c?.job || (Array.isArray(c?.jobs) ? c.jobs[0]?.job : ''),
          }))
        : []),
    ];
    const directCast: any[] = Array.isArray(creditsData?.cast) ? creditsData.cast : [];
    const aggregateCast: any[] = Array.isArray(aggregateCreditsData?.cast)
      ? aggregateCreditsData.cast.map((c: any) => ({
          ...c,
          character:
            c?.character ||
            (Array.isArray(c?.roles) && c.roles[0]?.character
              ? String(c.roles[0].character).trim()
              : 'Cast'),
        }))
      : [];
    const rawCast: any[] =
      directCast.length >= 6
        ? [...directCast, ...aggregateCast]
        : [...aggregateCast, ...directCast];

    const directorObj =
      crew.find((c) => c.job === 'Director') ||
      crew.find((c) => c.job === 'Series Director' || c.job === 'Animation Director') ||
      crew.find((c) => c.job === 'Executive Producer' || c.job === 'Producer');

    const producerNames = Array.from(
      new Set(
        crew
          .filter((c) => c.job === 'Producer' || c.job === 'Executive Producer')
          .map((c) => String(c.name || '').trim())
          .filter(Boolean)
      )
    ).slice(0, 3);

    const directorName = directorObj ? directorObj.name : '';
    const producerName = producerNames.length > 0 ? producerNames.join(', ') : prodCompanyFallback;

    const toCompressedProfile = (path?: string | null) =>
      path ? normalizeTmdbRelativeOrFullUrl(path, 'w185') : '';

    const directorHasReal = Boolean(directorObj?.profile_path);
    const directorProfileUrl = directorHasReal
      ? toCompressedProfile(directorObj.profile_path)
      : `https://ui-avatars.com/api/?name=${encodeURIComponent(directorName || cleanSearchTitle)}&background=1C1C1E&color=ffffff&bold=true`;

    const cast: TmdbCastMember[] = [];
    const seenCastNames = new Set<string>();
    const starcastNames: string[] = [];

    for (const c of rawCast) {
      if (cast.length >= 24) break;
      const cName = String(c?.name || '').trim();
      if (!cName) continue;
      const lower = cName.toLowerCase();
      if (seenCastNames.has(lower)) continue;
      seenCastNames.add(lower);

      starcastNames.push(cName);
      const hasReal = Boolean(c.profile_path);
      cast.push({
        id: c.id || cName,
        name: cName,
        character: c.character ? String(c.character).trim() : 'Cast',
        profileUrl: hasReal ? toCompressedProfile(c.profile_path) : '',
        hasRealPhoto: hasReal,
      });
    }

    const crewMembers: TmdbCastMember[] = [];
    const seenCrewNames = new Set<string>();

    if (Array.isArray(detailsData?.created_by)) {
      for (const creator of detailsData.created_by) {
        const name = String(creator?.name || '').trim();
        if (!name || seenCrewNames.has(name.toLowerCase())) continue;
        seenCrewNames.add(name.toLowerCase());
        const hasReal = Boolean(creator?.profile_path);
        crewMembers.push({
          id: `tmdb-creator-${creator?.id || name}`,
          name,
          character: 'Creator',
          profileUrl: hasReal ? toCompressedProfile(creator.profile_path) : '',
          hasRealPhoto: hasReal,
          isDirector: true,
        });
      }
    }

    const keyJobs = new Set([
      'Director',
      'Series Director',
      'Animation Director',
      'Original Music Composer',
      'Music',
      'Screenplay',
      'Writer',
      'Executive Producer',
      'Producer',
    ]);
    for (const member of crew) {
      if (!keyJobs.has(member?.job)) continue;
      const name = String(member?.name || '').trim();
      if (!name || seenCrewNames.has(name.toLowerCase())) continue;
      seenCrewNames.add(name.toLowerCase());
      const hasReal = Boolean(member?.profile_path);
      crewMembers.push({
        id: `tmdb-crew-${member?.id || name}-${member?.job}`,
        name,
        character: String(member.job || 'Crew').trim(),
        profileUrl: hasReal ? toCompressedProfile(member.profile_path) : '',
        hasRealPhoto: hasReal,
        isDirector: member.job === 'Director' || member.job === 'Series Director',
      });
      if (crewMembers.length >= 12) break;
    }

    const studios: string[] = Array.from(
      new Set(
        [
          ...(Array.isArray(detailsData?.production_companies) ? detailsData.production_companies : []),
          ...(Array.isArray(detailsData?.networks) ? detailsData.networks : []),
        ]
          .map((s: any) => String(s?.name || '').trim())
          .filter(Boolean)
      )
    ).slice(0, 5);

    const result: TmdbCreditsResult = {
      tmdbId: Number(resolvedId) || undefined,
      mediaType: mediaType === 'tv' ? 'tv' : 'movie',
      directorName,
      directorProfileUrl,
      producerName: producerName || undefined,
      starcastNames: starcastNames.length > 0 ? starcastNames.slice(0, 20) : undefined,
      overview: matchedOverview || undefined,
      voteAverage,
      runtimeMinutes,
      releaseYear,
      genres,
      trailerUrl,
      posterUrl,
      backdropUrl,
      galleryPosters,
      galleryBackdrops,
      similarItems,
      cast,
      crewMembers,
      studios,
    };
    const nowTs = Date.now();
    const cacheEntry: CacheEntry<TmdbCreditsResult | null> = { data: result, timestamp: nowTs };
    creditsCache.set(cacheKey, cacheEntry);
    if (titleOnlyKey) {
      creditsCache.set(titleOnlyKey, cacheEntry);
    }
    if (idOnlyKey) {
      creditsCache.set(idOnlyKey, cacheEntry);
    }
    const persistKeys = [idOnlyKey, cacheKey, titleOnlyKey];
    if (result.tmdbId) {
      rememberResolvedTmdbId(cleanSearchTitle, result.mediaType !== 'tv', result.tmdbId);
      const canonical = buildCreditsCacheKey(
        cleanSearchTitle,
        result.mediaType !== 'tv',
        result.tmdbId
      );
      creditsCache.set(canonical.cacheKey, cacheEntry);
      if (canonical.titleOnlyKey) creditsCache.set(canonical.titleOnlyKey, cacheEntry);
      if (canonical.idOnlyKey) creditsCache.set(canonical.idOnlyKey, cacheEntry);
      persistKeys.unshift(canonical.idOnlyKey, canonical.cacheKey);
    }
    persistCreditsL2Entry(persistKeys, result);
    return result;
  } catch {
    return null;
  }
  })();

  creditsInFlight.set(cacheKey, pending);
  if (idOnlyKey) creditsInFlight.set(idOnlyKey, pending);
  if (titleOnlyKey) creditsInFlight.set(titleOnlyKey, pending);
  try {
    return await pending;
  } finally {
    creditsInFlight.delete(cacheKey);
    if (idOnlyKey) creditsInFlight.delete(idOnlyKey);
    if (titleOnlyKey) creditsInFlight.delete(titleOnlyKey);
  }
}

const KNOWN_TV_TMDB_IDS: Record<string, number> = {
  'cyberpunk: edgerunners': 105248,
  'cyberpunk edgerunners': 105248,
  'demon slayer: kimetsu no yaiba': 85937,
  'demon slayer': 85937,
  'kimetsu no yaiba': 85937,
  'solo leveling': 127532,
  'ore dake level up na ken': 127532,
  'jujutsu kaisen': 95479,
  'naruto shippūden': 31910,
  'naruto shippuden': 31910,
  'naruto: shippuden': 31910,
  'naruto': 46260,
  'boruto: naruto next generations': 70881,
  'boruto': 70881,
  'one piece': 37854,
  'bleach: thousand-year blood war': 30984,
  'bleach sennen kessen-hen': 30984,
  'bleach': 30984,
  'death note': 13916,
  'black clover': 73223,
  'attack on titan': 1429,
  'shingeki no kyojin': 1429,
  'my hero academia': 65930,
  'boku no hero academia': 65930,
  'one-punch man': 63926,
  'one punch man': 63926,
  'chainsaw man': 114410,
  'spy x family': 120089,
  'hunter x hunter': 46298,
  'hunter x hunter (2011)': 46298,
  'hunter x hunter 2011': 46298,
  'fullmetal alchemist: brotherhood': 31911,
  'fullmetal alchemist brotherhood': 31911,
  'hagane no renkinjutsushi: fullmetal alchemist': 31911,
  'vinland saga': 88803,
  'dragon ball z': 12971,
  'dragon ball super': 62715,
  'dragon ball daima': 236994,
  'dragon ball': 12609,
  'tokyo ghoul': 61374,
  'fire force': 88046,
  'enen no shouboutai': 88046,
  'tokyo revengers': 105009,
  'kaiju no. 8': 207468,
  'kaiju no 8': 207468,
  'kaijuu 8-gou': 207468,
  'dan da dan': 240411,
  'dandadan': 240411,
  'blue lock': 133748,
  'wind breaker': 223500,
  'sakamoto days': 207332,
  'hells paradise': 117465,
  'hell’s paradise': 117465,
  "hell's paradise": 117465,
  'jigokuraku': 117465,
  'mob psycho 100': 67075,
  'code geass': 31724,
  'code geass: lelouch of the rebellion': 31724,
  'code geass: hangyaku no lelouch': 31724,
  'haikyu': 60863,
  'haikyu!!': 60863,
  'haikyuu!!': 60863,
  'dr stone': 86031,
  'dr. stone': 86031,
  'frieren': 209867,
  "frieren: beyond journey's end": 209867,
  'frieren beyond journeys end': 209867,
  'sousou no frieren': 209867,
  'mashle': 204832,
  'mashle: magic and muscles': 204832,
  'baki': 80623,
  'baki hanma': 129600,
  'kengan ashura': 91605,
  'cowboy bebop': 30991,
  'fairy tail': 46261,
  'sword art online': 45782,
  'parasyte': 61459,
  'parasyte: the maxim': 61459,
  'kiseijuu: sei no kakuritsu': 61459,
  'akame ga kill': 61223,
  'akame ga kill!': 61223,
  'bungo stray dogs': 65942,
  'overlord': 64196,
  'steins;gate': 42509,
  'steins gate': 42509,
  'gintama': 46296,
  'monster': 30983,
  'hajime no ippo': 42705,
  'violet evergarden': 75214,
  'the apothecary diaries': 220542,
  'apothecary diaries': 220542,
  'kusuriya no hitorigoto': 220542,
  'clannad': 24604,
  'clannad: after story': 24604,
  'your lie in april': 61663,
  'shigatsu wa kimi no uso': 61663,
  'kaguya-sama: love is war': 85990,
  'kaguya sama love is war': 85990,
  'kaguya-sama wa kokurasetai': 85990,
  'berserk': 46299,
  'neon genesis evangelion': 18405,
  'shin seiki evangelion': 18405,
  'gurren lagann': 45140,
  'tengen toppa gurren lagann': 45140,
  're:zero': 65949,
  're:zero - starting life in another world': 65949,
  're zero kara hajimeru isekai seikatsu': 65949,
  'mushoku tensei: jobless reincarnation': 94664,
  'mushoku tensei': 94664,
  'that time i got reincarnated as a slime': 82684,
  'tensei shitara slime datta ken': 82684,
  'konosuba': 65844,
  'no game no life': 60801,
  'erased': 65336,
  'boku dake ga inai machi': 65336,
  'dororo': 83100,
  'made in abyss': 72636,
  'the promised neverland': 83097,
  'yakusoku no neverland': 83097,
  'assassination classroom': 61477,
  'ansatsu kyoushitsu': 61477,
  '86 eighty-six': 100547,
  '86': 100547,
  'oshi no ko': 203737,
  'bocchi the rock!': 138455,
  'bocchi the rock': 138455,
  'Delicious in Dungeon': 209738,
  'delicious in dungeon': 209738,
  'dungeon meshi': 209738,
  'pluto': 92008,
  'odd taxi': 116758,
  'ranking of kings': 112613,
  'ousama ranking': 112613,
  'yu yu hakusho': 30985,
  'inuyasha': 35610,
  'jojos bizarre adventure': 45790,
  "jojo's bizarre adventure": 45790,
  'slam dunk': 42362,
  'nana': 37857,
  'serial experiments lain': 30992,
  'samurai champloo': 32009,
  'flcl': 2022,
  'trigun': 30986,
  'hellsing ultimate': 46297,
  'fate/zero': 42704,
  'fate/stay night: unlimited blade works': 61415,
  'psycho-pass': 43865,
  'noragami': 60862,
  'the eminence in shadow': 119495,
  'kage no jitsuryokusha ni naritakute!': 119495,
  'classroom of the elite': 72517,
  'youkoso jitsuryoku shijou shugi no kyoushitsu e': 72517,
  'shangri-la frontier': 205756,
  'horimiya': 110316,
  'fruits basket': 85991,
  'toradora!': 35211,
  'toradora': 35211,
  'supergirl': 62688,
  'game of thrones': 1399,
  'loki': 84958,
  'suits': 37680,
  'friends': 1668,
  'one day': 240667,
};

const KNOWN_MOVIE_TMDB_IDS: Record<string, number> = {
  'spirited away': 129,
  'sen to chihiro no kamikakushi': 129,
  'your name': 372058,
  'your name.': 372058,
  'kimi no na wa': 372058,
  'kimi no na wa.': 372058,
  'suzume': 916224,
  'suzume no戸締まり': 916224,
  'suzume no tojimari': 916224,
  'weathering with you': 568160,
  'tenki no ko': 568160,
  'princess mononoke': 128,
  'mononoke-hime': 128,
  'jujutsu kaisen 0': 810693,
  'demon slayer mugen train': 635302,
  'demon slayer: kimetsu no yaiba - the movie: mugen train': 635302,
  'dragon ball super broly': 503314,
  'dragon ball super super hero': 610150,
  'one piece film red': 900667,
  'one piece film: red': 900667,
  'a silent voice': 378064,
  'koe no katachi': 378064,
  'howls moving castle': 4935,
  "howl's moving castle": 4935,
  'akira': 149,
  'grave of the fireflies': 12477,
  'hotaru no haka': 12477,
  'my neighbor totoro': 8392,
  'perfect blue': 10494,
  'ghost in the shell': 9323,
  'paprika': 4977,
  'wolf children': 110420,
  'i want to eat your pancreas': 504253,
  'kimi no suizou wo tabetai': 504253,
  'the boy and the heron': 508883,
  'look back': 1244492,
  'haikyu!! the dumpster battle': 1109255,
  'spy x family code: white': 1062807,
  'the first slam dunk': 783675,
  'evangelion: 3.0+1.01 thrice upon a time': 283566,
  'gintama: the very final': 736747,
  'violet evergarden: the movie': 533514,
  'chainsaw man - the movie: reze arc': 1218925,
  'cosmic princess kaguya': 1575337,
  'cosmic princess kaguya!': 1575337,
  'jawan': 872906,
  'pathaan': 864692,
  'dunki': 919570,
  'dilwale dulhania le jayenge': 19404,
  'iron man': 1726,
  'shang-chi and the legend of the ten rings': 566525,
  'shang-chi': 566525,
  'avengers: endgame': 299534,
  'avengers endgame': 299534,
  'avengers: infinity war': 299536,
  'avengers infinity war': 299536,
  'thunderbolts': 986056,
  'thunderbolts*': 986056,
  'deadpool & wolverine': 533535,
  'deadpool and wolverine': 533535,
  'doctor strange in the multiverse of madness': 453395,
  'godzilla': 124905,
  'the batman': 414906,
  'superman': 1061474,
  'train to busan': 396535,
  'oppenheimer': 872585,
  'the godfather': 238,
  'titanic': 597,
  "harry potter and the sorcerer's stone": 671,
  "harry potter and the philosopher's stone": 671,
  'the conjuring': 138843,
  'black phone 2': 1197137,
  'evil dead rise': 713704,
  'the monkey': 1124620,
};

const RESOLVED_TMDB_IDS_STORAGE_KEY = 'anivora_resolved_tmdb_ids_v1';
const resolvedTmdbIdsRuntimeCache = new Map<string, number>();
let resolvedTmdbIdsHydrated = false;

function hydrateResolvedTmdbIdsOnce(): void {
  if (resolvedTmdbIdsHydrated || typeof window === 'undefined') return;
  resolvedTmdbIdsHydrated = true;
  try {
    const raw = localStorage.getItem(RESOLVED_TMDB_IDS_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, number>;
    if (!parsed || typeof parsed !== 'object') return;
    for (const [k, v] of Object.entries(parsed)) {
      const num = Number(v);
      if (k && Number.isFinite(num) && num > 0) {
        resolvedTmdbIdsRuntimeCache.set(k, num);
      }
    }
  } catch {
    // ignore storage errors
  }
}

export function rememberResolvedTmdbId(
  title?: string,
  isMovie?: boolean,
  tmdbId?: number,
  animeId?: string
): void {
  const num = Number(tmdbId) || 0;
  if (num <= 0) return;
  hydrateResolvedTmdbIdsOnce();
  const typePrefix = isMovie ? 'm:' : 't:';
  const keys: string[] = [];
  if (animeId && animeId.trim()) {
    keys.push(`id:${animeId.trim().toLowerCase()}`);
  }
  const rawLower = String(title || '').trim().toLowerCase();
  if (rawLower) {
    keys.push(`${typePrefix}${rawLower}`);
  }
  const norm = normalizeTitleForSeriesMatch(title || '');
  if (norm) {
    keys.push(`${typePrefix}${norm}`);
  }
  if (keys.length === 0) return;
  let changed = false;
  for (const k of keys) {
    if (resolvedTmdbIdsRuntimeCache.get(k) !== num) {
      resolvedTmdbIdsRuntimeCache.set(k, num);
      changed = true;
    }
  }
  if (changed && typeof window !== 'undefined') {
    try {
      const entries = Array.from(resolvedTmdbIdsRuntimeCache.entries()).slice(-300);
      localStorage.setItem(RESOLVED_TMDB_IDS_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
    } catch {
      // ignore quota errors
    }
  }
}

export function resolveInstantTmdbIdSync(
  title?: string,
  isMovie: boolean = false,
  existingTmdbId?: number,
  animeId?: string
): number {
  const explicit = Number(existingTmdbId) || 0;
  if (explicit > 0) return explicit;

  if (animeId) {
    const rawId = String(animeId).trim();
    const idMatch = rawId.match(
      /(?:^|[-_])tmdb[-_](?:(?:tv|movie|spotlight|auto|featured|anime-movie|srk|crowd(?:-[a-z0-9]+)*|ep)[-_])?(\d+)$/i
    );
    const parsed = idMatch?.[1] ? Number(idMatch[1]) : 0;
    if (parsed > 0) return parsed;
  }

  hydrateResolvedTmdbIdsOnce();
  if (animeId) {
    const byId = resolvedTmdbIdsRuntimeCache.get(`id:${String(animeId).trim().toLowerCase()}`);
    if (byId && byId > 0) return byId;
  }

  const rawTitle = String(title || '').trim();
  if (!rawTitle) return 0;

  const rawLower = rawTitle.toLowerCase();
  const cleanSearch = normalizeCreditsSearchTitle(rawTitle).toLowerCase();
  const normTitle = normalizeTitleForSeriesMatch(rawTitle);

  const primaryMap = isMovie ? KNOWN_MOVIE_TMDB_IDS : KNOWN_TV_TMDB_IDS;
  const secondaryMap = isMovie ? KNOWN_TV_TMDB_IDS : KNOWN_MOVIE_TMDB_IDS;

  for (const candidateKey of [rawLower, cleanSearch, normTitle]) {
    if (!candidateKey) continue;
    if (primaryMap[candidateKey]) return primaryMap[candidateKey];
    const runtimePrimary = resolvedTmdbIdsRuntimeCache.get(`${isMovie ? 'm:' : 't:'}${candidateKey}`);
    if (runtimePrimary && runtimePrimary > 0) return runtimePrimary;
  }

  for (const candidateKey of [rawLower, cleanSearch, normTitle]) {
    if (!candidateKey) continue;
    if (secondaryMap[candidateKey]) return secondaryMap[candidateKey];
    const runtimeSecondary = resolvedTmdbIdsRuntimeCache.get(`${!isMovie ? 'm:' : 't:'}${candidateKey}`);
    if (runtimeSecondary && runtimeSecondary > 0) return runtimeSecondary;
  }

  const smartMeta = getCachedSmartTmdbMetadata(animeId || '', rawTitle);
  if (smartMeta?.tmdbId && Number(smartMeta.tmdbId) > 0) {
    return Number(smartMeta.tmdbId);
  }

  return 0;
}

function normalizeTitleForSeriesMatch(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/\b(?:season\s*\d+|s\d+|part\s*\d+|cour\s*\d+|hindi|english|japanese|tamil|telugu|dub|sub|dubbed|subbed|full\s*episodes?|tv\s*series|anime)\b/gi, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function doesTmdbCandidateMatchTitle(candidateNames: Array<string | undefined>, targetTitle: string): boolean {
  const normTarget = normalizeTitleForSeriesMatch(targetTitle);
  if (!normTarget) return true;
  const allTargetTokens = normTarget.split(' ').filter((t) => t.length >= 2);
  const contentTargetTokens = allTargetTokens.filter((t) => !TMDB_TITLE_STOPWORDS.has(t));
  const checkTokens = contentTargetTokens.length > 0 ? contentTargetTokens : allTargetTokens;

  for (const rawCand of candidateNames) {
    const normCand = normalizeTitleForSeriesMatch(rawCand || '');
    if (!normCand) continue;
    if (normCand === normTarget || normCand.includes(normTarget) || normTarget.includes(normCand)) {
      return true;
    }
    if (checkTokens.length > 0) {
      const candTokens = new Set(normCand.split(' ').filter((t) => t.length >= 2));
      const matched = checkTokens.filter((t) => candTokens.has(t));
      if (
        matched.length === checkTokens.length ||
        (checkTokens.length >= 3 && matched.length >= Math.ceil(checkTokens.length * 0.75))
      ) {
        return true;
      }
    }
  }
  return false;
}

export async function resolveTmdbIdForAnime(
  title: string,
  isMovie: boolean,
  existingTmdbId?: number,
  animeId?: string
): Promise<number | null> {
  const syncResolved = resolveInstantTmdbIdSync(title, isMovie, existingTmdbId, animeId);
  if (syncResolved > 0) {
    return syncResolved;
  }

  const normalizedTitle = normalizeTitleForSeriesMatch(title);
  if (!normalizedTitle) return null;

  try {
    const pickStrictTmdbCandidate = (rows: any[]) => {
      const scored = rows
        .filter((r) => r && r.id)
        .map((r) => {
          const exactMatch = doesTmdbCandidateMatchTitle(
            [r.name, r.title, r.original_name, r.original_title],
            title
          );
          const rel = scoreTmdbTitleRelevance(normalizedTitle || title, r);
          return { r, exactMatch, rel };
        })
        .filter((x) => x.exactMatch || x.rel >= 65)
        .sort(
          (a, b) =>
            Number(b.exactMatch) - Number(a.exactMatch) ||
            b.rel - a.rel ||
            (Number(b.r.popularity) || 0) - (Number(a.r.popularity) || 0)
        );
      return scored[0]?.r || null;
    };

    const endpoint = isMovie ? 'movie' : 'tv';
    const cleanSearchQuery = normalizeTitleForSeriesMatch(title) || title.trim();
    const searchUrl = `${TMDB_BASE_URL}/search/${endpoint}?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(
      cleanSearchQuery
    )}`;
    const res = await fetchTmdbWithTimeout(searchUrl, 4500);
    if (res && res.ok) {
      const data = await res.json();
      const results: any[] = Array.isArray(data.results) ? data.results : [];
      if (results.length > 0) {
        const bestMatch = pickStrictTmdbCandidate(results);
        if (bestMatch && bestMatch.id) {
          const foundId = Number(bestMatch.id);
          rememberResolvedTmdbId(title, isMovie, foundId, animeId);
          return foundId;
        }
      }
    }

    const multiUrl = `${TMDB_BASE_URL}/search/multi?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(
      cleanSearchQuery
    )}`;
    const multiRes = await fetchTmdbWithTimeout(multiUrl, 4500);
    if (multiRes && multiRes.ok) {
      const multiData = await multiRes.json();
      const expectedMediaType = isMovie ? 'movie' : 'tv';
      const multiResults: any[] = (Array.isArray(multiData.results) ? multiData.results : []).filter(
        (r: any) => r && r.media_type === expectedMediaType
      );
      if (multiResults.length > 0) {
        const bestMulti = pickStrictTmdbCandidate(multiResults);
        if (bestMulti && bestMulti.id) {
          const foundId = Number(bestMulti.id);
          rememberResolvedTmdbId(title, isMovie, foundId, animeId);
          return foundId;
        }
      }
    }
  } catch {
    // Non-blocking TMDB ID lookup fallback
  }

  return null;
}

async function fetchTmdbWithTimeout(url: string, timeoutMs: number = 4500): Promise<Response | null> {
  const fetchSingle = async (targetUrl: string, signal: AbortSignal): Promise<Response | null> => {
    try {
      const res = await fetch(targetUrl, { signal });
      return res && res.ok ? res : null;
    } catch {
      return null;
    }
  };

  // Race both official TMDB API domains (api.tmdb.org + api.themoviedb.org) in parallel so Indian ISPs
  // that block/throttle api.themoviedb.org resolve instantaneously via api.tmdb.org without waiting.
  let mirrorUrls: string[] = [url];
  if (url.startsWith(TMDB_BASE_URL)) {
    mirrorUrls = [url.replace(TMDB_BASE_URL, TMDB_ALT_BASE_URL), url];
  } else if (url.startsWith(TMDB_ALT_BASE_URL)) {
    mirrorUrls = [url, url.replace(TMDB_ALT_BASE_URL, TMDB_BASE_URL)];
  }

  const controllers = mirrorUrls.map(() => new AbortController());
  const timer = setTimeout(() => {
    controllers.forEach((c) => {
      try {
        c.abort();
      } catch {
        // ignore abort error
      }
    });
  }, timeoutMs);

  try {
    const raced = await new Promise<Response | null>((resolve) => {
      let settled = false;
      let doneCount = 0;
      mirrorUrls.forEach((u, idx) => {
        void fetchSingle(u, controllers[idx].signal).then((res) => {
          doneCount += 1;
          if (!settled && res && res.ok) {
            settled = true;
            controllers.forEach((c, j) => {
              if (j !== idx) {
                try {
                  c.abort();
                } catch {
                  // ignore
                }
              }
            });
            resolve(res);
          } else if (!settled && doneCount >= mirrorUrls.length) {
            settled = true;
            resolve(null);
          }
        });
      });
    });
    if (raced) return raced;
  } finally {
    clearTimeout(timer);
  }

  // Native Android CapacitorHttp fallback if WebView fetch was blocked/reset
  if (isNativeCapacitorApk()) {
    for (const targetUrl of mirrorUrls) {
      try {
        const nativeRes = await CapacitorHttp.get({
          url: targetUrl,
          connectTimeout: Math.min(timeoutMs, 4500),
          readTimeout: Math.min(timeoutMs, 4500),
          headers: { Accept: 'application/json' },
        });
        if (nativeRes && nativeRes.status >= 200 && nativeRes.status < 300 && nativeRes.data) {
          const bodyStr =
            typeof nativeRes.data === 'string' ? nativeRes.data : JSON.stringify(nativeRes.data);
          return new Response(bodyStr, {
            status: nativeRes.status,
            headers: { 'content-type': 'application/json' },
          });
        }
      } catch {
        // try next mirror
      }
    }
  }

  return null;
}

// Fetch Real Seasons & Episode List for Anime / TV Series from TMDB API (cached & strictly title-verified)
export async function fetchTmdbTvSeasonEpisodes(
  title: string,
  seasonNumber: number = 1,
  tmdbId?: number,
  animeId?: string
): Promise<{ totalSeasons: number; episodes: TmdbEpisodeItem[]; tmdbId?: number } | null> {
  const normTitle = normalizeTitleForSeriesMatch(title) || title.trim().toLowerCase();
  const cacheKey = `${animeId || ''}:${tmdbId || ''}:${normTitle}:s${seasonNumber}`;
  const cached = seasonEpisodesCache.get(cacheKey);
  if (isFresh(cached)) return cached.data;

  const existingInFlight = seasonEpisodesInFlight.get(cacheKey);
  if (existingInFlight) return existingInFlight;

  const pending = (async (): Promise<{ totalSeasons: number; episodes: TmdbEpisodeItem[]; tmdbId?: number } | null> => {
  try {
    let resolvedId = await resolveTmdbIdForAnime(title, false, tmdbId, animeId);
    if (!resolvedId) return null;

    let [tvRes, seasonRes] = await Promise.all([
      fetchTmdbWithTimeout(`${TMDB_BASE_URL}/tv/${resolvedId}?api_key=${TMDB_API_KEY}`, 6500),
      fetchTmdbWithTimeout(`${TMDB_BASE_URL}/tv/${resolvedId}/season/${seasonNumber}?api_key=${TMDB_API_KEY}`, 6500),
    ]);

    let tvData: any = null;
    if (tvRes && tvRes.ok) {
      tvData = await tvRes.json();
    }

    const verifyTvTitleMatches = (tvObj: any): boolean => {
      if (!tvObj || !normTitle) return true;
      return doesTmdbCandidateMatchTitle(
        [tvObj.name, tvObj.original_name, tvObj.title, tvObj.original_title],
        title
      );
    };

    const titleMismatch = Boolean(tvData && normTitle && !verifyTvTitleMatches(tvData));

    if ((!tvData || !seasonRes || !seasonRes.ok || titleMismatch) && normTitle) {
      if (titleMismatch) {
        clearSmartCacheEntry(animeId, title);
      }
      const freshId = await resolveTmdbIdForAnime(title, false, undefined, undefined);
      if (freshId && freshId !== resolvedId) {
        resolvedId = freshId;
        [tvRes, seasonRes] = await Promise.all([
          fetchTmdbWithTimeout(`${TMDB_BASE_URL}/tv/${resolvedId}?api_key=${TMDB_API_KEY}`, 6500),
          fetchTmdbWithTimeout(`${TMDB_BASE_URL}/tv/${resolvedId}/season/${seasonNumber}?api_key=${TMDB_API_KEY}`, 6500),
        ]);
        tvData = tvRes && tvRes.ok ? await tvRes.json() : null;
      } else if (titleMismatch) {
        return null;
      }
    }

    if (tvData && normTitle && !verifyTvTitleMatches(tvData)) {
      return null;
    }

    let totalSeasons = 1;
    if (tvData) {
      totalSeasons = tvData.number_of_seasons || 1;
    }

    if (!seasonRes || !seasonRes.ok) return null;

    const seasonData = await seasonRes.json();
    const rawEpisodes: any[] = seasonData.episodes || [];

    const idPrefix = animeId ? `${animeId}-tmdb-${resolvedId}` : `tmdb-ep-${resolvedId}`;
    const episodes: TmdbEpisodeItem[] = rawEpisodes
      .map((ep) => ({
        id: `${idPrefix}-s${seasonNumber}e${ep.episode_number}`,
        episodeNumber: Number(ep.episode_number) || 1,
        seasonNumber,
        title: ep.name || `Episode ${ep.episode_number}`,
        overview: ep.overview || 'No episode description available.',
        duration: ep.runtime ? `${ep.runtime}m` : '24m',
        thumbnailUrl: ep.still_path ? `https://image.tmdb.org/t/p/w300${ep.still_path}` : '',
        airDate: ep.air_date,
      }))
      .sort((a, b) => a.episodeNumber - b.episodeNumber);

    const result = { totalSeasons, episodes, tmdbId: resolvedId };
    seasonEpisodesCache.set(cacheKey, { data: result, timestamp: Date.now() });
    return result;
  } catch {
    return null;
  }
  })();

  seasonEpisodesInFlight.set(cacheKey, pending);
  try {
    return await pending;
  } finally {
    seasonEpisodesInFlight.delete(cacheKey);
  }
}

export interface TmdbTrendingItem {
  id: number;
  rank: number;
  title: string;
  mediaType: 'movie' | 'tv';
  posterPath: string;
}

// Fetch Top 8 Trending Searches dynamically from TMDB Trending API (cached & deduplicated)
export async function fetchTmdbTrendingSearches(): Promise<TmdbTrendingItem[]> {
  if (isFresh(trendingCache)) return trendingCache.data;
  if (trendingInFlight) return trendingInFlight;

  const pending = (async (): Promise<TmdbTrendingItem[]> => {
    try {
      const url = `${TMDB_BASE_URL}/trending/all/day?api_key=${TMDB_API_KEY}`;
      const res = await fetchUrlWithTimeout(url, 5000);
      if (res.ok) {
        const data = await res.json();
        const results: any[] = data.results || [];
        const items: TmdbTrendingItem[] = [];

        for (let i = 0; i < Math.min(results.length, 8); i++) {
          const item = results[i];
          const title = item.title || item.name || item.original_title || item.original_name || 'Trending Title';
          items.push({
            id: item.id || i + 1,
            rank: i + 1,
            title,
            mediaType: item.media_type === 'tv' ? 'tv' : 'movie',
            posterPath: item.poster_path ? `https://image.tmdb.org/t/p/w342${item.poster_path}` : '',
          });
        }

        if (items.length > 0) {
          trendingCache = { data: items, timestamp: Date.now() };
          return items;
        }
      }
    } catch {
      // Fallback cleanly to default trending list
    }

    const fallbacks = [
      'Avatar: The Way of Water',
      'Wednesday',
      'One Piece',
      'Oppenheimer',
      'Squid Game',
      'Dune: Part Two',
      'Interstellar',
      'Stranger Things',
    ];

    return fallbacks.map((title, index): TmdbTrendingItem => ({
      id: index + 1,
      rank: index + 1,
      title,
      mediaType: index % 2 === 0 ? 'movie' : 'tv',
      posterPath: '',
    }));
  })().finally(() => {
    trendingInFlight = null;
  });

  trendingInFlight = pending;
  return pending;
}

let cachedTmdbAnimePosters: string[] = [];

export async function fetchTmdbAnimeAvatars(): Promise<string[]> {
  if (cachedTmdbAnimePosters.length > 0) {
    return cachedTmdbAnimePosters;
  }

  try {
    const url = `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_genres=16&with_original_language=ja&sort_by=popularity.desc`;
    const res = await fetchUrlWithTimeout(url, 5000);
    if (res.ok) {
      const data = await res.json();
      const results: any[] = data.results || [];
      const posters = results
        .map((item) => (item.poster_path ? `https://image.tmdb.org/t/p/w185${item.poster_path}` : ''))
        .filter((itemUrl) => itemUrl.length > 0);

      if (posters.length > 0) {
        cachedTmdbAnimePosters = posters;
        return posters;
      }
    }
  } catch {
    // Fallback cleanly to curated anime avatars
  }

  return CURATED_ANIME_AVATARS;
}

export function getTmdbAnimeAvatarForEmail(email: string, posterList?: string[]): string {
  if (!posterList || posterList.length === 0) {
    return getAnimeAvatarForSeed(email);
  }
  const str = (email || 'user@anivora.com').toLowerCase().trim();
  const positiveHash = hashSeed(str);
  return posterList[positiveHash % posterList.length] || getAnimeAvatarForSeed(email);
}

export type CatalogPrimaryCategory = 'Hollywood Movies' | 'Bollywood Movies' | 'Anime';

export function classifyCatalogCategory(item: {
  id?: string;
  category?: string;
  originalLanguage?: string;
  type?: string;
  genres?: string[];
  audioLanguages?: string[];
}): CatalogPrimaryCategory {
  const explicitCat = String(item?.category || '').toLowerCase().trim();
  if (explicitCat.includes('bollywood')) return 'Bollywood Movies';
  if (explicitCat.includes('hollywood')) return 'Hollywood Movies';
  if (explicitCat === 'anime') return 'Anime';

  const lang = String(item?.originalLanguage || '').toLowerCase().trim();
  const genresLower = (item?.genres || []).map((g) => String(g).toLowerCase());

  if (lang === 'hi' || lang === 'ta' || lang === 'te' || lang === 'ml' || lang === 'pa') {
    return 'Bollywood Movies';
  }
  if (genresLower.some((g) => g.includes('bollywood') || g.includes('hindi cinema'))) {
    return 'Bollywood Movies';
  }
  if (lang === 'en' && !genresLower.includes('anime')) {
    return 'Hollywood Movies';
  }
  if (genresLower.some((g) => g.includes('hollywood'))) {
    return 'Hollywood Movies';
  }
  if (
    item?.type === 'Movie' &&
    genresLower.length > 0 &&
    !genresLower.some((g) => g === 'anime' || g === 'animation' || g === 'isekai' || g === 'shonen')
  ) {
    return 'Hollywood Movies';
  }

  return 'Anime';
}

const TMDB_CLIENT_GENRE_MAP: Record<number, string> = {
  28: 'Action',
  12: 'Adventure',
  16: 'Animation',
  35: 'Comedy',
  80: 'Crime',
  18: 'Drama',
  14: 'Fantasy',
  27: 'Horror',
  10749: 'Romance',
  878: 'Sci-Fi',
  53: 'Thriller',
};

const SHOWCASE_STORAGE_KEY = 'anivora_tmdb_showcase_v4';
const SHOWCASE_TTL_MS = 15 * 60 * 1000;
let showcaseMemCache: { data: any[]; ts: number } | null = null;
let showcaseInFlight: Promise<any[]> | null = null;

function mapDirectTmdbResultToItem(
  r: any,
  forcedCategory?: CatalogPrimaryCategory,
  isTrendingSource: boolean = false
) {
  const tmdbId = Number(r.id);
  const lang = String(r.original_language || '').toLowerCase();
  const genreIds: number[] = Array.isArray(r.genre_ids) ? r.genre_ids : [];
  let category: CatalogPrimaryCategory = forcedCategory || 'Hollywood Movies';
  if (!forcedCategory) {
    if (lang === 'ja' && genreIds.includes(16)) category = 'Anime';
    else if (lang === 'hi' || lang === 'ta' || lang === 'te' || lang === 'ml' || lang === 'pa') {
      category = 'Bollywood Movies';
    } else if (genreIds.includes(16) && lang !== 'en') {
      category = 'Anime';
    }
  }

  const isTv = r.media_type === 'tv' || (!r.title && Boolean(r.name));
  const isKorean = lang === 'ko';
  const title = r.title || r.name || r.original_title || r.original_name || `Title ${tmdbId}`;
  const posterUrl = `https://image.tmdb.org/t/p/w500${r.poster_path}`;
  const bannerUrl = r.backdrop_path ? `https://image.tmdb.org/t/p/w1280${r.backdrop_path}` : posterUrl;
  const mappedGenres = genreIds.map((id) => TMDB_CLIENT_GENRE_MAP[id]).filter(Boolean);
  const catTag =
    isKorean
      ? 'Korean'
      : category === 'Bollywood Movies'
        ? 'Bollywood'
        : category === 'Hollywood Movies'
          ? 'Hollywood'
          : 'Anime';
  const genres = Array.from(new Set([catTag, ...mappedGenres])).slice(0, 4);
  const year = Number((r.release_date || r.first_air_date || '').split('-')[0]) || 2025;
  const rawVote = Number(r.vote_average);
  const rating = Number(
    (Number.isFinite(rawVote) && rawVote > 0
      ? Math.min(9.9, Math.max(1.0, rawVote))
      : 7.5
    ).toFixed(1)
  );
  const nowIso = new Date().toISOString();

  return {
    id: isTv ? `tmdb-tv-${tmdbId}` : `tmdb-${tmdbId}`,
    tmdbId,
    title,
    originalTitle: r.original_title || r.original_name || title,
    description: r.overview || `${title} — streaming in HD.`,
    posterUrl,
    poster_path: r.poster_path,
    bannerUrl,
    backdropUrl: bannerUrl,
    rating,
    releaseYear: year,
    releaseDate: r.release_date || r.first_air_date || '',
    duration: isTv ? '24m / ep' : '2h 05m',
    videoUrl: '',
    streamType: 'mp4' as const,
    genres,
    audioLanguages:
      category === 'Anime'
        ? ['Hindi Dub', 'Hindi', 'Japanese']
        : isKorean
          ? ['Hindi Dub', 'English', 'Korean']
          : category === 'Bollywood Movies'
            ? ['Hindi', 'English Sub']
            : ['Hindi Dub', 'English'],
    category: isKorean ? ('Korean Movies' as any) : category,
    originalLanguage: lang || (category === 'Bollywood Movies' ? 'hi' : category === 'Anime' ? 'ja' : 'en'),
    type: isTv ? ('TV Series' as const) : ('Movie' as const),
    totalSeasons: 1,
    totalEpisodes: isTv ? 12 : 1,
    status: 'Completed' as const,
    isApproved: true,
    published: true,
    isTrending: isTrendingSource || Number(r.popularity || 0) > 60,
    isPopular: true,
    isAdminPost: false,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export async function fetchTmdbCategoryShowcase(forceRefresh: boolean = false): Promise<any[]> {
  if (!forceRefresh && showcaseMemCache && Date.now() - showcaseMemCache.ts < SHOWCASE_TTL_MS) {
    return showcaseMemCache.data;
  }

  if (!forceRefresh && typeof window !== 'undefined') {
    try {
      const raw = localStorage.getItem(SHOWCASE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.data) && parsed.data.length > 0 && Date.now() - parsed.ts < SHOWCASE_TTL_MS) {
          showcaseMemCache = { data: parsed.data, ts: parsed.ts };
          return parsed.data;
        }
      }
    } catch {
      // ignore cache parse errors
    }
  }

  if (!forceRefresh && showcaseInFlight) return showcaseInFlight;

  showcaseInFlight = (async (): Promise<any[]> => {
    if (!isNativeCapacitorApk()) {
      try {
        const res = await fetchUrlWithTimeout(
          resolveBackendApiUrl(`/api/tmdb/discover-categories${forceRefresh ? '?refresh=1' : ''}`),
          3200
        );
        if (isValidJsonResponse(res)) {
          const data = await res.json();
          if (data?.success && Array.isArray(data.movies) && data.movies.length > 0) {
            const normalized = data.movies.map((m: any) => ({
              ...m,
              type: m.mediaType === 'tv' ? 'TV Series' : 'Movie',
              totalSeasons: 1,
              totalEpisodes: m.mediaType === 'tv' ? 12 : 1,
              status: 'Completed',
            }));
            showcaseMemCache = { data: normalized, ts: Date.now() };
            try {
              localStorage.setItem(SHOWCASE_STORAGE_KEY, JSON.stringify({ data: normalized, ts: Date.now() }));
            } catch {
              // ignore storage errors
            }
            return normalized;
          }
        }
      } catch {
        // Fall back to direct TMDB fetch
      }
    }

    // Direct client TMDB fallback (trending/movie/day + movie/now_playing + 2026 viral global & Hindi + Hollywood + Bollywood + Anime)
    const today = new Date().toISOString().split('T')[0];
    const endpoints: Array<{ url: string; forced?: CatalogPrimaryCategory; trending: boolean; limit: number }> = [
      { url: `${TMDB_BASE_URL}/trending/movie/day?api_key=${TMDB_API_KEY}&language=en-US&page=1`, trending: true, limit: 20 },
      { url: `${TMDB_BASE_URL}/trending/movie/week?api_key=${TMDB_API_KEY}&language=en-US&page=1`, trending: true, limit: 20 },
      { url: `${TMDB_BASE_URL}/movie/now_playing?api_key=${TMDB_API_KEY}&language=en-US&page=1`, trending: true, limit: 18 },
      { url: `${TMDB_BASE_URL}/movie/popular?api_key=${TMDB_API_KEY}&language=en-US&page=1`, trending: true, limit: 18 },
      { url: `${TMDB_BASE_URL}/movie/popular?api_key=${TMDB_API_KEY}&language=en-US&page=2`, trending: false, limit: 18 },
      {
        url: `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&language=en-US&sort_by=popularity.desc&include_adult=false&primary_release_date.gte=2025-01-01&primary_release_date.lte=${today}&vote_count.gte=40&page=1`,
        trending: true,
        limit: 20,
      },
      {
        url: `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&language=en-US&with_original_language=hi&region=IN&sort_by=popularity.desc&include_adult=false&primary_release_date.gte=2024-01-01&primary_release_date.lte=${today}&vote_count.gte=8&page=1`,
        forced: 'Bollywood Movies',
        trending: true,
        limit: 18,
      },
      {
        url: `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&language=en-US&with_original_language=hi&region=IN&sort_by=popularity.desc&include_adult=false&primary_release_date.gte=2022-01-01&primary_release_date.lte=${today}&vote_count.gte=8&page=2`,
        forced: 'Bollywood Movies',
        trending: false,
        limit: 16,
      },
      {
        url: `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_original_language=en&without_genres=16&sort_by=popularity.desc&vote_count.gte=120&primary_release_date.gte=2022-01-01&primary_release_date.lte=${today}&page=1`,
        forced: 'Hollywood Movies',
        trending: true,
        limit: 18,
      },
      {
        url: `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_original_language=en&without_genres=16&sort_by=popularity.desc&vote_count.gte=120&primary_release_date.gte=2022-01-01&primary_release_date.lte=${today}&page=2`,
        forced: 'Hollywood Movies',
        trending: false,
        limit: 18,
      },
      {
        url: `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_original_language=te&region=IN&sort_by=popularity.desc&vote_count.gte=15&primary_release_date.gte=2022-01-01&primary_release_date.lte=${today}&page=1`,
        forced: 'Bollywood Movies',
        trending: true,
        limit: 14,
      },
      {
        url: `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_original_language=ta&region=IN&sort_by=popularity.desc&vote_count.gte=15&primary_release_date.gte=2022-01-01&primary_release_date.lte=${today}&page=1`,
        forced: 'Bollywood Movies',
        trending: true,
        limit: 14,
      },
      {
        url: `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_genres=16&with_original_language=ja&sort_by=popularity.desc&primary_release_date.gte=2014-01-01&primary_release_date.lte=${today}&page=1`,
        forced: 'Anime',
        trending: true,
        limit: 14,
      },
    ];

    const batchRes = await workerFetchJsonBatch<{ results?: any[] }>(
      endpoints.map((ep) => ({
        url: ep.url,
        timeoutMs: 5500,
        cacheTtlMs: SHOWCASE_TTL_MS,
        forceRefresh,
      })),
      { group: 'showcase', timeoutMs: 8500 }
    );
    const byId = new Map<string, any>();

    for (let i = 0; i < batchRes.length; i++) {
      const s = batchRes[i];
      const ep = endpoints[i];
      if (!s?.ok || !s.data) continue;
      try {
        const json = s.data;
        const rows: any[] = Array.isArray(json?.results) ? json.results : [];
        let added = 0;
        for (const r of rows) {
          if (!r || r.media_type === 'person' || !r.poster_path || !r.id) continue;
          const relYear = Number(String(r.release_date || r.first_air_date || '').slice(0, 4)) || 0;
          if (relYear > 0 && relYear < (ep.forced === 'Anime' ? 2008 : 2012)) continue;
          const id = Number(r.id);
          const isTv = r.media_type === 'tv' || (!r.title && Boolean(r.name));
          const mediaKey = `${isTv ? 'tv' : 'movie'}:${id}`;
          if (byId.has(mediaKey)) continue;
          byId.set(mediaKey, mapDirectTmdbResultToItem(r, ep.forced, ep.trending));
          added++;
          if (added >= ep.limit) break;
        }
      } catch {
        // ignore single endpoint JSON parse error
      }
    }

    const resultList = Array.from(byId.values());
    if (resultList.length > 0) {
      showcaseMemCache = { data: resultList, ts: Date.now() };
      try {
        localStorage.setItem(SHOWCASE_STORAGE_KEY, JSON.stringify({ data: resultList, ts: Date.now() }));
      } catch {
        // ignore storage errors
      }
    }
    return resultList;
  })().finally(() => {
    showcaseInFlight = null;
  });

  return showcaseInFlight;
}

const tmdbSearchCache = new Map<string, { data: Anime[]; ts: number }>();
const tmdbSearchInFlight = new Map<string, Promise<Anime[]>>();

/**
 * Searches TMDB by numeric TMDB ID or text query, supporting Movie / TV Show selection
 * and Hindi ('hi-IN') / English ('en-US') metadata.
 */
export async function searchTmdbByIdOrQuery(
  rawQuery: string,
  mediaTypeFilter: 'all' | 'movie' | 'tv' = 'all',
  language: 'en-US' | 'hi-IN' = 'en-US'
): Promise<Anime[]> {
  const cleanRaw = rawQuery?.trim();
  if (!cleanRaw) return [];

  const cacheKey = `${cleanRaw.toLowerCase()}:${mediaTypeFilter}:${language}`;
  const cached = tmdbSearchCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return cached.data;
  }

  const existingInFlight = tmdbSearchInFlight.get(cacheKey);
  if (existingInFlight) return existingInFlight;

  const pending = (async (): Promise<Anime[]> => {
  const numericTmdbId = extractNumericTmdbId(cleanRaw);
  if (numericTmdbId) {
    if (BIGG_BOSS_EXCLUDED_TMDB_IDS.has(numericTmdbId)) {
      return [];
    }
    const typesToFetch: Array<'movie' | 'tv'> =
      mediaTypeFilter === 'movie'
        ? ['movie']
        : mediaTypeFilter === 'tv'
          ? ['tv']
          : ['movie', 'tv'];

    const mappedById: Anime[] = [];
    for (const mType of typesToFetch) {
      try {
        const res = await fetchUrlWithTimeout(
          `${TMDB_BASE_URL}/${mType}/${numericTmdbId}?api_key=${TMDB_API_KEY}&language=${language}`,
          5500
        );
        if (!res.ok) continue;
        const data = await res.json();
        if (!data || !data.id) continue;

        let enData: any = null;
        if (language === 'hi-IN' && (!data.overview || !data.poster_path)) {
          try {
            const enRes = await fetchUrlWithTimeout(
              `${TMDB_BASE_URL}/${mType}/${numericTmdbId}?api_key=${TMDB_API_KEY}&language=en-US`,
              5000
            );
            if (enRes.ok) enData = await enRes.json();
          } catch {
            // ignore fallback
          }
        }

        const mergedRaw = {
          ...data,
          media_type: mType,
          title: data.title || enData?.title || data.original_title,
          name: data.name || enData?.name || data.original_name,
          overview: data.overview || enData?.overview || '',
          poster_path: data.poster_path || enData?.poster_path,
          backdrop_path: data.backdrop_path || enData?.backdrop_path,
          genre_ids: Array.isArray(data.genres) ? data.genres.map((g: any) => Number(g.id)) : [],
        };
        if (!mergedRaw.poster_path && !mergedRaw.backdrop_path) continue;
        const item = mapDirectTmdbResultToItem(mergedRaw) as Anime;
        item.id = `tmdb-${mType}-${numericTmdbId}`;
        if (mType === 'tv') {
          item.type = 'TV Series';
          item.totalSeasons = Number(data.number_of_seasons) || 1;
          item.totalEpisodes = Number(data.number_of_episodes) || 12;
        } else {
          item.type = 'Movie';
        }
        if (!isExcludedBiggBossItem(item)) {
          mappedById.push(item);
        }
      } catch {
        // ignore individual endpoint error
      }
    }

    if (mappedById.length > 0) {
      tmdbSearchCache.set(cacheKey, { data: mappedById, ts: Date.now() });
    }
    return mappedById;
  }

  const cleanSearch = extractCleanSearchQuery(cleanRaw) || cleanRaw;
  const endpoint = mediaTypeFilter === 'movie' ? 'movie' : mediaTypeFilter === 'tv' ? 'tv' : 'multi';

  try {
    const res = await fetchUrlWithTimeout(
      `${TMDB_BASE_URL}/search/${endpoint}?api_key=${TMDB_API_KEY}&language=${language}&query=${encodeURIComponent(cleanSearch)}&include_adult=false&page=1`,
      5500
    );
    if (!res.ok) return [];

    const data = await res.json();
    const enRowsMap = new Map<string, any>();
    if (language === 'hi-IN') {
      try {
        const enRes = await fetchUrlWithTimeout(
          `${TMDB_BASE_URL}/search/${endpoint}?api_key=${TMDB_API_KEY}&language=en-US&query=${encodeURIComponent(cleanSearch)}&include_adult=false&page=1`,
          5000
        );
        if (enRes.ok) {
          const enData = await enRes.json();
          for (const er of enData?.results || []) {
            if (!er?.id || er.media_type === 'person') continue;
            const erType =
              endpoint === 'movie' ? 'movie' : endpoint === 'tv' ? 'tv' : er.media_type === 'tv' ? 'tv' : 'movie';
            enRowsMap.set(`${erType}:${Number(er.id)}`, er);
          }
        }
      } catch {
        // ignore fallback
      }
    }

    const rows: any[] = Array.isArray(data?.results) ? data.results : [];
    const mapped: Anime[] = [];
    const seenKeys = new Set<string>();

    for (const r of rows) {
      if (!r || r.media_type === 'person' || !r.id) continue;
      const resolvedMediaType =
        endpoint === 'movie' ? 'movie' : endpoint === 'tv' ? 'tv' : r.media_type === 'tv' ? 'tv' : 'movie';
      if (mediaTypeFilter === 'movie' && resolvedMediaType !== 'movie') continue;
      if (mediaTypeFilter === 'tv' && resolvedMediaType !== 'tv') continue;

      const tmdbId = Number(r.id);
      const mediaKey = `${resolvedMediaType}:${tmdbId}`;
      const enFallback = enRowsMap.get(mediaKey);
      const posterPath = r.poster_path || enFallback?.poster_path;
      if (!posterPath) continue;
      if (!Number.isFinite(tmdbId) || seenKeys.has(mediaKey)) continue;
      seenKeys.add(mediaKey);

      const mergedRow = {
        ...r,
        media_type: resolvedMediaType,
        poster_path: posterPath,
        backdrop_path: r.backdrop_path || enFallback?.backdrop_path,
        overview: r.overview || enFallback?.overview || '',
      };
      const candidateItem = mapDirectTmdbResultToItem(mergedRow) as Anime;
      if (isExcludedBiggBossItem(candidateItem) || isExcludedBiggBossItem(mergedRow)) {
        continue;
      }
      mapped.push(candidateItem);
      if (mapped.length >= 16) break;
    }

    if (mapped.length > 0) {
      tmdbSearchCache.set(cacheKey, { data: mapped, ts: Date.now() });
    }
    return mapped;
  } catch {
    return [];
  }
  })();

  tmdbSearchInFlight.set(cacheKey, pending);
  try {
    return await pending;
  } finally {
    tmdbSearchInFlight.delete(cacheKey);
  }
}

export interface ShinChanCatalogBundle {
  seriesAndSpecials: Anime[];
  newMovies: Anime[];
  classicMovies: Anime[];
  allShinChan: Anime[];
  cartoonAnimeFeed: Anime[];
  updatedAt: number;
}

const SHINCHAN_CATALOG_STORAGE_KEY = 'anivora_shinchan_catalog_v1';
const SHINCHAN_CATALOG_TTL_MS = 12 * 60 * 60 * 1000;
const SHINCHAN_COLLECTION_ID = 117354;
const TMDB_IMAGE_W500 = 'https://image.tmdb.org/t/p/w500';
const TMDB_IMAGE_ORIGINAL = 'https://image.tmdb.org/t/p/original';

function buildCuratedShinChanItem(params: {
  tmdbId: number;
  mediaType: 'tv' | 'movie';
  title: string;
  originalTitle?: string;
  releaseYear: number;
  posterPath: string;
  backdropPath: string;
  rating: number;
  description: string;
  genres: string[];
  totalEpisodes?: number;
  totalSeasons?: number;
  duration?: string;
  isShinChan?: boolean;
  shinChanGroup?: 'series' | 'new_movie' | 'classic_movie' | 'special' | 'cartoon_feed';
}): Anime {
  const isTv = params.mediaType === 'tv';
  const posterUrl = `${TMDB_IMAGE_W500}${params.posterPath}`;
  const bannerUrl = `${TMDB_IMAGE_ORIGINAL}${params.backdropPath || params.posterPath}`;
  return {
    id: `tmdb-${isTv ? 'tv' : 'movie'}-${params.tmdbId}`,
    tmdbId: params.tmdbId,
    title: params.title,
    originalTitle: params.originalTitle || params.title,
    type: isTv ? 'Series' : 'Movie',
    category: isTv ? 'Anime' : 'Anime Movies',
    genres: params.genres,
    releaseYear: params.releaseYear,
    rating: Number(params.rating.toFixed(1)),
    description: params.description,
    posterUrl,
    bannerUrl,
    duration: params.duration || (isTv ? '24m' : '1h 40m'),
    totalEpisodes: isTv ? params.totalEpisodes || 24 : 1,
    totalSeasons: isTv ? params.totalSeasons || 1 : 1,
    status: isTv && params.tmdbId === 30623 ? 'Ongoing' : 'Completed',
    originalLanguage: params.genres.includes('Cartoon') && params.tmdbId === 2777 ? 'fr' : 'ja',
    isFeatured: params.tmdbId === 30623 || params.releaseYear >= 2024,
    isShinChanCollection: Boolean(params.isShinChan),
    isCartoonAnimeZone: true,
    shinChanGroup: params.shinChanGroup,
    hindiDubAvailable: true,
    catalogBucket: isTv ? 'anime' : 'anime_movie',
    poster_path: params.posterPath,
    backdrop_path: params.backdropPath,
  } as Anime;
}

const SHINCHAN_SEED_SERIES_AND_SPECIALS: Anime[] = [
  buildCuratedShinChanItem({
    tmdbId: 30623,
    mediaType: 'tv',
    title: 'Crayon Shin-chan (Classic & New Episodes)',
    originalTitle: 'クレヨンしんちゃん',
    releaseYear: 1992,
    posterPath: '/zg19Paur3lVVSh8J4LJVO1wgBIg.jpg',
    backdropPath: '/2vEu810kBAgeyEvIYsCbNpPl4mf.jpg',
    rating: 7.7,
    description:
      'Follow the hilarious daily adventures of 5-year-old Shinnosuke Nohara, his family, Shiro, and the Kasukabe Defense Group across classic 1992 episodes through brand-new 2026 episodes.',
    genres: ['Anime', 'Cartoon', 'Comedy', 'Kids'],
    totalEpisodes: 2896,
    totalSeasons: 1,
    isShinChan: true,
    shinChanGroup: 'series',
  }),
  buildCuratedShinChanItem({
    tmdbId: 298321,
    mediaType: 'tv',
    title: 'Crayon Shin-chan: Everland',
    originalTitle: 'クレヨンしんちゃん',
    releaseYear: 2025,
    posterPath: '/qqH1gEo9mETtP9W9ZOmWuSGQxM6.jpg',
    backdropPath: '/29Zod8xlYJtn90CQe7LTeLlJIod.jpg',
    rating: 8.6,
    description:
      'New Shin-chan animated adventures packed with fresh Kasukabe comedy, mischievous pranks, and family chaos.',
    genres: ['Anime', 'Cartoon', 'Comedy', 'Kids'],
    totalEpisodes: 26,
    totalSeasons: 1,
    isShinChan: true,
    shinChanGroup: 'series',
  }),
  buildCuratedShinChanItem({
    tmdbId: 67324,
    mediaType: 'tv',
    title: 'Crayon Shin-chan Spin-off (Specials)',
    originalTitle: 'クレヨンしんちゃん外伝',
    releaseYear: 2016,
    posterPath: '/zL7zV68jIpq2IBOtlK38mlwfgI9.jpg',
    backdropPath: '/db8beCPfDT67NvUFKtY3k5NVhnu.jpg',
    rating: 7.7,
    description:
      'Official Crayon Shin-chan spin-off arcs including Alien vs. Shinnosuke, Toy Wars, Lone Wolf & Family, and O-O-O-no Shinnosuke.',
    genres: ['Anime', 'Cartoon', 'Comedy', 'Adventure'],
    totalEpisodes: 52,
    totalSeasons: 4,
    isShinChan: true,
    shinChanGroup: 'special',
  }),
  buildCuratedShinChanItem({
    tmdbId: 262657,
    mediaType: 'tv',
    title: 'Shin Chan (Classic Dub Series)',
    originalTitle: 'Shin Chan',
    releaseYear: 2006,
    posterPath: '/m4lklbc3fzGhTe8IxhVQ1JFV8et.jpg',
    backdropPath: '/dYJTm5LKiV3CsrIBKi6huImURXe.jpg',
    rating: 7.8,
    description:
      'Classic Shin-chan episodes featuring Shinnosuke Nohara and his friends in laugh-out-loud everyday misadventures.',
    genres: ['Anime', 'Cartoon', 'Comedy', 'Kids'],
    totalEpisodes: 78,
    totalSeasons: 3,
    isShinChan: true,
    shinChanGroup: 'series',
  }),
];

const SHINCHAN_SEED_NEW_MOVIES: Anime[] = [
  buildCuratedShinChanItem({
    tmdbId: 1598766,
    mediaType: 'movie',
    title: 'Crayon Shinchan: Spooky! My Yokai Vacation',
    originalTitle: '映画クレヨンしんちゃん',
    releaseYear: 2026,
    posterPath: '/zoT6Rx57gS5zUjIymUrU5RZLMUz.jpg',
    backdropPath: '/j2WBCmEEhPFQ27uqKppy0vE0LNw.jpg',
    rating: 8.2,
    description:
      'Shin-chan and the Nohara family embark on a wildly funny supernatural vacation filled with quirky yokai.',
    genres: ['Anime', 'Cartoon', 'Comedy', 'Adventure'],
    isShinChan: true,
    shinChanGroup: 'new_movie',
  }),
  buildCuratedShinChanItem({
    tmdbId: 1404404,
    mediaType: 'movie',
    title: 'Crayon Shinchan: Super Hot! The Spicy Kasukabe Dancers',
    originalTitle: '映画クレヨンしんちゃん 超華麗！灼熱のカスカベダンサーズ',
    releaseYear: 2025,
    posterPath: '/6IAvfDmAqsFTFi66Qpf0GwpLiZP.jpg',
    backdropPath: '/uHwUVYtQUHm1nYVQOuz2xPQZzFH.jpg',
    rating: 7.4,
    description:
      'The Kasukabe Defense Group travels to India for an energetic music and dance festival that turns into a hilarious rescue adventure.',
    genres: ['Anime', 'Cartoon', 'Comedy', 'Adventure'],
    isShinChan: true,
    shinChanGroup: 'new_movie',
  }),
  buildCuratedShinChanItem({
    tmdbId: 1221404,
    mediaType: 'movie',
    title: 'Crayon Shinchan: Our Dinosaur Diary',
    originalTitle: '映画クレヨンしんちゃん オラたちの恐竜日記',
    releaseYear: 2024,
    posterPath: '/n7YcOeqPOmvQ2PUatn4UqV5YStj.jpg',
    backdropPath: '/o7mV4RKh1ZwuUdsCHTgzmssENHQ.jpg',
    rating: 7.2,
    description:
      'Shiro meets a tiny baby dinosaur named Nana, sparking an unforgettable summer adventure for Shin-chan and his friends.',
    genres: ['Anime', 'Cartoon', 'Comedy', 'Adventure'],
    isShinChan: true,
    shinChanGroup: 'new_movie',
  }),
  buildCuratedShinChanItem({
    tmdbId: 1059572,
    mediaType: 'movie',
    title: 'New Dimension! Crayon Shinchan: Flying Sushi',
    originalTitle: 'しん次元！クレヨンしんちゃんTHE MOVIE',
    releaseYear: 2023,
    posterPath: '/a56Fm2YWrlnqlC3TIgDvCJdzlKI.jpg',
    backdropPath: '/gjEiHrj8dSsgL25XbIxT9o5qO3u.jpg',
    rating: 7.2,
    description:
      'In a dazzling 3D CG adventure, Shin-chan awakens telekinetic powers and must save the world with flying sushi.',
    genres: ['Anime', 'Cartoon', 'Comedy', 'Action'],
    isShinChan: true,
    shinChanGroup: 'new_movie',
  }),
  buildCuratedShinChanItem({
    tmdbId: 955666,
    mediaType: 'movie',
    title: 'Crayon Shinchan: The Tornado Legend of Ninja Mononoke',
    originalTitle: '映画クレヨンしんちゃん もののけニンジャ珍風伝',
    releaseYear: 2022,
    posterPath: '/l1AC091eh763aOrVppdX4xo6VEC.jpg',
    backdropPath: '/omh9QGm5Sdk8OfKx76ukF7tZ1Ey.jpg',
    rating: 7.2,
    description:
      'A mysterious ninja clan claims Shin-chan is their real son, whisking him away to a hidden village full of ninja secrets.',
    genres: ['Anime', 'Cartoon', 'Comedy', 'Action'],
    isShinChan: true,
    shinChanGroup: 'new_movie',
  }),
  buildCuratedShinChanItem({
    tmdbId: 795564,
    mediaType: 'movie',
    title: 'Crayon Shinchan: School Mystery! Tenkasu Academy',
    originalTitle: '映画クレヨンしんちゃん 謎メキ！花の天カス学園',
    releaseYear: 2021,
    posterPath: '/iUWTDiJMRlgNlzqxQzQCnKHO9NK.jpg',
    backdropPath: '/s7LkZrweSohEsAtUJYgVgOHNGS8.jpg',
    rating: 7.6,
    description:
      'Shin-chan and Kazama enroll in an elite boarding school and form the Kasukabe Detective Club to solve a bizarre mystery.',
    genres: ['Anime', 'Cartoon', 'Comedy', 'Mystery'],
    isShinChan: true,
    shinChanGroup: 'new_movie',
  }),
];

const SHINCHAN_SEED_CLASSIC_MOVIES: Anime[] = [
  buildCuratedShinChanItem({
    tmdbId: 37280,
    mediaType: 'movie',
    title: 'Crayon Shinchan: The Adult Empire Strikes Back',
    originalTitle: '映画クレヨンしんちゃん 嵐を呼ぶ モーレツ！オトナ帝国の逆襲',
    releaseYear: 2001,
    posterPath: '/heJkgOCx4pHqdooYA1h7B65ghvf.jpg',
    backdropPath: '/xGGqwdWOrCfOpwK6RGqswbihwxY.jpg',
    rating: 8.2,
    description:
      'Beloved Shin-chan classic where all the adults in Kasukabe fall under a nostalgic spell and the kids must bring their parents back.',
    genres: ['Anime', 'Cartoon', 'Comedy', 'Adventure'],
    isShinChan: true,
    shinChanGroup: 'classic_movie',
  }),
  buildCuratedShinChanItem({
    tmdbId: 128883,
    mediaType: 'movie',
    title: 'Crayon Shinchan: Dance! Amigo!',
    originalTitle: '映画クレヨンしんちゃん 伝説を呼ぶ 踊れ！アミーゴ！',
    releaseYear: 2006,
    posterPath: '/1fx0LcbJLxJ2bCDmhSXfaXZIZUu.jpg',
    backdropPath: '/jUKn2iQK2pd2XNM1dhcP7Gb991b.jpg',
    rating: 7.4,
    description:
      'When eerie samba-dancing clones begin replacing the citizens of Kasukabe, Shin-chan teams up to uncover the truth.',
    genres: ['Anime', 'Cartoon', 'Comedy', 'Adventure'],
    isShinChan: true,
    shinChanGroup: 'classic_movie',
  }),
  buildCuratedShinChanItem({
    tmdbId: 160446,
    mediaType: 'movie',
    title: 'Crayon Shinchan: The Kasukabe Boys of the Evening Sun',
    originalTitle: '映画クレヨンしんちゃん 嵐を呼ぶ！夕陽のカスカベボーイズ',
    releaseYear: 2004,
    posterPath: '/XJuVMEuVD8HSlQ32ZiyfgPvn0n.jpg',
    backdropPath: '/lvoACuXwhmOCr0I29QflIhYGPjd.jpg',
    rating: 7.0,
    description:
      'Shin-chan and his friends get sucked into an abandoned cinema screen and wake up inside a classic Western town.',
    genres: ['Anime', 'Cartoon', 'Comedy', 'Adventure'],
    isShinChan: true,
    shinChanGroup: 'classic_movie',
  }),
  buildCuratedShinChanItem({
    tmdbId: 104154,
    mediaType: 'movie',
    title: "Crayon Shinchan: Unkokusai's Ambition",
    originalTitle: '映画クレヨンしんちゃん 雲黒斎の野望',
    releaseYear: 1995,
    posterPath: '/rrulb5kXrwvaUrdFHQjCns3gEWx.jpg',
    backdropPath: '/g2U2a6yhXJMDFCIMH14Ol4GdzXI.jpg',
    rating: 6.5,
    description:
      'Time-traveling to feudal Japan, the Nohara family joins forces with a time patroller to stop a villain from rewriting history.',
    genres: ['Anime', 'Cartoon', 'Comedy', 'Adventure'],
    isShinChan: true,
    shinChanGroup: 'classic_movie',
  }),
];

const CARTOON_ANIME_SEED_FEED: Anime[] = [
  buildCuratedShinChanItem({
    tmdbId: 65733,
    mediaType: 'tv',
    title: 'Doraemon',
    originalTitle: 'ドラえもん',
    releaseYear: 2005,
    posterPath: '/9ZN1P32SHviL3SV51qLivxycvcx.jpg',
    backdropPath: '/c2oiRa7V3bQzof4wVGzLXtWJ5QU.jpg',
    rating: 8.1,
    description:
      'A robotic cat from the 22nd century travels back in time with futuristic gadgets to help young Nobita Nobi.',
    genres: ['Anime', 'Cartoon', 'Comedy', 'Kids'],
    totalEpisodes: 600,
    totalSeasons: 1,
    shinChanGroup: 'cartoon_feed',
  }),
  buildCuratedShinChanItem({
    tmdbId: 57911,
    mediaType: 'tv',
    title: 'Doraemon (Classic 1979)',
    originalTitle: 'ドラえもん (1979)',
    releaseYear: 1979,
    posterPath: '/bHMqPDsW7Lb71CVHXq4PuEvQ4NY.jpg',
    backdropPath: '/6oVBODwFvbDJczBFlf4J930jKZg.jpg',
    rating: 7.7,
    description:
      'The iconic classic Doraemon series packed with nostalgic episodes, Anywhere Doors, and Nobita’s everyday adventures.',
    genres: ['Anime', 'Cartoon', 'Comedy', 'Kids'],
    totalEpisodes: 500,
    totalSeasons: 1,
    shinChanGroup: 'cartoon_feed',
  }),
  buildCuratedShinChanItem({
    tmdbId: 80885,
    mediaType: 'tv',
    title: 'Ninja Hattori-kun',
    originalTitle: '忍者ハットリくん',
    releaseYear: 1981,
    posterPath: '/zVSx7lXxRKqXiQMgN6QNGgNyF5R.jpg',
    backdropPath: '/tJF9M5niAnb4fm881PGc2GwS0e1.jpg',
    rating: 7.2,
    description:
      'Young Iga ninja Kanzo Hattori moves in with Kenichi Mitsuba and helps him outsmart rival ninja Kemumaki.',
    genres: ['Anime', 'Cartoon', 'Comedy', 'Kids'],
    totalEpisodes: 120,
    totalSeasons: 1,
    shinChanGroup: 'cartoon_feed',
  }),
  buildCuratedShinChanItem({
    tmdbId: 158198,
    mediaType: 'tv',
    title: 'Ninja Hattori-kun Returns',
    originalTitle: '忍者ハットリくん リターンズ',
    releaseYear: 2013,
    posterPath: '/gt0jlGyGW11Q1HQ7AtFAvioKOV9.jpg',
    backdropPath: '/9AfRcrzltb1jTGQyuqoAmfZrprd.jpg',
    rating: 7.8,
    description:
      'Brand-new HD adventures of Hattori, Shinzo, Shishimaru, and Kenichi packed with ninja action and comedy.',
    genres: ['Anime', 'Cartoon', 'Comedy', 'Kids'],
    totalEpisodes: 52,
    totalSeasons: 2,
    shinChanGroup: 'cartoon_feed',
  }),
  buildCuratedShinChanItem({
    tmdbId: 60572,
    mediaType: 'tv',
    title: 'Pokémon',
    originalTitle: 'ポケットモンスター',
    releaseYear: 1997,
    posterPath: '/lP4zwr0F7hWTbAFltfoFTc2AxRG.jpg',
    backdropPath: '/yYpQV25I7XB6S0POJOScPjxYWV5.jpg',
    rating: 8.0,
    description:
      'Join Ash Ketchum and Pikachu on their legendary quest across regions to become a Pokémon Master.',
    genres: ['Anime', 'Cartoon', 'Adventure', 'Kids'],
    totalEpisodes: 276,
    totalSeasons: 25,
    shinChanGroup: 'cartoon_feed',
  }),
  buildCuratedShinChanItem({
    tmdbId: 220150,
    mediaType: 'tv',
    title: 'Pokémon Horizons',
    originalTitle: 'ポケットモンスター (2023)',
    releaseYear: 2023,
    posterPath: '/amemXW39lMbNBJFRMJ5W7q9mLP2.jpg',
    backdropPath: '/d0axpGojOqDag5lDa0eNSEtw11l.jpg',
    rating: 8.5,
    description:
      'A new generation of Pokémon trainers sets off across the world with Liko, Roy, and Captain Pikachu.',
    genres: ['Anime', 'Cartoon', 'Adventure', 'Kids'],
    totalEpisodes: 90,
    totalSeasons: 2,
    shinChanGroup: 'cartoon_feed',
  }),
  buildCuratedShinChanItem({
    tmdbId: 65739,
    mediaType: 'tv',
    title: 'Perman',
    originalTitle: 'パーマン',
    releaseYear: 1967,
    posterPath: '/gIYb3boKJ7QScJwzmcUs2ztb84U.jpg',
    backdropPath: '/c7mEIDPaZu9HbUZEZdMDObvMM0d.jpg',
    rating: 7.4,
    description:
      'Clumsy schoolboy Mitsuo Suwa is gifted a superhero helmet, cape, and badge by Birdman to become Perman.',
    genres: ['Anime', 'Cartoon', 'Comedy', 'Kids'],
    totalEpisodes: 65,
    totalSeasons: 1,
    shinChanGroup: 'cartoon_feed',
  }),
  buildCuratedShinChanItem({
    tmdbId: 2777,
    mediaType: 'tv',
    title: 'Oggy and the Cockroaches',
    originalTitle: 'Oggy et les Cafards',
    releaseYear: 1999,
    posterPath: '/aFAN9aKm0OblOr30ROejJCV8rGf.jpg',
    backdropPath: '/fVO7r9tAnauny8DAqbetlQ1tVtu.jpg',
    rating: 7.5,
    description:
      'Non-stop slapstick comedy as easygoing blue cat Oggy battles three mischievous cockroaches: Joey, Marky, and Dee Dee.',
    genres: ['Cartoon', 'Comedy', 'Kids'],
    totalEpisodes: 195,
    totalSeasons: 7,
    shinChanGroup: 'cartoon_feed',
  }),
  buildCuratedShinChanItem({
    tmdbId: 47480,
    mediaType: 'tv',
    title: 'The Tom and Jerry Show',
    originalTitle: 'The Tom and Jerry Show',
    releaseYear: 2014,
    posterPath: '/41EWXLXTZO4MLb2BL28mWZuydyq.jpg',
    backdropPath: '/utqCOvMmjjMTlXNZz6PHOzRM5QP.jpg',
    rating: 7.4,
    description:
      'Classic cat-and-mouse slapstick chases return in crisp modern animation featuring Tom, Jerry, Spike, and Tuffy.',
    genres: ['Cartoon', 'Comedy', 'Kids'],
    totalEpisodes: 117,
    totalSeasons: 5,
    shinChanGroup: 'cartoon_feed',
  }),
  buildCuratedShinChanItem({
    tmdbId: 676,
    mediaType: 'tv',
    title: 'Tom and Jerry Tales',
    originalTitle: 'Tom and Jerry Tales',
    releaseYear: 2006,
    posterPath: '/pN62q56yYT617Y5Y8E7QpPIl5z5.jpg',
    backdropPath: '/e7gXqszTL2hWhTOkGA1HIJFnSZ0.jpg',
    rating: 7.8,
    description:
      'Timeless Tom and Jerry cartoon adventures packed with wild traps, hilarious chases, and classic comedy.',
    genres: ['Cartoon', 'Comedy', 'Kids'],
    totalEpisodes: 26,
    totalSeasons: 2,
    shinChanGroup: 'cartoon_feed',
  }),
];

function buildDefaultShinChanBundle(): ShinChanCatalogBundle {
  const allShinChan = dedupeShinChanAnimeList([
    ...SHINCHAN_SEED_SERIES_AND_SPECIALS,
    ...SHINCHAN_SEED_NEW_MOVIES,
    ...SHINCHAN_SEED_CLASSIC_MOVIES,
  ]);
  return {
    seriesAndSpecials: SHINCHAN_SEED_SERIES_AND_SPECIALS,
    newMovies: SHINCHAN_SEED_NEW_MOVIES,
    classicMovies: SHINCHAN_SEED_CLASSIC_MOVIES,
    allShinChan,
    cartoonAnimeFeed: CARTOON_ANIME_SEED_FEED,
    updatedAt: 0,
  };
}

function dedupeShinChanAnimeList(items: Anime[]): Anime[] {
  const seen = new Set<string>();
  const out: Anime[] = [];
  for (const item of items) {
    if (!item || !item.id || !item.posterUrl) continue;
    const isTv =
      String(item.type || '').toLowerCase().includes('series') ||
      String(item.id || '').startsWith('tmdb-tv-');
    const key = item.tmdbId ? `${isTv ? 'tv' : 'movie'}:${item.tmdbId}` : item.id;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export function isShinChanOrCartoonCuratedItem(item?: Anime | null): boolean {
  if (!item) return false;
  const raw = item as any;
  if (raw.isShinChanCollection || raw.isCartoonAnimeZone) return true;
  const titleLower = `${item.title || ''} ${item.originalTitle || ''}`.toLowerCase();
  return /shin[\s-]?chan|crayon\s*shin|doraemon|ninja\s*hattori|perman|oggy|tom\s+and\s+jerry|pok[eé]mon/i.test(
    titleLower
  );
}

let shinChanCatalogMemCache: ShinChanCatalogBundle | null = null;
let shinChanCatalogInFlight: Promise<ShinChanCatalogBundle> | null = null;

export function getCachedShinChanCatalog(): ShinChanCatalogBundle {
  if (shinChanCatalogMemCache && shinChanCatalogMemCache.allShinChan.length > 0) {
    return shinChanCatalogMemCache;
  }
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(SHINCHAN_CATALOG_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as ShinChanCatalogBundle;
        if (
          parsed &&
          Array.isArray(parsed.allShinChan) &&
          parsed.allShinChan.length > 0 &&
          Array.isArray(parsed.cartoonAnimeFeed)
        ) {
          shinChanCatalogMemCache = parsed;
          return parsed;
        }
      }
    }
  } catch {
    // ignore storage errors
  }
  const fallback = buildDefaultShinChanBundle();
  shinChanCatalogMemCache = fallback;
  return fallback;
}

export async function fetchShinChanCatalogFromTmdb(
  forceRefresh: boolean = false
): Promise<ShinChanCatalogBundle> {
  const existing = getCachedShinChanCatalog();
  if (
    !forceRefresh &&
    existing.updatedAt > 0 &&
    Date.now() - existing.updatedAt < SHINCHAN_CATALOG_TTL_MS &&
    existing.allShinChan.length >= 16
  ) {
    return existing;
  }

  if (shinChanCatalogInFlight) {
    return shinChanCatalogInFlight;
  }

  const pending = (async (): Promise<ShinChanCatalogBundle> => {
    try {
      const [collectionRes, searchTvRes, searchMovieRes, cartoonDiscoverRes] = await Promise.all([
        fetchTmdbWithTimeout(
          `${TMDB_BASE_URL}/collection/${SHINCHAN_COLLECTION_ID}?api_key=${TMDB_API_KEY}&language=en-US`,
          6500
        ),
        fetchTmdbWithTimeout(
          `${TMDB_BASE_URL}/search/tv?api_key=${TMDB_API_KEY}&language=en-US&query=Crayon%20Shin-chan&include_adult=false&page=1`,
          6500
        ),
        fetchTmdbWithTimeout(
          `${TMDB_BASE_URL}/search/movie?api_key=${TMDB_API_KEY}&language=en-US&query=Crayon%20Shin-chan&include_adult=false&page=1`,
          6500
        ),
        fetchTmdbWithTimeout(
          `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&language=en-US&with_genres=16,35&with_original_language=ja&sort_by=popularity.desc&include_adult=false&page=1`,
          6500
        ),
      ]);

      const seriesAndSpecials: Anime[] = [...SHINCHAN_SEED_SERIES_AND_SPECIALS];
      const newMovies: Anime[] = [...SHINCHAN_SEED_NEW_MOVIES];
      const classicMovies: Anime[] = [...SHINCHAN_SEED_CLASSIC_MOVIES];
      const cartoonAnimeFeed: Anime[] = [...CARTOON_ANIME_SEED_FEED];

      if (collectionRes && collectionRes.ok) {
        const colData = await collectionRes.json();
        const parts: any[] = Array.isArray(colData?.parts) ? colData.parts : [];
        const sortedParts = parts
          .filter((p) => p && p.id && p.poster_path)
          .sort((a, b) => {
            const ya = parseInt(String(a.release_date || '0').slice(0, 4), 10) || 0;
            const yb = parseInt(String(b.release_date || '0').slice(0, 4), 10) || 0;
            return yb - ya;
          });

        for (const p of sortedParts) {
          const year = parseInt(String(p.release_date || '2000').slice(0, 4), 10) || 2000;
          const isNew = year >= 2018;
          const item = buildCuratedShinChanItem({
            tmdbId: Number(p.id),
            mediaType: 'movie',
            title: String(p.title || p.original_title || 'Crayon Shin-chan Movie').trim(),
            originalTitle: p.original_title || p.title,
            releaseYear: year,
            posterPath: p.poster_path,
            backdropPath: p.backdrop_path || p.poster_path,
            rating: Number(p.vote_average) > 0 ? Number(p.vote_average) : 7.3,
            description:
              p.overview ||
              'Official Crayon Shin-chan theatrical movie adventure with Shinnosuke Nohara and the Kasukabe Defense Group.',
            genres: ['Anime', 'Cartoon', 'Comedy', 'Adventure'],
            isShinChan: true,
            shinChanGroup: isNew ? 'new_movie' : 'classic_movie',
          });
          if (isNew) {
            newMovies.push(item);
          } else {
            classicMovies.push(item);
          }
        }
      }

      if (searchTvRes && searchTvRes.ok) {
        const tvData = await searchTvRes.json();
        const rows: any[] = Array.isArray(tvData?.results) ? tvData.results : [];
        for (const r of rows) {
          if (!r || !r.id || !r.poster_path) continue;
          const year = parseInt(String(r.first_air_date || '2016').slice(0, 4), 10) || 2016;
          seriesAndSpecials.push(
            buildCuratedShinChanItem({
              tmdbId: Number(r.id),
              mediaType: 'tv',
              title: String(r.name || r.original_name || 'Crayon Shin-chan').trim(),
              originalTitle: r.original_name || r.name,
              releaseYear: year,
              posterPath: r.poster_path,
              backdropPath: r.backdrop_path || r.poster_path,
              rating: Number(r.vote_average) > 0 ? Number(r.vote_average) : 7.6,
              description:
                r.overview ||
                'Crayon Shin-chan animated series and specials starring Shinnosuke Nohara.',
              genres: ['Anime', 'Cartoon', 'Comedy', 'Kids'],
              totalEpisodes: Number(r.id) === 30623 ? 2896 : 26,
              isShinChan: true,
              shinChanGroup: 'series',
            })
          );
        }
      }

      if (searchMovieRes && searchMovieRes.ok) {
        const mvData = await searchMovieRes.json();
        const rows: any[] = Array.isArray(mvData?.results) ? mvData.results : [];
        for (const r of rows) {
          if (!r || !r.id || !r.poster_path) continue;
          const titleStr = String(r.title || r.original_title || '').trim();
          if (!/shin[\s-]?chan|shinnosuke|crayon/i.test(titleStr)) continue;
          const year = parseInt(String(r.release_date || '2018').slice(0, 4), 10) || 2018;
          const isSpecial = /special|gaiden|kamen rider|alien vs|toy wars|outer space/i.test(titleStr);
          const item = buildCuratedShinChanItem({
            tmdbId: Number(r.id),
            mediaType: 'movie',
            title: titleStr,
            originalTitle: r.original_title || titleStr,
            releaseYear: year,
            posterPath: r.poster_path,
            backdropPath: r.backdrop_path || r.poster_path,
            rating: Number(r.vote_average) > 0 ? Number(r.vote_average) : 7.2,
            description:
              r.overview ||
              'Crayon Shin-chan animated special & movie adventure.',
            genres: ['Anime', 'Cartoon', 'Comedy', 'Kids'],
            isShinChan: true,
            shinChanGroup: isSpecial ? 'special' : year >= 2018 ? 'new_movie' : 'classic_movie',
          });
          if (isSpecial) {
            seriesAndSpecials.push(item);
          } else if (year >= 2018) {
            newMovies.push(item);
          } else {
            classicMovies.push(item);
          }
        }
      }

      if (cartoonDiscoverRes && cartoonDiscoverRes.ok) {
        const discData = await cartoonDiscoverRes.json();
        const rows: any[] = Array.isArray(discData?.results) ? discData.results : [];
        for (const r of rows.slice(0, 14)) {
          if (!r || !r.id || !r.poster_path || Number(r.id) === 30623) continue;
          const year = parseInt(String(r.first_air_date || '2020').slice(0, 4), 10) || 2020;
          cartoonAnimeFeed.push(
            buildCuratedShinChanItem({
              tmdbId: Number(r.id),
              mediaType: 'tv',
              title: String(r.name || r.original_name || 'Anime Series').trim(),
              originalTitle: r.original_name || r.name,
              releaseYear: year,
              posterPath: r.poster_path,
              backdropPath: r.backdrop_path || r.poster_path,
              rating: Number(r.vote_average) > 0 ? Number(r.vote_average) : 7.6,
              description: r.overview || 'Popular comedy anime & cartoon series.',
              genres: ['Anime', 'Cartoon', 'Comedy'],
              totalEpisodes: 24,
              shinChanGroup: 'cartoon_feed',
            })
          );
        }
      }

      const dedupedSeriesAndSpecials = dedupeShinChanAnimeList(seriesAndSpecials);
      const dedupedNewMovies = dedupeShinChanAnimeList(newMovies).sort(
        (a, b) => (Number(b.releaseYear) || 0) - (Number(a.releaseYear) || 0)
      );
      const dedupedClassicMovies = dedupeShinChanAnimeList(classicMovies).sort(
        (a, b) => (Number(b.rating) || 0) - (Number(a.rating) || 0)
      );
      const dedupedCartoonFeed = dedupeShinChanAnimeList(cartoonAnimeFeed);
      const allShinChan = dedupeShinChanAnimeList([
        ...dedupedSeriesAndSpecials,
        ...dedupedNewMovies,
        ...dedupedClassicMovies,
      ]);

      const bundle: ShinChanCatalogBundle = {
        seriesAndSpecials: dedupedSeriesAndSpecials,
        newMovies: dedupedNewMovies,
        classicMovies: dedupedClassicMovies,
        allShinChan,
        cartoonAnimeFeed: dedupedCartoonFeed,
        updatedAt: Date.now(),
      };

      shinChanCatalogMemCache = bundle;
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.setItem(SHINCHAN_CATALOG_STORAGE_KEY, JSON.stringify(bundle));
        }
      } catch {
        // ignore storage quota errors
      }
      return bundle;
    } catch {
      return existing;
    }
  })();

  shinChanCatalogInFlight = pending;
  try {
    return await pending;
  } finally {
    shinChanCatalogInFlight = null;
  }
}

export async function searchTmdbLiveCatalog(rawQuery: string): Promise<Anime[]> {
  const normalizedQ = String(rawQuery || '').trim().toLowerCase();
  const isShinChanQuery = /shin[\s-]?chan|shinnosuke|crayon|kasukabe|doraemon|hattori|perman|oggy|tom\s*(?:&|and)\s*jerry/i.test(
    normalizedQ
  );
  const localBoostedHits: Anime[] = [];
  if (isShinChanQuery) {
    const bundle = getCachedShinChanCatalog();
    const pool = [...bundle.allShinChan, ...bundle.cartoonAnimeFeed];
    for (const item of pool) {
      const hay = `${item.title || ''} ${item.originalTitle || ''} ${item.description || ''}`.toLowerCase();
      if (
        hay.includes(normalizedQ) ||
        (/shin[\s-]?chan|shinnosuke|crayon/i.test(normalizedQ) &&
          /shin[\s-]?chan|shinnosuke|crayon/i.test(hay))
      ) {
        localBoostedHits.push(item);
      }
    }
  }

  const hasDevanagari = /[\u0900-\u097f]/.test(rawQuery || '');
  let remoteHits: Anime[] = [];
  if (hasDevanagari) {
    const [hiHits, enHits] = await Promise.all([
      searchTmdbByIdOrQuery(rawQuery, 'all', 'hi-IN').catch(() => [] as Anime[]),
      searchTmdbByIdOrQuery(rawQuery, 'all', 'en-US').catch(() => [] as Anime[]),
    ]);
    remoteHits = [...hiHits, ...enHits];
  } else {
    remoteHits = await searchTmdbByIdOrQuery(rawQuery, 'all', 'en-US');
  }

  const cleanRemote = remoteHits.filter((item) => !isExcludedBiggBossItem(item));
  if (localBoostedHits.length === 0) return cleanRemote;
  return dedupeShinChanAnimeList([...localBoostedHits, ...cleanRemote]).filter(
    (item) => !isExcludedBiggBossItem(item)
  );
}




