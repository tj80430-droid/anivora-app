/**
 * AniVora Dedicated Off-Main-Thread Data Engine Worker
 *
 * Runs heavy TMDB/catalog fetching, JSON parsing, response normalization,
 * search & category indexing/filtering/sorting, deduplication, and
 * L1 memory + L2 IndexedDB caching completely off the main UI thread.
 */

import type { Anime } from '../types';

export interface WorkerFetchJsonRequest {
  url: string;
  timeoutMs?: number;
  cacheTtlMs?: number;
  forceRefresh?: boolean;
}

export interface WorkerFetchJsonResult {
  ok: boolean;
  fromCache: boolean;
  data: unknown | null;
}

export interface WorkerTmdbNormalizeJob {
  url: string;
  mediaKind: 'movie' | 'tv' | 'mixed';
  bucket: string;
  platformId?: string;
  minYear?: number;
  minVotes?: number;
  excludeAnimation?: boolean;
  skipBollywoodStrictLang?: boolean;
  timeoutMs?: number;
  cacheTtlMs?: number;
}

export interface WorkerSearchCatalogPayload {
  query: string;
  extraItems?: Anime[];
  blockedTmdbIds?: number[];
  limit?: number;
}

export interface WorkerFilterCatalogPayload {
  category: string;
  platformId?: string;
  extraPlatformItems?: Anime[];
  deletedIds?: string[];
  blockedTmdbIds?: number[];
  blockedMovieIds?: string[];
  limit?: number;
}

export interface WorkerPrepareMetadataPayload {
  url: string;
  fallbackUrl?: string;
  timeoutMs?: number;
  cacheTtlMs?: number;
}

export type DataEngineRequestMessage =
  | { id: string; group?: string; type: 'PING' }
  | { id: string; type: 'CANCEL'; targetId: string }
  | { id: string; type: 'CANCEL_GROUP'; group: string }
  | { id: string; group?: string; type: 'CACHE_GET'; payload: { key: string } }
  | { id: string; group?: string; type: 'CACHE_SET'; payload: { key: string; value: unknown; ttlMs?: number } }
  | { id: string; group?: string; type: 'FETCH_JSON_BATCH'; payload: { requests: WorkerFetchJsonRequest[] } }
  | {
      id: string;
      group?: string;
      type: 'FETCH_AND_NORMALIZE_TMDB';
      payload: { jobs: WorkerTmdbNormalizeJob[]; blockedTmdbIds?: number[] };
    }
  | { id: string; group?: string; type: 'INDEX_CATALOG'; payload: { versionKey: string; items: Anime[] } }
  | { id: string; group?: string; type: 'SEARCH_CATALOG'; payload: WorkerSearchCatalogPayload }
  | { id: string; group?: string; type: 'FILTER_CATALOG_SLICE'; payload: WorkerFilterCatalogPayload }
  | { id: string; group?: string; type: 'PREPARE_METADATA'; payload: WorkerPrepareMetadataPayload };

export interface DataEngineResponseMessage {
  id: string;
  ok: boolean;
  data?: unknown;
  error?: string;
  cancelled?: boolean;
}

interface WorkerGlobalLike {
  onmessage: ((event: MessageEvent<DataEngineRequestMessage>) => void) | null;
  postMessage: (message: DataEngineResponseMessage) => void;
}

const workerScope = globalThis as unknown as WorkerGlobalLike;

// ============================================================================
// 1. L1 In-Memory LRU + L2 IndexedDB Cache (Completely Off Main Thread)
// ============================================================================
const IDB_NAME = 'anivora_data_engine_v1';
const IDB_STORE = 'kv_cache';
const IDB_VERSION = 1;
const MAX_MEM_CACHE_ENTRIES = 220;

interface CacheRecord {
  key: string;
  value: unknown;
  expiresAt: number;
  savedAt: number;
}

const memCache = new Map<string, CacheRecord>();
let idbPromise: Promise<IDBDatabase | null> | null = null;

function openCacheDb(): Promise<IDBDatabase | null> {
  if (idbPromise) return idbPromise;
  if (typeof indexedDB === 'undefined') {
    idbPromise = Promise.resolve(null);
    return idbPromise;
  }
  idbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return idbPromise;
}

function setMemCache(key: string, record: CacheRecord): void {
  if (memCache.has(key)) {
    memCache.delete(key);
  }
  memCache.set(key, record);
  if (memCache.size > MAX_MEM_CACHE_ENTRIES) {
    const oldestKey = memCache.keys().next().value;
    if (oldestKey !== undefined) {
      memCache.delete(oldestKey);
    }
  }
}

async function cacheGet<T = unknown>(key: string): Promise<T | null> {
  const now = Date.now();
  const memHit = memCache.get(key);
  if (memHit) {
    if (memHit.expiresAt > now) {
      return memHit.value as T;
    }
    memCache.delete(key);
  }

  const db = await openCacheDb();
  if (!db) return null;

  return new Promise<T | null>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(key);
      req.onsuccess = () => {
        const rec = req.result as CacheRecord | undefined;
        if (!rec || rec.expiresAt <= now) {
          resolve(null);
          return;
        }
        setMemCache(key, rec);
        resolve(rec.value as T);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function cacheSet(key: string, value: unknown, ttlMs: number = 10 * 60 * 1000): Promise<void> {
  const now = Date.now();
  const record: CacheRecord = {
    key,
    value,
    savedAt: now,
    expiresAt: now + Math.max(5_000, ttlMs),
  };
  setMemCache(key, record);

  const db = await openCacheDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

// ============================================================================
// 2. Request Cancellation & Group Tracking
// ============================================================================
interface ActiveTask {
  id: string;
  group?: string;
  controller: AbortController;
}

const activeTasks = new Map<string, ActiveTask>();

function registerTask(id: string, group?: string): AbortController {
  const controller = new AbortController();
  activeTasks.set(id, { id, group, controller });
  return controller;
}

function unregisterTask(id: string): void {
  activeTasks.delete(id);
}

function cancelTaskById(targetId: string): void {
  const task = activeTasks.get(targetId);
  if (task) {
    task.controller.abort();
    activeTasks.delete(targetId);
  }
}

function cancelTasksByGroup(group: string): void {
  if (!group) return;
  for (const [id, task] of activeTasks.entries()) {
    if (task.group === group) {
      task.controller.abort();
      activeTasks.delete(id);
    }
  }
}

// ============================================================================
// 3. Off-Thread Fetch + JSON Parse + TMDB Normalization Helpers
// ============================================================================
const TMDB_GENRE_MAP: Record<number, string> = {
  28: 'Action',
  12: 'Adventure',
  16: 'Animation',
  35: 'Comedy',
  80: 'Crime',
  99: 'Documentary',
  18: 'Drama',
  10751: 'Family',
  14: 'Fantasy',
  36: 'History',
  27: 'Horror',
  10402: 'Music',
  9648: 'Mystery',
  10749: 'Romance',
  878: 'Sci-Fi',
  10770: 'Drama',
  53: 'Thriller',
  10752: 'War',
  37: 'Western',
  10759: 'Action',
  10765: 'Sci-Fi',
};

const SOUTH_LANG_LABELS: Record<string, string> = {
  te: 'Telugu',
  ta: 'Tamil',
  kn: 'Kannada',
  ml: 'Malayalam',
};

const HINDI_SEARCH_ALIASES: Record<string, string[]> = {
  'पुष्पा': ['pushpa'],
  'पुष्पा 2': ['pushpa 2'],
  'स्त्री': ['stree'],
  'स्त्री 2': ['stree 2'],
  'जवान': ['jawan'],
  'पठान': ['pathaan'],
  'कल्कि': ['kalki'],
  'एनिमल': ['animal'],
  'दंगल': ['dangal'],
  'बाहुबली': ['baahubali'],
  'केजीएफ': ['kgf'],
  'मिर्जापुर': ['mirzapur'],
  'पंचायत': ['panchayat'],
  'छावा': ['chhaava'],
  'एनीमे': ['anime'],
  'हिंदी': ['hindi'],
  'बॉलीवुड': ['bollywood'],
  'हॉलीवुड': ['hollywood'],
};

const EXPLICIT_BLOCK_PATTERN =
  /\b(porn|xxx|hentai|brazzers|xvideos|xnxx|pornhub|onlyfans|nude|erotic\s+film|adult\s+video|sex\s+tape)\b/i;

const BIGG_BOSS_BLOCK_PATTERN = /(?:\bbigg?\s*boss\b|biggboss|bigg[-_]?boss)/i;
const BIGG_BOSS_EXCLUDED_TMDB_IDS = new Set<number>([15065, 130754]);

function isExcludedWorkerBiggBoss(raw: any): boolean {
  if (!raw) return false;
  if (Boolean(raw.isBiggBossShow)) return true;
  const tid = Number(raw.tmdbId ?? raw.id) || 0;
  if (BIGG_BOSS_EXCLUDED_TMDB_IDS.has(tid)) return true;
  const text = [
    raw.id,
    raw.title,
    raw.originalTitle,
    raw.name,
    raw.original_name,
    raw.subtitle,
    raw.badge,
    raw.category,
    raw.tagline,
    raw.description,
  ]
    .map((v) => String(v || ''))
    .join(' ');
  return BIGG_BOSS_BLOCK_PATTERN.test(text);
}

function getTodayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function isReleasedDate(rawDate?: string): boolean {
  if (!rawDate) return true;
  const trimmed = String(rawDate).trim();
  if (trimmed.length < 4) return true;
  return trimmed <= getTodayIso();
}

function isValidW500Poster(url?: string): boolean {
  if (!url) return false;
  return /^https:\/\/image\.tmdb\.org\/t\/p\/w500\/[a-zA-Z0-9_-]+\.(?:jpg|jpeg|png|webp)$/i.test(url.trim());
}

function cleanTitleText(raw?: string): string {
  return String(raw || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeTitleKey(raw?: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9\u0900-\u097f\u3040-\u30ff\u4e00-\u9faf]+/g, ' ')
    .trim();
}

function normalizeCompactKey(raw?: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]/g, '');
}

function expandHindiTerms(rawQ: string): string[] {
  const lower = rawQ.toLowerCase().trim();
  const terms = [lower];
  for (const [hi, mapped] of Object.entries(HINDI_SEARCH_ALIASES)) {
    if (lower.includes(hi)) {
      terms.push(...mapped);
    }
  }
  return Array.from(new Set(terms));
}

async function fetchJsonSingle(
  req: WorkerFetchJsonRequest,
  outerSignal: AbortSignal
): Promise<WorkerFetchJsonResult> {
  const cacheKey = `json:${req.url}`;
  const ttlMs = typeof req.cacheTtlMs === 'number' ? req.cacheTtlMs : 0;

  if (ttlMs > 0 && !req.forceRefresh) {
    const cached = await cacheGet<unknown>(cacheKey);
    if (cached !== null) {
      return { ok: true, fromCache: true, data: cached };
    }
  }

  if (outerSignal.aborted) {
    return { ok: false, fromCache: false, data: null };
  }

  const timeoutMs = Math.max(1200, Math.min(20000, req.timeoutMs ?? 5000));
  const localController = new AbortController();
  const onAbort = () => localController.abort();
  outerSignal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => localController.abort(), timeoutMs);

  try {
    const res = await fetch(req.url, { signal: localController.signal });
    if (!res.ok) {
      return { ok: false, fromCache: false, data: null };
    }
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('text/html')) {
      return { ok: false, fromCache: false, data: null };
    }
    const json = await res.json();
    if (ttlMs > 0 && json !== null && json !== undefined) {
      void cacheSet(cacheKey, json, ttlMs);
    }
    return { ok: true, fromCache: false, data: json };
  } catch {
    return { ok: false, fromCache: false, data: null };
  } finally {
    clearTimeout(timer);
    outerSignal.removeEventListener('abort', onAbort);
  }
}

function normalizeRawTmdbEntry(
  raw: Record<string, any>,
  job: WorkerTmdbNormalizeJob,
  orderIdx: number
): Anime | null {
  if (!raw || raw.adult === true) return null;
  const tid = Number(raw.id);
  if (!Number.isInteger(tid) || tid <= 0) return null;

  const posterPath = typeof raw.poster_path === 'string' ? raw.poster_path.trim() : '';
  if (!posterPath || !posterPath.startsWith('/')) return null;
  const posterUrl = `https://image.tmdb.org/t/p/w500${posterPath}`;
  if (!isValidW500Poster(posterUrl)) return null;

  const backdropPath = typeof raw.backdrop_path === 'string' ? raw.backdrop_path.trim() : '';
  const bannerUrl =
    backdropPath && backdropPath.startsWith('/')
      ? `https://image.tmdb.org/t/p/w1280${backdropPath}`
      : posterUrl;

  const genreIds: number[] = Array.isArray(raw.genre_ids) ? raw.genre_ids : [];
  if (job.excludeAnimation && genreIds.includes(16)) return null;

  const isTv =
    job.mediaKind === 'tv' ||
    (job.mediaKind === 'mixed' && (raw.media_type === 'tv' || (!raw.title && Boolean(raw.name))));

  const rawDate = String(isTv ? raw.first_air_date || '' : raw.release_date || '').trim();
  if (!isReleasedDate(rawDate)) return null;
  const releaseYear = Number(rawDate.slice(0, 4)) || 2024;
  if (job.minYear && releaseYear < job.minYear) return null;

  const voteCount = Number(raw.vote_count) || 0;
  if (job.minVotes && voteCount < job.minVotes) return null;

  const title = cleanTitleText(isTv ? raw.name || raw.original_name : raw.title || raw.original_title);
  if (!title || EXPLICIT_BLOCK_PATTERN.test(title) || isExcludedWorkerBiggBoss(raw)) return null;

  const origLang = String(raw.original_language || 'en').toLowerCase();
  if (
    job.bucket === 'bollywood' &&
    !job.skipBollywoodStrictLang &&
    origLang !== 'hi' &&
    !(origLang in SOUTH_LANG_LABELS)
  ) {
    return null;
  }

  const genres = genreIds
    .map((gid) => TMDB_GENRE_MAP[gid])
    .filter((g): g is string => Boolean(g));
  const finalGenres = genres.length > 0 ? Array.from(new Set(genres)).slice(0, 4) : ['Action', 'Drama'];

  const isAnime =
    job.bucket === 'anime' ||
    job.bucket === 'anime_movie' ||
    (origLang === 'ja' && genreIds.includes(16));

  const category = isAnime
    ? isTv
      ? 'Anime Series'
      : 'Anime Movies'
    : origLang === 'hi'
      ? isTv
        ? 'Hindi Web Series'
        : 'Bollywood Movies'
      : origLang in SOUTH_LANG_LABELS
        ? 'South Hindi Dubbed'
        : origLang === 'ko'
          ? isTv
            ? 'Korean Drama'
            : 'Korean Movies'
          : isTv
            ? 'Web Series'
            : 'Hollywood Movies';

  const audioLanguages =
    origLang === 'hi'
      ? ['Hindi', 'English']
      : origLang in SOUTH_LANG_LABELS
        ? ['Hindi Dub', SOUTH_LANG_LABELS[origLang], 'English']
        : ['Hindi Dub', 'English'];

  const rating = Math.max(5.5, Math.min(9.6, Number(raw.vote_average) || 7.2));
  const id = isTv ? `tmdb-tv-${tid}` : `tmdb-${tid}`;

  return {
    id,
    tmdbId: tid,
    title,
    originalTitle: cleanTitleText(isTv ? raw.original_name || title : raw.original_title || title),
    description: typeof raw.overview === 'string' ? raw.overview.trim() : '',
    posterUrl,
    bannerUrl,
    rating: Number(rating.toFixed(1)),
    releaseYear,
    genres: finalGenres,
    category,
    originalLanguage: origLang,
    audioLanguages,
    type: isTv ? 'TV Series' : 'Movie',
    status: 'Completed',
    totalSeasons: 1,
    totalEpisodes: isTv ? 12 : 1,
    published: true,
    isFeatured: true,
    isTrending: true,
    isPopular: true,
    createdAt: new Date(Date.UTC(2026, 10, 15, 23, 59, 0) - orderIdx * 1000).toISOString(),
    ...({
      catalogBucket: job.bucket,
      ...(job.platformId ? { platformId: job.platformId } : {}),
      tmdbPopularity: Number(raw.popularity) || 0,
      tmdbVoteCount: voteCount,
      hindiDubAvailable: true,
      isExpandedCatalog: true,
    } as Partial<Anime>),
  };
}

// ============================================================================
// 4. Off-Thread Pre-Indexed Catalog for Instant Search & Category Slicing
// ============================================================================
interface IndexedCatalogEntry {
  anime: Anime;
  id: string;
  tmdbKey: string;
  cleanTitleLower: string;
  titleNorm: string;
  titleCompact: string;
  origTitleNorm: string;
  origLang: string;
  catLower: string;
  bucketLower: string;
  platformId: string;
  genresLower: string;
  castLower: string;
  taglineLower: string;
  isTvSeries: boolean;
  isAnime: boolean;
  hasHindi: boolean;
  isPanIndiaHindi: boolean;
  isSrkCollection: boolean;
  hasDirectStream: boolean;
  freshnessScore: number;
}

let indexedVersionKey = '';
let indexedEntries: IndexedCatalogEntry[] = [];
let indexedByTmdbKey = new Map<string, Anime>();
let indexedByNormTitle = new Map<string, Anime>();

function computeMediaTmdbKey(item: Anime): string {
  const tid = Number(item?.tmdbId) || 0;
  if (tid <= 0) return '';
  const typeLower = String(item.type || '').toLowerCase();
  const isTv =
    typeLower.includes('series') ||
    typeLower === 'tv' ||
    String(item.id || '').toLowerCase().startsWith('tmdb-tv-');
  return `${isTv ? 'tv' : 'movie'}:${tid}`;
}

function hasDirectPlayableStream(item: Anime): boolean {
  const v = String(item.videoUrl || '').trim();
  if (v && !/youtube\.com|youtu\.be/i.test(v)) return true;
  if (Array.isArray(item.servers)) {
    return item.servers.some((s) => s && typeof s.url === 'string' && s.url.trim().length > 8);
  }
  return false;
}

function detectIsAnime(item: Anime): boolean {
  const cat = String(item.category || '').toLowerCase();
  const bucket = String((item as any).catalogBucket || '').toLowerCase();
  const lang = String(item.originalLanguage || '').toLowerCase();
  const genres = Array.isArray(item.genres) ? item.genres.map((g) => g.toLowerCase()) : [];
  return (
    bucket === 'anime' ||
    bucket === 'anime_movie' ||
    cat.includes('anime') ||
    String(item.type || '').toLowerCase() === 'anime' ||
    (lang === 'ja' && genres.includes('animation'))
  );
}

function detectIsSeries(item: Anime): boolean {
  const cat = String(item.category || '').toLowerCase().trim();
  const type = String(item.type || '').toLowerCase().trim();
  return (
    type === 'tv series' ||
    type === 'web series' ||
    type === 'series' ||
    type === 'tv' ||
    cat.includes('web series') ||
    cat.includes('tv series') ||
    cat.includes('shows') ||
    String(item.id || '').toLowerCase().startsWith('tmdb-tv-') ||
    Boolean(item.totalEpisodes && item.totalEpisodes > 1 && type !== 'movie')
  );
}

function detectHasHindi(item: Anime): boolean {
  const raw = item as any;
  if (raw.isTopCuratedHindi || raw.isPanIndiaHindi || raw.hindiDubAvailable) return true;
  const lang = String(item.originalLanguage || '').toLowerCase();
  const cat = String(item.category || '').toLowerCase();
  if (lang === 'hi' || cat.includes('hindi') || cat.includes('bollywood')) return true;
  if (Array.isArray(item.audioLanguages)) {
    return item.audioLanguages.some((al) => String(al || '').toLowerCase().includes('hindi'));
  }
  return false;
}

function computeFreshnessScore(item: Anime): number {
  const year = Number(item.releaseYear) || 2020;
  const rating = Number(item.rating) || 6.5;
  const pop = Math.min(250, Number((item as any).tmdbPopularity) || 0);
  const crowdBonus = (item as any).isCrowdFavorite ? 200 : 0;
  const directBonus = hasDirectPlayableStream(item) ? 45 : 0;
  return (year - 1990) * 18 + rating * 14 + pop * 0.7 + crowdBonus + directBonus;
}

function buildCatalogIndex(versionKey: string, items: Anime[]): number {
  if (versionKey && versionKey === indexedVersionKey && indexedEntries.length > 0) {
    return indexedEntries.length;
  }

  const nextEntries: IndexedCatalogEntry[] = [];
  const nextByTmdb = new Map<string, Anime>();
  const nextByNormTitle = new Map<string, Anime>();

  for (let i = 0; i < items.length; i++) {
    const a = items[i];
    if (!a || !a.id || isExcludedWorkerBiggBoss(a)) continue;

    const cleanTitle = cleanTitleText(a.title || a.originalTitle || a.id);
    const cleanTitleLower = cleanTitle.toLowerCase();
    const titleNorm = normalizeTitleKey(cleanTitle);
    const titleCompact = normalizeCompactKey(cleanTitle);
    const origTitleNorm = normalizeTitleKey(a.originalTitle || '');
    const tmdbKey = computeMediaTmdbKey(a);

    if (tmdbKey && !nextByTmdb.has(tmdbKey)) {
      nextByTmdb.set(tmdbKey, a);
    }
    if (titleCompact && !nextByNormTitle.has(titleCompact)) {
      nextByNormTitle.set(titleCompact, a);
    }

    const raw = a as any;
    nextEntries.push({
      anime: a,
      id: a.id,
      tmdbKey,
      cleanTitleLower,
      titleNorm,
      titleCompact,
      origTitleNorm,
      origLang: String(a.originalLanguage || '').toLowerCase().trim(),
      catLower: String(a.category || '').toLowerCase().trim(),
      bucketLower: String(raw.catalogBucket || '').toLowerCase().trim(),
      platformId: String(raw.platformId || '').toLowerCase().trim(),
      genresLower: Array.isArray(a.genres) ? a.genres.join(' ').toLowerCase() : '',
      castLower: Array.isArray(a.cast) ? a.cast.join(' ').toLowerCase() : '',
      taglineLower: String(a.tagline || '').toLowerCase(),
      isTvSeries: detectIsSeries(a),
      isAnime: detectIsAnime(a),
      hasHindi: detectHasHindi(a),
      isPanIndiaHindi: Boolean(raw.isPanIndiaHindi),
      isSrkCollection: Boolean(raw.isSrkCollection),
      hasDirectStream: hasDirectPlayableStream(a),
      freshnessScore: computeFreshnessScore(a),
    });
  }

  indexedVersionKey = versionKey;
  indexedEntries = nextEntries;
  indexedByTmdbKey = nextByTmdb;
  indexedByNormTitle = nextByNormTitle;
  return nextEntries.length;
}

function executeCatalogSearch(payload: WorkerSearchCatalogPayload): { items: Anime[]; totalMatched: number } {
  const rawQ = String(payload.query || '').toLowerCase().trim();
  if (!rawQ) return { items: [], totalMatched: 0 };

  const blockedSet = new Set<number>(payload.blockedTmdbIds || []);
  const limit = Math.max(10, Math.min(250, payload.limit ?? 180));
  const searchTerms = expandHindiTerms(rawQ);
  const effectiveQ = searchTerms[searchTerms.length - 1] || rawQ;
  const qNorm = normalizeTitleKey(effectiveQ);
  const qCompact = qNorm.replace(/\s+/g, '');
  const qWords = qNorm.split(/\s+/).filter(Boolean);

  const isSrkAlias = qNorm === 'srk' || qNorm.includes('shah rukh') || qNorm.includes('shahrukh');
  const isHindiCat = qNorm === 'hindi dubbed' || qNorm === 'hindi dub' || qNorm === 'hindi';
  const isAnimeCat = qNorm === 'anime' || qNorm === 'anime series' || qNorm === 'anime movies';
  const isBollywoodCat = qNorm === 'bollywood' || qNorm === 'bollywood movies';
  const isHollywoodCat = qNorm === 'hollywood' || qNorm === 'hollywood movies';
  const isKoreanCat = qNorm === 'korean' || qNorm === 'korean movies' || qNorm === 'k drama';
  const isWebSeriesCat = qNorm === 'web series' || qNorm === 'tv series' || qNorm === 'series';

  const localMatches: Anime[] = [];
  for (let i = 0; i < indexedEntries.length; i++) {
    const e = indexedEntries[i];
    const tid = Number(e.anime.tmdbId) || 0;
    if (tid > 0 && blockedSet.has(tid)) continue;

    if (isHindiCat) {
      if (e.hasHindi) localMatches.push(e.anime);
      continue;
    }
    if (isAnimeCat) {
      if (e.isAnime) localMatches.push(e.anime);
      continue;
    }
    if (isBollywoodCat) {
      if (
        !e.isAnime &&
        (e.catLower.includes('bollywood') || e.bucketLower === 'bollywood' || e.origLang === 'hi' || e.isPanIndiaHindi)
      ) {
        localMatches.push(e.anime);
      }
      continue;
    }
    if (isHollywoodCat) {
      if (
        !e.isAnime &&
        !e.isTvSeries &&
        (e.catLower.includes('hollywood') ||
          e.bucketLower === 'hollywood' ||
          e.bucketLower === 'superhero' ||
          e.origLang === 'en')
      ) {
        localMatches.push(e.anime);
      }
      continue;
    }
    if (isKoreanCat) {
      if (
        e.catLower.includes('korean') ||
        e.bucketLower === 'korean' ||
        e.origLang === 'ko' ||
        e.platformId === 'korean'
      ) {
        localMatches.push(e.anime);
      }
      continue;
    }
    if (isWebSeriesCat) {
      if (e.isTvSeries && !e.isAnime) localMatches.push(e.anime);
      continue;
    }

    const directHit =
      searchTerms.some(
        (term) =>
          e.cleanTitleLower.includes(term) ||
          e.titleNorm.includes(term) ||
          e.origTitleNorm.includes(term)
      ) ||
      (qNorm.length > 0 && (e.titleNorm.includes(qNorm) || e.origTitleNorm.includes(qNorm))) ||
      (qCompact.length >= 3 && (e.titleCompact.includes(qCompact) || e.origTitleNorm.replace(/\s+/g, '').includes(qCompact))) ||
      (qWords.length > 1 && qWords.every((tok) => e.titleNorm.includes(tok) || e.origTitleNorm.includes(tok)));

    const castHit =
      (isSrkAlias && (e.isSrkCollection || e.castLower.includes('shah rukh'))) ||
      (effectiveQ.length >= 3 && (e.castLower.includes(effectiveQ) || e.taglineLower.includes(effectiveQ)));

    const metaHit =
      effectiveQ.length >= 3 && (e.catLower.includes(effectiveQ) || e.genresLower.includes(effectiveQ));

    if (directHit || castHit || metaHit) {
      localMatches.push(e.anime);
    }
  }

  // Merge extra TMDB results with admin metadata enrichment + strict deduplication
  const enrichedExtra: Anime[] = [];
  const extraItems = Array.isArray(payload.extraItems) ? payload.extraItems : [];
  for (let i = 0; i < extraItems.length; i++) {
    const ext = extraItems[i];
    if (!ext || !ext.id || !ext.posterUrl) continue;
    const tid = Number(ext.tmdbId) || 0;
    if (tid > 0 && blockedSet.has(tid)) continue;
    const tmdbKey = computeMediaTmdbKey(ext);
    const matchedAdmin =
      (tmdbKey ? indexedByTmdbKey.get(tmdbKey) : undefined) ||
      indexedByNormTitle.get(normalizeCompactKey(ext.title));
    if (matchedAdmin) {
      enrichedExtra.push({
        ...matchedAdmin,
        title: ext.title || matchedAdmin.title,
        description: ext.description || matchedAdmin.description,
        posterUrl: ext.posterUrl || matchedAdmin.posterUrl,
        bannerUrl: ext.bannerUrl || matchedAdmin.bannerUrl,
        releaseYear: ext.releaseYear || matchedAdmin.releaseYear,
        rating: ext.rating || matchedAdmin.rating,
        type: ext.type || matchedAdmin.type,
      });
    } else {
      enrichedExtra.push(ext);
    }
  }

  const seenIds = new Set<string>();
  const seenMediaKeys = new Set<string>();
  const seenTitleYear = new Set<string>();
  const deduped: Anime[] = [];

  for (const item of [...localMatches, ...enrichedExtra]) {
    if (!item || !item.id) continue;
    if (EXPLICIT_BLOCK_PATTERN.test(`${item.title || ''} ${item.originalTitle || ''}`)) continue;
    if (isExcludedWorkerBiggBoss(item)) continue;
    const tid = Number(item.tmdbId) || 0;
    if (tid > 0 && blockedSet.has(tid)) continue;
    if (seenIds.has(item.id)) continue;

    const mediaKey = computeMediaTmdbKey(item);
    if (mediaKey && seenMediaKeys.has(mediaKey)) continue;

    const normTitle = normalizeCompactKey(item.title || item.originalTitle);
    const tyKey = normTitle ? `${normTitle}:${item.releaseYear || 0}:${detectIsSeries(item) ? 'tv' : 'm'}` : '';
    if (tyKey && seenTitleYear.has(tyKey)) continue;

    seenIds.add(item.id);
    if (mediaKey) seenMediaKeys.add(mediaKey);
    if (tyKey) seenTitleYear.add(tyKey);
    deduped.push(item);
  }

  const wordRegexes = qWords.map((w) => new RegExp(`(^|\\s)${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`));

  const scored = deduped.map((item) => {
    const rawTitle = cleanTitleText(item.title || '').toLowerCase();
    const titleClean = normalizeTitleKey(rawTitle);
    const titleCompact = titleClean.replace(/\s+/g, '');
    const origClean = normalizeTitleKey(item.originalTitle);
    const catStr = String(item.category || '').toLowerCase();
    const genresStr = Array.isArray(item.genres) ? item.genres.join(' ').toLowerCase() : '';

    const origCompact = origClean ? origClean.replace(/\s+/g, '') : '';
    let tierScore = 0;
    if (
      rawTitle === effectiveQ ||
      titleClean === qNorm ||
      (qCompact.length >= 2 && (titleCompact === qCompact || (origCompact && origCompact === qCompact))) ||
      (origClean && origClean === qNorm)
    ) {
      tierScore = 10000;
    } else if (
      titleClean.startsWith(qNorm) ||
      rawTitle.startsWith(effectiveQ) ||
      (qCompact.length >= 3 && titleCompact.startsWith(qCompact)) ||
      (origClean && origClean.startsWith(qNorm))
    ) {
      tierScore = 8200 - Math.min(400, Math.max(0, titleClean.length - qNorm.length) * 8);
    } else if (wordRegexes.length > 0 && wordRegexes.every((re) => re.test(titleClean))) {
      tierScore = 6500 - Math.min(300, Math.abs(titleClean.length - qNorm.length) * 4);
    } else if (
      titleClean.includes(qNorm) ||
      rawTitle.includes(effectiveQ) ||
      (qCompact.length >= 3 && (titleCompact.includes(qCompact) || (origCompact && origCompact.includes(qCompact)))) ||
      (origClean && origClean.includes(qNorm))
    ) {
      const idx = titleClean.indexOf(qNorm);
      tierScore = 4500 - Math.min(300, Math.max(0, idx >= 0 ? idx : 12) * 10);
    } else if (qWords.length > 1 && qWords.every((w) => titleClean.includes(w) || origClean.includes(w))) {
      tierScore = 2600;
    } else if (catStr.includes(effectiveQ) || genresStr.includes(effectiveQ)) {
      tierScore = 1200;
    }

    const ratingBoost = (Number(item.rating) || 6.0) * 14;
    const popBoost = Math.min(180, (Number((item as any).tmdbPopularity) || 0) * 1.4);
    const votesBoost = Math.min(120, Math.log10(Math.max(10, Number((item as any).tmdbVoteCount) || 10)) * 28);
    const directBoost = hasDirectPlayableStream(item) ? 45 : 0;

    return { item, score: tierScore + ratingBoost + popBoost + votesBoost + directBoost };
  });

  scored.sort((a, b) => b.score - a.score);
  return {
    items: scored.slice(0, limit).map((s) => s.item),
    totalMatched: scored.length,
  };
}

function executeFilterCatalogSlice(payload: WorkerFilterCatalogPayload): Anime[] {
  const category = String(payload.category || 'all').toLowerCase().trim();
  const platformId = String(payload.platformId || 'all').toLowerCase().trim();
  const deletedSet = new Set<string>(payload.deletedIds || []);
  const blockedTmdb = new Set<number>(payload.blockedTmdbIds || []);
  const blockedIds = new Set<string>(payload.blockedMovieIds || []);
  const limit = Math.max(20, Math.min(600, payload.limit ?? 240));

  const sourcePool: IndexedCatalogEntry[] =
    platformId !== 'all' && Array.isArray(payload.extraPlatformItems) && payload.extraPlatformItems.length > 0
      ? payload.extraPlatformItems.map((a) => ({
          anime: a,
          id: a.id,
          tmdbKey: computeMediaTmdbKey(a),
          cleanTitleLower: cleanTitleText(a.title || a.id).toLowerCase(),
          titleNorm: normalizeTitleKey(a.title || a.id),
          titleCompact: normalizeCompactKey(a.title || a.id),
          origTitleNorm: normalizeTitleKey(a.originalTitle || ''),
          origLang: String(a.originalLanguage || '').toLowerCase(),
          catLower: String(a.category || '').toLowerCase(),
          bucketLower: String((a as any).catalogBucket || '').toLowerCase(),
          platformId: String((a as any).platformId || platformId).toLowerCase(),
          genresLower: Array.isArray(a.genres) ? a.genres.join(' ').toLowerCase() : '',
          castLower: '',
          taglineLower: '',
          isTvSeries: detectIsSeries(a),
          isAnime: detectIsAnime(a),
          hasHindi: detectHasHindi(a),
          isPanIndiaHindi: Boolean((a as any).isPanIndiaHindi),
          isSrkCollection: Boolean((a as any).isSrkCollection),
          hasDirectStream: hasDirectPlayableStream(a),
          freshnessScore: computeFreshnessScore(a),
        }))
      : indexedEntries;

  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  const matched: Array<{ anime: Anime; score: number }> = [];

  for (let i = 0; i < sourcePool.length; i++) {
    const e = sourcePool[i];
    if (!e.id || deletedSet.has(e.id) || blockedIds.has(e.id)) continue;
    const tid = Number(e.anime.tmdbId) || 0;
    if (tid > 0 && blockedTmdb.has(tid)) continue;
    if (EXPLICIT_BLOCK_PATTERN.test(e.cleanTitleLower) || isExcludedWorkerBiggBoss(e.anime)) continue;

    let include = true;
    if (category === 'anime') {
      include = e.isAnime;
    } else if (category === 'movies') {
      include = !e.isTvSeries;
    } else if (category === 'series') {
      include = e.isTvSeries && !e.isAnime;
    } else if (category === 'hindi' || category === 'hi') {
      include = e.hasHindi;
    } else if (category === 'en') {
      include = e.origLang === 'en' || e.catLower.includes('hollywood') || e.bucketLower === 'hollywood';
    } else if (category === 'korean') {
      include = e.origLang === 'ko' || e.catLower.includes('korean') || e.bucketLower === 'korean';
    }

    if (!include) continue;
    if (seenIds.has(e.id)) continue;
    if (e.tmdbKey && seenKeys.has(e.tmdbKey)) continue;

    seenIds.add(e.id);
    if (e.tmdbKey) seenKeys.add(e.tmdbKey);
    matched.push({ anime: e.anime, score: e.freshnessScore });
  }

  matched.sort((a, b) => b.score - a.score);
  return matched.slice(0, limit).map((m) => m.anime);
}

// ============================================================================
// 5. Worker Message Router
// ============================================================================
function reply(msg: DataEngineResponseMessage): void {
  workerScope.postMessage(msg);
}

workerScope.onmessage = async (event: MessageEvent<DataEngineRequestMessage>) => {
  const msg = event.data;
  if (!msg || !msg.type) return;

  if (msg.type === 'CANCEL') {
    cancelTaskById(msg.targetId);
    return;
  }

  if (msg.type === 'CANCEL_GROUP') {
    cancelTasksByGroup(msg.group);
    return;
  }

  if (msg.type === 'PING') {
    const db = await openCacheDb();
    reply({ id: msg.id, ok: true, data: { ready: true, idbReady: Boolean(db) } });
    return;
  }

  const controller = registerTask(msg.id, msg.group);
  const { signal } = controller;

  try {
    switch (msg.type) {
      case 'CACHE_GET': {
        const value = await cacheGet(msg.payload.key);
        if (signal.aborted) {
          reply({ id: msg.id, ok: false, cancelled: true });
          return;
        }
        reply({ id: msg.id, ok: true, data: value });
        return;
      }

      case 'CACHE_SET': {
        await cacheSet(msg.payload.key, msg.payload.value, msg.payload.ttlMs);
        reply({ id: msg.id, ok: true, data: true });
        return;
      }

      case 'FETCH_JSON_BATCH': {
        const requests = Array.isArray(msg.payload?.requests) ? msg.payload.requests : [];
        const results = await Promise.all(requests.map((r) => fetchJsonSingle(r, signal)));
        if (signal.aborted) {
          reply({ id: msg.id, ok: false, cancelled: true });
          return;
        }
        reply({ id: msg.id, ok: true, data: { results } });
        return;
      }

      case 'FETCH_AND_NORMALIZE_TMDB': {
        const jobs = Array.isArray(msg.payload?.jobs) ? msg.payload.jobs : [];
        const blockedSet = new Set<number>(msg.payload?.blockedTmdbIds || []);
        const rawResponses = await Promise.all(
          jobs.map((job) =>
            fetchJsonSingle(
              { url: job.url, timeoutMs: job.timeoutMs ?? 4800, cacheTtlMs: job.cacheTtlMs ?? 5 * 60 * 1000 },
              signal
            )
          )
        );

        if (signal.aborted) {
          reply({ id: msg.id, ok: false, cancelled: true });
          return;
        }

        const seenMediaKeys = new Set<string>();
        const normalizedItems: Anime[] = [];
        const pageMeta: Array<{ totalPages: number; rawCount: number }> = [];
        let orderIdx = 0;

        for (let i = 0; i < jobs.length; i++) {
          const job = jobs[i];
          const res = rawResponses[i];
          const payloadObj = (res.data || null) as { total_pages?: number; results?: Record<string, any>[] } | null;
          const rows = Array.isArray(payloadObj?.results) ? payloadObj.results : [];
          pageMeta.push({
            totalPages: Number(payloadObj?.total_pages) || 0,
            rawCount: rows.length,
          });

          for (let r = 0; r < rows.length; r++) {
            const raw = rows[r];
            const tid = Number(raw?.id);
            if (Number.isInteger(tid) && tid > 0 && blockedSet.has(tid)) continue;
            const item = normalizeRawTmdbEntry(raw, job, orderIdx++);
            if (!item) continue;
            const mKey = computeMediaTmdbKey(item);
            if (mKey && seenMediaKeys.has(mKey)) continue;
            if (mKey) seenMediaKeys.add(mKey);
            normalizedItems.push(item);
          }
        }

        reply({ id: msg.id, ok: true, data: { items: normalizedItems, pageMeta } });
        return;
      }

      case 'INDEX_CATALOG': {
        const count = buildCatalogIndex(msg.payload.versionKey || '', msg.payload.items || []);
        reply({ id: msg.id, ok: true, data: { count, versionKey: indexedVersionKey } });
        return;
      }

      case 'SEARCH_CATALOG': {
        const result = executeCatalogSearch(msg.payload);
        if (signal.aborted) {
          reply({ id: msg.id, ok: false, cancelled: true });
          return;
        }
        reply({ id: msg.id, ok: true, data: result });
        return;
      }

      case 'FILTER_CATALOG_SLICE': {
        const items = executeFilterCatalogSlice(msg.payload);
        if (signal.aborted) {
          reply({ id: msg.id, ok: false, cancelled: true });
          return;
        }
        reply({ id: msg.id, ok: true, data: { items } });
        return;
      }

      case 'PREPARE_METADATA': {
        const primary = await fetchJsonSingle(
          {
            url: msg.payload.url,
            timeoutMs: msg.payload.timeoutMs ?? 5500,
            cacheTtlMs: msg.payload.cacheTtlMs ?? 15 * 60 * 1000,
          },
          signal
        );
        if (signal.aborted) {
          reply({ id: msg.id, ok: false, cancelled: true });
          return;
        }
        if (primary.ok && primary.data) {
          reply({ id: msg.id, ok: true, data: primary.data });
          return;
        }
        if (msg.payload.fallbackUrl) {
          const secondary = await fetchJsonSingle(
            {
              url: msg.payload.fallbackUrl,
              timeoutMs: msg.payload.timeoutMs ?? 5500,
              cacheTtlMs: msg.payload.cacheTtlMs ?? 15 * 60 * 1000,
            },
            signal
          );
          if (signal.aborted) {
            reply({ id: msg.id, ok: false, cancelled: true });
            return;
          }
          reply({ id: msg.id, ok: secondary.ok, data: secondary.data });
          return;
        }
        reply({ id: msg.id, ok: false, data: null });
        return;
      }
    }
  } catch (err) {
    if (!signal.aborted) {
      reply({
        id: msg.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  } finally {
    unregisterTask(msg.id);
  }
};
