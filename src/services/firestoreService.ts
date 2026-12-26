import {
  collection,
  doc,
  getDoc,
  getDocs,
  getDocsFromServer,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  onSnapshot,
  writeBatch
} from 'firebase/firestore';
import { Preferences } from '@capacitor/preferences';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import {
  auth,
  db,
  firebaseApiKey,
  firebaseProjectId,
  isFirestoreQuotaError,
  isFirestoreUsersQuotaPaused,
  legacyDefaultDb,
  markFirestoreUsersQuotaExceeded,
  primaryFirestoreDbId,
  readUserDocSafe,
  storage,
} from '../firebase';
import {
  compressImageForCloudUpload,
  getInMemoryDriveAccessToken,
  uploadAssetToGoogleDrive,
} from './googleDriveAssetService';
import {
  isHeroSpotlightTmdbId,
  isTrendingNewReleaseTmdbId,
} from '../data/heroSpotlightMoviesCatalog';
import {
  buildHeroTombstoneDocId,
  clearHeroBannerTombstones,
  createHeroTombstoneFromTarget,
  HeroBannerTombstone,
  HERO_BANNERS_CACHE_KEY as HERO_SLIDER_V4_CACHE_KEY,
  isHeroBannerTombstoned,
  isHeroTombstoneDocId,
  parseHeroTombstoneDoc,
  readHeroBannerTombstones,
  removeTombstonesMatchingBanner,
  upsertHeroBannerTombstones,
} from './heroCarouselService';
import {
  EXPANDED_DEAD_LIVE_STREAM_PATTERNS,
  FRESH_VERIFIED_LIVE_CHANNELS,
} from '../data/verifiedLiveChannels';
import {
  Anime,
  AuthorizedServer,
  Episode,
  Movie,
  SyncHistory,
  UserProfile,
  AdminRole,
  CategoryItem,
  BannerItem,
  Watchlist,
  NotificationItem,
  LiveChannel,
  SupportTicket
} from '../types';
import { getSeedEpisodes } from '../data/seedAnime';
import { resolveBackendApiUrl } from '../utils/apiBaseUrl';
import {
  BIGG_BOSS_BANNER_IMAGE,
  BIGG_BOSS_CANONICAL_ID,
  BIGG_BOSS_POSTER_IMAGE,
  BIGG_BOSS_TMDB_ID,
  OFFICIAL_BIGG_BOSS_SHOW,
  isBiggBossItem,
} from '../data/biggBossCatalog';
import { CURATED_HINDI_ENGLISH_MOVIES } from '../data/curatedHindiEnglishMovies';
import {
  getMegaCatalogSeedMovies,
  getMegaCatalogSeedAnimeSeries,
  getMegaCatalogSeedAllItems,
  getMegaSeedItemById,
  getMegaSeedEpisodesForAnime,
} from '../data/megaCatalogSeed';
import { parseMegaVideoLink } from '../utils/megaStreamParser';
import { getFastVerifiedHindiFallbackUrl } from './streamingServerConfig';
import {
  buildTmdbPosterUrl,
  buildTmdbBannerUrl,
  classifyCatalogCategory,
  clearSmartCacheEntry,
  fetchTmdbCategoryShowcase,
  getCachedSmartTmdbMetadata,
  isBrokenOrGenericPoster,
  purgeStaleTmdbCaches,
  resolveSmartTmdbMetadata,
} from './tmdbService';
import {
  authorizedAdminFetch,
  hasPersistedVerifiedAdminSession,
  isCurrentUserVerifiedAdmin,
  VERIFIED_OWNER_EMAIL,
  VERIFIED_OWNER_UID,
  verifyMasterAdminSession,
} from './adminAuthService';
import {
  clearPermanentVault,
  deduplicateAnimeList,
  extractEpisodeMetaFromTitle,
  getPermanentVaultItems,
  removeItemFromPermanentVault,
} from './youtubeService';
import {
  isMalformedJsonFragmentTitle,
  parseBulkAnimeInput,
  parseBulkMoviesInput,
  stripTitleLabelPrefix,
} from '../utils/bulkImportParser';
import { findVerifiedExpandedStreamMatch } from './expandedCatalogService';

function assertVerifiedOwnerForWrite(actionDesc: string): void {
  if (!isCurrentUserVerifiedAdmin(auth.currentUser) && !hasPersistedVerifiedAdminSession()) {
    throw new Error(
      `Admin authentication required: Please sign in with a verified Admin account to ${actionDesc}.`
    );
  }
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function logFirestoreError(error: unknown, operationType: OperationType, path: string | null): string {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: auth.currentUser?.uid ?? null,
      email: auth.currentUser?.email ?? null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: auth.currentUser?.tenantId ?? null,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
  };
  const serialized = JSON.stringify(errInfo);
  return serialized;
}

// In-memory TTL & in-flight request deduplication caches (prevents duplicate network fetches)
const FIRESTORE_CACHE_TTL_MS = 30_000;
let catalogCache: { data: Anime[]; ts: number } | null = null;
let catalogInFlight: Promise<Anime[]> | null = null;
let moviesCache: { data: Movie[]; ts: number } | null = null;
let moviesInFlight: Promise<Movie[]> | null = null;
let channelsCache: { data: LiveChannel[]; ts: number } | null = null;
let channelsInFlight: Promise<LiveChannel[]> | null = null;
let bannersCache: { data: BannerItem[]; ts: number } | null = null;
let bannersInFlight: Promise<BannerItem[]> | null = null;

const MOVIE_STREAM_URL_CACHE_TTL_MS = 15 * 60 * 1000;
const movieStreamUrlCache = new Map<string, { url: string | null; expiresAt: number }>();
let cachedImmediateLocalAdminItems: Anime[] | null = null;
let immediateLocalAdminStorageListenerBound = false;

export function invalidateImmediateLocalAdminCache() {
  cachedImmediateLocalAdminItems = null;
}

export function invalidateCatalogCaches() {
  catalogCache = null;
  catalogInFlight = null;
  moviesCache = null;
  moviesInFlight = null;
  cachedImmediateLocalAdminItems = null;
  movieStreamUrlCache.clear();
  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem('anivora_tmdb_showcase_v1');
    } catch {
      // ignore
    }
  }
}

// Deep Firestore sanitizer: recursively strips undefined properties & non-finite numbers so setDoc()/updateDoc() never fail
function isPlainObject(val: unknown): val is Record<string, any> {
  if (val === null || typeof val !== 'object') return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

export function sanitizeFirestoreData<T>(data: T): T {
  if (Array.isArray(data)) {
    return data
      .filter((item) => item !== undefined)
      .map((item) => sanitizeFirestoreData(item)) as unknown as T;
  }
  if (isPlainObject(data)) {
    const clean: Record<string, any> = {};
    for (const [key, val] of Object.entries(data)) {
      if (val === undefined) continue;
      if (typeof val === 'number' && !Number.isFinite(val)) continue;
      clean[key] = sanitizeFirestoreData(val);
    }
    return clean as T;
  }
  return data;
}

const PERSISTENT_ANIME_KEY = 'anivora_persistent_anime';
const CUSTOM_MOVIES_KEY = 'anivora_custom_movies';
const LEGACY_CATALOG_KEY = 'cineverse_custom_catalog';
const DELETED_IDS_KEY = 'anivora_deleted_ids_v2';
const CLIENT_CLEANUP_FLAG_KEY = 'anivora_catalog_flush_clean_v31';

const PINNED_ADMIN_RESTORE_IDS = new Set<string>();

const REMOVED_EMPTY_STREAM_FALLBACK_IDS = new Set([
  'movie-ranabaali-hindi',
  'movie_immortal_2026',
  'movie_ramayana_rise_of_a_legend',
  'movie_jailer_2',
  'movie_mirzapur_the_movie',
  'movie_pushpa_2_the_rule',
  'movie_blue_beetle',
  'movie-1794996483143',
]);

const CORRUPTED_REJECTED_DOC_IDS = new Set([
  'anime-1794908620308', // Accidental Italian TV show 'Police District' with random YT video pkKu9hLT-t8
  'injected-1794902658526', // Injected dummy YT video _8Pf5Sj4-q8
  'universal-1794573851582', // Dummy YT trailer g0JMPkn7Wuo
  'universal-1794574881307', // Demo Sintel
  'universal-1794574062864', // Demo TearsOfSteel
  'universal-1794574095515', // Demo x36xhzz
  'movie-1794571077081', // Demo TearsOfSteel
]);

let clientCacheCleanupExecuted = false;

function normalizePosterComparisonKey(url?: string): string {
  if (!url || typeof url !== 'string') return '';
  return url
    .trim()
    .replace(/\/t\/p\/(?:w92|w154|w185|w300|w342|w500|w780|w1280|original)\//i, '/t/p/w500/');
}

function normalizeTitleComparisonKey(title?: string, id?: string): string {
  return (title || id || '')
    .toLowerCase()
    .replace(/•.*$/, '')
    .replace(/\s*\([^)]*\)/g, '')
    .replace(/[^a-z0-9\u0900-\u097f\u3040-\u30ff\u4e00-\u9faf]+/g, ' ')
    .trim();
}

export function normalizeSeriesTitleKey(title?: string, id?: string): string {
  return normalizeTitleComparisonKey(title, id)
    .replace(/\b(?:season|s)\s*\d+\b/gi, '')
    .replace(/\b(?:hindi\s*dubbed|hindi|dubbed|subbed|english|japanese|hd|720p|1080p|4k)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isNSFWOrInappropriateItem(item?: any): boolean {
  if (!item) return false;
  const idStr = String(item.id || '').toLowerCase();
  if (idStr === 'series-1795327229539') return true;
  const t = String(item.title || item.name || '').toLowerCase();
  const d = String(item.description || item.overview || '').toLowerCase();
  const v = String(item.videoUrl || item.servers?.[0]?.url || item.url || '').toLowerCase();
  const cat = String(item.category || '').toLowerCase();
  const combined = `${idStr} ${t} ${d} ${v} ${cat}`;
  
  if (/\b(?:overflow|hentai|ecchi|erotic|xxx|nsfw|porn|nudity)\b/i.test(combined)) return true;
  if (/overflow-episode/i.test(v)) return true;
  return false;
}

/**
 * Scrubs corrupted/repeated posters across unrelated titles AND removes demo/duplicate mock items.
 */
function sanitizeCorruptedRepeatedPosters<T extends { id?: string; title?: string; posterUrl?: string; bannerUrl?: string }>(
  items: T[]
): T[] {
  const posterToTitles = new Map<string, Set<string>>();
  for (const item of items) {
    if ((item as any)?.isPreCleanedSeed || String(item?.id || '').startsWith('seed_')) continue;
    const pKey = normalizePosterComparisonKey(item.posterUrl);
    if (!pKey || isBrokenOrGenericPoster(item.posterUrl, item.title)) continue;
    const tKey = normalizeTitleComparisonKey(item.title, item.id);
    if (!posterToTitles.has(pKey)) posterToTitles.set(pKey, new Set());
    posterToTitles.get(pKey)!.add(tKey);
  }

  const corruptedPosters = new Set<string>();
  posterToTitles.forEach((titles, pKey) => {
    if (titles.size >= 2) corruptedPosters.add(pKey);
  });

  if (corruptedPosters.size === 0) return items;

  return items.map((item) => {
    if ((item as any)?.isPreCleanedSeed || String(item?.id || '').startsWith('seed_')) return item;
    const pKey = normalizePosterComparisonKey(item.posterUrl);
    const bKey = normalizePosterComparisonKey(item.bannerUrl);
    const clearPoster = Boolean(pKey && corruptedPosters.has(pKey));
    const clearBanner = Boolean(bKey && corruptedPosters.has(bKey));
    if (!clearPoster && !clearBanner) return item;
    clearSmartCacheEntry(item.id, item.title);
    const ownPosterFromPath = buildTmdbPosterUrl((item as any).poster_path, 'w500');
    const ownBannerFromPath = buildTmdbBannerUrl((item as any).backdrop_path);
    const safeOwnPoster =
      ownPosterFromPath && !corruptedPosters.has(normalizePosterComparisonKey(ownPosterFromPath))
        ? ownPosterFromPath
        : '';
    const safeOwnBanner =
      ownBannerFromPath && !corruptedPosters.has(normalizePosterComparisonKey(ownBannerFromPath))
        ? ownBannerFromPath
        : safeOwnPoster;
    return {
      ...item,
      ...(clearPoster ? { posterUrl: safeOwnPoster } : {}),
      ...(clearBanner ? { bannerUrl: safeOwnBanner } : {}),
    };
  });
}

export function purgeAllAutoImportedAndSeededCatalogItems(): void {
  if (typeof window === 'undefined') return;
  try {
    invalidateCatalogCaches();
  } catch {
    // ignore
  }
}

export function clearAllLocalCatalogCaches(dispatchFlushEvent: boolean = false): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(PERSISTENT_ANIME_KEY);
    localStorage.removeItem(CUSTOM_MOVIES_KEY);
    localStorage.removeItem(LEGACY_CATALOG_KEY);
    localStorage.removeItem(DELETED_IDS_KEY);
    localStorage.removeItem('anivora_home_feed_cache_v3');
    localStorage.removeItem('anivora_home_feed_cache_v2');
    localStorage.removeItem('anivora_home_feed_cache_v1');
    localStorage.removeItem('anivora_catalog_cache_v1');
    Object.keys(localStorage).forEach((k) => {
      if (
        k.startsWith('anivora_yt_') ||
        k.startsWith('anivora_tmdb_showcase') ||
        k.startsWith('anivora_tmdb_resolved') ||
        k.startsWith('anivora_catalog_cleanup_') ||
        k.startsWith('anivora_home_feed_cache')
      ) {
        localStorage.removeItem(k);
      }
    });
  } catch {
    // ignore storage errors
  }
  clearPermanentVault();
  purgeStaleTmdbCaches();
  invalidateCatalogCaches();
  if (dispatchFlushEvent) {
    try {
      window.dispatchEvent(new CustomEvent('anivora-catalog-flushed'));
    } catch {
      // ignore event error
    }
  }
}

export function migrateAndCleanClientCatalogCaches(force: boolean = false): void {
  if (typeof window === 'undefined') return;
  if (clientCacheCleanupExecuted && !force) return;
  clientCacheCleanupExecuted = true;

  purgeAllAutoImportedAndSeededCatalogItems();
  purgeStaleTmdbCaches();

  const isAlreadyMigrated = localStorage.getItem(CLIENT_CLEANUP_FLAG_KEY) === '1';

  // Scrub any legacy dummy/sample or shared contaminated streams from client storage
  if (!isAlreadyMigrated || force) {
    try {
      const cleanRecordStreams = (rec: any) => {
        if (!rec || typeof rec !== 'object') return rec;
        const cleanServers = Array.isArray(rec.servers)
          ? rec.servers.filter(
              (s: any) => s && typeof s.url === 'string' && !isContaminatedSharedStreamUrl(s.url) && !isFakeDemoStreamUrl(s.url)
            )
          : rec.servers;
        const badVideo = isContaminatedSharedStreamUrl(rec.videoUrl) || isFakeDemoStreamUrl(rec.videoUrl);
        return {
          ...rec,
          ...(badVideo ? { videoUrl: '' } : {}),
          ...(Array.isArray(cleanServers) ? { servers: cleanServers } : {}),
        };
      };

      const isKeepableCachedRecord = (rec: any) => {
        if (!rec || !rec.id) return false;
        const idStr = String(rec.id).trim();
        if (isUnreleasedPlaceholderMovie(rec)) return false;
        if (isFakeDemoStreamUrl(rec.videoUrl)) return false;
        if (idStr.startsWith('seed_cur_') || idStr.startsWith('seed_tmdb_')) {
          return hasPlayableDirectStream(rec);
        }
        if (REMOVED_EMPTY_STREAM_FALLBACK_IDS.has(idStr) && !hasPlayableDirectStream(rec)) {
          return false;
        }
        if (isHindiAnimeSeriesItem(rec)) return true;
        return hasPlayableDirectStream(rec) || isYoutubeUrl(rec.videoUrl) || Boolean(rec.youtubeVideoId);
      };

      // 1. Scrub CUSTOM_MOVIES_KEY
      const rawMovies = localStorage.getItem(CUSTOM_MOVIES_KEY);
      if (rawMovies) {
        const parsed = JSON.parse(rawMovies);
        if (Array.isArray(parsed)) {
          const cleaned = parsed
            .map(cleanRecordStreams)
            .filter((m: any) => m && (!isStrictAnimeItem(m) || isHindiAnimeSeriesItem(m)) && isKeepableCachedRecord(m));
          localStorage.setItem(CUSTOM_MOVIES_KEY, JSON.stringify(cleaned));
        }
      }

      // 2. Scrub PERSISTENT_ANIME_KEY (remove fake URLs, unplayable seeds, and non-Hindi anime clutter)
      const rawAnime = localStorage.getItem(PERSISTENT_ANIME_KEY);
      if (rawAnime) {
        const parsed = JSON.parse(rawAnime);
        if (Array.isArray(parsed)) {
          const cleaned = parsed
            .map(cleanRecordStreams)
            .filter((a: any) => a && (!isStrictAnimeItem(a) || isHindiAnimeSeriesItem(a)) && isKeepableCachedRecord(a));
          localStorage.setItem(PERSISTENT_ANIME_KEY, JSON.stringify(cleaned));
        }
      }

      // 2b. Scrub LEGACY_CATALOG_KEY and permanent vault from non-Hindi anime clutter & unplayable items
      for (const extraKey of [LEGACY_CATALOG_KEY, 'anivora_permanent_vault_v1']) {
        try {
          const rawExtra = localStorage.getItem(extraKey);
          if (rawExtra) {
            const parsedExtra = JSON.parse(rawExtra);
            if (Array.isArray(parsedExtra)) {
              const cleanedExtra = parsedExtra
                .map(cleanRecordStreams)
                .filter((a: any) => a && (!isStrictAnimeItem(a) || isHindiAnimeSeriesItem(a)) && isKeepableCachedRecord(a));
              localStorage.setItem(extraKey, JSON.stringify(cleanedExtra));
            }
          }
        } catch {
          // ignore
        }
      }

      // 3. Scrub episode caches containing fake/contaminated URLs or Naruto/anime episode caches
      Object.keys(localStorage).forEach((k) => {
        if (k.startsWith('anivora_local_episodes_')) {
          try {
            if (
              k === `anivora_local_episodes_${NARUTO_SERIES_ID}` ||
              k.toLowerCase().includes('oggy') ||
              k.startsWith('anivora_local_episodes_seed_') ||
              k.startsWith('anivora_local_episodes_animedoc-')
            ) {
              localStorage.removeItem(k);
              return;
            }
            const rawEp = localStorage.getItem(k);
            if (rawEp) {
              const parsed = JSON.parse(rawEp);
              if (Array.isArray(parsed)) {
                const cleaned = parsed
                  .filter((e: any) => e && !isFakeDemoStreamUrl(e.videoUrl) && !isContaminatedSharedStreamUrl(e.videoUrl))
                  .map(cleanRecordStreams);
                if (cleaned.length !== parsed.length || rawEp.includes('8de2bf3838d490b4')) {
                  localStorage.setItem(k, JSON.stringify(cleaned));
                }
              }
            }
          } catch {
            // ignore
          }
        }
      });

      // 4. Scrub cached working stream history & animedoc caches completely
      try {
        const rawHist = localStorage.getItem('anivora_working_stream_history_v1');
        if (rawHist) {
          const histMap = JSON.parse(rawHist);
          if (histMap && typeof histMap === 'object') {
            let changed = false;
            for (const key of Object.keys(histMap)) {
              const u = histMap[key]?.url;
              if (isContaminatedSharedStreamUrl(u) || isFakeDemoStreamUrl(u)) {
                delete histMap[key];
                changed = true;
              }
            }
            if (changed) {
              localStorage.setItem('anivora_working_stream_history_v1', JSON.stringify(histMap));
            }
          }
        }
      } catch {
        // ignore
      }
      try {
        localStorage.removeItem('anivora_animedoc_catalog_cache_v1');
        localStorage.removeItem('anivora_animedoc_stream_cache_v1');
      } catch {
        // ignore
      }

      // Ensure verified working fallback movie IDs are not falsely hidden by prior listener bugs
      const deletedIds = readDeletedIds();
      let deletedDirty = false;
      for (const fb of USER_FIRESTORE_MOVIES_FALLBACK) {
        const tKey = normalizeTitleComparisonKey(fb.data.title, fb.id).replace(/\s+hindi$/i, '').trim();
        if (deletedIds.delete(fb.id)) deletedDirty = true;
        if (tKey && deletedIds.delete(`title:${tKey}`)) deletedDirty = true;
      }
      if (deletedDirty) {
        localStorage.setItem(DELETED_IDS_KEY, JSON.stringify(Array.from(deletedIds)));
      }

      // Ensure verified working movies are persisted locally non-destructively (and refresh fallback poster/stream updates)
      const curatedRefreshIds = new Set([
        'movie_godzilla_x_kong_the_new_empire_2024',
        'movie_the_amazing_spider_man_2012',
      ]);
      const fallbackById = new Map(USER_FIRESTORE_MOVIES_FALLBACK.map((fb) => [fb.id, fb]));
      const currentMoviesRaw = localStorage.getItem(CUSTOM_MOVIES_KEY);
      const currentMoviesList = currentMoviesRaw ? JSON.parse(currentMoviesRaw) : [];
      const currentMovieIds = new Set<string>();
      if (Array.isArray(currentMoviesList)) {
        const refreshedExisting = currentMoviesList
          .filter((m: any) => m && !isStrictAnimeItem(m) && !isUnreleasedPlaceholderMovie(m))
          .map((m: any) => {
            if (!m?.id) return m;
            currentMovieIds.add(m.id);
            const fbMatch = fallbackById.get(m.id);
            if (!fbMatch) return cleanRecordStreams(m);
            const mCleaned = cleanRecordStreams(m);
            const fbHasVideo = Boolean(fbMatch.data.videoUrl && String(fbMatch.data.videoUrl).trim());
            const preferFallbackStream = curatedRefreshIds.has(m.id) && fbHasVideo;
            return {
              ...mCleaned,
              posterUrl: fbMatch.data.posterUrl || mCleaned.posterUrl,
              bannerUrl: fbMatch.data.bannerUrl || mCleaned.bannerUrl,
              videoUrl: preferFallbackStream
                ? fbMatch.data.videoUrl
                : fbHasVideo
                  ? (mCleaned.videoUrl || fbMatch.data.videoUrl)
                  : '',
              servers: Array.isArray(fbMatch.data.servers) ? fbMatch.data.servers : [],
            };
          });
        localStorage.setItem(CUSTOM_MOVIES_KEY, JSON.stringify(refreshedExisting));
      }
      const newMoviesToAdd: Movie[] = [];
      for (const fb of USER_FIRESTORE_MOVIES_FALLBACK) {
        if (!fb.id || deletedIds.has(fb.id) || currentMovieIds.has(fb.id)) continue;
        const norm = normalizeRawMovieDoc(fb.id, fb.data);
        if (norm) newMoviesToAdd.push(norm);
      }
      if (newMoviesToAdd.length > 0) {
        upsertPersistentList(CUSTOM_MOVIES_KEY, newMoviesToAdd, false);
      }
      localStorage.removeItem('anivora_home_feed_cache_v10');
      localStorage.removeItem('anivora_home_feed_cache_v5');
      localStorage.removeItem('anivora_home_feed_cache_v4');
      localStorage.removeItem('anivora_home_feed_cache_v3');
      localStorage.removeItem('anivora_tmdb_resolved_v5');
      localStorage.removeItem('anivora_searched_movies_history_v1');

      // Ensure non-anime and Hindi anime series fallbacks are persisted cleanly
      const seriesFallbackById = new Map(
        USER_FIRESTORE_ANIME_FALLBACK.filter((a) => !isStrictAnimeItem(a) || isHindiAnimeSeriesItem(a)).map((a) => [a.id, a])
      );
      const currentAnimeRaw = localStorage.getItem(PERSISTENT_ANIME_KEY);
      const currentAnimeList = currentAnimeRaw ? JSON.parse(currentAnimeRaw) : [];
      const currentAnimeIds = new Set<string>();
      if (Array.isArray(currentAnimeList)) {
        const refreshedAnime = currentAnimeList
          .filter((a: any) => a && (!isStrictAnimeItem(a) || isHindiAnimeSeriesItem(a)))
          .map((a: any) => {
            if (!a?.id) return a;
            currentAnimeIds.add(a.id);
            const fbMatch = seriesFallbackById.get(a.id);
            if (!fbMatch) return cleanRecordStreams(a);
            const aCleaned = cleanRecordStreams(a);
            const fbHasVideo = Boolean(fbMatch.videoUrl && String(fbMatch.videoUrl).trim());
            return {
              ...aCleaned,
              tmdbId: fbMatch.tmdbId || aCleaned.tmdbId,
              posterUrl: fbMatch.posterUrl || aCleaned.posterUrl,
              bannerUrl: fbMatch.bannerUrl || aCleaned.bannerUrl,
              videoUrl: fbHasVideo ? (aCleaned.videoUrl || fbMatch.videoUrl) : '',
            };
          });
        localStorage.setItem(PERSISTENT_ANIME_KEY, JSON.stringify(refreshedAnime));
      }

      // Clear any stale pseudo-episode caches for seed movies
      for (let k = localStorage.length - 1; k >= 0; k--) {
        const storageKey = localStorage.key(k);
        if (
          storageKey &&
          (storageKey.startsWith('anivora_local_episodes_seed_cur_') ||
            storageKey.startsWith('anivora_local_episodes_seed_tmdb_'))
        ) {
          localStorage.removeItem(storageKey);
        }
      }
    } catch {
      // ignore storage errors
    }
  }

  // Only wipe local catalog caches when explicitly forced by an Admin reset action
  if (force) {
    clearAllLocalCatalogCaches(false);
  }
  try {
    localStorage.setItem(CLIENT_CLEANUP_FLAG_KEY, '1');
  } catch {
    // ignore storage errors
  }
}

let cachedDeletedIdsSet: Set<string> | null = null;

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (!e.key || e.key === DELETED_IDS_KEY) {
      cachedDeletedIdsSet = null;
    }
  });
}

export function readDeletedIds(): Set<string> {
  if (typeof window === 'undefined') return new Set();
  if (cachedDeletedIdsSet !== null) return cachedDeletedIdsSet;
  try {
    const raw = localStorage.getItem(DELETED_IDS_KEY);
    if (!raw) {
      const empty = new Set<string>();
      cachedDeletedIdsSet = empty;
      return empty;
    }
    const parsed = JSON.parse(raw);
    const resolved = Array.isArray(parsed) ? new Set(parsed.map(String)) : new Set<string>();
    cachedDeletedIdsSet = resolved;
    return resolved;
  } catch {
    const empty = new Set<string>();
    cachedDeletedIdsSet = empty;
    return empty;
  }
}

function markIdDeleted(id: string) {
  if (typeof window === 'undefined' || !id) return;
  try {
    const set = new Set(readDeletedIds());
    set.add(id);
    cachedDeletedIdsSet = set;
    cachedImmediateLocalAdminItems = null;
    localStorage.setItem(DELETED_IDS_KEY, JSON.stringify(Array.from(set)));
  } catch {
    // ignore storage errors
  }
}

function unmarkIdDeleted(id: string) {
  if (typeof window === 'undefined' || !id) return;
  try {
    const set = new Set(readDeletedIds());
    if (set.delete(id)) {
      cachedDeletedIdsSet = set;
      cachedImmediateLocalAdminItems = null;
      localStorage.setItem(DELETED_IDS_KEY, JSON.stringify(Array.from(set)));
    }
  } catch {
    // ignore storage errors
  }
}

export function getTimestampMs(val: any): number {
  if (!val) return 0;
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (typeof val?.toMillis === 'function') return val.toMillis();
  if (typeof val?.toDate === 'function') return val.toDate().getTime();
  if (typeof val?.seconds === 'number') return val.seconds * 1000;
  return 0;
}

export function hasPlayableDirectStream(item: any): boolean {
  if (!item || typeof item !== 'object') return false;
  const candidates: string[] = [];
  const pushCandidate = (val: unknown) => {
    if (typeof val === 'string' && val.trim()) {
      candidates.push(val.trim());
    }
  };
  pushCandidate(item.videoUrl);
  pushCandidate(item.video_url);
  pushCandidate(item.streamUrl);
  pushCandidate(item.stream_url);
  pushCandidate(item.movieUrl);
  if (Array.isArray(item.servers)) {
    for (const s of item.servers) {
      pushCandidate(s?.url);
    }
  }
  if (Array.isArray(item.episodes) && item.episodes.length > 0) {
    for (const ep of item.episodes.slice(0, 3)) {
      pushCandidate(ep?.videoUrl);
      pushCandidate(ep?.streamUrl);
      if (Array.isArray(ep?.servers)) {
        for (const s of ep.servers) {
          pushCandidate(s?.url);
        }
      }
    }
  }
  return candidates.some((raw) => {
    if (
      isFakeDemoStreamUrl(raw) ||
      isLegacyInjectedFallbackVideo(raw) ||
      isBlockedScraperUrl(raw) ||
      isContaminatedSharedStreamUrl(raw) ||
      isYoutubeUrl(raw)
    ) {
      return false;
    }
    return validateVideoUrl(raw).valid;
  });
}

const UNRELEASED_PLACEHOLDER_TMDB_IDS = new Set<number>([
  969681, // Spider-Man: Brand New Day (unreleased placeholder)
  656908, // Ramayana: Rise of a Legend (unreleased placeholder)
  1381071, // Godzilla Minus Zero (unreleased placeholder)
]);

const UNRELEASED_PLACEHOLDER_TITLES = new Set<string>([
  'spider-man: brand new day',
  'spider man brand new day',
  'spider-man: day',
  'spider man day',
  'spiderman: brand new day',
  'spiderman brand new day',
  'ramayana: rise of a legend',
  'godzilla minus zero',
]);

export function isUnreleasedPlaceholderMovie(item: any): boolean {
  if (!item || typeof item !== 'object') return false;
  const tmdbNum = Number(item.tmdbId) || 0;
  if (
    Boolean(item.isHeroSpotlightMovie) ||
    isHeroSpotlightTmdbId(tmdbNum) ||
    Boolean(item.isTrendingNewRelease) ||
    isTrendingNewReleaseTmdbId(tmdbNum)
  ) {
    return false;
  }
  if (tmdbNum > 0 && UNRELEASED_PLACEHOLDER_TMDB_IDS.has(tmdbNum)) {
    return true;
  }
  const rawId = String(item.id || '').toLowerCase().trim();
  if (rawId.includes('969681') || rawId.includes('brand_new_day') || rawId.includes('brand-new-day')) {
    return true;
  }
  const titleLower = String(item.title || item.originalTitle || item.name || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  if (titleLower && UNRELEASED_PLACEHOLDER_TITLES.has(titleLower)) {
    return true;
  }
  const rawYear = Number(item.releaseYear || item.year || String(item.releaseDate || '').slice(0, 4)) || 0;
  if (rawYear > new Date().getFullYear() && !hasPlayableDirectStream(item)) {
    return true;
  }
  return false;
}

const CURATED_ARCHIVE_STREAM_FIX_TMDB_IDS = new Set<number>([823464, 1930]);

function findCuratedStreamFixEntry(opts: {
  id?: string;
  tmdbId?: number;
  title?: string;
}) {
  const targetTmdb = Number(opts.tmdbId) || 0;
  const targetId = String(opts.id || '').trim().toLowerCase();
  const normTargetTitle = String(opts.title || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]/g, '');
  return CURATED_HINDI_ENGLISH_MOVIES.find((entry) => {
    const entryTmdb = Number(entry.data?.tmdbId) || 0;
    if (!CURATED_ARCHIVE_STREAM_FIX_TMDB_IDS.has(entryTmdb)) return false;
    if (targetTmdb > 0 && entryTmdb > 0 && targetTmdb !== entryTmdb) return false;
    if (targetTmdb > 0 && entryTmdb === targetTmdb) return true;
    if (targetId && entry.id.toLowerCase() === targetId) return true;
    const entryNormTitle = String(entry.data?.title || '')
      .toLowerCase()
      .replace(/\([^)]*\)/g, ' ')
      .replace(/[^a-z0-9]/g, '');
    return Boolean(normTargetTitle && entryNormTitle && entryNormTitle === normTargetTitle);
  });
}

function isMalformedNonIaArchiveStreamForCurated(url?: string, tmdbId?: number): boolean {
  if (!url || typeof url !== 'string') return true;
  const trimmed = url.trim();
  if (!trimmed) return true;
  if (isBlockedScraperUrl(trimmed) || isContaminatedSharedStreamUrl(trimmed) || isFakeDemoStreamUrl(trimmed)) {
    return true;
  }
  // For Godzilla x Kong (823464), the non-.ia.mp4 files on sijjhub-media-333351256 contain Matroska headers
  if (
    Number(tmdbId) === 823464 &&
    /sijjhub-media-333351256/i.test(trimmed) &&
    !/\.ia\.mp4(?:$|[?#])/i.test(trimmed)
  ) {
    return true;
  }
  return false;
}

function getHeroPinPriority(item: { id?: string; title?: string; isAdminPost?: boolean }): number {
  const id = String(item?.id || '').toLowerCase().trim();
  // #1 Bigg Boss (if present)
  if (isBiggBossItem(item)) return 90;
  // #2 Other explicit Admin-posted movies/shows
  if (item?.isAdminPost === true && !id.startsWith('tmdb-')) return 50;
  return 0;
}

export function sortLiveItemsNewestFirst<
  T extends {
    updatedAt?: any;
    createdAt?: any;
    isAdminPost?: boolean;
    id?: string;
    title?: string;
    videoUrl?: string;
    streamUrl?: string;
    servers?: any[];
  }
>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const aExp = (a as any)?.isExpandedCatalog ? 1 : 0;
    const bExp = (b as any)?.isExpandedCatalog ? 1 : 0;
    if (aExp !== bExp) return aExp - bExp;

    const aPlayable = hasPlayableDirectStream(a) ? 1 : 0;
    const bPlayable = hasPlayableDirectStream(b) ? 1 : 0;
    if (bPlayable !== aPlayable) return bPlayable - aPlayable;

    const aPin = getHeroPinPriority(a);
    const bPin = getHeroPinPriority(b);
    if (bPin !== aPin) return bPin - aPin;

    const aAdmin = a.isAdminPost ? 1 : 0;
    const bAdmin = b.isAdminPost ? 1 : 0;
    if (bAdmin !== aAdmin) return bAdmin - aAdmin;

    const aTime = Math.max(getTimestampMs(a.updatedAt), getTimestampMs(a.createdAt));
    const bTime = Math.max(getTimestampMs(b.updatedAt), getTimestampMs(b.createdAt));
    return bTime - aTime;
  });
}

function upsertPersistentList<T extends { id: string }>(storageKey: string, items: T[], prependNew: boolean = true) {
  if (typeof window === 'undefined') return;
  try {
    const raw = localStorage.getItem(storageKey);
    const existing: T[] = raw ? JSON.parse(raw) : [];
    const safeExisting = Array.isArray(existing) ? existing : [];
    const map = new Map<string, T>();
    for (const item of safeExisting) {
      if (item?.id) map.set(item.id, item);
    }
    for (const item of items) {
      if (!item?.id) continue;
      const prev = map.get(item.id) as any;
      map.set(item.id, {
        ...prev,
        ...item,
        createdAt: (item as any).createdAt || prev?.createdAt,
      });
    }
    const merged = Array.from(map.values());
    const ordered = prependNew ? sortLiveItemsNewestFirst(merged as any[]) : merged;
    cachedImmediateLocalAdminItems = null;
    localStorage.setItem(storageKey, JSON.stringify(ordered));
  } catch (e) {
    console.warn(`Local persistence notice (${storageKey}):`, e);
  }
}

const LEGACY_INJECTED_DUMMY_YT_IDS = new Set([
  'e_zidojoc9s', 'sq6b92jymji', 'legd4-air3e', '227pmsddeh0', 'n-1vrfbjxnm',
  '_8pf5sj4-q8', 'ww4-stlaaim', 'ymxwtdfseso', 'ymxwtdfseso', 'ymxwtdyseso',
  'n8rx9oescco', 'zlhroqv1tbe', '6ecfibe9uma', '6ecfibee9uma', 'ra0vf8ysvps',
  'ng4uefi2qes', 'wgbnlo4pnb0', 'bopjv_xk_ls', 'k3oozeq7bp0', 'anclkfbvsok',
  'rlwm9khbsrq', 'knz5eunjwka', 'lr45hvmwrmy', 'cfef6m5a8h8', 'm_oauhnafc8',
  'pkku9hlt-t8', 'vqgckyvzim4', 'a9tq0as5zu8', 'atjyac_dorw', 'bfwdl2pdafm',
  'efps2n-ga7e', 't7xhamn5inq', '1v8m8g753a0', 'gwarztmaoy0', 'e8ybesrkq_u',
  'g0jmpkn7wuo',
]);

export function isYoutubeUrl(rawUrl?: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  return /(?:youtube\.com\/|youtu\.be\/)/i.test(rawUrl.trim());
}

export function isContaminatedSharedStreamUrl(rawUrl?: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const lower = rawUrl.trim().toLowerCase();
  return (
    lower.includes('8de2bf3838d490b4') ||
    lower.includes('/stream/42/') ||
    lower.includes('sijjhub-media-') ||
    lower.includes('anivora-backend-r5zw.onrender.com')
  );
}

export function isBlockedScraperUrl(rawUrl?: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const lower = rawUrl.trim().toLowerCase();
  return /(?:vidprime\.top|proton(?:movies|embed|stream|video|player)?\.|protonmovies|protonembed|protonstream|embedwave\.cc|cinesrc\.st|cinemaos\.(?:tech|live)|123embed\.net|vsembed\.ru|vidsrcme\.ru|vidsrc\.|vidlink\.|vidnest\.|vidrock\.|streamingnow\.|superembed\.|vidcore\.|flixer\.cx|vidup\.to|111movies\.|vidmario\.|rivestream\.|multiembed\.|embed\.su|autoembed\.|2embed\.|smashystream\.|vidbinge\.|anivora-backend-r5zw\.onrender\.com|movies-storag\.onrender\.com)/i.test(
    lower
  );
}

export function isYoutubeOnlyCatalogItem(item: any): boolean {
  if (!item) return false;
  const candidateUrls: string[] = [];
  if (typeof item.videoUrl === 'string' && item.videoUrl.trim()) {
    candidateUrls.push(item.videoUrl.trim());
  }
  if (typeof item.streamUrl === 'string' && item.streamUrl.trim()) {
    candidateUrls.push(item.streamUrl.trim());
  }
  if (Array.isArray(item.servers)) {
    for (const s of item.servers) {
      if (s && typeof s.url === 'string' && s.url.trim()) {
        candidateUrls.push(s.url.trim());
      }
    }
  }
  if (candidateUrls.length === 0) {
    return Boolean(typeof item.trailerUrl === 'string' && isYoutubeUrl(item.trailerUrl));
  }
  const hasDirectNonYoutubeStream = candidateUrls.some((u) => !isYoutubeUrl(u));
  if (hasDirectNonYoutubeStream) return false;
  return candidateUrls.some((u) => isYoutubeUrl(u));
}

export function isLegacyInjectedFallbackVideo(url?: string): boolean {
  if (!url || typeof url !== 'string') return false;
  const lower = url.toLowerCase().trim();
  if (!lower.includes('youtube.com/embed/') && !lower.includes('youtube.com/watch') && !lower.includes('youtu.be/')) {
    return false;
  }
  const m = lower.match(/(?:youtube\.com\/(?:embed\/|watch\?v=|shorts\/)|youtu\.be\/)([a-z0-9_-]{11})/i);
  if (m?.[1] && LEGACY_INJECTED_DUMMY_YT_IDS.has(m[1].toLowerCase())) {
    return true;
  }
  return false;
}

export function isFakeDemoStreamUrl(url?: string): boolean {
  if (!url || typeof url !== 'string') return false;
  const lower = url.toLowerCase().trim();
  return (
    lower.includes('via.placeholder.com') ||
    lower.includes('placeholder.com') ||
    lower.includes('picsum.photos') ||
    lower.includes('commondatastorage.googleapis.com/gtv-videos-bucket/sample') ||
    lower.includes('tearsofsteel.mp4') ||
    lower.includes('bigbuckbunny.mp4') ||
    lower.includes('elephantsdream.mp4') ||
    lower.includes('forbiggerblazes.mp4') ||
    lower.includes('forbiggerescapes.mp4') ||
    lower.includes('forbiggerfun.mp4') ||
    lower.includes('forbiggerjoyrides.mp4') ||
    lower.includes('sintel.mp4') ||
    lower.includes('wearegoingonbullrun.mp4')
  );
}

export function normalizeAuthorizedServers(rawServers: any): AuthorizedServer[] {
  if (!Array.isArray(rawServers)) return [];
  const list: AuthorizedServer[] = [];
  rawServers.forEach((srv: any, idx: number) => {
    if (!srv || typeof srv !== 'object') return;
    const rawUrl = typeof srv.url === 'string' ? srv.url.trim() : '';
    if (
      !rawUrl ||
      isFakeDemoStreamUrl(rawUrl) ||
      isLegacyInjectedFallbackVideo(rawUrl) ||
      isBlockedScraperUrl(rawUrl) ||
      isContaminatedSharedStreamUrl(rawUrl)
    ) {
      return;
    }
    const lowerUrl = rawUrl.toLowerCase();
    const isDeadSeedArchive =
      lowerUrl.includes('sijjhub-media-') ||
      lowerUrl.includes('pushpa-2-the-rule-2024-hindi-dubbed-full-movie-1080p');
    if (isDeadSeedArchive) {
      return;
    }
    const healedRawUrl = rawUrl;
    const megaInfo = parseMegaVideoLink(healedRawUrl);
    const resolvedUrl = megaInfo ? megaInfo.proxyStreamUrl : healedRawUrl;
    const inferredType: 'mp4' | 'hls' | 'embed' =
      megaInfo
        ? 'mp4'
        : lowerUrl.includes('.m3u8')
          ? 'hls'
          : srv.streamType === 'hls'
            ? 'hls'
            : /(?:youtube\.com|youtu\.be|t\.me\/|telegram\.me\/|dailymotion\.com|vimeo\.com)/i.test(lowerUrl)
              ? 'embed'
              : 'mp4';
    list.push({
      id: typeof srv.id === 'string' && srv.id.trim() ? srv.id.trim() : `srv-${idx + 1}`,
      name: typeof srv.name === 'string' && srv.name.trim() ? srv.name.trim() : `Server ${idx + 1}`,
      url: resolvedUrl,
      streamType: inferredType === 'embed' ? 'mp4' : inferredType,
      quality: typeof srv.quality === 'string' && srv.quality.trim() ? srv.quality.trim() : '1080p',
      language: typeof srv.language === 'string' && srv.language.trim() ? srv.language.trim() : 'Hindi / English',
    });
  });
  return list;
}

/**
 * Returns true only for corrupted JSON fragments, Bigg Boss legacy items, empty TMDB docs, or demo video URLs.
 * Allows all Drive, Sheets, Archive.org, Render, and Admin-published movies & shows to render cleanly.
 */
export function isEmptyPosterOrSeedDoc(docId?: string, data?: Record<string, any> | null): boolean {
  const id = String(docId || data?.id || '').trim();
  if (!id) return true;
  if (CORRUPTED_REJECTED_DOC_IDS.has(id)) return true;
  if (isUnreleasedPlaceholderMovie({ id, ...(data || {}) })) return true;
  if (id.startsWith('yt-') || id.startsWith('fallback-')) {
    return true;
  }
  if (isMalformedJsonFragmentTitle(id)) return true;

  const rawVideoUrl =
    data?.videoUrl ||
    data?.video_url ||
    data?.streamUrl ||
    data?.stream_url ||
    data?.movieUrl ||
    data?.url ||
    '';
  const cleanUrl = typeof rawVideoUrl === 'string' ? rawVideoUrl.trim() : '';

  const hasValidServerUrl =
    Array.isArray(data?.servers) &&
    data.servers.some(
      (s: any) =>
        s &&
        typeof s.url === 'string' &&
        s.url.trim().length > 0 &&
        !isFakeDemoStreamUrl(s.url) &&
        !isLegacyInjectedFallbackVideo(s.url)
    );

  // Allow verified TMDB auto-loaded catalog movies (valid tmdbId + verified TMDB poster)
  if (
    Boolean(data?.isTmdbAutoCatalog) &&
    Number(data?.tmdbId) > 0 &&
    Boolean(data?.posterUrl || data?.poster_path)
  ) {
    return false;
  }

  // Filter out automated empty TMDB / legacy seed placeholders & removed empty-stream entries that have no real video stream
  if (
    (id.startsWith('tmdb-') ||
      id.startsWith('seed_tmdb_') ||
      id.startsWith('seed_cur_') ||
      REMOVED_EMPTY_STREAM_FALLBACK_IDS.has(id)) &&
    (!cleanUrl || isFakeDemoStreamUrl(cleanUrl)) &&
    !hasValidServerUrl
  ) {
    return true;
  }

  // Reject documents whose videoUrl is a known sample/demo test file
  if (cleanUrl && (isFakeDemoStreamUrl(cleanUrl) || isLegacyInjectedFallbackVideo(cleanUrl))) {
    return true;
  }

  if (data) {
    if (data.published === false) return true;
    const candidateTitle = data.title ?? data.name ?? data.originalTitle;
    if (typeof candidateTitle === 'string' && isMalformedJsonFragmentTitle(candidateTitle)) {
      return true;
    }
    const rawPoster = String(data.posterUrl || data.poster_url || data.poster || '').trim();
    if (rawPoster && (rawPoster.includes('{') || rawPoster.includes('}') || /"id"\s*:/i.test(rawPoster))) {
      return true;
    }
  }

  return false;
}

const STRICT_ANIME_EXTRA_KEYWORDS = [
  'your name',
  'kimi no na wa',
  'suzume',
  'gachiakuta',
  'ninja kamui',
  'sakamoto days',
  'dan da dan',
  'dandadan',
  'wind breaker',
  'kaiju no. 8',
  'kaiju no 8',
  'dragon ball',
  'demon slayer',
  'kimetsu no yaiba',
  'jujutsu kaisen',
  'crayon shin',
  'shin-chan',
  'shinchan',
  'spirited away',
  "howl's moving castle",
  'weathering with you',
  'a silent voice',
  'boy and the heron',
  'solo leveling',
  'black clover',
  'one piece',
  'naruto',
  'boruto',
  'attack on titan',
  'shingeki no kyojin',
  'bleach',
  'hunter x hunter',
  'chainsaw man',
  'death note',
  'spy x family',
  'haikyu',
  'blue lock',
  'frieren',
  'overlord',
  'mashle',
  'vinland saga',
  'tokyo revengers',
  'my hero academia',
  'boku no hero',
  'one punch man',
  'mob psycho',
  'rurouni kenshin',
  'sword art online',
  'code geass',
  'tokyo ghoul',
  'fullmetal alchemist',
  'grave of the fireflies',
  'akira',
  'ghost in the shell',
  'cowboy bebop',
];

export function isStrictAnimeItem(item: any): boolean {
  if (!item) return false;
  if (isBiggBossItem(item)) return false;
  const cat = String(item.category || '').toLowerCase().trim();
  const bucket = String((item as any).catalogBucket || '').toLowerCase().trim();
  const crowdCat = String((item as any).crowdCategory || '').toLowerCase().trim();
  if (
    cat === 'anime' ||
    cat.includes('anime') ||
    bucket === 'anime' ||
    bucket === 'anime_movie' ||
    crowdCat === 'anime_movie' ||
    crowdCat === 'action_anime' ||
    Boolean((item as any).isActionAnime) ||
    Boolean((item as any).isShinChanCollection)
  ) {
    return true;
  }
  const idStr = String(item.id || '').toLowerCase().trim();
  if (idStr.startsWith('anime-') || idStr.startsWith('tmdb-anime-') || idStr.startsWith('jikan-')) {
    return true;
  }
  const genres = Array.isArray(item.genres)
    ? item.genres.map((g: any) => String(g || '').toLowerCase().trim())
    : [];
  const lang = String(item.originalLanguage || '').toLowerCase().trim();
  if (
    genres.some(
      (g: string) =>
        g === 'anime' ||
        g === 'shonen' ||
        g === 'isekai' ||
        g === 'seinen' ||
        g === 'mecha' ||
        g === 'shojo'
    )
  ) {
    return true;
  }
  // Catch Japanese anime films/series even if tagged under another category (e.g. Hollywood Movies)
  if (lang === 'ja' && genres.some((g: string) => g === 'animation' || g.includes('anim'))) {
    return true;
  }
  const titleLower = `${item.title || ''} ${item.originalTitle || ''}`.toLowerCase();
  if (STRICT_ANIME_EXTRA_KEYWORDS.some((kw) => titleLower.includes(kw))) {
    return true;
  }
  if (
    cat.includes('bigg boss') ||
    cat.includes('reality') ||
    cat.includes('bollywood') ||
    cat.includes('hollywood') ||
    cat.includes('english') ||
    cat.includes('chinese') ||
    cat.includes('japanese') ||
    cat.includes('web series') ||
    cat === 'south' ||
    cat === 'bhojpuri'
  ) {
    return false;
  }
  if (idStr.startsWith('movie-')) {
    return false;
  }
  if (lang === 'ja') {
    return true;
  }
  const type = String(item.type || '').toLowerCase().trim();
  if (type === 'ova' || type === 'anime') {
    return true;
  }
  return false;
}

const KNOWN_HINDI_ANIME_SERIES_KEYWORDS = [
  'naruto',
  'boruto',
  'demon slayer',
  'kimetsu no yaiba',
  'jujutsu kaisen',
  'solo leveling',
  'one piece',
  'dragon ball',
  'attack on titan',
  'shingeki no kyojin',
  'death note',
  'chainsaw man',
  'spy x family',
  'my hero academia',
  'boku no hero',
  'bleach',
  'hunter x hunter',
  'black clover',
  'tokyo revengers',
  'blue lock',
  'kaiju no. 8',
  'kaiju no 8',
  'dandadan',
  'mashle',
  'dr. stone',
  'dr stone',
  'vinland saga',
  'haikyu',
  'one punch man',
  'mob psycho',
  'fire force',
  'assassination classroom',
  'tower of god',
  'wind breaker',
  'shangri-la frontier',
  'frieren',
  'sakamoto days',
  'classroom of the elite',
  'overlord',
  're:zero',
  're zero',
  'sword art online',
  'reincarnated as a slime',
  'mushoku tensei',
  'shield hero',
  'fairy tail',
  'fullmetal alchemist',
  'code geass',
  'tokyo ghoul',
  'baki',
  'record of ragnarok',
  'cyberpunk: edgerunners',
  'lookism',
  'pokemon',
  'pokémon',
  'doraemon',
  'shinchan',
  'shin-chan',
  'crayon shin',
  'beyblade',
  'ninja hattori',
  'perman',
  'kiteretsu',
  'kochikame',
  'legend of hanuman',
  'baahubali: crown of blood',
  'kurukshetra',
  'chhota bheem',
  'motu patlu',
  'roll no 21',
  'little krishna',
];

export function isHindiAnimeSeriesItem(item: any): boolean {
  if (!item) return false;
  if (isBiggBossItem(item)) return false;

  const isAnime = isStrictAnimeItem(item);
  if (!isAnime) return false;

  const idStr = String(item.id || '').toLowerCase().trim();
  const type = String(item.type || '').toLowerCase().trim();
  const cat = String(item.category || '').toLowerCase().trim();
  const totalSeasons = Number(item.totalSeasons || 0);
  const totalEpisodes = Number(item.totalEpisodes || 0);

  // Must be an episodic Anime Series (not a standalone 1-part feature movie)
  const isStandaloneMovie =
    (type === 'movie' || idStr.startsWith('tmdb-movie-') || idStr.startsWith('movie-') || cat.includes('movies')) &&
    totalEpisodes <= 1 &&
    totalSeasons <= 1 &&
    !idStr.startsWith('tmdb-tv-') &&
    !idStr.startsWith('anime-') &&
    !idStr.startsWith('series-');

  if (isStandaloneMovie) return false;

  // Must support Hindi audio / Hindi Dub
  const origLang = String(item.originalLanguage || '').toLowerCase().trim();
  const titleText = `${item.title || ''} ${item.originalTitle || ''} ${item.tagline || ''} ${item.category || ''}`.toLowerCase();
  const audioList = Array.isArray(item.audioLanguages)
    ? item.audioLanguages.map((l: any) => String(l || '').toLowerCase().trim())
    : [];

  const hasExplicitHindiAudio =
    origLang === 'hi' ||
    titleText.includes('hindi') ||
    titleText.includes('हिंदी') ||
    titleText.includes('हिन्दी') ||
    audioList.some((l: string) => l.includes('hindi') || l === 'hi' || l.includes('multi') || l.includes('dual'));

  const isKnownHindiDubAnime = KNOWN_HINDI_ANIME_SERIES_KEYWORDS.some((kw) => titleText.includes(kw));

  return hasExplicitHindiAudio || isKnownHindiDubAnime;
}

export function sanitizeVideoStream(
  rawUrl?: string,
  rawStreamType?: 'mp4' | 'hls' | 'embed',
  _seedKey?: string,
  _isAnime?: boolean
): { videoUrl: string; streamType: 'mp4' | 'hls' | 'embed' } {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';

  if (
    !trimmed ||
    isFakeDemoStreamUrl(trimmed) ||
    isLegacyInjectedFallbackVideo(trimmed) ||
    isBlockedScraperUrl(trimmed) ||
    isContaminatedSharedStreamUrl(trimmed)
  ) {
    return { videoUrl: '', streamType: rawStreamType || 'mp4' };
  }

  // Convert Mega.nz / /api/stream/mega cloud stream links to local AES-128-CTR decrypted MP4 stream endpoint
  const megaInfo = parseMegaVideoLink(trimmed);
  if (megaInfo) {
    return {
      videoUrl: megaInfo.proxyStreamUrl,
      streamType: 'mp4',
    };
  }

  const lower = trimmed.toLowerCase();

  if (lower.includes('.m3u8')) {
    return { videoUrl: trimmed, streamType: 'hls' };
  }

  if (
    lower.includes('.mp4') ||
    lower.includes('.webm') ||
    lower.includes('.mkv') ||
    lower.includes('.mov') ||
    lower.includes('.m4v') ||
    lower.startsWith('blob:') ||
    lower.includes('/api/stream/uploaded-video/')
  ) {
    if (
      lower.includes('sijjhub-media-') ||
      lower.includes('pushpa-2-the-rule-2024-hindi-dubbed-full-movie-1080p')
    ) {
      const exactMatchUrl = _seedKey ? getFastVerifiedHindiFallbackUrl(_seedKey, 0) : '';
      return {
        videoUrl: exactMatchUrl,
        streamType: 'mp4',
      };
    }
    return { videoUrl: trimmed, streamType: 'mp4' };
  }

  // Google Drive links: convert directly to docs.google.com/uc?export=download&id=FILE_ID&confirm=t
  const gdriveMatch =
    trimmed.match(/(?:drive|docs)\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i) ||
    trimmed.match(/(?:drive|docs)\.google\.com\/open\?id=([a-zA-Z0-9_-]+)/i) ||
    trimmed.match(/(?:drive|docs)\.google\.com\/uc\?(?:[^#]*&)?id=([a-zA-Z0-9_-]+)/i) ||
    trimmed.match(/drive\.usercontent\.google\.com\/download\?(?:[^#]*&)?id=([a-zA-Z0-9_-]+)/i);
  if (gdriveMatch && gdriveMatch[1]) {
    return {
      videoUrl: `https://docs.google.com/uc?export=download&id=${gdriveMatch[1]}&confirm=t`,
      streamType: 'mp4',
    };
  }

  // Dropbox share links: convert directly to dl.dropboxusercontent.com raw bytes
  if (lower.includes('dropbox.com')) {
    let directDropbox = trimmed
      .replace('www.dropbox.com', 'dl.dropboxusercontent.com')
      .replace('://dropbox.com', '://dl.dropboxusercontent.com')
      .replace(/[?&]dl=[01]/gi, '');
    if (!directDropbox.includes('raw=1')) {
      directDropbox += (directDropbox.includes('?') ? '&' : '?') + 'raw=1';
    }
    return { videoUrl: directDropbox, streamType: 'mp4' };
  }

  const ytMatch = trimmed.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|v\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/i);
  if (ytMatch && ytMatch[1]) {
    return {
      videoUrl: `https://www.youtube.com/watch?v=${ytMatch[1]}`,
      streamType: 'embed',
    };
  }

  const dmWatchMatch = trimmed.match(/(?:dailymotion\.com\/video\/|dai\.ly\/)([a-zA-Z0-9]+)/i);
  if (dmWatchMatch && dmWatchMatch[1]) {
    return {
      videoUrl: `https://geo.dailymotion.com/player.html?video=${dmWatchMatch[1]}&autoplay=1&ui-logo=0`,
      streamType: 'embed',
    };
  }

  if (
    rawStreamType === 'embed' ||
    lower.includes('t.me/') ||
    lower.includes('telegram.me/') ||
    /(youtube\.com|player\.vimeo\.com|dailymotion\.com\/(?:embed|player\.html)|geo\.dailymotion\.com)/i.test(
      trimmed
    )
  ) {
    return { videoUrl: trimmed, streamType: 'embed' };
  }

  return { videoUrl: trimmed, streamType: 'mp4' };
}

export function normalizeRawMovieDoc(docId: string, data: Record<string, any>): Movie | null {
  const rawVideoUrl =
    data.videoUrl ||
    data.video_url ||
    data.streamUrl ||
    data.stream_url ||
    data.movieUrl ||
    data.url ||
    '';
  const cleanUrl = typeof rawVideoUrl === 'string' ? rawVideoUrl.trim() : '';

  const resolvedId = docId || (typeof data.id === 'string' && data.id.trim() ? data.id.trim() : '');
  if (!resolvedId || isEmptyPosterOrSeedDoc(resolvedId, data)) return null;

  const smartCached = getCachedSmartTmdbMetadata(resolvedId, data.title || data.name);
  const rawTitle =
    typeof data.title === 'string' && data.title.trim()
      ? data.title.trim()
      : typeof data.name === 'string' && data.name.trim()
        ? data.name.trim()
        : resolvedId;

  const resolvedTitle =
    rawTitle === resolvedId && smartCached?.title
      ? smartCached.title
      : rawTitle;

  if (isNSFWOrInappropriateItem({ id: resolvedId, title: resolvedTitle, videoUrl: cleanUrl, ...data })) {
    return null;
  }

  // Enforce authentic official TMDB artwork for Sonu Sood's "Fateh" (2025)
  if (resolvedId === 'movie_fateh_2025' || resolvedTitle.toLowerCase() === 'fateh') {
    const servers: AuthorizedServer[] = [
      {
        id: 'srv-1',
        name: 'Archive HD (720p)',
        url: 'https://archive.org/download/sijjhub-media-5967536260-1794757390/Fateh_Bollywood_Hindi_Movie_2025_720p_5967536260.mp4',
        quality: '720p',
        streamType: 'mp4',
        language: 'Hindi',
      },
      {
        id: 'srv-2',
        name: 'Archive Fast (480p)',
        url: 'https://archive.org/download/sijjhub-media-5967536260-1794757390/Fateh_Bollywood_Hindi_Movie_2025_480p_5967536260.mp4',
        quality: '480p',
        streamType: 'mp4',
        language: 'Hindi',
      },
    ];
    return {
      id: 'movie_fateh_2025',
      tmdbId: 955496,
      title: 'Fateh',
      originalTitle: 'Fateh',
      description:
        data.description ||
        'A special operations warrior is called upon to combat cyber warfare and high-tech criminal networks endangering national security.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/cw8DitAELYtWSD1P8yd0hzufVHj.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/ydFtw0hbwozGyW72kw3A0uWCiW3.jpg',
      poster_path: '/cw8DitAELYtWSD1P8yd0hzufVHj.jpg',
      backdrop_path: '/ydFtw0hbwozGyW72kw3A0uWCiW3.jpg',
      rating: 8.9,
      releaseYear: 2025,
      duration: data.duration || '2h 18m',
      genres: ['Action', 'Thriller'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      audioLanguages: ['Hindi', 'English'],
      type: 'Movie',
      status: 'Completed',
      isFeatured: true,
      published: true,
      isAdminPost: true,
      isApproved: true,
      videoUrl:
        'https://archive.org/download/sijjhub-media-5967536260-1794757390/Fateh_Bollywood_Hindi_Movie_2025_720p_5967536260.mp4',
      streamType: 'mp4',
      servers,
      createdAt: data.createdAt || '2026-11-18T00:11:00.000Z',
      updatedAt: '2026-11-23T15:40:00.000Z',
    };
  }

  const isTelegramLink = /(?:t\.me|telegram\.me)\//i.test(cleanUrl);

  const candidatePoster =
    buildTmdbPosterUrl(data.posterUrl, 'w500') ||
    buildTmdbPosterUrl(data.poster_url, 'w500') ||
    buildTmdbPosterUrl(data.poster, 'w500') ||
    buildTmdbPosterUrl(data.poster_path, 'w500') ||
    buildTmdbPosterUrl(data.thumbnailUrl, 'w500') ||
    '';
  const resolvedPoster = !isBrokenOrGenericPoster(candidatePoster, resolvedTitle)
    ? candidatePoster.trim()
    : smartCached?.posterUrl || '';

  const candidateBanner =
    buildTmdbBannerUrl(data.bannerUrl) ||
    buildTmdbBannerUrl(data.backdrop_url) ||
    buildTmdbBannerUrl(data.backdropUrl) ||
    buildTmdbBannerUrl(data.backdrop_path) ||
    buildTmdbBannerUrl(data.banner) ||
    '';
  const resolvedBanner = !isBrokenOrGenericPoster(candidateBanner, resolvedTitle)
    ? candidateBanner.trim()
    : smartCached?.bannerUrl || resolvedPoster || '';

  const resolvedGenres =
    Array.isArray(data.genres) && data.genres.length > 0
      ? data.genres
      : smartCached?.genres || ['Movie', 'Stream'];

  const resolvedAudio =
    Array.isArray(data.audioLanguages) && data.audioLanguages.length > 0
      ? data.audioLanguages
      : ['Hindi Dub', 'English'];

  const resolvedLang = typeof data.originalLanguage === 'string' ? data.originalLanguage.trim() : '';
  const resolvedCategory =
    (typeof data.category === 'string' && data.category.trim()) ||
    classifyCatalogCategory({
      id: resolvedId,
      originalLanguage: resolvedLang,
      type: 'Movie',
      genres: resolvedGenres,
      audioLanguages: resolvedAudio,
    });

  const isAnimeMovie = isStrictAnimeItem({
    id: resolvedId,
    category: resolvedCategory,
    genres: resolvedGenres,
    originalLanguage: resolvedLang,
    type: 'Movie',
  });
  const normalizedServers = normalizeAuthorizedServers(data.servers);
  const primaryCandidateUrl = cleanUrl || normalizedServers[0]?.url || '';
  const primaryCandidateType = data.streamType || normalizedServers[0]?.streamType;
  const { videoUrl, streamType } = sanitizeVideoStream(
    primaryCandidateUrl,
    primaryCandidateType,
    resolvedId || resolvedTitle,
    isAnimeMovie
  );

  return {
    ...(data as Movie),
    id: resolvedId,
    tmdbId: Number(data.tmdbId) || smartCached?.tmdbId || (resolvedId === 'episode_55' ? 73223 : undefined),
    title: resolvedTitle,
    originalTitle:
      typeof data.originalTitle === 'string' && data.originalTitle.trim()
        ? data.originalTitle.trim()
        : resolvedId,
    description:
      typeof data.description === 'string' && data.description.trim()
        ? data.description.trim()
        : typeof data.overview === 'string' && data.overview.trim()
          ? data.overview.trim()
          : smartCached?.description ||
            (isTelegramLink
              ? `Telegram Direct Stream (${cleanUrl}) • ${resolvedTitle}`
              : `Stream: ${resolvedTitle}`),
    posterUrl: resolvedPoster,
    bannerUrl: resolvedBanner,
    backdropUrl: resolvedBanner,
    rating: Number(data.rating) || smartCached?.rating || 4.9,
    releaseYear: Number(data.releaseYear || data.year) || smartCached?.releaseYear || 2025,
    duration: data.duration || (resolvedId === 'episode_55' ? '23:52' : 'Full Stream'),
    videoUrl,
    streamType,
    subtitleUrl: typeof data.subtitleUrl === 'string' ? data.subtitleUrl.trim() : undefined,
    servers: normalizedServers,
    audioLanguages: resolvedAudio,
    genres: resolvedGenres,
    category: resolvedCategory,
    originalLanguage: resolvedLang || undefined,
    published: data.published ?? true,
    isPopular: data.isPopular ?? true,
    isTrending: data.isTrending ?? true,
    isAdminPost: data.isAdminPost ?? true,
    createdAt:
      getTimestampMs(data.createdAt) > 0
        ? new Date(getTimestampMs(data.createdAt)).toISOString()
        : typeof data.createdAt === 'string'
          ? data.createdAt
          : undefined,
    updatedAt:
      getTimestampMs(data.updatedAt) > 0
        ? new Date(getTimestampMs(data.updatedAt)).toISOString()
        : typeof data.updatedAt === 'string'
          ? data.updatedAt
          : undefined,
  };
}

export function validateAndNormalizeAnime(anime: Anime): Anime {
  const id = typeof anime.id === 'string' ? anime.id.trim() : '';
  const title = stripTitleLabelPrefix(anime.title);
  if (!id) throw new Error('Anime ID is required before saving to Firestore.');
  if (!title) throw new Error('Anime title is required before saving to Firestore.');
  if (isMalformedJsonFragmentTitle(id) || isMalformedJsonFragmentTitle(title)) {
    throw new Error(`Invalid glitched or raw JSON title rejected: "${title.slice(0, 60)}"`);
  }

  const rawPosterInput =
    buildTmdbPosterUrl(anime.posterUrl, 'w500') ||
    buildTmdbPosterUrl((anime as any).poster_url, 'w500') ||
    buildTmdbPosterUrl((anime as any).poster_path, 'w500');
  const posterUrl =
    rawPosterInput && !isBrokenOrGenericPoster(rawPosterInput, title) ? rawPosterInput : '';

  const rawBannerInput =
    buildTmdbBannerUrl(anime.bannerUrl) ||
    buildTmdbBannerUrl((anime as any).backdrop_url) ||
    buildTmdbBannerUrl((anime as any).backdrop_path);
  const bannerUrl =
    rawBannerInput && !isBrokenOrGenericPoster(rawBannerInput, title) ? rawBannerInput : posterUrl;

  const ratingNum = Number(anime.rating);
  const yearNum = Number(anime.releaseYear);
  const seasonsNum = Number(anime.totalSeasons);
  const episodesNum = Number(anime.totalEpisodes);

  const genres = Array.isArray(anime.genres)
    ? anime.genres.map((g) => String(g).trim()).filter(Boolean)
    : [];
  const audioLanguages = Array.isArray(anime.audioLanguages)
    ? anime.audioLanguages.map((l) => String(l).trim()).filter(Boolean)
    : [];
  const isBiggBoss = isBiggBossItem(anime);
  const isAnimeEntry =
    !isBiggBoss &&
    isStrictAnimeItem({
      ...anime,
      id,
      genres,
      category: anime.category || (!id.startsWith('movie-') ? 'Anime' : undefined),
    });
  const normalizedAnimeServers = normalizeAuthorizedServers(anime.servers);
  const { videoUrl, streamType } = sanitizeVideoStream(
    anime.videoUrl || normalizedAnimeServers[0]?.url,
    anime.streamType || normalizedAnimeServers[0]?.streamType,
    id || title,
    isAnimeEntry
  );
  const nowIso = new Date().toISOString();

  return sanitizeFirestoreData<Anime>({
    ...anime,
    id,
    title,
    description: typeof anime.description === 'string' ? anime.description.trim() : '',
    posterUrl: posterUrl || (isBiggBoss ? BIGG_BOSS_POSTER_IMAGE : ''),
    bannerUrl: bannerUrl || (isBiggBoss ? BIGG_BOSS_BANNER_IMAGE : ''),
    rating: Number.isFinite(ratingNum) && ratingNum > 0 ? ratingNum : 4.8,
    releaseYear: Number.isFinite(yearNum) && yearNum > 1900 ? yearNum : 2025,
    genres:
      genres.length > 0
        ? genres
        : isBiggBoss
          ? ['Reality TV', 'Bigg Boss', 'Salman Khan']
          : ['Action', 'Fantasy'],
    totalSeasons: Number.isFinite(seasonsNum) && seasonsNum >= 1 ? seasonsNum : isBiggBoss ? 18 : 1,
    totalEpisodes: Number.isFinite(episodesNum) && episodesNum >= 1 ? episodesNum : isBiggBoss ? 12 : 1,
    audioLanguages:
      audioLanguages.length > 0
        ? audioLanguages
        : isBiggBoss
          ? ['Hindi']
          : isAnimeEntry
            ? ['Japanese', 'Hindi Dub']
            : ['Hindi Dub', 'English'],
    isFeatured: anime.isFeatured ?? true,
    isTrending: anime.isTrending ?? true,
    isPopular: anime.isPopular ?? true,
    published: anime.published ?? true,
    type: anime.type || 'TV Series',
    status: anime.status || 'Ongoing',
    tagline: typeof anime.tagline === 'string' ? anime.tagline.trim() : '',
    trailerUrl: typeof anime.trailerUrl === 'string' ? anime.trailerUrl.trim() : '',
    videoUrl,
    streamType,
    subtitleUrl: typeof anime.subtitleUrl === 'string' ? anime.subtitleUrl.trim() : undefined,
    servers: normalizedAnimeServers,
    duration: typeof anime.duration === 'string' ? anime.duration.trim() : undefined,
    director: typeof anime.director === 'string' ? anime.director.trim() : '',
    tmdbId:
      Number.isFinite(Number(anime.tmdbId)) && Number(anime.tmdbId) > 0
        ? Number(anime.tmdbId)
        : isBiggBoss
          ? BIGG_BOSS_TMDB_ID
          : undefined,
    category: isBiggBoss
      ? 'Bigg Boss'
      : typeof anime.category === 'string' && anime.category.trim()
        ? anime.category.trim()
        : !id.startsWith('movie-')
          ? 'Anime'
          : undefined,
    originalLanguage:
      typeof anime.originalLanguage === 'string' && anime.originalLanguage.trim()
        ? anime.originalLanguage.trim()
        : isBiggBoss
          ? 'hi'
          : undefined,
    createdAt: anime.createdAt || nowIso,
    updatedAt: nowIso,
    isAdminPost: anime.isAdminPost ?? true,
  });
}

export function resolveEpisodeSeasonAndNumber(
  raw: Record<string, any>,
  docId?: string,
  fallbackEp: number = 1
): { seasonNumber: number; episodeNumber: number } {
  const parseFieldNum = (val: unknown): number | null => {
    if (typeof val === 'number' && Number.isFinite(val) && val >= 1) return Math.floor(val);
    if (typeof val === 'string') {
      const s = val.trim();
      if (/^\d{1,4}$/.test(s)) {
        const n = parseInt(s, 10);
        if (n >= 1) return n;
      }
      const m = s.match(/\b(?:episode|ep|season|s)\s*[-_.:#]*\s*(\d{1,4})\b/i) || s.match(/(\d{1,4})/);
      if (m && m[1]) {
        const n = parseInt(m[1], 10);
        if (n >= 1) return n;
      }
    }
    return null;
  };

  let seasonNum = parseFieldNum(raw?.seasonNumber ?? (raw as any)?.season);
  let epNum = parseFieldNum(raw?.episodeNumber ?? (raw as any)?.episode ?? (raw as any)?.ep);

  const rawIdStr = String(raw?.id || docId || '').trim();
  const idMatch =
    rawIdStr.match(/[-_]s(\d{1,2})e(\d{1,4})\b/i) ||
    rawIdStr.match(/\bs(\d{1,2})e(\d{1,4})\b/i);
  if (idMatch) {
    if (!seasonNum && idMatch[1]) seasonNum = Math.max(1, parseInt(idMatch[1], 10));
    if (!epNum && idMatch[2]) epNum = Math.max(1, parseInt(idMatch[2], 10));
  }

  if ((!seasonNum || !epNum) && raw?.title) {
    const meta = extractEpisodeMetaFromTitle(String(raw.title), fallbackEp);
    if (!seasonNum && meta.seasonNumber >= 1) seasonNum = meta.seasonNumber;
    if (!epNum && meta.episodeNumber >= 1) epNum = meta.episodeNumber;
  }

  return {
    seasonNumber: Math.max(1, seasonNum || 1),
    episodeNumber: Math.max(1, epNum || fallbackEp || 1),
  };
}

export function validateAndNormalizeEpisode(episode: Episode): Episode {
  const id = typeof episode.id === 'string' ? episode.id.trim() : '';
  const animeId = typeof episode.animeId === 'string' ? episode.animeId.trim() : '';
  const cleanEpTitle = stripTitleLabelPrefix(episode.title);
  if (!id) throw new Error('Episode ID is required before saving to Firestore.');
  if (!animeId) throw new Error('Parent animeId is required before saving episode to Firestore.');
  if (isMalformedJsonFragmentTitle(id) || (cleanEpTitle && isMalformedJsonFragmentTitle(cleanEpTitle))) {
    throw new Error('Invalid glitched or raw JSON episode title rejected.');
  }

  const { seasonNumber: safeSeasonNum, episodeNumber: safeEpisodeNum } = resolveEpisodeSeasonAndNumber(
    episode as Record<string, any>,
    id,
    1
  );
  const isAnimeEp =
    !isBiggBossItem(episode) &&
    !isBiggBossItem(animeId) &&
    !animeId.toLowerCase().startsWith('movie-');
  const normalizedEpServers = normalizeAuthorizedServers(episode.servers);
  const { videoUrl, streamType } = sanitizeVideoStream(
    episode.videoUrl || normalizedEpServers[0]?.url,
    episode.streamType || normalizedEpServers[0]?.streamType,
    episode.id || cleanEpTitle || animeId,
    isAnimeEp
  );
  const subtitleUrl = typeof episode.subtitleUrl === 'string' ? episode.subtitleUrl.trim() : '';

  return sanitizeFirestoreData<Episode>({
    ...episode,
    id,
    animeId,
    seasonNumber: safeSeasonNum,
    episodeNumber: safeEpisodeNum,
    title: cleanEpTitle || `Episode ${safeEpisodeNum}`,
    duration: typeof episode.duration === 'string' && episode.duration.trim() ? episode.duration.trim() : '24m',
    thumbnailUrl:
      typeof episode.thumbnailUrl === 'string' && episode.thumbnailUrl.trim() && !isBrokenOrGenericPoster(episode.thumbnailUrl)
        ? episode.thumbnailUrl.trim()
        : '',
    videoUrl,
    streamType,
    subtitleUrl,
    servers: normalizedEpServers,
    audioLanguage:
      typeof episode.audioLanguage === 'string' && episode.audioLanguage.trim()
        ? episode.audioLanguage.trim()
        : 'Hindi Dub',
    quality: episode.quality || '1080p',
    published: episode.published ?? true,
    locked: false,
    isLocked: false,
    isPaid: false,
  });
}

export function validateAndNormalizeMovie(movie: Movie): Movie {
  const id = typeof movie.id === 'string' ? movie.id.trim() : '';
  const title = stripTitleLabelPrefix(movie.title);
  if (!id) throw new Error('Movie ID is required before saving to Firestore.');
  if (!title) throw new Error('Movie title is required before saving to Firestore.');
  if (isMalformedJsonFragmentTitle(id) || isMalformedJsonFragmentTitle(title)) {
    throw new Error(`Invalid glitched or raw JSON movie title rejected: "${title.slice(0, 60)}"`);
  }

  const rawPosterInput =
    buildTmdbPosterUrl(movie.posterUrl, 'w500') ||
    buildTmdbPosterUrl((movie as any).poster_url, 'w500') ||
    buildTmdbPosterUrl((movie as any).poster_path, 'w500');
  const posterUrl =
    rawPosterInput && !isBrokenOrGenericPoster(rawPosterInput, title) ? rawPosterInput : '';

  const rawBannerInput =
    buildTmdbBannerUrl(movie.bannerUrl) ||
    buildTmdbBannerUrl((movie as any).backdrop_url) ||
    buildTmdbBannerUrl((movie as any).backdrop_path);
  const bannerUrl =
    rawBannerInput && !isBrokenOrGenericPoster(rawBannerInput, title) ? rawBannerInput : posterUrl;
  const isAnimeMovie = isStrictAnimeItem(movie);
  const normalizedMovieServers = normalizeAuthorizedServers(movie.servers);
  const { videoUrl, streamType } = sanitizeVideoStream(
    movie.videoUrl || normalizedMovieServers[0]?.url,
    movie.streamType || normalizedMovieServers[0]?.streamType,
    id || title,
    isAnimeMovie
  );
  const subtitleUrl = typeof movie.subtitleUrl === 'string' ? movie.subtitleUrl.trim() : '';
  const trailerUrl = typeof movie.trailerUrl === 'string' ? movie.trailerUrl.trim() : '';
  const ratingNum = Number(movie.rating);
  const yearNum = Number(movie.releaseYear);

  const genres = Array.isArray(movie.genres)
    ? movie.genres.map((g) => String(g).trim()).filter(Boolean)
    : [];
  const audioLanguages = Array.isArray(movie.audioLanguages)
    ? movie.audioLanguages.map((l) => String(l).trim()).filter(Boolean)
    : [];
  const nowIso = new Date().toISOString();

  return sanitizeFirestoreData<Movie>({
    ...movie,
    id,
    title,
    originalTitle: typeof movie.originalTitle === 'string' ? movie.originalTitle.trim() : '',
    description: typeof movie.description === 'string' ? movie.description.trim() : '',
    posterUrl,
    bannerUrl,
    backdropUrl: typeof movie.backdropUrl === 'string' && movie.backdropUrl.trim() ? movie.backdropUrl.trim() : bannerUrl,
    rating: Number.isFinite(ratingNum) && ratingNum > 0 ? ratingNum : 4.8,
    releaseYear: Number.isFinite(yearNum) && yearNum > 1900 ? yearNum : 2025,
    releaseDate: typeof movie.releaseDate === 'string' ? movie.releaseDate.trim() : '',
    duration: typeof movie.duration === 'string' && movie.duration.trim() ? movie.duration.trim() : '1h 55m',
    videoUrl,
    streamType,
    trailerUrl,
    subtitleUrl,
    servers: normalizedMovieServers,
    audioLanguages: audioLanguages.length > 0 ? audioLanguages : isAnimeMovie ? ['Japanese', 'Hindi Dub'] : ['Hindi Dub', 'English'],
    genres: genres.length > 0 ? genres : ['Action', 'Movie'],
    isApproved: movie.isApproved ?? true,
    published: movie.published ?? (movie.isApproved ?? true),
    isPopular: movie.isPopular ?? true,
    isTrending: movie.isTrending ?? true,
    director: typeof movie.director === 'string' ? movie.director.trim() : '',
    tmdbId: Number.isFinite(Number(movie.tmdbId)) && Number(animeOrMovieTmdb(movie.tmdbId)) > 0 ? Number(movie.tmdbId) : undefined,
    category:
      (typeof movie.category === 'string' && movie.category.trim()) ||
      classifyCatalogCategory({
        id,
        originalLanguage: movie.originalLanguage,
        type: 'Movie',
        genres,
        audioLanguages,
      }),
    originalLanguage:
      typeof movie.originalLanguage === 'string' && movie.originalLanguage.trim()
        ? movie.originalLanguage.trim()
        : undefined,
    createdAt: movie.createdAt || nowIso,
    updatedAt: nowIso,
    isAdminPost: movie.isAdminPost ?? true,
  });
}

function animeOrMovieTmdb(val: any): number | undefined {
  return Number.isFinite(Number(val)) && Number(val) > 0 ? Number(val) : undefined;
}

// Safe Timeout Race Wrapper (10000ms default limit before falling back)
async function withTimeout<T>(promise: Promise<T>, ms: number = 10000): Promise<T> {
  let timeoutId: any;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error('Firestore operation timed out or client offline'));
    }, ms);
  });

  try {
    const result = await Promise.race([promise, timeoutPromise]);
    clearTimeout(timeoutId);
    return result;
  } catch (err) {
    clearTimeout(timeoutId);
    throw err;
  }
}

// Resilient Write Wrapper for CMS mutations preventing timeout or offline errors
async function safeWriteWithTimeout<T>(promise: Promise<T>, ms: number = 8000): Promise<T | null> {
  let timeoutId: any;
  const timeoutPromise = new Promise<null>((resolve) => {
    timeoutId = setTimeout(() => {
      console.warn('Firestore write timed out or offline — resolving optimistically.');
      resolve(null);
    }, ms);
  });

  try {
    const result = await Promise.race([promise, timeoutPromise]);
    clearTimeout(timeoutId);
    return result;
  } catch (err: any) {
    console.warn('Firestore write recovered from offline/timeout error:', err?.message || err);
    clearTimeout(timeoutId);
    return null;
  }
}

// Cloud & Google Drive Asset Offload Helper (Zero heavy local base64 dump)
export async function uploadMediaAsset(
  file: File,
  folder: 'posters' | 'banners' | 'thumbnails' | 'notifications'
): Promise<string> {
  // 1. Prefer Google Drive `AniVora_Assets` offloading whenever Drive token is active
  if (getInMemoryDriveAccessToken()) {
    try {
      const driveAsset = await uploadAssetToGoogleDrive(file, {
        fileName: file.name,
        category: folder,
        makePublic: true,
        compressImage: true,
      });
      return driveAsset.directImageUrl;
    } catch (driveErr: any) {
      console.warn('Google Drive asset offload notice, trying Firebase Cloud Storage:', driveErr?.message || driveErr);
    }
  }

  // 2. Fallback to compressed WebP upload to Firebase Cloud Storage (`cultivated-rigging-rcb1c`)
  try {
    const maxW = folder === 'banners' ? 1400 : 800;
    const compressedBlob = await compressImageForCloudUpload(file, maxW, 0.84);
    const safeBase = file.name.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.[a-zA-Z0-9]+$/, '');
    const filename = `AniVora_Assets/${folder}/${Date.now()}_${safeBase}.webp`;
    const storageRef = ref(storage, filename);
    await uploadBytes(storageRef, compressedBlob, { contentType: 'image/webp' });
    return await getDownloadURL(storageRef);
  } catch (err: any) {
    // 3. Final interactive Google Drive offload attempt so heavy raw base64 is never dumped into local bundle/storage
    const driveAsset = await uploadAssetToGoogleDrive(file, {
      fileName: file.name,
      category: folder,
      makePublic: true,
      compressImage: true,
    });
    return driveAsset.directImageUrl;
  }
}

// 1. Users
export async function getUserProfile(uid: string): Promise<UserProfile | null> {
  const res = await readUserDocSafe(uid, { timeoutMs: 2500 });
  if (res.ok && res.exists && res.data) {
    return res.data as UserProfile;
  }
  return null;
}

export async function getAllUsers(): Promise<UserProfile[]> {
  try {
    await auth.authStateReady();
  } catch {
    // proceed
  }

  const merged = new Map<string, UserProfile>();
  const uidByEmail = new Map<string, string>();
  const isSyntheticUid = (uid: string) =>
    uid.startsWith('bound_') || uid.startsWith('email_') || uid.startsWith('anon_');

  const upsertProfile = (raw: Partial<UserProfile> & { id?: string; name?: string; displayName?: string; avatarUrl?: string; photoURL?: string }) => {
    const rawUid = String(raw.uid || raw.id || '').trim();
    const rawEmail = String(raw.email || '').trim().toLowerCase();
    if (
      !rawUid ||
      rawUid.startsWith('guest_') ||
      rawEmail.endsWith('@anivora.local') ||
      rawEmail.endsWith('@guest.anivora.local')
    ) return;

    let uid = rawUid;
    if (rawEmail && uidByEmail.has(rawEmail)) {
      const mapped = uidByEmail.get(rawEmail)!;
      if (isSyntheticUid(uid) && !isSyntheticUid(mapped)) {
        uid = mapped;
      } else if (!isSyntheticUid(uid) && isSyntheticUid(mapped)) {
        const oldRec = merged.get(mapped);
        if (oldRec) {
          merged.delete(mapped);
          merged.set(uid, { ...oldRec, uid });
        }
        uidByEmail.set(rawEmail, uid);
      }
    } else if (rawEmail) {
      uidByEmail.set(rawEmail, uid);
    }

    const prev = merged.get(uid);
    const email = rawEmail || String(prev?.email || '').trim().toLowerCase();
    const isOwner =
      uid === VERIFIED_OWNER_UID || email === VERIFIED_OWNER_EMAIL;
    if (!isOwner && (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email))) {
      return;
    }
    const resolvedName = String(
      raw.username || raw.displayName || raw.name || prev?.username || (email ? email.split('@')[0] : 'AniVora User')
    ).trim();
    const avatar = String(
      raw.avatar || raw.avatarUrl || raw.photoURL || prev?.avatar || '/anivora-logo.png'
    );
    merged.set(uid, {
      uid,
      email: email || VERIFIED_OWNER_EMAIL,
      username: resolvedName || 'AniVora User',
      avatar,
      avatarUrl: avatar,
      role: isOwner ? 'master_admin' : ((raw.role as 'user' | 'master_admin') || prev?.role || 'user'),
      createdAt: String(raw.createdAt || prev?.createdAt || ''),
    });
  };

  // Seed immediately from persisted localStorage & Capacitor Preferences caches
  // so quota pauses or APK updates never zero-out previously synced user directories.
  if (typeof window !== 'undefined') {
    for (const cacheKey of ['anivora_registered_users_cache_v1', 'anivora_registered_users_vault_v1']) {
      try {
        const raw = localStorage.getItem(cacheKey);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (item && typeof item === 'object') {
              upsertProfile(item as Partial<UserProfile>);
            }
          }
        }
      } catch {
        // ignore local cache parse error
      }
    }
  }

  const readCapacitorCachedUsers = async () => {
    for (const cacheKey of ['anivora_registered_users_cache_v1', 'anivora_registered_users_vault_v1']) {
      try {
        const { value } = await Preferences.get({ key: cacheKey });
        if (!value) continue;
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (item && typeof item === 'object') {
              upsertProfile(item as Partial<UserProfile>);
            }
          }
        }
      } catch {
        // ignore Preferences read error
      }
    }
  };

  const readFirestoreUsersViaRest = async () => {
    if (
      isFirestoreUsersQuotaPaused() ||
      !firebaseProjectId ||
      !primaryFirestoreDbId ||
      typeof fetch === 'undefined'
    ) {
      return;
    }
    const decodeRestVal = (val: any): any => {
      if (!val || typeof val !== 'object') return undefined;
      if ('stringValue' in val) return val.stringValue;
      if ('integerValue' in val) return Number(val.integerValue);
      if ('doubleValue' in val) return Number(val.doubleValue);
      if ('booleanValue' in val) return Boolean(val.booleanValue);
      if ('timestampValue' in val) return val.timestampValue;
      if ('nullValue' in val) return null;
      return undefined;
    };
    let pageToken = '';
    let pages = 0;
    while (pages < 10) {
      try {
        const url = new URL(
          `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
            firebaseProjectId
          )}/databases/${encodeURIComponent(primaryFirestoreDbId)}/documents/users`
        );
        url.searchParams.set('pageSize', '300');
        if (firebaseApiKey) url.searchParams.set('key', firebaseApiKey);
        if (pageToken) url.searchParams.set('pageToken', pageToken);
        const res = await withTimeout(fetch(url.toString(), { cache: 'no-store' }), 8000);
        if (!res.ok) {
          if (res.status === 429) {
            markFirestoreUsersQuotaExceeded('Firestore REST quota exceeded in getAllUsers');
          }
          break;
        }
        const json = await res.json();
        const docs = Array.isArray(json?.documents) ? json.documents : [];
        for (const d of docs) {
          const docId = String(d?.name || '').split('/').pop() || '';
          if (!docId) continue;
          const decoded: Record<string, any> = {};
          for (const [k, v] of Object.entries(d?.fields || {})) {
            decoded[k] = decodeRestVal(v);
          }
          upsertProfile({ ...decoded, id: docId, uid: decoded.uid || docId });
        }
        pageToken = typeof json?.nextPageToken === 'string' ? json.nextPageToken : '';
        pages += 1;
        if (!pageToken) break;
      } catch {
        break;
      }
    }
  };

  const readFirestoreUsers = async () => {
    if (isFirestoreUsersQuotaPaused()) return;
    try {
      const colRef = collection(db, 'users');
      const snap = await withTimeout(getDocs(colRef), 8000);
      snap.forEach((d) => {
        const data = d.data() as Record<string, any>;
        upsertProfile({ ...data, id: d.id, uid: data.uid || d.id });
      });
    } catch (err) {
      if (isFirestoreQuotaError(err)) {
        markFirestoreUsersQuotaExceeded('Firestore quota exceeded in getAllUsers');
      } else {
        console.warn('Notice: Firestore users query fallback to REST/admin endpoint:', err);
      }
    }
    await readFirestoreUsersViaRest();
  };

  const readLegacyAndSecondaryFirestoreUsers = async () => {
    if (
      isFirestoreUsersQuotaPaused() ||
      (!isCurrentUserVerifiedAdmin(auth.currentUser) && !hasPersistedVerifiedAdminSession())
    ) {
      return;
    }
    const tasks: Array<Promise<void>> = [];

    const secondaryCollections = ['admins', 'support_tickets', 'watchlist', 'watch_history', 'analytics_watch_time'];
    for (const colName of secondaryCollections) {
      tasks.push(
        (async () => {
          if (isFirestoreUsersQuotaPaused()) return;
          try {
            const snap = await withTimeout(getDocs(collection(db, colName)), 6000);
            snap.forEach((d) => {
              const data = d.data() as Record<string, any>;
              const foundUid = String(
                colName === 'admins' ? data.uid || d.id : data.userId || data.uid || ''
              ).trim();
              if (foundUid && !foundUid.startsWith('guest_')) {
                const candidateEmail = String(data.email || data.userEmail || '').trim().toLowerCase();
                if (merged.has(foundUid) || candidateEmail.includes('@')) {
                  upsertProfile({
                    uid: foundUid,
                    email: candidateEmail,
                    username: data.username || data.userName || data.displayName || '',
                    createdAt: data.createdAt || '',
                  });
                }
              }
            });
          } catch (err) {
            if (isFirestoreQuotaError(err)) {
              markFirestoreUsersQuotaExceeded(`Firestore quota exceeded reading ${colName}`);
            }
          }
        })()
      );
    }

    await Promise.allSettled(tasks);
  };

  const readTelemetrySessions = async () => {
    if (typeof fetch === 'undefined') return;
    try {
      const res = await fetch(resolveBackendApiUrl('/api/telemetry/user-sessions'), {
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.registeredUsers)) {
          for (const u of data.registeredUsers) {
            upsertProfile(u);
          }
        }
      }
    } catch {
      // ignore
    }
  };

  const readAdminUsersApi = async () => {
    if (!isCurrentUserVerifiedAdmin(auth.currentUser)) return;
    try {
      const res = await authorizedAdminFetch('/api/admin/users');
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.users)) {
          for (const u of data.users) {
            upsertProfile(u);
          }
        }
      }
    } catch (apiErr) {
      console.warn('Admin users API notice:', apiErr);
    }
  };

  await Promise.allSettled([
    readCapacitorCachedUsers(),
    readFirestoreUsers(),
    readLegacyAndSecondaryFirestoreUsers(),
    readTelemetrySessions(),
    readAdminUsersApi(),
  ]);

  return Array.from(merged.values());
}

export async function saveUserProfile(profile: UserProfile): Promise<void> {
  if (isFirestoreUsersQuotaPaused()) return;
  try {
    await setDoc(doc(db, 'users', profile.uid), sanitizeFirestoreData(profile), { merge: true });
  } catch (err) {
    if (isFirestoreQuotaError(err)) {
      markFirestoreUsersQuotaExceeded('Firestore quota exceeded in saveUserProfile');
    } else {
      console.warn('Notice: Saving user profile to local state (Firestore sync note):', err);
    }
  }
}

// 2. Master Admin Verification (Strictly verifies Firebase Auth Master Owner + fresh ID token + Firestore /admins/{uid}; only denies /api/admin/verify on explicit 401/403 JSON)
export async function checkIsAdmin(uid?: string): Promise<boolean> {
  try {
    await auth.authStateReady();
  } catch {
    return false;
  }
  const user = auth.currentUser;
  if (
    !user ||
    (uid && user.uid !== uid) ||
    user.uid !== VERIFIED_OWNER_UID ||
    user.email?.trim().toLowerCase() !== VERIFIED_OWNER_EMAIL
  ) {
    return false;
  }
  try {
    const result = await verifyMasterAdminSession(false);
    return Boolean(result.authorized);
  } catch {
    return false;
  }
}

export async function assignAdminRole(_admin: AdminRole): Promise<void> {
  throw new Error('Client-side admin role assignment is forbidden. Master Admin privileges are granted exclusively via trusted server-side Firebase Admin SDK.');
}

// 3. Anime & Unified Catalog (Firestore + Persistent Local Mirror + Restored Admin Titles)
export async function consolidateDuplicateSeries(): Promise<void> {
  if (!isCurrentUserVerifiedAdmin(auth.currentUser)) return;
  try {
    const snap = await getDocs(collection(db, 'anime'));
    if (snap.empty) return;

    const titleGroupMap = new Map<string, Array<{ id: string; data: Record<string, any>; ts: number }>>();
    snap.forEach((d) => {
      const data = d.data() || {};
      const title = String(data.title || data.name || d.id).trim().toLowerCase();
      const normTitle = title.replace(/[^a-z0-9]/g, '');
      if (!normTitle || normTitle.length < 2) return;

      const typeKey = String(data.type || 'TV Series').toLowerCase();
      const tmdbSuffix = Number(data.tmdbId) > 0 ? String(data.tmdbId) : String(data.releaseYear || '');
      const groupKey = normTitle.includes('oggy')
        ? 'oggy_series_group'
        : `${normTitle}|${typeKey}|${tmdbSuffix}`;
      if (!titleGroupMap.has(groupKey)) {
        titleGroupMap.set(groupKey, []);
      }
      const ts = Math.max(
        Number(data.updatedAt ? new Date(data.updatedAt).getTime() : 0),
        Number(data.createdAt ? new Date(data.createdAt).getTime() : 0)
      );
      titleGroupMap.get(groupKey)!.push({ id: d.id, data, ts });
    });

    for (const [, entries] of titleGroupMap.entries()) {
      if (entries.length <= 1) continue;

      entries.sort((a, b) => {
        const aAdmin = a.data.isAdminPost ? 1 : 0;
        const bAdmin = b.data.isAdminPost ? 1 : 0;
        if (bAdmin !== aAdmin) return bAdmin - aAdmin;
        return b.ts - a.ts;
      });

      const master = entries[0];
      const duplicates = entries.slice(1);

      for (const dup of duplicates) {
        // Zero-overwrite safety: never auto-delete a distinct duplicate that holds its own unique playable stream
        const masterUrl = String(master.data.videoUrl || '').trim();
        const dupUrl = String(dup.data.videoUrl || '').trim();
        if (dupUrl && masterUrl && dupUrl !== masterUrl && !master.id.toLowerCase().includes('oggy')) {
          continue;
        }
        try {
          const dupEpSnap = await getDocs(collection(db, `anime/${dup.id}/episodes`));
          if (!dupEpSnap.empty) {
            for (const epDoc of dupEpSnap.docs) {
              const epData = epDoc.data() || {};
              const targetEpId = `${master.id}-s${epData.seasonNumber || 1}e${epData.episodeNumber || 1}`;
              await setDoc(doc(db, `anime/${master.id}/episodes`, targetEpId), {
                ...epData,
                animeId: master.id,
                id: targetEpId,
              }, { merge: true });
              await setDoc(doc(db, 'episodes', targetEpId), {
                ...epData,
                animeId: master.id,
                id: targetEpId,
              }, { merge: true });
              await deleteDoc(doc(db, `anime/${dup.id}/episodes`, epDoc.id));
            }
          }
          await deleteDoc(doc(db, 'anime', dup.id));
          markIdDeleted(dup.id);
        } catch (e) {
          console.warn('Error consolidating duplicate series:', e);
        }
      }
    }
  } catch (err) {
    console.warn('Consolidate series error:', err);
  }
}

export const NARUTO_SERIES_ID = 'series-1795002043560';

export const NARUTO_BUILTIN_EPISODES: Episode[] = [];

export const USER_FIRESTORE_ANIME_FALLBACK: Anime[] = [
  {
    id: 'series_business_proposal',
    tmdbId: 154825,
    title: 'Business Proposal',
    originalTitle: 'Business Proposal',
    description:
      'In disguise as her friend, Ha-ri shows up to a blind date to scare him away. But plans go awry when he turns out to be her CEO and makes a proposal.',
    posterUrl: 'https://image.tmdb.org/t/p/w500/iLh7L8ZuvgdxFaM9sImyv2iKYLe.jpg',
    bannerUrl: 'https://image.tmdb.org/t/p/w1280/9XvDKzoFqDLepuC3K3FFXCuD8jc.jpg',
    rating: 8.5,
    releaseYear: 2022,
    genres: ['Romance', 'Comedy', 'Drama'],
    category: 'K-Dramas',
    originalLanguage: 'ko',
    totalSeasons: 1,
    totalEpisodes: 12,
    audioLanguages: ['Hindi Dub', 'Korean'],
    type: 'TV Series',
    published: true,
    isAdminPost: true,
    videoUrl: 'https://archive.org/download/sijjhub-media-9919962955-1794735104/Business_Proposal_S01_2022_720p_9919962955.mp4',
    streamType: 'mp4',
    createdAt: '2026-11-18T00:13:00.000Z',
    updatedAt: '2026-11-18T00:13:00.000Z',
  },
  {
    id: 'series_the_boys_s05',
    tmdbId: 76479,
    title: 'The Boys',
    originalTitle: 'The Boys',
    description:
      'A fun and irreverent take on what happens when superheroes abuse their superpowers rather than use them for good.',
    posterUrl: 'https://image.tmdb.org/t/p/w500/in1R2dDc421JxsoRWaIIAqVI2KE.jpg',
    bannerUrl: 'https://image.tmdb.org/t/p/w1280/bq28ajZaoMyzEIm6REelqyqtEDZ.jpg',
    rating: 8.8,
    releaseYear: 2024,
    genres: ['Action', 'Sci-Fi'],
    category: 'Hollywood Shows',
    originalLanguage: 'en',
    totalSeasons: 5,
    totalEpisodes: 40,
    audioLanguages: ['Hindi Dub', 'English'],
    type: 'TV Series',
    published: true,
    isAdminPost: true,
    videoUrl: 'https://archive.org/download/sijjhub-media-4791524796-1794769911/The_Boys_S05_2026_720p_4791524796.mp4',
    streamType: 'mp4',
    createdAt: '2026-11-18T00:12:30.000Z',
    updatedAt: '2026-11-18T00:12:30.000Z',
  },
];

export const USER_FIRESTORE_MOVIES_FALLBACK: Array<{ id: string; data: Record<string, any> }> = [
  {
    id: 'movie_vibe_2026',
    data: {
      id: 'movie_vibe_2026',
      tmdbId: 1654566,
      title: 'Vibe',
      originalTitle: 'Vibe',
      description:
        'Two inseparable friends see their ordinary lives spiral into an unpredictable, high-energy adventure that tests their survival instincts and friendship.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/1K2cYaK42vcQkg1iITxF6xcbJrs.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/paZuQDNYwuD0WBwZERfvgSNQZDz.jpg',
      rating: 7.4,
      releaseYear: 2026,
      duration: '2h 25m',
      videoUrl: 'https://archive.org/download/sijjhub-media-5251379299-1794598301/Vibe_Bollywood_Hindi_Movie_2026_720p_5251379299.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-5251379299-1794598301/Vibe_Bollywood_Hindi_Movie_2026_720p_5251379299.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-5251379299-1794598301/Vibe_Bollywood_Hindi_Movie_2026_480p_5251379299.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Action', 'Comedy', 'Drama'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:25:00.000Z',
      updatedAt: '2026-11-18T12:25:00.000Z',
    },
  },
  {
    id: 'movie_pathaan_2023',
    data: {
      id: 'movie_pathaan_2023',
      tmdbId: 864692,
      title: 'Pathaan',
      originalTitle: 'Pathaan',
      description:
        'A raw undercover RAW agent caught by enemies and presumed dead returns from the shadows to stop a rogue mercenary outfit from unleashing a biological attack on India.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/arf00BkwvXo0CFKbaD9OpqdE4Nu.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/o0nLkPesXPugGw0rB15hDhZd1DX.jpg',
      rating: 8.6,
      releaseYear: 2023,
      duration: '2h 26m',
      videoUrl: 'https://archive.org/download/sijjhub-media-6091100639-1794785400/Pathaan_Bollywood_Hindi_Movie_2023_480p_6091100639.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD',
          url: 'https://archive.org/download/sijjhub-media-6091100639-1794785400/Pathaan_Bollywood_Hindi_Movie_2023_480p_6091100639.mp4',
          quality: '720p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi', 'Tamil', 'Telugu'],
      genres: ['Action', 'Thriller', 'Adventure'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:24:00.000Z',
      updatedAt: '2026-11-18T12:24:00.000Z',
    },
  },
  {
    id: 'movie_animal_2023',
    data: {
      id: 'movie_animal_2023',
      tmdbId: 781732,
      title: 'Animal',
      originalTitle: 'Animal',
      description:
        'The hardened son of a powerful industrialist returns home after years abroad and vows to take ruthless, bloody revenge on those threatening his father\'s life.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/hr9rjR3J0xBBKmlJ4n3gHId9ccx.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/lprsAHkwMxk2iC6VZxNmV0H7g1t.jpg',
      rating: 8.5,
      releaseYear: 2023,
      duration: '3h 21m',
      videoUrl: 'https://archive.org/download/sijjhub-media-5670372443-1794894449-try1/Animal_Bollywood_Hindi_2023_720p_5670372443.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-5670372443-1794894449-try1/Animal_Bollywood_Hindi_2023_720p_5670372443.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-5670372443-1794894449-try1/Animal_Bollywood_Hindi_2023_480p_5670372443.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi', 'Telugu', 'Tamil'],
      genres: ['Action', 'Crime', 'Drama'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:23:00.000Z',
      updatedAt: '2026-11-18T12:23:00.000Z',
    },
  },
  {
    id: 'movie_kill_2024',
    data: {
      id: 'movie_kill_2024',
      tmdbId: 1160018,
      title: 'Kill',
      originalTitle: 'Kill',
      description:
        'When an army commando boards a New Delhi-bound express train to rescue his true love from an arranged marriage, he must take on a ruthless gang of 40 armed bandits car by car.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/m2zXTuNPkywdYLyWlVyJZW2QOJH.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/u060S4drIWntmLeMDGe7mD0V6Jh.jpg',
      rating: 8.8,
      releaseYear: 2024,
      duration: '1h 45m',
      videoUrl: 'https://archive.org/download/sijjhub-media-7545109768-1794784585/Kill_Bollywood_Hindi_Movie_2024_720p_7545109768.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-7545109768-1794784585/Kill_Bollywood_Hindi_Movie_2024_720p_7545109768.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-7545109768-1794784585/Kill_Bollywood_Hindi_Movie_2024_480p_7545109768.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi', 'English'],
      genres: ['Action', 'Thriller', 'Crime'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:22:00.000Z',
      updatedAt: '2026-11-18T12:22:00.000Z',
    },
  },
  {
    id: 'movie_munjya_2024',
    data: {
      id: 'movie_munjya_2024',
      tmdbId: 1187058,
      title: 'Munjya',
      originalTitle: 'Munjya',
      description:
        'A young man\'s visit to his native Konkan village unveils a family secret and awakens a mischievous, vengeful folklore spirit named Munjya who refuses to leave him alone.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/ylYdXu0SM79Qs7vOz6q7mBxanVD.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/4Yr1efAiQ55YdV9R7N4WOntpmZ5.jpg',
      rating: 8.3,
      releaseYear: 2024,
      duration: '2h 03m',
      videoUrl: 'https://archive.org/download/sijjhub-media-3263841277-1794808261-try1/Munjya_Bollywood_Hindi_Movie_2024_720p_3263841277.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-3263841277-1794808261-try1/Munjya_Bollywood_Hindi_Movie_2024_720p_3263841277.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-3263841277-1794808261-try1/Munjya_Bollywood_Hindi_Movie_2024_480p_3263841277.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Horror', 'Comedy', 'Fantasy'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:21:00.000Z',
      updatedAt: '2026-11-18T12:21:00.000Z',
    },
  },
  {
    id: 'movie_laapataa_ladies_2024',
    data: {
      id: 'movie_laapataa_ladies_2024',
      tmdbId: 1163194,
      title: 'Laapataa Ladies',
      originalTitle: 'Laapataa Ladies',
      description:
        'In rural India, two young veiled brides accidentally get swapped on a crowded train, sparking a heartwarming and hilarious journey of self-discovery and independence.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/yXt07MYeiyQRzS69PMHy0BPjCGP.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/uUVXEEyMsyWxrcbmAppUCYg6egV.jpg',
      rating: 9.1,
      releaseYear: 2024,
      duration: '2h 02m',
      videoUrl: 'https://archive.org/download/sijjhub-media-1725566912-1794854377-try1/Laapataa_Ladies_Bollywood_Hindi_Movie_2024_720p_1725566912.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-1725566912-1794854377-try1/Laapataa_Ladies_Bollywood_Hindi_Movie_2024_720p_1725566912.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-1725566912-1794854377-try1/Laapataa_Ladies_Bollywood_Hindi_Movie_2024_480p_1725566912.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Comedy', 'Drama'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:20:00.000Z',
      updatedAt: '2026-11-18T12:20:00.000Z',
    },
  },
  {
    id: 'movie_chandu_champion_2024',
    data: {
      id: 'movie_chandu_champion_2024',
      tmdbId: 1020951,
      title: 'Chandu Champion',
      originalTitle: 'Chandu Champion',
      description:
        'The inspiring true story of Muralikant Petkar, India\'s first Paralympic gold medalist, who survived nine bullet wounds in war and never gave up on his Olympic dream.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/AprEYzaWgMuSQtJXMxz1P5Z3e3P.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/b21xN1TVcFeuEKdSGxEjGKfOYhE.jpg',
      rating: 8.7,
      releaseYear: 2024,
      duration: '2h 22m',
      videoUrl: 'https://archive.org/download/sijjhub-media-4487457008-1794780563/Chandu_Champion_Bollywood_Hindi_Movie_2024_720p_4487457008.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-4487457008-1794780563/Chandu_Champion_Bollywood_Hindi_Movie_2024_720p_4487457008.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-4487457008-1794780563/Chandu_Champion_Bollywood_Hindi_Movie_2024_480p_4487457008.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Drama', 'Biography', 'Sports'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:19:00.000Z',
      updatedAt: '2026-11-18T12:19:00.000Z',
    },
  },
  {
    id: 'movie_maidaan_2024',
    data: {
      id: 'movie_maidaan_2024',
      tmdbId: 668340,
      title: 'Maidaan',
      originalTitle: 'Maidaan',
      description:
        'Inspired by the legendary coach Syed Abdul Rahim, the architect of modern Indian football who led the national team through its golden era from 1952 to 1962.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/eKbAVKQf6choCfasNWuYoSTOPBP.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/zqLWsOw9RaVjtI1ke8rQocv3ODJ.jpg',
      rating: 8.8,
      releaseYear: 2024,
      duration: '3h 01m',
      videoUrl: 'https://archive.org/download/sijjhub-media-219633806-1794840599-try1/Maidaan_Bollywood_Hindi_Movie_2024_720p_219633806.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-219633806-1794840599-try1/Maidaan_Bollywood_Hindi_Movie_2024_720p_219633806.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-219633806-1794840599-try1/Maidaan_Bollywood_Hindi_Movie_2024_480p_219633806.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Drama', 'History', 'Sports'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:18:00.000Z',
      updatedAt: '2026-11-18T12:18:00.000Z',
    },
  },
  {
    id: 'movie_tiger_zinda_hai_2017',
    data: {
      id: 'movie_tiger_zinda_hai_2017',
      tmdbId: 441909,
      title: 'Tiger Zinda Hai',
      originalTitle: 'Tiger Zinda Hai',
      description:
        'When a group of Indian and Pakistani nurses are held hostage in Iraq by a militant organization, super-spy Tiger is drawn out of hiding for an impossible rescue mission.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/mdzNLFfCfuBoJz43l0SmMWWdu5t.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/enSG6SDVjZOktOQbcPk2r2Jy4ND.jpg',
      rating: 8.4,
      releaseYear: 2017,
      duration: '2h 41m',
      videoUrl: 'https://archive.org/download/sijjhub-media-6451219680-1794899311-try1/Tiger_Zinda_Hai_Bollywood_Hindi_2017_720p_6451219680.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-6451219680-1794899311-try1/Tiger_Zinda_Hai_Bollywood_Hindi_2017_720p_6451219680.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-6451219680-1794899311-try1/Tiger_Zinda_Hai_Bollywood_Hindi_2017_480p_6451219680.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Action', 'Thriller', 'Adventure'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:17:00.000Z',
      updatedAt: '2026-11-18T12:17:00.000Z',
    },
  },
  {
    id: 'movie_bhool_bhulaiyaa_2007',
    data: {
      id: 'movie_bhool_bhulaiyaa_2007',
      tmdbId: 19025,
      title: 'Bhool Bhulaiyaa',
      originalTitle: 'Bhool Bhulaiyaa',
      description:
        'When an NRI couple moves into their ancestral Varanasi palace disregarding warnings of Manjulika\'s ghost, eccentric psychiatrist Aditya Shrivastav is summoned to solve the mystery.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/r5p19XzY9g3j3whIXHGL1NKRTJf.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/yflnRLYid6ySzTaPzoZeZ7cpwkZ.jpg',
      rating: 8.9,
      releaseYear: 2007,
      duration: '2h 39m',
      videoUrl: 'https://archive.org/download/sijjhub-media-5745745077-1794791264/Bhool_Bhulaiyaa_Bollywood_Hindi_Movie_2007_720p_5745745077.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-5745745077-1794791264/Bhool_Bhulaiyaa_Bollywood_Hindi_Movie_2007_720p_5745745077.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-5745745077-1794791264/Bhool_Bhulaiyaa_Bollywood_Hindi_Movie_2007_480p_5745745077.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Comedy', 'Horror', 'Mystery', 'Thriller'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:16:00.000Z',
      updatedAt: '2026-11-18T12:16:00.000Z',
    },
  },
  {
    id: 'movie_aashiqui_2_2013',
    data: {
      id: 'movie_aashiqui_2_2013',
      tmdbId: 192558,
      title: 'Aashiqui 2',
      originalTitle: 'Aashiqui 2',
      description:
        'A fading rock musician discovers a gifted young singer in Goa and launches her to superstardom, while his own inner demons threaten their passionate love story.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/z18DWXBRxn3kz00sIVhC7ZK39Qm.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/cpMszrx8BFVfmq3ZBrL6RVQvO2V.jpg',
      rating: 8.6,
      releaseYear: 2013,
      duration: '2h 14m',
      videoUrl: 'https://archive.org/download/sijjhub-media-5104199927-1794769510/Aashiqui_2_Bollywood_Hindi_Movie_2013_720p_5104199927.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-5104199927-1794769510/Aashiqui_2_Bollywood_Hindi_Movie_2013_720p_5104199927.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-5104199927-1794769510/Aashiqui_2_Bollywood_Hindi_Movie_2013_480p_5104199927.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Romance', 'Drama', 'Music'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:15:00.000Z',
      updatedAt: '2026-11-18T12:15:00.000Z',
    },
  },
  {
    id: 'movie_don_2_2011',
    data: {
      id: 'movie_don_2_2011',
      tmdbId: 41109,
      title: 'Don 2',
      originalTitle: 'Don 2',
      description:
        'Having conquered the Asian underworld, crime boss Don surrenders to Interpol only to orchestrate an audacious prison break and high-tech currency heist in Berlin.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/2gBM8c36HIwn4vc2UuMeliqiCKY.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/r4crDJeIpT2ZDLmptpA27Q67NZG.jpg',
      rating: 8.5,
      releaseYear: 2011,
      duration: '2h 28m',
      videoUrl: 'https://archive.org/download/sijjhub-media-1666075389-1794815447-try1/Don_2_Bollywood_Hindi_Movie_2011_720p_1666075389.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-1666075389-1794815447-try1/Don_2_Bollywood_Hindi_Movie_2011_720p_1666075389.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-1666075389-1794815447-try1/Don_2_Bollywood_Hindi_Movie_2011_480p_1666075389.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Action', 'Crime', 'Thriller'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:14:00.000Z',
      updatedAt: '2026-11-18T12:14:00.000Z',
    },
  },
  {
    id: 'movie_dilwale_2015',
    data: {
      id: 'movie_dilwale_2015',
      tmdbId: 370665,
      title: 'Dilwale',
      originalTitle: 'Dilwale',
      description:
        'Two estranged lovers from rival crime families are forced to confront their turbulent past in Bulgaria when their younger siblings unknowingly fall in love years later.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/pYgPu6hhOr61knwbestTx4vSdMb.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/axCqDdiznyQxmTO2hjYjDPYHZvO.jpg',
      rating: 8.1,
      releaseYear: 2015,
      duration: '2h 38m',
      videoUrl: 'https://archive.org/download/sijjhub-media-9438612417-1794812759-try1/Dilwale_Bollywood_Hindi_Movie_2015_720p_9438612417.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-9438612417-1794812759-try1/Dilwale_Bollywood_Hindi_Movie_2015_720p_9438612417.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-9438612417-1794812759-try1/Dilwale_Bollywood_Hindi_Movie_2015_480p_9438612417.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Action', 'Comedy', 'Romance'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:13:00.000Z',
      updatedAt: '2026-11-18T12:13:00.000Z',
    },
  },
  {
    id: 'movie_kal_ho_naa_ho_2003',
    data: {
      id: 'movie_kal_ho_naa_ho_2003',
      tmdbId: 4254,
      title: 'Kal Ho Naa Ho',
      originalTitle: 'Kal Ho Naa Ho',
      description:
        'An uptight New York MBA student falls for her charismatic, free-spirited new neighbor Aman, who transforms her troubled family while hiding a heartbreaking secret.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/zhMI6I0kSLnewTMwE0A8Tz3Cj2f.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/9SBIiF803WgYbLtgstZ64GCW9Hh.jpg',
      rating: 9.0,
      releaseYear: 2003,
      duration: '3h 06m',
      videoUrl: 'https://archive.org/download/sijjhub-media-5746622777-1794826318-try1/Kal_Ho_Naa_Ho_Bollywood_Hindi_Movie_2003_720p_5746622777.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-5746622777-1794826318-try1/Kal_Ho_Naa_Ho_Bollywood_Hindi_Movie_2003_720p_5746622777.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-5746622777-1794826318-try1/Kal_Ho_Naa_Ho_Bollywood_Hindi_Movie_2003_480p_5746622777.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Comedy', 'Drama', 'Romance'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:12:00.000Z',
      updatedAt: '2026-11-18T12:12:00.000Z',
    },
  },
  {
    id: 'movie_veer_zaara_2004',
    data: {
      id: 'movie_veer_zaara_2004',
      tmdbId: 4251,
      title: 'Veer-Zaara',
      originalTitle: 'Veer-Zaara',
      description:
        'Indian Air Force pilot Squadron Leader Veer Pratap Singh sacrifices his freedom for 22 years to protect the honor of Zaara, the woman he loves across borders.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/j267YqLvKAHeyykTflxzpgVgviQ.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/tID8mHaMGDwh9sNydvSo3U1fdxb.jpg',
      rating: 9.1,
      releaseYear: 2004,
      duration: '3h 12m',
      videoUrl: 'https://archive.org/download/sijjhub-media-9660963199-1794823535-try1/Veer_Zaara_Bollywood_Hindi_Movie_2004_720p_9660963199.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-9660963199-1794823535-try1/Veer_Zaara_Bollywood_Hindi_Movie_2004_720p_9660963199.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-9660963199-1794823535-try1/Veer_Zaara_Bollywood_Hindi_Movie_2004_480p_9660963199.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Drama', 'Romance'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:11:00.000Z',
      updatedAt: '2026-11-18T12:11:00.000Z',
    },
  },
  {
    id: 'movie_rab_ne_bana_di_jodi_2008',
    data: {
      id: 'movie_rab_ne_bana_di_jodi_2008',
      tmdbId: 14072,
      title: 'Rab Ne Bana Di Jodi',
      originalTitle: 'Rab Ne Bana Di Jodi',
      description:
        'A shy, ordinary office worker transforms himself into a flamboyant dancing partner named Raj to bring joy back into his young bride Taani\'s life.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/m8x6I2qf3R98HtF4DmJXcdxCU64.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/AcLsfw3TVZGFFT8yRA5StPKk65y.jpg',
      rating: 8.6,
      releaseYear: 2008,
      duration: '2h 47m',
      videoUrl: 'https://archive.org/download/sijjhub-media-810930969-1794820315-try1/Rab_Ne_Bana_Di_Jodi_Bollywood_Hindi_Movie_2008_720p_810930969.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-810930969-1794820315-try1/Rab_Ne_Bana_Di_Jodi_Bollywood_Hindi_Movie_2008_720p_810930969.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-810930969-1794820315-try1/Rab_Ne_Bana_Di_Jodi_Bollywood_Hindi_Movie_2008_480p_810930969.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Comedy', 'Drama', 'Romance'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:10:00.000Z',
      updatedAt: '2026-11-18T12:10:00.000Z',
    },
  },
  {
    id: 'movie_happy_new_year_2014',
    data: {
      id: 'movie_happy_new_year_2014',
      tmdbId: 277432,
      title: 'Happy New Year',
      originalTitle: 'Happy New Year',
      description:
        'Six quirky underdogs enter the World Dance Championship in Dubai as a cover to pull off the biggest diamond heist in history.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/5kv0trpR00030JmZbLnLMBKIrtD.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/k3OfhFR2ej3RC4Ec5xOjVJz9Hta.jpg',
      rating: 8.0,
      releaseYear: 2014,
      duration: '3h 00m',
      videoUrl: 'https://archive.org/download/sijjhub-media-565467664-1794812599-try1/Happy_New_Year_Bollywood_Hindi_Movie_2014_720p_565467664.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-565467664-1794812599-try1/Happy_New_Year_Bollywood_Hindi_Movie_2014_720p_565467664.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-565467664-1794812599-try1/Happy_New_Year_Bollywood_Hindi_Movie_2014_480p_565467664.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Action', 'Comedy', 'Crime'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:09:00.000Z',
      updatedAt: '2026-11-18T12:09:00.000Z',
    },
  },
  {
    id: 'movie_fan_2016',
    data: {
      id: 'movie_fan_2016',
      tmdbId: 377985,
      title: 'Fan',
      originalTitle: 'Fan',
      description:
        'A young Delhi lookalike whose entire life revolves around movie superstar Aryan Khanna turns into a dangerous adversary when his idol spurns him.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/ui7DYyQB4wsbBvom97KPNkldYWa.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/3jsXJRxDr2rDItjeOtFcVcSvaHH.jpg',
      rating: 8.1,
      releaseYear: 2016,
      duration: '2h 22m',
      videoUrl: 'https://archive.org/download/sijjhub-media-8623040918-1794810955-try1/Fan_Bollywood_Hindi_Movie_2016_720p_8623040918.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-8623040918-1794810955-try1/Fan_Bollywood_Hindi_Movie_2016_720p_8623040918.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-8623040918-1794810955-try1/Fan_Bollywood_Hindi_Movie_2016_480p_8623040918.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Action', 'Drama', 'Thriller'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:08:00.000Z',
      updatedAt: '2026-11-18T12:08:00.000Z',
    },
  },
  {
    id: 'movie_bodyguard_2011',
    data: {
      id: 'movie_bodyguard_2011',
      tmdbId: 73582,
      title: 'Bodyguard',
      originalTitle: 'Bodyguard',
      description:
        'Fiercely loyal bodyguard Lovely Singh is assigned to protect a wealthy industrialist\'s daughter from dangerous rivals, unaware that her prank phone calls are turning into real love.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/12VEUEHebd9ydQs0Y4ikzb179LY.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/tQ8dmzqCKzOsRXxPqQd7B5DiqAL.jpg',
      rating: 7.9,
      releaseYear: 2011,
      duration: '2h 10m',
      videoUrl: 'https://archive.org/download/sijjhub-media-7159185153-1794765942/Bodyguard_Bollywood_Hindi_Movie_2011_720p_7159185153.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-7159185153-1794765942/Bodyguard_Bollywood_Hindi_Movie_2011_720p_7159185153.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-7159185153-1794765942/Bodyguard_Bollywood_Hindi_Movie_2011_480p_7159185153.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Action', 'Comedy', 'Romance'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:07:00.000Z',
      updatedAt: '2026-11-18T12:07:00.000Z',
    },
  },
  {
    id: 'movie_darlings_2022',
    data: {
      id: 'movie_darlings_2022',
      tmdbId: 801526,
      title: 'Darlings',
      originalTitle: 'Darlings',
      description:
        'In a bustling Mumbai chawl, Badru and her fearless mother team up to turn the tables on her volatile husband in a darkly hilarious tale of survival and payback.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/lyA7kXCIAG17hVuvFOxlMmmv31A.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/uBDbyoufp7TGaDDVTHOCxl3dz8p.jpg',
      rating: 8.3,
      releaseYear: 2022,
      duration: '2h 14m',
      videoUrl: 'https://archive.org/download/sijjhub-media-7545970211-1794617893/Darlings_Bollywood_Hindi_Movie_2022_720p_7545970211.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-7545970211-1794617893/Darlings_Bollywood_Hindi_Movie_2022_720p_7545970211.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-7545970211-1794617893/Darlings_Bollywood_Hindi_Movie_2022_480p_7545970211.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Comedy', 'Drama', 'Thriller'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:06:00.000Z',
      updatedAt: '2026-11-18T12:06:00.000Z',
    },
  },
  {
    id: 'movie_bala_2019',
    data: {
      id: 'movie_bala_2019',
      tmdbId: 579230,
      title: 'Bala',
      originalTitle: 'Bala',
      description:
        'A young man in Kanpur dealing with premature balding tries every comedic remedy under the sun before learning what true self-confidence really means.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/vWiqhvoCJsymKVe8vbZLuYfY4rg.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/eMMe5fmaAFxkQs45XrmFI13shnc.jpg',
      rating: 8.2,
      releaseYear: 2019,
      duration: '2h 13m',
      videoUrl: 'https://archive.org/download/sijjhub-media-2236280498-1794650370/Bala_Bollywood_Hindi_Movie_2019_720p_2236280498.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-2236280498-1794650370/Bala_Bollywood_Hindi_Movie_2019_720p_2236280498.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-2236280498-1794650370/Bala_Bollywood_Hindi_Movie_2019_480p_2236280498.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Comedy', 'Drama'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:05:00.000Z',
      updatedAt: '2026-11-18T12:05:00.000Z',
    },
  },
  {
    id: 'movie_khufiya_2023',
    data: {
      id: 'movie_khufiya_2023',
      tmdbId: 878926,
      title: 'Khufiya',
      originalTitle: 'Khufiya',
      description:
        'When a traitor inside India\'s intelligence agency leaks classified secrets, veteran operative Krishna Mehra goes on a tense cross-border hunt to expose the mole.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/bbHUuTEo2DsYLoXCjkL8kB0oPhy.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/9Ijxw19fKxMr6bKEyfK3gQ9lVU1.jpg',
      rating: 8.0,
      releaseYear: 2023,
      duration: '2h 37m',
      videoUrl: 'https://archive.org/download/sijjhub-media-6323247643-1794619764/Khufiya_Bollywood_Hindi_Movie_2023_720p_6323247643.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-6323247643-1794619764/Khufiya_Bollywood_Hindi_Movie_2023_720p_6323247643.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-6323247643-1794619764/Khufiya_Bollywood_Hindi_Movie_2023_480p_6323247643.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Thriller', 'Mystery', 'Crime'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:04:00.000Z',
      updatedAt: '2026-11-18T12:04:00.000Z',
    },
  },
  {
    id: 'movie_rautu_ka_raaz_2024',
    data: {
      id: 'movie_rautu_ka_raaz_2024',
      tmdbId: 1206050,
      title: 'Rautu Ka Raaz',
      originalTitle: 'Rautu Ka Raaz',
      description:
        'In a peaceful hill town in Uttarakhand that hasn\'t seen a murder in over three decades, Inspector Deepak Negi must unravel the mysterious death of a school warden.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/asKw9WwRPFpuAwiGuarPCelE9Yx.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/tNrTESUS4LmQiYMP7JzL8y29up1.jpg',
      rating: 8.3,
      releaseYear: 2024,
      duration: '2h 14m',
      videoUrl: 'https://archive.org/download/sijjhub-media-3237817123-1794828757-try1/Rautu_Ka_Raaz_Bollywood_Hindi_Movie_2024_720p_3237817123.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-3237817123-1794828757-try1/Rautu_Ka_Raaz_Bollywood_Hindi_Movie_2024_720p_3237817123.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-3237817123-1794828757-try1/Rautu_Ka_Raaz_Bollywood_Hindi_Movie_2024_480p_3237817123.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Mystery', 'Crime', 'Drama'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:03:00.000Z',
      updatedAt: '2026-11-18T12:03:00.000Z',
    },
  },
  {
    id: 'movie_romeo_akbar_walter_2019',
    data: {
      id: 'movie_romeo_akbar_walter_2019',
      tmdbId: 585862,
      title: 'Romeo Akbar Walter',
      originalTitle: 'Romeo Akbar Walter',
      description:
        'Ahead of the 1971 war, an ordinary Indian bank clerk is recruited and trained by RAW for a high-stakes deep-cover espionage mission inside Pakistan.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/bFMVatMQVqB3lZGXFpK38tPAetq.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/uWq3N5RaTfunUHsko120NEJg1HO.jpg',
      rating: 8.1,
      releaseYear: 2019,
      duration: '2h 21m',
      videoUrl: 'https://archive.org/download/sijjhub-media-2712866733-1794644077/Romeo_Akbar_Walter_Bollywood_Hindi_Movie_2019_720p_2712866733.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-2712866733-1794644077/Romeo_Akbar_Walter_Bollywood_Hindi_Movie_2019_720p_2712866733.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-2712866733-1794644077/Romeo_Akbar_Walter_Bollywood_Hindi_Movie_2019_480p_2712866733.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Action', 'Thriller', 'History'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:02:00.000Z',
      updatedAt: '2026-11-18T12:02:00.000Z',
    },
  },
  {
    id: 'movie_jhund_2022',
    data: {
      id: 'movie_jhund_2022',
      tmdbId: 665685,
      title: 'Jhund',
      originalTitle: 'Jhund',
      description:
        'Based on the inspiring life of coach Vijay Barse, a retired sports teacher who channels the energy of underprivileged street youth into a national slum soccer movement.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/A5rzrjzdzEuPX7Gcc4KphutBejj.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/dVUjVIaxHFqTKhTAAUhFln8heo3.jpg',
      rating: 8.5,
      releaseYear: 2022,
      duration: '2h 56m',
      videoUrl: 'https://archive.org/download/sijjhub-media-2164583241-1794610121/Jhund_Bollywood_Hindi_Movie_2022_720p_2164583241.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-2164583241-1794610121/Jhund_Bollywood_Hindi_Movie_2022_720p_2164583241.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-2164583241-1794610121/Jhund_Bollywood_Hindi_Movie_2022_480p_2164583241.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Drama', 'Sports', 'Biography'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T12:01:00.000Z',
      updatedAt: '2026-11-18T12:01:00.000Z',
    },
  },
  {
    id: 'movie_chalte_chalte_2003',
    data: {
      id: 'movie_chalte_chalte_2003',
      tmdbId: 4252,
      title: 'Chalte Chalte',
      originalTitle: 'Chalte Chalte',
      description:
        'A passionate transport entrepreneur sweeps a successful fashion designer off her feet from Greece to Mumbai, only to discover that marriage takes more than grand gestures.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/7eux23WmDXUkmgLdMdxuuFn9II4.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/to8rqdubR3IUCotrIz2xirwmgAb.jpg',
      rating: 8.2,
      releaseYear: 2003,
      duration: '2h 47m',
      videoUrl: 'https://archive.org/download/sijjhub-media-8583783721-1794826449-try1/Chalte_Chalte_Bollywood_Hindi_Movie_2003_720p_8583783721.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-8583783721-1794826449-try1/Chalte_Chalte_Bollywood_Hindi_Movie_2003_720p_8583783721.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-8583783721-1794826449-try1/Chalte_Chalte_Bollywood_Hindi_Movie_2003_480p_8583783721.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Romance', 'Drama', 'Comedy'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T11:59:00.000Z',
      updatedAt: '2026-11-18T11:59:00.000Z',
    },
  },
  {
    id: 'movie_vanvaas_2024',
    data: {
      id: 'movie_vanvaas_2024',
      tmdbId: 1371030,
      title: 'Vanvaas',
      originalTitle: 'Vanvaas',
      description:
        'An emotional family drama Set along the ghats of Varanasi exploring themes of sacrifice, parents and children, and unexpected bonds that restore faith in family.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/rMFHWTeMeBB6xr6eIfoWfsqzito.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/xkNPj4hc56CH2BMjB7jIxXogVGd.jpg',
      rating: 8.4,
      releaseYear: 2024,
      duration: '2h 35m',
      videoUrl: 'https://archive.org/download/sijjhub-media-9623930085-1794754935/Vanvaas_Bollywood_Hindi_Movie_2024_720p_9623930085.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-9623930085-1794754935/Vanvaas_Bollywood_Hindi_Movie_2024_720p_9623930085.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-9623930085-1794754935/Vanvaas_Bollywood_Hindi_Movie_2024_480p_9623930085.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Drama', 'Family'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T11:58:00.000Z',
      updatedAt: '2026-11-18T11:58:00.000Z',
    },
  },
  {
    id: 'movie_ramayana_legend_of_prince_rama',
    data: {
      id: 'movie_ramayana_legend_of_prince_rama',
      tmdbId: 84092,
      title: 'Ramayana: The Legend of Prince Rama',
      originalTitle: 'Ramayana: The Legend of Prince Rama',
      description:
        'An anime adaptation of the timeless epic of the Ramayana, depicting Prince Rama\'s exile, Sita\'s abduction by Ravana, and the supreme battle for dharma.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/yqcdzIgsYdaIY2CNtDyWshuLdq0.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/zVlDCh5ets2dBcpM1ic6zButigo.jpg',
      rating: 9.2,
      releaseYear: 1993,
      duration: '2h 15m',
      videoUrl: 'https://archive.org/download/sijjhub-media-7909691857-1794627585/Ramayana_The_Legend_of_Prince_Rama_Hindi_2025_720p_7909691857.mp4',
      streamType: 'mp4',
      audioLanguages: ['Hindi', 'English', 'Japanese'],
      genres: ['Animation', 'Action', 'Adventure', 'Fantasy'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T10:05:00.000Z',
      updatedAt: '2026-11-18T10:05:00.000Z',
    },
  },
  {
    id: 'movie_peaky_blinders_immortal_man',
    data: {
      id: 'movie_peaky_blinders_immortal_man',
      tmdbId: 875828,
      title: 'Peaky Blinders: The Immortal Man',
      originalTitle: 'Peaky Blinders: The Immortal Man',
      description:
        'Tommy Shelby returns for a high-stakes reckoning across Birmingham and Europe.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/gRMalasZEzsZi4w2VFuYusfSfqf.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/1fkuBPid72KGS6WmtkEXMftZtkE.jpg',
      rating: 8.9,
      releaseYear: 2026,
      duration: '2h 10m',
      videoUrl: 'https://archive.org/download/sijjhub-media-1492799127-1794766311/Peaky_Blinders_The_Immortal_Man_2026_720p_1492799127.mp4',
      streamType: 'mp4',
      audioLanguages: ['Hindi Dub', 'English'],
      genres: ['Crime', 'Drama'],
      category: 'Hollywood Movies',
      originalLanguage: 'en',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T00:14:00.000Z',
      updatedAt: '2026-11-18T00:14:00.000Z',
    },
  },
  {
    id: 'movie_chhaava_2025',
    data: {
      id: 'movie_chhaava_2025',
      tmdbId: 1196943,
      title: 'Chhaava',
      originalTitle: 'Chhaava',
      description:
        'The valorous story of Chhatrapati Sambhaji Maharaj, the second ruler of the Maratha Empire, and his relentless fight against the Mughal empire.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/ubRsrzb6NRW8YhVTJ6jG1kpNvCi.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/s37s21YPqS7txyB0x0TRel24vgi.jpg',
      rating: 9.3,
      releaseYear: 2025,
      duration: '2h 40m',
      videoUrl: 'https://archive.org/download/sijjhub-media-3281986566-1794748843/Chhaava_Bollywood_Hindi_Movie_2025_720p_3281986566.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-3281986566-1794748843/Chhaava_Bollywood_Hindi_Movie_2025_720p_3281986566.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-3281986566-1794748843/Chhaava_Bollywood_Hindi_Movie_2025_480p_3281986566.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi', 'Marathi'],
      genres: ['Action', 'Drama', 'History'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T00:12:00.000Z',
      updatedAt: '2026-11-18T00:12:00.000Z',
    },
  },
  {
    id: 'movie_fateh_2025',
    data: {
      id: 'movie_fateh_2025',
      tmdbId: 955496,
      title: 'Fateh',
      originalTitle: 'Fateh',
      description:
        'A special operations warrior is called upon to combat cyber warfare and high-tech criminal networks endangering national security.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/cw8DitAELYtWSD1P8yd0hzufVHj.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/ydFtw0hbwozGyW72kw3A0uWCiW3.jpg',
      rating: 8.9,
      releaseYear: 2025,
      duration: '2h 18m',
      videoUrl: 'https://archive.org/download/sijjhub-media-5967536260-1794757390/Fateh_Bollywood_Hindi_Movie_2025_720p_5967536260.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-5967536260-1794757390/Fateh_Bollywood_Hindi_Movie_2025_720p_5967536260.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-5967536260-1794757390/Fateh_Bollywood_Hindi_Movie_2025_480p_5967536260.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi', 'English'],
      genres: ['Action', 'Thriller'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T00:11:00.000Z',
      updatedAt: '2026-11-18T00:11:00.000Z',
    },
  },
  {
    id: 'movie_piku_2015',
    data: {
      id: 'movie_piku_2015',
      tmdbId: 332835,
      title: 'Piku',
      originalTitle: 'Piku',
      description:
        'A road trip to Kolkata brings an eccentric aging father and his career-driven daughter closer together despite their constant squabbles.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/yo7EZWiLpLGhqs3YnlDGDBPjfTb.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/uTyXPP72WPqqYnA9PjxApmFM3ux.jpg',
      rating: 8.7,
      releaseYear: 2015,
      duration: '2h 03m',
      videoUrl: 'https://archive.org/download/sijjhub-media-8159646434-1794742644/Piku_Bollywood_Hindi_Movie_2015_720p_8159646434.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-8159646434-1794742644/Piku_Bollywood_Hindi_Movie_2015_720p_8159646434.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-8159646434-1794742644/Piku_Bollywood_Hindi_Movie_2015_480p_8159646434.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi', 'Bengali', 'English'],
      genres: ['Comedy', 'Drama'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T00:10:00.000Z',
      updatedAt: '2026-11-18T00:10:00.000Z',
    },
  },
  {
    id: 'movie_gully_boy_2019',
    data: {
      id: 'movie_gully_boy_2019',
      tmdbId: 491625,
      title: 'Gully Boy',
      originalTitle: 'Gully Boy',
      description:
        'A coming-of-age story based on the lives of street rappers in Mumbai, discovering his voice through hip-hop to break free from poverty.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/4RE7TD5TqEXbPKyUHcn7CSeMlrJ.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/gcZbciueHH7WmD03GcVZX7LYqmR.jpg',
      rating: 8.8,
      releaseYear: 2019,
      duration: '2h 34m',
      videoUrl: 'https://archive.org/download/sijjhub-media-544310050-1794703440/Gully_Boy_Bollywood_Hindi_Movie_2019_720p_544310050.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-544310050-1794703440/Gully_Boy_Bollywood_Hindi_Movie_2019_720p_544310050.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-544310050-1794703440/Gully_Boy_Bollywood_Hindi_Movie_2019_480p_544310050.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['Drama', 'Music'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T00:09:00.000Z',
      updatedAt: '2026-11-18T00:09:00.000Z',
    },
  },
  {
    id: 'movie_hey_ram_2000',
    data: {
      id: 'movie_hey_ram_2000',
      tmdbId: 60579,
      title: 'Hey Ram',
      originalTitle: 'Hey Ram',
      description:
        'Saketh Ram journey through the partition of India and his ideological struggle during the tragic events of independence.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/v7MM2hogZ6XwPaoHFC66g8g26Mo.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/874CuWTcoT5reU8OgQ41DWg9Cxw.jpg',
      rating: 9.0,
      releaseYear: 2000,
      duration: '3h 06m',
      videoUrl: 'https://archive.org/download/sijjhub-media-7492037964-1794856971-try1/Hey_Ram_Bollywood_Hindi_Movie_2000_720p_7492037964.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-7492037964-1794856971-try1/Hey_Ram_Bollywood_Hindi_Movie_2000_720p_7492037964.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-7492037964-1794856971-try1/Hey_Ram_Bollywood_Hindi_Movie_2000_480p_7492037964.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi', 'Tamil'],
      genres: ['Drama', 'History', 'Crime'],
      category: 'Bollywood Movies',
      originalLanguage: 'ta',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T00:08:00.000Z',
      updatedAt: '2026-11-18T00:08:00.000Z',
    },
  },
  {
    id: 'movie_120_bahadur_2025',
    data: {
      id: 'movie_120_bahadur_2025',
      tmdbId: 1351923,
      title: '120 Bahadur',
      originalTitle: '120 Bahadur',
      description:
        'The heroic stand of Major Shaitan Singh and Charlie Company of 13 Kumaon at the Battle of Rezang La in 1962.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/fdxf02vUous6fty6O4nollyuo4m.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/oIc8dHzYmPRwrRB7mF03m1Erm6x.jpg',
      rating: 9.1,
      releaseYear: 2025,
      duration: '2h 25m',
      videoUrl: 'https://archive.org/download/sijjhub-media-1720780998-1794705471/120_Bahadur_Bollywood_Hindi_Movie_2025_720p_1720780998.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive HD (720p)',
          url: 'https://archive.org/download/sijjhub-media-1720780998-1794705471/120_Bahadur_Bollywood_Hindi_Movie_2025_720p_1720780998.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive Fast (480p)',
          url: 'https://archive.org/download/sijjhub-media-1720780998-1794705471/120_Bahadur_Bollywood_Hindi_Movie_2025_480p_1720780998.mp4',
          quality: '480p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi'],
      genres: ['War', 'Action', 'Drama'],
      category: 'Bollywood Movies',
      originalLanguage: 'hi',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T00:07:00.000Z',
      updatedAt: '2026-11-18T00:07:00.000Z',
    },
  },
  {
    id: 'movie_spider_man_far_from_home',
    data: {
      id: 'movie_spider_man_far_from_home',
      tmdbId: 429617,
      title: 'Spider-Man: Far From Home',
      originalTitle: 'Spider-Man: Far From Home',
      description:
        'Peter Parker and his friends go on a European vacation, where Peter finds himself trying to save his friends against an enigmatic villain.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/4q2NNj4S5dG2RLF9CpXsej7yXl.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/vamhMTvh9m9zFHDoR0v1nRtf6T4.jpg',
      rating: 8.9,
      releaseYear: 2019,
      duration: '2h 09m',
      videoUrl: 'https://archive.org/download/sijjhub-media-429617-1794446360/Spider-Man_Far_From_Home_2019_720p_429617.mp4',
      servers: [
        {
          id: 'srv-1',
          name: 'Archive MP4',
          url: 'https://archive.org/download/sijjhub-media-429617-1794446360/Spider-Man_Far_From_Home_2019_720p_429617.mp4',
          quality: '720p',
        },
        {
          id: 'srv-2',
          name: 'Archive MKV',
          url: 'https://archive.org/download/sijjhub-media-429617-1794446360/Spider-Man_Far_From_Home_2019_720p_429617.mkv',
          quality: '720p',
        },
      ],
      streamType: 'mp4',
      audioLanguages: ['Hindi Dub', 'English'],
      genres: ['Action', 'Adventure', 'Sci-Fi'],
      category: 'Hollywood Movies',
      originalLanguage: 'en',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T00:06:00.000Z',
      updatedAt: '2026-11-18T00:06:00.000Z',
    },
  },
  {
    id: 'movie_harry_potter_deathly_hallows_1',
    data: {
      id: 'movie_harry_potter_deathly_hallows_1',
      tmdbId: 12444,
      title: 'Harry Potter and the Deathly Hallows: Part 1',
      originalTitle: 'Harry Potter and the Deathly Hallows: Part 1',
      description:
        'Harry, Ron, and Hermione race against time and evil to destroy the Horcruxes, uncovering the existence of the three most powerful objects.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/iGoXIpQb7Pot00EEdwpwPajheZ5.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/slW0M2G9txC0aUbftCTm1nYX1K8.jpg',
      rating: 8.8,
      releaseYear: 2010,
      duration: '2h 26m',
      videoUrl: 'https://archive.org/download/sijjhub-media-5101960234-1794880781-try1/Harry_Potter_and_the_Deathly_Hallows_Part_1_2010_720p_5101960234.mp4',
      streamType: 'mp4',
      audioLanguages: ['Hindi Dub', 'English'],
      genres: ['Adventure', 'Fantasy'],
      category: 'Hollywood Movies',
      originalLanguage: 'en',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T00:05:00.000Z',
      updatedAt: '2026-11-18T00:05:00.000Z',
    },
  },
  {
    id: 'movie_magadheera',
    data: {
      id: 'movie_magadheera',
      tmdbId: 23790,
      title: 'Magadheera',
      originalTitle: 'Magadheera',
      description:
        'A bike stuntman learns about his previous life as a warrior 400 years ago, and reincarnates to protect the love of his life.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/xK7MEV56GF291VG0U5XnVJuvNv3.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/p2SvjtejMgiBDCLL3ugOmCxk3sY.jpg',
      rating: 9.0,
      releaseYear: 2009,
      duration: '2h 46m',
      videoUrl: 'https://archive.org/download/sijjhub-media-4910297891-1794702909/Magadheera_2009_720p_4910297891.mp4',
      streamType: 'mp4',
      audioLanguages: ['Hindi Dub', 'Telugu'],
      genres: ['Action', 'Fantasy', 'Romance'],
      category: 'Bollywood Movies',
      originalLanguage: 'te',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T00:04:00.000Z',
      updatedAt: '2026-11-18T00:04:00.000Z',
    },
  },
  {
    id: 'movie_karthikeya',
    data: {
      id: 'movie_karthikeya',
      tmdbId: 300214,
      title: 'Karthikeya',
      originalTitle: 'Karthikeya',
      description:
        'A curious medical student investigates mysterious events and deaths surrounding a closed Subramanya temple in a rural village.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/tWs1JQlZX4AfBGSVYYTIXe05VBq.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/3MkwQkME1XE6T1OkBpqUjOwoBwW.jpg',
      rating: 8.6,
      releaseYear: 2014,
      duration: '2h 15m',
      videoUrl: 'https://archive.org/download/sijjhub-media-6962108922-1794695838/Karthikeya_2014_720p_6962108922.mp4',
      streamType: 'mp4',
      audioLanguages: ['Hindi Dub', 'Telugu'],
      genres: ['Mystery', 'Thriller', 'Supernatural'],
      category: 'Bollywood Movies',
      originalLanguage: 'te',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T00:03:00.000Z',
      updatedAt: '2026-11-18T00:03:00.000Z',
    },
  },
  {
    id: 'movie_meet_joe_black',
    data: {
      id: 'movie_meet_joe_black',
      tmdbId: 297,
      title: 'Meet Joe Black',
      originalTitle: 'Meet Joe Black',
      description:
        'Death takes human form and falls in love with a media tycoon\'s daughter while learning about the complexities of human emotion.',
      posterUrl: 'https://image.tmdb.org/t/p/w500/fDPAjvfPMomkKF7cMRmL5Anak61.jpg',
      bannerUrl: 'https://image.tmdb.org/t/p/w1280/uMBByiSDpgFwWVegAtwwnuzvogJ.jpg',
      rating: 8.7,
      releaseYear: 1998,
      duration: '2h 58m',
      videoUrl: 'https://archive.org/download/sijjhub-media-469488881-1794814615-try1/Meet_Joe_Black_1998_720p_469488881.mp4',
      streamType: 'mp4',
      audioLanguages: ['Hindi Dub', 'English'],
      genres: ['Drama', 'Romance', 'Fantasy'],
      category: 'Hollywood Movies',
      originalLanguage: 'en',
      published: true,
      isApproved: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: true,
      createdAt: '2026-11-18T00:02:00.000Z',
      updatedAt: '2026-11-18T00:02:00.000Z',
    },
  },
  ...CURATED_HINDI_ENGLISH_MOVIES,
];

export async function getAnimeCatalog(forceRefresh: boolean = false): Promise<Anime[]> {
  migrateAndCleanClientCatalogCaches(false);

  if (!forceRefresh && catalogCache && Date.now() - catalogCache.ts < FIRESTORE_CACHE_TTL_MS) {
    return catalogCache.data;
  }
  if (!forceRefresh && catalogInFlight) {
    return catalogInFlight;
  }

  catalogInFlight = (async () => {
    const deletedIds = readDeletedIds();
    const liveMap = new Map<string, Anime>();
    const firestoreAnimeDocs: Anime[] = [];

    // 1. Fetch full Firestore 'anime' collection (public read permitted by rules; filters unpublished/empty docs below)
    try {
      const snap = await withTimeout(getDocs(collection(db, 'anime')), 10000);
      if (!snap.empty) {
        snap.forEach((d) => {
          const data = d.data() as Record<string, any>;
          const id = d.id || data.id;
          if (!id || deletedIds.has(id) || isEmptyPosterOrSeedDoc(id, data) || isNSFWOrInappropriateItem({ id, ...data })) {
            if (id && isMalformedJsonFragmentTitle(data?.title || data?.name || id) && isCurrentUserVerifiedAdmin(auth.currentUser)) {
              void deleteDoc(doc(db, 'anime', d.id)).catch(() => {});
            }
            return;
          }

          const rawVideoUrl =
            data.videoUrl ||
            data.video_url ||
            data.streamUrl ||
            data.stream_url ||
            data.movieUrl ||
            data.url ||
            '';
          const cleanVideoUrl = typeof rawVideoUrl === 'string' ? rawVideoUrl.trim() : '';

          const rawTitle =
            typeof data.title === 'string' && data.title.trim()
              ? data.title.trim()
              : typeof data.name === 'string' && data.name.trim()
                ? data.name.trim()
                : id;

          const smartCached = getCachedSmartTmdbMetadata(id, rawTitle);
          const resolvedTitle = rawTitle === id && smartCached?.title ? smartCached.title : rawTitle;

          if (id === 'movie_fateh_2025' || resolvedTitle.toLowerCase() === 'fateh') {
            data.posterUrl = 'https://image.tmdb.org/t/p/w500/cw8DitAELYtWSD1P8yd0hzufVHj.jpg';
            data.bannerUrl = 'https://image.tmdb.org/t/p/w1280/ydFtw0hbwozGyW72kw3A0uWCiW3.jpg';
            data.poster_path = '/cw8DitAELYtWSD1P8yd0hzufVHj.jpg';
            data.backdrop_path = '/ydFtw0hbwozGyW72kw3A0uWCiW3.jpg';
            data.tmdbId = 955496;
            data.releaseYear = 2025;
            data.rating = 8.9;
          }

          const rawPoster =
            buildTmdbPosterUrl(data.posterUrl, 'w500') ||
            buildTmdbPosterUrl(data.poster_url, 'w500') ||
            buildTmdbPosterUrl(data.poster_path, 'w500') ||
            '';
          const posterUrl = !isBrokenOrGenericPoster(rawPoster, resolvedTitle)
            ? String(rawPoster).trim()
            : smartCached?.posterUrl || '';

          const rawBanner =
            buildTmdbBannerUrl(data.bannerUrl) ||
            buildTmdbBannerUrl(data.backdropUrl) ||
            buildTmdbBannerUrl(data.backdrop_url) ||
            buildTmdbBannerUrl(data.backdrop_path) ||
            '';
          const bannerUrl = !isBrokenOrGenericPoster(rawBanner, resolvedTitle)
            ? String(rawBanner).trim()
            : smartCached?.bannerUrl || posterUrl || '';

          const normalizedServers = normalizeAuthorizedServers(data.servers);
          const { videoUrl: sanitizedUrl, streamType: sanitizedType } = sanitizeVideoStream(
            cleanVideoUrl || normalizedServers[0]?.url,
            data.streamType || normalizedServers[0]?.streamType,
            id || resolvedTitle,
            isStrictAnimeItem(data)
          );

          const pollutedMeta =
            !/contract\s+with\s+death/i.test(resolvedTitle) &&
            /organ(?:s)?\s+transplantation|contract\s+with\s+death|andrey\s+myagkov|dmitriy\s+pevtsov|anna\s+legchilova/i.test(
              `${data.description || ''} ${Array.isArray(data.cast) ? data.cast.join(' ') : ''}`
            );

          const item: Anime = {
            ...(data as Anime),
            id,
            title: resolvedTitle,
            originalTitle: data.originalTitle || id,
            type:
              id.startsWith('series-') && data.type === 'Movie'
                ? 'TV Series'
                : (data.type as Anime['type']),
            description: pollutedMeta
              ? smartCached?.description || `${resolvedTitle} — Streaming in HD on AniVora.`
              : data.description,
            releaseYear: pollutedMeta && Number(data.releaseYear) === 1998
              ? smartCached?.releaseYear || 2026
              : data.releaseYear,
            cast: pollutedMeta ? [] : data.cast,
            posterUrl: pollutedMeta ? (smartCached?.posterUrl || '') : posterUrl,
            bannerUrl: pollutedMeta ? (smartCached?.bannerUrl || smartCached?.posterUrl || '') : bannerUrl,
            tmdbId: Number(data.tmdbId) || smartCached?.tmdbId || undefined,
            videoUrl: sanitizedUrl,
            streamType: sanitizedType,
            servers: normalizedServers,
            published: data.published ?? true,
            isTrending: data.isTrending ?? true,
            isPopular: data.isPopular ?? true,
            isAdminPost: data.isAdminPost ?? true,
          };
          if (isStrictAnimeItem(item) && !isHindiAnimeSeriesItem(item)) return;
          firestoreAnimeDocs.push(item);
          liveMap.set(id, item);
        });
      }
    } catch (err) {
      logFirestoreError(err, OperationType.LIST, 'anime');
    }

    const firestoreAnimeIds = new Set(firestoreAnimeDocs.map((d) => d.id));

    // Merge fetched Firestore anime docs non-destructively into localStorage
    if (firestoreAnimeDocs.length > 0) {
      const cleanAnime = deduplicateAnimeList(firestoreAnimeDocs.filter((d) => !deletedIds.has(d.id)));
      upsertPersistentList(PERSISTENT_ANIME_KEY, cleanAnime, false);
    }

    // 2. Merge local persistent items, legacy catalog, permanent vault (Firestore docs ALWAYS take authoritative priority)
    try {
      const rawPersistent = localStorage.getItem(PERSISTENT_ANIME_KEY);
      const rawLegacy = localStorage.getItem(LEGACY_CATALOG_KEY);
      const persistentList: Anime[] = rawPersistent ? JSON.parse(rawPersistent) : [];
      const legacyList: Anime[] = rawLegacy ? JSON.parse(rawLegacy) : [];
      const vaultList: Anime[] = getPermanentVaultItems();

      for (const a of [...persistentList, ...legacyList, ...vaultList]) {
        if (!a?.id || deletedIds.has(a.id) || (isStrictAnimeItem(a) && !isHindiAnimeSeriesItem(a))) continue;
        const tKey = normalizeTitleComparisonKey(a.title, a.id).replace(/\s+hindi$/i, '').trim();
        if (tKey && deletedIds.has(`title:${tKey}`)) continue;
        if (isEmptyPosterOrSeedDoc(a.id, a as any)) continue;
        const existing = liveMap.get(a.id);
        const isInFirestore = firestoreAnimeIds.has(a.id);
        const localTs = Math.max(getTimestampMs(a.updatedAt), getTimestampMs(a.createdAt));
        const existingTs = existing ? Math.max(getTimestampMs(existing.updatedAt), getTimestampMs(existing.createdAt)) : -1;
        const localHasStream = Boolean(a.videoUrl && !isFakeDemoStreamUrl(a.videoUrl) && !isYoutubeUrl(a.videoUrl));
        const existingHasStream = Boolean(existing?.videoUrl && !isFakeDemoStreamUrl(existing.videoUrl) && !isYoutubeUrl(existing.videoUrl));
        // Firestore doc wins unless Firestore literally lacks a stream URL while local holds an unsynced real stream
        const shouldPreferIncoming =
          !existing ||
          (localHasStream && !existingHasStream) ||
          (!isInFirestore && localTs > existingTs && (localHasStream || !existingHasStream));

        if (!existing) {
          const smartCached = getCachedSmartTmdbMetadata(a.id, a.title);
          const rawPoster =
            buildTmdbPosterUrl(a.posterUrl, 'w500') ||
            buildTmdbPosterUrl((a as any).poster_url, 'w500') ||
            buildTmdbPosterUrl((a as any).poster_path, 'w500');
          const rawBanner =
            buildTmdbBannerUrl(a.bannerUrl) ||
            buildTmdbBannerUrl((a as any).backdrop_url) ||
            buildTmdbBannerUrl((a as any).backdrop_path);
          liveMap.set(a.id, {
            ...a,
            posterUrl: !isBrokenOrGenericPoster(rawPoster, a.title) ? rawPoster : smartCached?.posterUrl || '',
            bannerUrl: !isBrokenOrGenericPoster(rawBanner, a.title) ? rawBanner : smartCached?.bannerUrl || '',
            tmdbId: a.tmdbId || smartCached?.tmdbId,
            published: a.published ?? true,
            isFeatured: a.isFeatured ?? true,
            isTrending: a.isTrending ?? true,
            isPopular: a.isPopular ?? true,
            isAdminPost: a.isAdminPost ?? true,
          });
        } else {
          const primary = shouldPreferIncoming ? a : existing;
          const secondary = shouldPreferIncoming ? existing : a;
          const smartCached = getCachedSmartTmdbMetadata(a.id, primary.title || secondary.title);
          const rawPoster =
            buildTmdbPosterUrl(primary.posterUrl, 'w500') ||
            buildTmdbPosterUrl(secondary.posterUrl, 'w500') ||
            buildTmdbPosterUrl((primary as any).poster_url, 'w500') ||
            buildTmdbPosterUrl((primary as any).poster_path, 'w500');
          const rawBanner =
            buildTmdbBannerUrl(primary.bannerUrl) ||
            buildTmdbBannerUrl(secondary.bannerUrl) ||
            buildTmdbBannerUrl((primary as any).backdrop_url) ||
            buildTmdbBannerUrl((primary as any).backdrop_path);
          liveMap.set(a.id, {
            ...secondary,
            ...primary,
            videoUrl: primary.videoUrl || secondary.videoUrl || '',
            streamType: primary.videoUrl ? primary.streamType : secondary.streamType || primary.streamType,
            servers: (primary.servers && primary.servers.length > 0) ? primary.servers : secondary.servers,
            posterUrl: !isBrokenOrGenericPoster(rawPoster, primary.title)
              ? rawPoster
              : smartCached?.posterUrl || '',
            bannerUrl: !isBrokenOrGenericPoster(rawBanner, primary.title)
              ? rawBanner
              : smartCached?.bannerUrl || '',
            tmdbId: primary.tmdbId || secondary.tmdbId || smartCached?.tmdbId,
            totalEpisodes: Math.max(
              Number(primary.totalEpisodes || 0),
              Number(secondary.totalEpisodes || 0),
              1
            ),
            totalSeasons: Math.max(Number(primary.totalSeasons || 0), Number(secondary.totalSeasons || 0), 1),
            published: primary.published ?? true,
            isFeatured: primary.isFeatured ?? true,
            isTrending: primary.isTrending ?? true,
            isPopular: primary.isPopular ?? true,
            isAdminPost: primary.isAdminPost ?? true,
          });
        }
      }

      // Non-anime and Hindi anime series fallbacks ONLY fill entries missing from Firestore and local catalog (zero overwrite)
      for (const a of USER_FIRESTORE_ANIME_FALLBACK) {
        if (!a?.id || deletedIds.has(a.id) || liveMap.has(a.id) || (isStrictAnimeItem(a) && !isHindiAnimeSeriesItem(a))) continue;
        const tKey = normalizeTitleComparisonKey(a.title, a.id).replace(/\s+hindi$/i, '').trim();
        if (tKey && deletedIds.has(`title:${tKey}`)) continue;
        const seriesKey = normalizeSeriesTitleKey(a.title, a.id);
        let shadowedExisting: Anime | undefined;
        if (seriesKey) {
          for (const existing of liveMap.values()) {
            if (normalizeSeriesTitleKey(existing.title, existing.id) === seriesKey) {
              shadowedExisting = existing;
              break;
            }
          }
        }
        if (shadowedExisting) {
          const mergedAliasIds = Array.from(
            new Set([...(shadowedExisting.aliasIds || []), a.id].filter((aid) => aid && aid !== shadowedExisting!.id))
          );
          liveMap.set(shadowedExisting.id, {
            ...shadowedExisting,
            ...(mergedAliasIds.length > 0 ? { aliasIds: mergedAliasIds } : {}),
          });
          continue;
        }
        liveMap.set(a.id, {
          ...a,
          published: a.published ?? true,
          isFeatured: a.isFeatured ?? true,
          isTrending: a.isTrending ?? true,
          isPopular: a.isPopular ?? true,
          isAdminPost: a.isAdminPost ?? true,
        });
      }
    } catch (e) {
      console.warn('Error reading persistent local anime catalog:', e);
    }

    // 3. Merge movies from Firestore 'movies' collection + local custom movies + restored Admin movies
    try {
      const movies = await getMovies(forceRefresh);
      for (const m of movies) {
        if (!m?.id || deletedIds.has(m.id)) continue;
        const existing = liveMap.get(m.id);
        if (existing) {
          const mUpdated = Math.max(getTimestampMs(m.updatedAt), getTimestampMs(m.createdAt));
          const exUpdated = Math.max(getTimestampMs(existing.updatedAt), getTimestampMs(existing.createdAt));
          const latestUpdatedIso =
            mUpdated >= exUpdated
              ? m.updatedAt || existing.updatedAt
              : existing.updatedAt || m.updatedAt;
          const mPlayable = hasPlayableDirectStream(m);
          const exPlayable = hasPlayableDirectStream(existing);
          const mergedVideoUrl = mPlayable
            ? m.videoUrl
            : exPlayable
              ? existing.videoUrl
              : m.videoUrl || existing.videoUrl || '';
          const mergedServers = mPlayable
            ? (m.servers && m.servers.length > 0 ? m.servers : existing.servers)
            : exPlayable
              ? (existing.servers && existing.servers.length > 0 ? existing.servers : m.servers)
              : (m.servers && m.servers.length > 0 ? m.servers : existing.servers);
          liveMap.set(m.id, {
            ...existing,
            id: m.id,
            title: m.title || existing.title || m.id,
            originalTitle: m.originalTitle || existing.originalTitle || m.id,
            posterUrl: !isBrokenOrGenericPoster(m.posterUrl, m.title) ? m.posterUrl : existing.posterUrl,
            bannerUrl: !isBrokenOrGenericPoster(m.bannerUrl, m.title) ? m.bannerUrl : existing.bannerUrl,
            tmdbId: m.tmdbId || existing.tmdbId,
            category: m.category || existing.category,
            originalLanguage: m.originalLanguage || existing.originalLanguage,
            videoUrl: mergedVideoUrl,
            streamType: mPlayable ? m.streamType : exPlayable ? existing.streamType : m.streamType || existing.streamType,
            subtitleUrl: m.subtitleUrl || existing.subtitleUrl,
            servers: mergedServers,
            duration: m.duration || existing.duration,
            createdAt: m.createdAt || existing.createdAt,
            updatedAt: latestUpdatedIso,
            isFeatured: existing.isFeatured ?? true,
            isAdminPost: m.isAdminPost ?? existing.isAdminPost ?? true,
          });
        } else {
          liveMap.set(m.id, {
            id: m.id,
            tmdbId: m.tmdbId,
            title: m.title || m.id,
            originalTitle: m.originalTitle || m.id,
            description: m.description,
            posterUrl: m.posterUrl,
            bannerUrl: m.bannerUrl,
            rating: m.rating || 4.8,
            releaseYear: m.releaseYear || 2025,
            genres: m.genres || ['Action', 'Movie'],
            category: m.category || 'Bollywood Movies',
            originalLanguage: m.originalLanguage,
            totalSeasons: 1,
            totalEpisodes: 1,
            audioLanguages: m.audioLanguages || ['Hindi Dub', 'English'],
            type: 'Movie',
            status: 'Completed',
            isFeatured: true,
            isPopular: m.isPopular ?? true,
            isTrending: m.isTrending ?? true,
            published: m.published ?? true,
            tagline: `${m.category || 'Full Stream'} • ${m.duration || 'Full Stream'}`,
            videoUrl: m.videoUrl || '',
            streamType: m.streamType,
            subtitleUrl: m.subtitleUrl,
            servers: m.servers,
            duration: m.duration,
            createdAt: m.createdAt,
            updatedAt: m.updatedAt,
            isAdminPost: m.isAdminPost ?? true,
          });
        }
      }
    } catch (e) {
      console.warn('Error merging movies into anime catalog:', e);
    }

    // 4. Preserve all live Firestore/Admin items by distinct ID (filtering out yt-* / dummy items)
    const dedupedLiveMap = new Map<string, Anime>();
    for (const item of sortLiveItemsNewestFirst(Array.from(liveMap.values()))) {
      if (!item?.id || dedupedLiveMap.has(item.id)) continue;
      if ((item as any).isPreCleanedSeed) {
        dedupedLiveMap.set(item.id, item);
        continue;
      }
      if (isEmptyPosterOrSeedDoc(item.id, item as any)) continue;
      if (item.id.startsWith('yt-') || (item as any).source === 'youtube-official') continue;
      const { videoUrl, streamType } = sanitizeVideoStream(
        item.videoUrl,
        item.streamType,
        item.id || item.title,
        isStrictAnimeItem(item)
      );
      const isPolluted =
        !/contract\s+with\s+death/i.test(item.title || '') &&
        /organ(?:s)?\s+transplantation|contract\s+with\s+death|andrey\s+myagkov|dmitriy\s+pevtsov|anna\s+legchilova/i.test(
          `${item.description || ''} ${Array.isArray(item.cast) ? item.cast.join(' ') : ''}`
        );
      dedupedLiveMap.set(item.id, {
        ...item,
        title: item.title || item.id,
        ...(isPolluted
          ? {
              description: `${item.title || item.id} — Streaming in HD on AniVora.`,
              releaseYear: Number(item.releaseYear) === 1998 ? 2026 : item.releaseYear,
              cast: [],
              posterUrl: '',
              bannerUrl: '',
            }
          : {}),
        videoUrl,
        streamType,
      });
    }

    const prioritizedLiveItems = sortLiveItemsNewestFirst(Array.from(dedupedLiveMap.values()));
    const finalCatalog = sanitizeCorruptedRepeatedPosters(
      prioritizedLiveItems.filter((item) => item?.id && !deletedIds.has(item.id) && (!isStrictAnimeItem(item) || isHindiAnimeSeriesItem(item)))
    );
    catalogCache = { data: finalCatalog, ts: Date.now() };
    return finalCatalog;
  })().finally(() => {
    catalogInFlight = null;
  });

  return catalogInFlight;
}

function broadcastImmediateCatalogUpsert(item: Anime) {
  if (typeof window === 'undefined' || !item?.id) return;
  try {
    const rawCache = localStorage.getItem('anivora_home_feed_cache_v5');
    const existingCache: Anime[] = rawCache ? JSON.parse(rawCache) : [];
    const safeCache = Array.isArray(existingCache) ? existingCache : [];
    const nextCache = deduplicateAnimeList([item, ...safeCache.filter((a) => a && a.id !== item.id)]).slice(0, 120);
    localStorage.setItem('anivora_home_feed_cache_v5', JSON.stringify(nextCache));
  } catch {
    // ignore storage errors
  }
  cachedImmediateLocalAdminItems = null;
  try {
    window.dispatchEvent(new CustomEvent('anivora-catalog-upsert', { detail: item }));
  } catch {
    // ignore event errors
  }
}

export function getImmediateLocalAdminItems(): Anime[] {
  if (typeof window === 'undefined') return [];
  if (!immediateLocalAdminStorageListenerBound) {
    immediateLocalAdminStorageListenerBound = true;
    const clearCache = () => {
      cachedImmediateLocalAdminItems = null;
    };
    window.addEventListener('storage', clearCache);
    window.addEventListener('anivora-catalog-upsert', clearCache);
    window.addEventListener('anivora-catalog-deleted', clearCache);
    window.addEventListener('anivora-catalog-flushed', clearCache);
  }
  if (cachedImmediateLocalAdminItems !== null) {
    return cachedImmediateLocalAdminItems;
  }
  try {
    migrateAndCleanClientCatalogCaches(false);
    const deletedIds = readDeletedIds();
    const rawAnime = localStorage.getItem(PERSISTENT_ANIME_KEY);
    const rawMovies = localStorage.getItem(CUSTOM_MOVIES_KEY);
    const rawLegacy = localStorage.getItem(LEGACY_CATALOG_KEY);
    const listAnime: Anime[] = rawAnime ? JSON.parse(rawAnime) : [];
    const listMovies: Movie[] = rawMovies ? JSON.parse(rawMovies) : [];
    const listLegacy: Anime[] = rawLegacy ? JSON.parse(rawLegacy) : [];
    const listVault: Anime[] = getPermanentVaultItems();

    const map = new Map<string, Anime>();

    for (const a of [
      ...(Array.isArray(listAnime) ? listAnime : []),
      ...(Array.isArray(listLegacy) ? listLegacy : []),
      ...(Array.isArray(listVault) ? listVault : []),
    ]) {
      if (!a?.id || deletedIds.has(a.id) || isEmptyPosterOrSeedDoc(a.id, a as any) || (isStrictAnimeItem(a) && !isHindiAnimeSeriesItem(a))) continue;
      const tKey = normalizeTitleComparisonKey(a.title, a.id).replace(/\s+hindi$/i, '').trim();
      if (tKey && deletedIds.has(`title:${tKey}`)) continue;
      const { videoUrl, streamType } = sanitizeVideoStream(
        a.videoUrl,
        a.streamType,
        a.id || a.title,
        false
      );
      const existing = map.get(a.id);
      const localTs = Math.max(getTimestampMs(a.updatedAt), getTimestampMs(a.createdAt));
      const existingTs = existing ? Math.max(getTimestampMs(existing.updatedAt), getTimestampMs(existing.createdAt)) : -1;
      const localHasStream = Boolean(videoUrl && !isYoutubeUrl(videoUrl));
      const existingHasStream = Boolean(existing?.videoUrl && !isFakeDemoStreamUrl(existing.videoUrl) && !isYoutubeUrl(existing.videoUrl));
      if (!existing || (localHasStream && !existingHasStream) || (localTs > existingTs && (localHasStream || !existingHasStream))) {
        const mergedServers =
          Array.isArray(a.servers) && a.servers.length > 0
            ? a.servers
            : existing?.servers;
        map.set(a.id, {
          ...(existing || {}),
          ...a,
          videoUrl: videoUrl || existing?.videoUrl || '',
          streamType: videoUrl ? streamType : existing?.streamType || streamType,
          ...(mergedServers && mergedServers.length > 0 ? { servers: mergedServers } : {}),
          posterUrl: a.posterUrl || existing?.posterUrl || '',
          bannerUrl: a.bannerUrl || existing?.bannerUrl || a.posterUrl || existing?.posterUrl || '',
          totalSeasons: Math.max(Number(a.totalSeasons) || 1, Number(existing?.totalSeasons) || 1),
          totalEpisodes:
            localTs > existingTs && Number(a.totalEpisodes) >= 1
              ? Number(a.totalEpisodes)
              : Math.max(Number(a.totalEpisodes) || 1, Number(existing?.totalEpisodes) || 1),
          published: a.published ?? true,
          isFeatured: a.isFeatured ?? true,
          isTrending: a.isTrending ?? true,
          isPopular: a.isPopular ?? true,
          isAdminPost: a.isAdminPost ?? true,
        });
      }
    }

    for (const a of USER_FIRESTORE_ANIME_FALLBACK) {
      if (!a?.id || deletedIds.has(a.id) || map.has(a.id) || (isStrictAnimeItem(a) && !isHindiAnimeSeriesItem(a))) continue;
      const tKey = normalizeTitleComparisonKey(a.title, a.id).replace(/\s+hindi$/i, '').trim();
      if (tKey && deletedIds.has(`title:${tKey}`)) continue;
      const sKey = normalizeSeriesTitleKey(a.title, a.id);
      let shadowed: Anime | undefined;
      if (sKey) {
        for (const existing of map.values()) {
          if (normalizeSeriesTitleKey(existing.title, existing.id) === sKey) {
            shadowed = existing;
            break;
          }
        }
      }
      if (shadowed) {
        const mergedAliasIds = Array.from(
          new Set([...(shadowed.aliasIds || []), a.id].filter((aid) => aid && aid !== shadowed!.id))
        );
        map.set(shadowed.id, {
          ...shadowed,
          ...(mergedAliasIds.length > 0 ? { aliasIds: mergedAliasIds } : {}),
        });
        continue;
      }
      map.set(a.id, {
        ...a,
        published: a.published ?? true,
        isFeatured: a.isFeatured ?? true,
        isTrending: a.isTrending ?? true,
        isPopular: a.isPopular ?? true,
        isAdminPost: a.isAdminPost ?? true,
      });
    }

    for (const m of Array.isArray(listMovies) ? listMovies : []) {
      if (!m?.id || deletedIds.has(m.id) || isEmptyPosterOrSeedDoc(m.id, m as any)) continue;
      const tKey = normalizeTitleComparisonKey(m.title, m.id).replace(/\s+hindi$/i, '').trim();
      if (tKey && deletedIds.has(`title:${tKey}`)) continue;
      const existing = map.get(m.id);
      const mTime = Math.max(getTimestampMs(m.updatedAt), getTimestampMs(m.createdAt));
      const exTime = existing ? Math.max(getTimestampMs(existing.updatedAt), getTimestampMs(existing.createdAt)) : -1;
      if (!existing || mTime >= exTime) {
        const { videoUrl, streamType } = sanitizeVideoStream(
          m.videoUrl,
          m.streamType,
          m.id || m.title,
          isStrictAnimeItem(m)
        );
        map.set(m.id, {
          ...(existing || {}),
          id: m.id,
          tmdbId: m.tmdbId || existing?.tmdbId,
          title: m.title || existing?.title || m.id,
          originalTitle: m.originalTitle || existing?.originalTitle || m.id,
          description: m.description || existing?.description || '',
          posterUrl: m.posterUrl || existing?.posterUrl || '',
          bannerUrl: m.bannerUrl || m.posterUrl || existing?.bannerUrl || '',
          rating: m.rating || existing?.rating || 4.8,
          releaseYear: m.releaseYear || existing?.releaseYear || 2025,
          genres: m.genres || existing?.genres || ['Action', 'Movie'],
          category: m.category || existing?.category || 'Bollywood Movies',
          originalLanguage: m.originalLanguage || existing?.originalLanguage,
          totalSeasons: 1,
          totalEpisodes: 1,
          audioLanguages: m.audioLanguages || existing?.audioLanguages || ['Hindi Dub', 'English'],
          type: 'Movie',
          status: 'Completed',
          isFeatured: true,
          isPopular: m.isPopular ?? true,
          isTrending: m.isTrending ?? true,
          published: m.published ?? true,
          tagline: `${m.category || 'Full Stream'} • ${m.duration || 'Full Stream'}`,
          videoUrl: videoUrl || existing?.videoUrl || '',
          streamType: videoUrl ? streamType : existing?.streamType || streamType,
          subtitleUrl: m.subtitleUrl || existing?.subtitleUrl,
          servers: m.servers && m.servers.length > 0 ? m.servers : existing?.servers,
          duration: m.duration || existing?.duration,
          createdAt: m.createdAt || existing?.createdAt,
          updatedAt: m.updatedAt || existing?.updatedAt,
          isAdminPost: m.isAdminPost ?? true,
        });
      }
    }

    // Also include user classic catalog fallback items & backfill empty-stream entries with matching titles
    const seenTitleIdMap = new Map<string, string>();
    map.forEach((item, key) => {
      const tKey = normalizeTitleComparisonKey(item.title, item.id).replace(/\s+hindi$/i, '').trim();
      if (tKey && !seenTitleIdMap.has(tKey)) seenTitleIdMap.set(tKey, key);
    });
    for (const fb of USER_FIRESTORE_MOVIES_FALLBACK) {
      if (!fb.id || deletedIds.has(fb.id)) continue;
      const tKey = normalizeTitleComparisonKey(fb.data.title, fb.id).replace(/\s+hindi$/i, '').trim();
      if (tKey && deletedIds.has(`title:${tKey}`)) continue;
      const m = normalizeRawMovieDoc(fb.id, fb.data);
      if (!m) continue;
      const existingById = map.get(m.id);
      const existingIdByTitle = !existingById && tKey ? seenTitleIdMap.get(tKey) : undefined;
      const existing = existingById || (existingIdByTitle ? map.get(existingIdByTitle) : undefined);
      if (existing) {
        if (!hasPlayableDirectStream(existing) && hasPlayableDirectStream(m)) {
          map.set(existing.id, {
            ...existing,
            videoUrl: m.videoUrl || existing.videoUrl || '',
            streamType: m.streamType || existing.streamType,
            servers: m.servers && m.servers.length > 0 ? m.servers : existing.servers,
          });
        }
        continue;
      }
      if (tKey) seenTitleIdMap.set(tKey, m.id);
      map.set(m.id, {
        id: m.id,
        tmdbId: m.tmdbId,
        title: m.title,
        originalTitle: m.originalTitle || m.title,
        description: m.description,
        posterUrl: m.posterUrl,
        bannerUrl: m.bannerUrl || m.posterUrl,
        rating: m.rating || 4.8,
        releaseYear: m.releaseYear || 2024,
        genres: m.genres || ['Action', 'Movie'],
        category: m.category || 'Hollywood Movies',
        originalLanguage: m.originalLanguage,
        totalSeasons: 1,
        totalEpisodes: 1,
        audioLanguages: m.audioLanguages || ['Hindi Dub', 'English'],
        type: 'Movie',
        status: 'Completed',
        isFeatured: true,
        isPopular: true,
        isTrending: true,
        published: true,
        tagline: `${m.category || 'Full Stream'} • ${m.duration || 'Full Stream'}`,
        videoUrl: m.videoUrl || '',
        streamType: m.streamType || 'mp4',
        servers: m.servers,
        duration: m.duration,
        createdAt: m.createdAt,
        updatedAt: m.updatedAt,
        isAdminPost: true,
      });
    }

    // Merge 3,230+ unique real TMDB movies + curated anime series (skip any title already added in Firestore/Admin)
    const existingTitleKeys = new Set<string>();
    const existingPosterKeys = new Set<string>();
    map.forEach((existingItem) => {
      const tk = normalizeTitleComparisonKey(existingItem.title || existingItem.originalTitle, existingItem.id)
        .replace(/\s+hindi$/i, '')
        .trim();
      if (tk) existingTitleKeys.add(tk);
      const pk = normalizePosterComparisonKey(existingItem.posterUrl);
      if (pk) existingPosterKeys.add(pk);
    });

    for (const seedItem of getMegaCatalogSeedAllItems()) {
      if (!seedItem?.id || deletedIds.has(seedItem.id) || map.has(seedItem.id) || (isStrictAnimeItem(seedItem) && !isHindiAnimeSeriesItem(seedItem))) continue;
      const tk = normalizeTitleComparisonKey(seedItem.title, seedItem.id).replace(/\s+hindi$/i, '').trim();
      if (tk && (deletedIds.has(`title:${tk}`) || existingTitleKeys.has(tk))) continue;
      const pk = normalizePosterComparisonKey(seedItem.posterUrl);
      if (pk && existingPosterKeys.has(pk)) continue;
      map.set(seedItem.id, seedItem);
      if (tk) existingTitleKeys.add(tk);
      if (pk) existingPosterKeys.add(pk);
    }

    const resolved: Anime[] = deduplicateAnimeList(sortLiveItemsNewestFirst(Array.from(map.values())));
    cachedImmediateLocalAdminItems = resolved;
    return resolved;
  } catch {
    return [];
  }
}

export async function saveAnime(anime: Anime): Promise<Anime> {
  assertVerifiedOwnerForWrite('save anime entries');
  invalidateCatalogCaches();
  const cleanAnime = validateAndNormalizeAnime({
    ...anime,
    isFeatured: true,
    isAdminPost: true,
    published: anime.published ?? true,
    updatedAt: new Date().toISOString(),
  });

  // 1. Immediately persist to local storage and broadcast synchronous state update (0ms latency)
  unmarkIdDeleted(cleanAnime.id);
  upsertPersistentList(PERSISTENT_ANIME_KEY, [cleanAnime], true);
  upsertPersistentList(LEGACY_CATALOG_KEY, [cleanAnime], true);
  broadcastImmediateCatalogUpsert(cleanAnime);

  try {
    await withTimeout(setDoc(doc(db, 'anime', cleanAnime.id), cleanAnime, { merge: true }), 10000);
  } catch (err: any) {
    const info = logFirestoreError(err, OperationType.WRITE, `anime/${cleanAnime.id}`);
    if (err?.code === 'permission-denied' || err?.code === 'invalid-argument') {
      throw new Error(err?.message || `Failed to save series in Firestore (${info})`);
    }
  }

  invalidateCatalogCaches();
  broadcastImmediateCatalogUpsert(cleanAnime);
  return cleanAnime;
}

export async function consolidateOggySeriesAndEpisodes(): Promise<void> {
  if (!isCurrentUserVerifiedAdmin(auth.currentUser)) return;
  try {
    const [animeSnap, moviesSnap] = await Promise.all([
      getDocs(collection(db, 'anime')).catch(() => null),
      getDocs(collection(db, 'movies')).catch(() => null),
    ]);

    const oggyDocs: Array<{ id: string; col: 'anime' | 'movies'; data: Record<string, any>; episodeCount: number; ts: number }> = [];

    const checkDocs = (snap: any, col: 'anime' | 'movies') => {
      if (!snap || snap.empty) return;
      for (const d of snap.docs) {
        const data = d.data() || {};
        const title = String(data.title || data.name || d.id).toLowerCase();
        if (title.includes('oggy')) {
          const ts = Math.max(
            Number(data.updatedAt ? new Date(data.updatedAt).getTime() : 0),
            Number(data.createdAt ? new Date(data.createdAt).getTime() : 0)
          );
          oggyDocs.push({ id: d.id, col, data, episodeCount: Number(data.totalEpisodes || 0), ts });
        }
      }
    };

    checkDocs(animeSnap, 'anime');
    checkDocs(moviesSnap, 'movies');

    if (oggyDocs.length === 0) return;
    if (oggyDocs.length === 1 && oggyDocs[0].col === 'anime') return;

    for (const entry of oggyDocs) {
      try {
        const epSnap = await getDocs(collection(db, `${entry.col}/${entry.id}/episodes`));
        if (epSnap.size > entry.episodeCount) {
          entry.episodeCount = epSnap.size;
        }
      } catch {
        // ignore
      }
    }

    oggyDocs.sort((a, b) => {
      if (b.episodeCount !== a.episodeCount) return b.episodeCount - a.episodeCount;
      const aAdmin = a.data.isAdminPost ? 1 : 0;
      const bAdmin = b.data.isAdminPost ? 1 : 0;
      if (bAdmin !== aAdmin) return bAdmin - aAdmin;
      return b.ts - a.ts;
    });

    const master = oggyDocs[0];
    const duplicates = oggyDocs.slice(1);

    if (master.col === 'movies') {
      await setDoc(doc(db, 'anime', master.id), {
        ...master.data,
        type: 'TV Series',
        category: 'Anime',
        title: master.data.title || 'Oggy and the Cockroaches',
        totalEpisodes: Math.max(74, master.episodeCount || 74),
        totalSeasons: Math.max(4, Number(master.data.totalSeasons) || 4),
        isAdminPost: true,
      }, { merge: true });
      await deleteDoc(doc(db, 'movies', master.id)).catch(() => {});
    } else if (duplicates.length > 0) {
      await setDoc(doc(db, 'anime', master.id), {
        title: master.data.title || 'Oggy and the Cockroaches',
        totalEpisodes: Math.max(74, master.episodeCount || 74),
        totalSeasons: Math.max(4, Number(master.data.totalSeasons) || 4),
        type: 'TV Series',
        category: 'Anime',
        isAdminPost: true,
      }, { merge: true });
    }

    for (const dup of duplicates) {
      try {
        const dupEpSnap = await getDocs(collection(db, `${dup.col}/${dup.id}/episodes`));
        if (!dupEpSnap.empty) {
          for (const epDoc of dupEpSnap.docs) {
            const epData = epDoc.data() || {};
            const sNum = Math.max(1, Number(epData.seasonNumber) || 1);
            const eNum = Math.max(1, Number(epData.episodeNumber) || 1);
            const targetEpId = `${master.id}-s${sNum}e${eNum}`;
            await setDoc(doc(db, `anime/${master.id}/episodes`, targetEpId), {
              ...epData,
              animeId: master.id,
              id: targetEpId,
            }, { merge: true });
            await setDoc(doc(db, 'episodes', targetEpId), {
              ...epData,
              animeId: master.id,
              id: targetEpId,
            }, { merge: true });
            await deleteDoc(doc(db, `${dup.col}/${dup.id}/episodes`, epDoc.id)).catch(() => {});
          }
        }
        await deleteDoc(doc(db, dup.col, dup.id)).catch(() => {});
        markIdDeleted(dup.id);
      } catch (e) {
        console.warn('Error consolidating duplicate Oggy series:', e);
      }
    }

    const dupIds = new Set(duplicates.map((d) => d.id));
    if (typeof window !== 'undefined') {
      try {
        for (const key of [PERSISTENT_ANIME_KEY, CUSTOM_MOVIES_KEY, LEGACY_CATALOG_KEY, 'anivora_permanent_vault_v1', 'anivora_home_feed_cache_v3', 'anivora_home_feed_cache_v2']) {
          const raw = localStorage.getItem(key);
          if (raw) {
            const list = JSON.parse(raw);
            if (Array.isArray(list)) {
              localStorage.setItem(key, JSON.stringify(list.filter((item: any) => {
                if (!item || !item.id) return false;
                if (dupIds.has(item.id)) return false;
                if (item.id !== master.id && String(item.title || item.originalTitle || '').toLowerCase().includes('oggy')) return false;
                return true;
              })));
            }
          }
        }
        localStorage.removeItem('anivora_home_feed_cache_v3');
        localStorage.removeItem('anivora_home_feed_cache_v2');
        localStorage.removeItem('anivora_home_feed_cache_v1');
        localStorage.removeItem('anivora_catalog_cache_v1');
      } catch {
        // ignore
      }
    }
    invalidateCatalogCaches();
  } catch (err) {
    console.warn('Consolidate Oggy error:', err);
  }
}

export async function deleteAnime(id: string): Promise<void> {
  assertVerifiedOwnerForWrite('delete anime entries');
  invalidateCatalogCaches();
  try {
    // 1. Delete all subcollection episodes for this anime
    try {
      const epSnap = await getDocs(collection(db, `anime/${id}/episodes`));
      for (const epDoc of epSnap.docs) {
        await deleteDoc(doc(db, `anime/${id}/episodes`, epDoc.id)).catch(() => {});
      }
    } catch {
      // ignore
    }

    // 2. Delete root episodes where animeId == id
    try {
      const rootEpSnap = await getDocs(query(collection(db, 'episodes'), where('animeId', '==', id)));
      for (const epDoc of rootEpSnap.docs) {
        await deleteDoc(doc(db, 'episodes', epDoc.id)).catch(() => {});
      }
    } catch {
      // ignore
    }

    // 3. Delete main anime doc
    await withTimeout(deleteDoc(doc(db, 'anime', id)), 10000);
  } catch (err: any) {
    const info = logFirestoreError(err, OperationType.DELETE, `anime/${id}`);
    throw new Error(err?.message || `Failed to delete anime from Firestore (${info})`);
  }

  markIdDeleted(id);
  removeItemFromPermanentVault(id);
  try {
    for (const key of [PERSISTENT_ANIME_KEY, LEGACY_CATALOG_KEY, CUSTOM_MOVIES_KEY, 'anivora_home_feed_cache_v3', 'anivora_home_feed_cache_v2']) {
      const raw = localStorage.getItem(key);
      if (raw) {
        const list = JSON.parse(raw);
        if (Array.isArray(list)) {
          localStorage.setItem(key, JSON.stringify(list.filter((item: any) => item?.id !== id && item?.animeId !== id)));
        }
      }
    }
  } catch {
    // ignore storage errors
  }

  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem('anivora_home_feed_cache_v2');
      localStorage.removeItem('anivora_catalog_cache_v1');
    } catch {
      // ignore
    }
    window.dispatchEvent(new CustomEvent('anivora-catalog-deleted', { detail: { id } }));
  }
}

// Bulk Import helper for Anime (supports quoted CSV, JSON Objects/Arrays, and Direct Stream Links)
export async function bulkImportAnimeFromCSV(rawInput: string): Promise<number> {
  assertVerifiedOwnerForWrite('bulk import anime');
  const { items } = parseBulkAnimeInput(rawInput);
  if (items.length === 0) return 0;

  let count = 0;
  for (const anime of items) {
    try {
      await saveAnime(anime);
      count++;
    } catch (e) {
      console.warn('Bulk import row error:', e);
    }
  }
  return count;
}

const siblingAnimeIdsCache = new Map<string, { ids: string[]; ts: number }>();
const SIBLING_CACHE_TTL_MS = 60 * 1000;
const episodesResultMemoryCache = new Map<string, { episodes: Episode[]; ts: number }>();
const episodesInFlightMap = new Map<string, Promise<Episode[]>>();
const EPISODES_MEMORY_CACHE_TTL_MS = 90 * 1000;

if (typeof window !== 'undefined') {
  window.addEventListener('anivora-episodes-updated', () => {
    episodesResultMemoryCache.clear();
    siblingAnimeIdsCache.clear();
  });
}

export interface GetEpisodesOptions {
  title?: string;
  tmdbId?: number;
  aliasIds?: string[];
}

// 4. Episodes (Robust Multi-Collection & Sibling-ID Lookup — Zero Blank Episodes)
export async function getEpisodesForAnime(
  animeId: string,
  options?: GetEpisodesOptions
): Promise<Episode[]> {
  const cleanAnimeId = String(animeId || '').trim();
  if (!cleanAnimeId) return [];

  // Movies, seed items, Naruto, and Anime items never resolve pseudo/shared episode lists
  if (
    cleanAnimeId.toLowerCase().startsWith('movie-') ||
    cleanAnimeId.startsWith('seed_') ||
    cleanAnimeId === NARUTO_SERIES_ID ||
    cleanAnimeId.toLowerCase().includes('naruto') ||
    cleanAnimeId.toLowerCase().startsWith('anime-') ||
    cleanAnimeId.toLowerCase().startsWith('animedoc-')
  ) {
    return [];
  }

  const rawTitle = String(options?.title || '').trim();
  const titleNormKey = rawTitle ? normalizeSeriesTitleKey(rawTitle) : '';
  const targetTmdbId = options?.tmdbId && Number(options.tmdbId) > 0 ? Number(options.tmdbId) : undefined;
  const cacheKey = `${cleanAnimeId}::${titleNormKey}::${targetTmdbId || 0}`;

  const memCached = episodesResultMemoryCache.get(cacheKey);
  if (memCached && Date.now() - memCached.ts < EPISODES_MEMORY_CACHE_TTL_MS) {
    return memCached.episodes;
  }

  const existingInFlight = episodesInFlightMap.get(cacheKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const isAutomatedCatalogItem = /^(?:jikan-mal-|tmdb-(?:tv|movie|spotlight|crowd|auto|featured|anime-movie|srk)-|exp_)/i.test(
    cleanAnimeId
  );

  const task = (async (): Promise<Episode[]> => {
    const isAnimeEp = false;

    const candidateIds = new Set<string>([cleanAnimeId]);
    if (Array.isArray(options?.aliasIds)) {
      for (const aid of options.aliasIds) {
        const cleanAid = String(aid || '').trim();
        if (cleanAid) candidateIds.add(cleanAid);
      }
    }

    const collectAliasesFromCatalogList = (items: any[]) => {
      if (!Array.isArray(items)) return;
      for (const entry of items) {
        if (!entry || !entry.id) continue;
        const eId = String(entry.id).trim();
        const eTmdb = entry.tmdbId && Number(entry.tmdbId) > 0 ? Number(entry.tmdbId) : undefined;
        const eTitleKey = normalizeSeriesTitleKey(entry.title || entry.originalTitle, eId);
        const matchesId = eId === cleanAnimeId || candidateIds.has(eId);
        const matchesTmdb = Boolean(targetTmdbId && eTmdb && eTmdb === targetTmdbId);
        const tmdbConflicts = Boolean(targetTmdbId && eTmdb && eTmdb !== targetTmdbId);
        const matchesTitle = Boolean(
          !tmdbConflicts && titleNormKey && eTitleKey && eTitleKey === titleNormKey
        );
        if (matchesId || matchesTmdb || matchesTitle) {
          candidateIds.add(eId);
          if (Array.isArray(entry.aliasIds)) {
            for (const aid of entry.aliasIds) {
              const cleanAid = String(aid || '').trim();
              if (cleanAid) candidateIds.add(cleanAid);
            }
          }
        }
      }
    };

    if (catalogCache?.data) {
      collectAliasesFromCatalogList(catalogCache.data);
    } else if (typeof window !== 'undefined' && !isAutomatedCatalogItem) {
      try {
        for (const storageKey of [
          PERSISTENT_ANIME_KEY,
          LEGACY_CATALOG_KEY,
          'anivora_home_feed_cache_v3',
        ]) {
          const raw = localStorage.getItem(storageKey);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) collectAliasesFromCatalogList(parsed);
          }
        }
        collectAliasesFromCatalogList(getPermanentVaultItems());
      } catch {
        // ignore
      }
    }

    const localEpisodeMap = new Map<string, { ep: Episode; rank: number; updatedAtMs: number }>();
    const firestoreEpisodeMap = new Map<string, { ep: Episode; rank: number; updatedAtMs: number }>();

    const upsertEpisodeEntry = (
      targetMap: Map<string, { ep: Episode; rank: number; updatedAtMs: number }>,
      raw: any,
      docId?: string,
      preferIncoming: boolean = false,
      fromOwnedSubcollection: boolean = false
    ) => {
      if (!raw || typeof raw !== 'object') return;
      const rawTmdbId = Number(raw.tmdbId) || 0;
      if (targetTmdbId && rawTmdbId > 0 && rawTmdbId !== targetTmdbId) return;
      const epOwnerId = String(raw.animeId || cleanAnimeId).trim();
      const isCandidateOwner = fromOwnedSubcollection || candidateIds.has(epOwnerId);
      const isSeriesTitleMatch = Boolean(
        titleNormKey && raw.seriesTitle && normalizeSeriesTitleKey(raw.seriesTitle) === titleNormKey
      );
      if (!isCandidateOwner && !isSeriesTitleMatch) return;

      const { seasonNumber, episodeNumber } = resolveEpisodeSeasonAndNumber(raw, docId, 1);
      const normalizedServers = normalizeAuthorizedServers(raw.servers);
      const ytFallbackUrl =
        raw.youtubeVideoId && String(raw.youtubeVideoId).trim()
          ? `https://www.youtube.com/watch?v=${String(raw.youtubeVideoId).trim()}`
          : '';
      const rawCandidateUrl =
        raw.videoUrl ||
        raw.streamUrl ||
        raw.url ||
        raw.hlsUrl ||
        normalizedServers[0]?.url ||
        ytFallbackUrl;
      const { videoUrl: sanitizedUrl, streamType } = sanitizeVideoStream(
        rawCandidateUrl,
        raw.streamType || normalizedServers[0]?.streamType,
        raw.id || docId || raw.title || cleanAnimeId,
        isAnimeEp
      );
      const videoUrl = sanitizedUrl
        ? sanitizedUrl.startsWith('/api/') || sanitizedUrl.toLowerCase().includes('://localhost/api/')
          ? resolveBackendApiUrl(sanitizedUrl)
          : sanitizedUrl
        : '';
      if (!videoUrl || isFakeDemoStreamUrl(videoUrl)) return;

      const resolvedServers = normalizedServers.map((srv) => ({
        ...srv,
        url:
          srv.url && (srv.url.startsWith('/api/') || srv.url.toLowerCase().includes('://localhost/api/'))
            ? resolveBackendApiUrl(srv.url)
            : srv.url,
      }));

      const normalizedEp: Episode = {
        ...(raw as Episode),
        id: String(raw.id || docId || `${cleanAnimeId}-s${seasonNumber}e${episodeNumber}`).trim(),
        animeId: cleanAnimeId,
        seasonNumber,
        episodeNumber,
        videoUrl,
        streamType,
        servers:
          resolvedServers.length > 0
            ? resolvedServers
            : [
                {
                  id: 'srv-1',
                  name: 'Primary Stream',
                  url: videoUrl,
                  streamType: streamType === 'hls' ? 'hls' : 'mp4',
                  quality: raw.quality || '1080p',
                  language: raw.audioLanguage || 'Hindi Dub',
                },
              ],
        published: raw.published ?? true,
        locked: false,
        isLocked: false,
        isPaid: false,
      };

      const rank = epOwnerId === cleanAnimeId ? 2 : 1;
      const updatedAtMs = Math.max(getTimestampMs(raw.updatedAt), getTimestampMs(raw.createdAt));
      const seqKey = `s${seasonNumber}e${episodeNumber}`;
      const existing = targetMap.get(seqKey);
      if (
        !existing ||
        updatedAtMs > existing.updatedAtMs ||
        (updatedAtMs === existing.updatedAtMs && rank > existing.rank) ||
        (updatedAtMs === existing.updatedAtMs &&
          rank === existing.rank &&
          ((!existing.ep.videoUrl && normalizedEp.videoUrl) || (preferIncoming && normalizedEp.videoUrl)))
      ) {
        targetMap.set(seqKey, { ep: normalizedEp, rank, updatedAtMs });
      }
    };

    // 1. Seed local fallback map from localStorage across all candidate IDs
    if (typeof window !== 'undefined') {
      try {
        for (const cid of candidateIds) {
          const rawCache = localStorage.getItem(`anivora_local_episodes_${cid}`);
          if (!rawCache) continue;
          const parsed = JSON.parse(rawCache);
          if (Array.isArray(parsed)) {
            for (const ep of parsed) {
              upsertEpisodeEntry(localEpisodeMap, ep, ep?.id, false, false);
            }
          }
        }
      } catch {
        // ignore
      }
    }

    const queriedIds = new Set<string>();
    const queryCandidateIdsInFirestore = async (idsToQuery: string[]) => {
      const freshIds = idsToQuery.filter((cid) => cid && !queriedIds.has(cid));
      if (freshIds.length === 0) return;
      freshIds.forEach((cid) => queriedIds.add(cid));

      const tasks: Array<Promise<void>> = [];
      for (const cid of freshIds) {
        tasks.push(
          withTimeout(getDocs(collection(db, `anime/${cid}/episodes`)), 4500)
            .then((snap) => {
              if (snap && !snap.empty) {
                snap.forEach((d: any) => upsertEpisodeEntry(firestoreEpisodeMap, d.data(), d.id, true, true));
              }
            })
            .catch(() => {}),
          withTimeout(getDocs(query(collection(db, 'episodes'), where('animeId', '==', cid))), 4500)
            .then((snap) => {
              if (snap && !snap.empty) {
                snap.forEach((d: any) => upsertEpisodeEntry(firestoreEpisodeMap, d.data(), d.id, true, false));
              }
            })
            .catch(() => {})
        );
      }
      await Promise.all(tasks);
    };

    // 2. Query Firestore across subcollection, root collection, seriesTitle, and sibling anime docs
    try {
      const initialIds = Array.from(candidateIds);
      const extraTasks: Array<Promise<void>> = [queryCandidateIdsInFirestore(initialIds)];

      if (rawTitle) {
        extraTasks.push(
          withTimeout(getDocs(query(collection(db, 'episodes'), where('seriesTitle', '==', rawTitle))), 4500)
            .then((snap) => {
              if (snap && !snap.empty) {
                snap.forEach((d: any) => upsertEpisodeEntry(firestoreEpisodeMap, d.data(), d.id, true, false));
              }
            })
            .catch(() => {})
        );
      }

      // Only scan the full `anime` collection for sibling IDs when the item is NOT a standard external Jikan/TMDB feed ID
      if (!isAutomatedCatalogItem && (titleNormKey || targetTmdbId)) {
        const siblingKey = `${titleNormKey}:${targetTmdbId || ''}`;
        const cachedSibling = siblingAnimeIdsCache.get(siblingKey);
        if (cachedSibling && Date.now() - cachedSibling.ts < SIBLING_CACHE_TTL_MS) {
          const extraCached = cachedSibling.ids.filter((id) => !candidateIds.has(id));
          if (extraCached.length > 0) {
            extraCached.forEach((id) => candidateIds.add(id));
            extraTasks.push(queryCandidateIdsInFirestore(extraCached));
          }
        } else {
          extraTasks.push(
            withTimeout(getDocs(collection(db, 'anime')), 4500)
              .then(async (animeSnap) => {
                if (!animeSnap || animeSnap.empty) return;
                const matchedIds: string[] = [];
                const extraIds: string[] = [];
                animeSnap.forEach((d) => {
                  const data = d.data() || {};
                  const docTmdb = data.tmdbId && Number(data.tmdbId) > 0 ? Number(data.tmdbId) : undefined;
                  const docTitleKey = normalizeSeriesTitleKey(data.title || data.name, d.id);
                  if (
                    (targetTmdbId && docTmdb && docTmdb === targetTmdbId) ||
                    (titleNormKey && docTitleKey && docTitleKey === titleNormKey)
                  ) {
                    matchedIds.push(d.id);
                    if (!candidateIds.has(d.id)) {
                      candidateIds.add(d.id);
                      extraIds.push(d.id);
                    }
                  }
                });
                siblingAnimeIdsCache.set(siblingKey, { ids: matchedIds, ts: Date.now() });
                if (extraIds.length > 0) {
                  await queryCandidateIdsInFirestore(extraIds);
                }
              })
              .catch(() => {})
          );
        }
      }

      await Promise.all(extraTasks);

      // 2b. APK Cold-Start Resilience for custom admin series IDs only:
      // never perform full-collection scans on `movies` and `episodes` for standard Jikan/TMDB catalog items
      if (!isAutomatedCatalogItem && firestoreEpisodeMap.size === 0 && (titleNormKey || cleanAnimeId)) {
        const normalizedCleanId = normalizeSeriesTitleKey(cleanAnimeId);
        const fallbackTasks: Array<Promise<void>> = [
          withTimeout(getDocs(collection(db, 'movies')), 4500)
            .then(async (moviesSnap) => {
              if (!moviesSnap || moviesSnap.empty) return;
              const extraMovieIds: string[] = [];
              moviesSnap.forEach((d) => {
                const data = d.data() || {};
                const docTmdb = data.tmdbId && Number(data.tmdbId) > 0 ? Number(data.tmdbId) : undefined;
                const docTitleKey = normalizeSeriesTitleKey(data.title || data.name, d.id);
                if (
                  (targetTmdbId && docTmdb && docTmdb === targetTmdbId) ||
                  (titleNormKey && docTitleKey && docTitleKey === titleNormKey)
                ) {
                  if (!candidateIds.has(d.id)) {
                    candidateIds.add(d.id);
                    extraMovieIds.push(d.id);
                  }
                }
              });
              if (extraMovieIds.length > 0) {
                await queryCandidateIdsInFirestore(extraMovieIds);
              }
            })
            .catch(() => {}),
          withTimeout(getDocs(collection(db, 'episodes')), 5000)
            .then((allEpsSnap) => {
              if (!allEpsSnap || allEpsSnap.empty) return;
              allEpsSnap.forEach((d) => {
                const data = d.data() || {};
                const epOwner = String(data.animeId || '').trim();
                const epOwnerNorm = normalizeSeriesTitleKey(epOwner);
                const epSeriesNorm = normalizeSeriesTitleKey(data.seriesTitle || '');
                const epTitleNorm = normalizeSeriesTitleKey(data.title || '');
                const dataTmdb = Number(data.tmdbId) || 0;
                if (targetTmdbId && dataTmdb > 0 && dataTmdb !== targetTmdbId) return;
                const matchesByOwner =
                  candidateIds.has(epOwner) ||
                  (normalizedCleanId && epOwnerNorm && epOwnerNorm === normalizedCleanId);
                const matchesByTitle = Boolean(
                  titleNormKey &&
                    ((epSeriesNorm && epSeriesNorm === titleNormKey) ||
                      (epOwnerNorm && epOwnerNorm === titleNormKey) ||
                      (titleNormKey.length >= 8 && epTitleNorm.startsWith(titleNormKey)))
                );
                if (matchesByOwner || matchesByTitle) {
                  upsertEpisodeEntry(firestoreEpisodeMap, data, d.id, true, true);
                }
              });
            })
            .catch(() => {}),
        ];
        await Promise.all(fallbackTasks);
      }
    } catch (err) {
      console.warn('Notice: Fetching episodes note:', err);
    }

    const mergedEpisodeMap = new Map<string, { ep: Episode; rank: number; updatedAtMs: number }>(
      localEpisodeMap
    );
    for (const [seqKey, fsEntry] of firestoreEpisodeMap.entries()) {
      const existing = mergedEpisodeMap.get(seqKey);
      if (
        !existing ||
        fsEntry.updatedAtMs >= existing.updatedAtMs ||
        fsEntry.rank >= existing.rank
      ) {
        mergedEpisodeMap.set(seqKey, fsEntry);
      }
    }

    const validEpisodes = Array.from(mergedEpisodeMap.values())
      .map((entry) => entry.ep)
      .filter((e) => Boolean(e.videoUrl));

    if (validEpisodes.length > 0) {
      const sorted = validEpisodes.sort(
        (a, b) =>
          (Number(a.seasonNumber) || 1) - (Number(b.seasonNumber) || 1) ||
          (Number(a.episodeNumber) || 0) - (Number(b.episodeNumber) || 0)
      );
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem(`anivora_local_episodes_${cleanAnimeId}`, JSON.stringify(sorted));
        } catch {
          // ignore
        }
      }
      episodesResultMemoryCache.set(cacheKey, { episodes: sorted, ts: Date.now() });
      return sorted;
    }

    episodesResultMemoryCache.set(cacheKey, { episodes: [], ts: Date.now() });
    return [];
  })().finally(() => {
    episodesInFlightMap.delete(cacheKey);
  });

  episodesInFlightMap.set(cacheKey, task);
  return task;
}

function updateLocalParentSeriesEpisodeStats(
  animeId: string,
  totalEpisodes: number,
  totalSeasons: number,
  videoUrl?: string,
  streamType?: 'mp4' | 'hls' | 'embed',
  exactStats: boolean = false
) {
  if (typeof window === 'undefined' || !animeId) return;
  try {
    for (const key of [PERSISTENT_ANIME_KEY, LEGACY_CATALOG_KEY, 'anivora_home_feed_cache_v3']) {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) continue;
      let changed = false;
      const updated = list.map((item: any) => {
        if (!item || item.id !== animeId) return item;
        changed = true;
        return {
          ...item,
          type: 'TV Series',
          totalEpisodes: exactStats
            ? Math.max(1, totalEpisodes)
            : Math.max(Number(item.totalEpisodes) || 0, totalEpisodes, 1),
          totalSeasons: exactStats
            ? Math.max(1, totalSeasons)
            : Math.max(Number(item.totalSeasons) || 1, totalSeasons, 1),
          ...(videoUrl && (exactStats || !item.videoUrl)
            ? { videoUrl, streamType: streamType || 'mp4' }
            : {}),
          updatedAt: new Date().toISOString(),
        };
      });
      if (changed) {
        localStorage.setItem(key, JSON.stringify(updated));
      }
    }
  } catch {
    // ignore
  }
}

export async function saveEpisode(episode: Episode): Promise<Episode> {
  assertVerifiedOwnerForWrite('save episodes');
  const cleanEpisode = validateAndNormalizeEpisode(episode);

  let mergedCount = 1;
  let mergedMaxSeason = Math.max(1, Number(cleanEpisode.seasonNumber) || 1);

  if (typeof window !== 'undefined') {
    try {
      const cacheKey = `anivora_local_episodes_${cleanEpisode.animeId}`;
      const raw = localStorage.getItem(cacheKey);
      let list: Episode[] = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(list)) list = [];
      const idx = list.findIndex(
        (e) =>
          e.id === cleanEpisode.id ||
          (Number(e.seasonNumber || 1) === cleanEpisode.seasonNumber &&
            Number(e.episodeNumber || 1) === cleanEpisode.episodeNumber)
      );
      if (idx >= 0) list[idx] = cleanEpisode;
      else list.push(cleanEpisode);
      list.sort(
        (a, b) =>
          (Number(a.seasonNumber) || 1) - (Number(b.seasonNumber) || 1) ||
          (Number(a.episodeNumber) || 0) - (Number(b.episodeNumber) || 0)
      );
      localStorage.setItem(cacheKey, JSON.stringify(list));
      mergedCount = list.length;
      mergedMaxSeason = list.reduce((m, e) => Math.max(m, Number(e.seasonNumber) || 1), 1);
      updateLocalParentSeriesEpisodeStats(
        cleanEpisode.animeId,
        mergedCount,
        mergedMaxSeason,
        Number(cleanEpisode.episodeNumber) === 1 ? cleanEpisode.videoUrl : undefined,
        cleanEpisode.streamType
      );
    } catch {
      // ignore
    }
  }

  try {
    await withTimeout(
      Promise.all([
        setDoc(doc(db, `anime/${cleanEpisode.animeId}/episodes`, cleanEpisode.id), cleanEpisode, { merge: true }),
        setDoc(doc(db, 'episodes', cleanEpisode.id), cleanEpisode, { merge: true }),
      ]),
      12000
    );

    void withTimeout(
      setDoc(
        doc(db, 'anime', cleanEpisode.animeId),
        {
          type: 'TV Series',
          totalEpisodes: mergedCount,
          totalSeasons: mergedMaxSeason,
          updatedAt: new Date().toISOString(),
          ...(Number(cleanEpisode.episodeNumber) === 1 && cleanEpisode.videoUrl
            ? { videoUrl: cleanEpisode.videoUrl, streamType: cleanEpisode.streamType || 'mp4' }
            : {}),
        },
        { merge: true }
      ),
      5000
    ).catch(() => {});

    siblingAnimeIdsCache.clear();
    invalidateCatalogCaches();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('anivora-episodes-updated', { detail: { animeId: cleanEpisode.animeId } })
      );
    }

    return cleanEpisode;
  } catch (err) {
    logFirestoreError(err, OperationType.WRITE, `anime/${cleanEpisode.animeId}/episodes/${cleanEpisode.id}`);
    throw err;
  }
}

export interface BatchUploadProgress {
  currentBatch: number;
  totalBatches: number;
  savedEpisodes: number;
  totalEpisodes: number;
  percent: number;
  statusText: string;
  isRetrying?: boolean;
}

export interface SaveEpisodesBatchOptions {
  replaceSeasons?: boolean;
  replaceAll?: boolean;
  siblingIds?: string[];
  targetTitle?: string;
  existingEpisodes?: Episode[];
}

/**
 * Saves episodes in chunks using Firestore `writeBatch`.
 * Each batch sets both subcollection `anime/{animeId}/episodes/{epId}`
 * and root `episodes/{epId}` atomically in a single roundtrip.
 */
export async function saveEpisodesInBatches(
  episodes: Episode[],
  batchChunkSize: number = 50,
  onProgress?: (progress: BatchUploadProgress) => void,
  options?: SaveEpisodesBatchOptions
): Promise<{ success: boolean; savedCount: number; errors: string[] }> {
  assertVerifiedOwnerForWrite('save bulk episodes in batches');
  if (!Array.isArray(episodes) || episodes.length === 0) {
    return { success: true, savedCount: 0, errors: [] };
  }

  const nowIso = new Date().toISOString();
  const normalizedList = episodes.map((ep) =>
    validateAndNormalizeEpisode({
      ...ep,
      locked: false,
      isLocked: false,
      isPaid: false,
      updatedAt: nowIso,
      createdAt: (ep as any).createdAt || nowIso,
    } as Episode)
  );
  const total = normalizedList.length;
  // Save up to 100 episodes per atomic writeBatch (no artificial 4/12/15 eps/chunk cap)
  const requestedChunk = Number(batchChunkSize) || total;
  const chunkSize = total <= 100 ? Math.max(1, total) : Math.max(50, Math.min(125, requestedChunk));
  const totalBatches = Math.ceil(total / chunkSize);

  let savedCount = 0;
  const errors: string[] = [];
  const parentId = normalizedList[0]?.animeId;
  const allAffectedIds = Array.from(
    new Set([parentId, ...(options?.siblingIds || [])].map((id) => String(id || '').trim()).filter(Boolean))
  );

  let mergedTotalEpisodes = total;
  let mergedMaxSeason = normalizedList.reduce((m, e) => Math.max(m, Number(e.seasonNumber) || 1), 1);
  let mergedSorted: Episode[] = [...normalizedList].sort(
    (a, b) =>
      (Number(a.seasonNumber) || 1) - (Number(b.seasonNumber) || 1) ||
      (Number(a.episodeNumber) || 0) - (Number(b.episodeNumber) || 0)
  );

  // Merge existing Firestore episodes + localStorage across parent & sibling IDs non-destructively
  try {
    if (parentId) {
      const mergedMap = new Map<string, Episode>();

      // 0. Seed from authoritative existingEpisodes passed by caller (ensures Firestore-only episodes survive even on clean cache)
      if (Array.isArray(options?.existingEpisodes)) {
        for (const ep of options.existingEpisodes) {
          if (!ep?.videoUrl) continue;
          const epSeason = Math.max(1, Number(ep.seasonNumber) || 1);
          const epNum = Math.max(1, Number(ep.episodeNumber) || 1);
          mergedMap.set(`s${epSeason}e${epNum}`, {
            ...ep,
            animeId: parentId,
            locked: false,
            isLocked: false,
            isPaid: false,
          });
        }
      }

      if (typeof window !== 'undefined') {
        const cacheKey = `anivora_local_episodes_${parentId}`;

        // Preserve existing cached episodes across sibling caches first (lowest priority)
        for (const sid of allAffectedIds) {
          if (!sid || sid === parentId) continue;
          const sibRaw = localStorage.getItem(`anivora_local_episodes_${sid}`);
          if (!sibRaw) continue;
          const sibList = JSON.parse(sibRaw);
          if (Array.isArray(sibList)) {
            for (const ep of sibList) {
              if (!ep?.videoUrl) continue;
              const epSeason = Math.max(1, Number(ep.seasonNumber) || 1);
              const epNum = Math.max(1, Number(ep.episodeNumber) || 1);
              const seqKey = `s${epSeason}e${epNum}`;
              if (!mergedMap.has(seqKey)) {
                mergedMap.set(seqKey, {
                  ...ep,
                  animeId: parentId,
                  locked: false,
                  isLocked: false,
                  isPaid: false,
                });
              }
            }
          }
        }

        // Preserve existing canonical series episodes in localStorage
        const existingRaw = localStorage.getItem(cacheKey);
        const existingList: Episode[] = existingRaw ? JSON.parse(existingRaw) : [];
        if (Array.isArray(existingList)) {
          for (const ep of existingList) {
            if (!ep?.videoUrl) continue;
            const epSeason = Math.max(1, Number(ep.seasonNumber) || 1);
            const epNum = Math.max(1, Number(ep.episodeNumber) || 1);
            const seqKey = `s${epSeason}e${epNum}`;
            mergedMap.set(seqKey, {
              ...ep,
              animeId: parentId,
              locked: false,
              isLocked: false,
              isPaid: false,
            });
          }
        }
      }

      // Upsert newly published episodes in their resolved slots
      for (const ep of normalizedList) {
        const epSeason = Math.max(1, Number(ep.seasonNumber) || 1);
        const epNum = Math.max(1, Number(ep.episodeNumber) || 1);
        const seqKey = `s${epSeason}e${epNum}`;
        mergedMap.set(seqKey, ep);
      }

      mergedSorted = Array.from(mergedMap.values()).sort(
        (a, b) =>
          (Number(a.seasonNumber) || 1) - (Number(b.seasonNumber) || 1) ||
          (Number(a.episodeNumber) || 0) - (Number(b.episodeNumber) || 0)
      );
      mergedTotalEpisodes = mergedSorted.length;
      mergedMaxSeason = mergedSorted.reduce((m, e) => Math.max(m, Number(e.seasonNumber) || 1), 1);

      if (typeof window !== 'undefined') {
        const cacheKey = `anivora_local_episodes_${parentId}`;
        localStorage.setItem(cacheKey, JSON.stringify(mergedSorted));
        if (parentId.toLowerCase().includes('oggy')) {
          localStorage.setItem('anivora_local_episodes_oggy_and_the_cockroaches_master_series', JSON.stringify(mergedSorted));
        }
        updateLocalParentSeriesEpisodeStats(
          parentId,
          mergedTotalEpisodes,
          mergedMaxSeason,
          mergedSorted[0]?.videoUrl || normalizedList[0]?.videoUrl,
          mergedSorted[0]?.streamType || normalizedList[0]?.streamType,
          false
        );
      }
    }
  } catch {
    // ignore
  }

  for (let bIndex = 0; bIndex < totalBatches; bIndex++) {
    const start = bIndex * chunkSize;
    const end = Math.min(total, start + chunkSize);
    const chunk = normalizedList.slice(start, end);
    const batchNum = bIndex + 1;

    if (onProgress) {
      onProgress({
        currentBatch: batchNum,
        totalBatches,
        savedEpisodes: savedCount,
        totalEpisodes: total,
        percent: Math.round((savedCount / total) * 100),
        statusText: `Uploading batch ${batchNum}/${totalBatches} (${chunk.length} episodes: ${start + 1}–${end} of ${total})...`,
        isRetrying: false,
      });
    }

    let batchSuccess = false;
    let lastError: any = null;

    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const batch = writeBatch(db);
        for (const ep of chunk) {
          const subRef = doc(db, `anime/${ep.animeId}/episodes`, ep.id);
          const rootRef = doc(db, 'episodes', ep.id);
          batch.set(subRef, ep, { merge: true });
          batch.set(rootRef, ep, { merge: true });
        }

        await withTimeout(batch.commit(), 12000);
        batchSuccess = true;
        savedCount += chunk.length;
        break;
      } catch (err: any) {
        lastError = err;
        console.warn(`Batch ${batchNum} attempt ${attempt} warning:`, err);
        if (attempt < 2) {
          if (onProgress) {
            onProgress({
              currentBatch: batchNum,
              totalBatches,
              savedEpisodes: savedCount,
              totalEpisodes: total,
              percent: Math.round((savedCount / total) * 100),
              statusText: `Fast retry on batch ${batchNum}/${totalBatches} (attempt 2/2)...`,
              isRetrying: true,
            });
          }
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      }
    }

    // Fast parallel fallback if batch.commit timed out or failed
    if (!batchSuccess) {
      logFirestoreError(lastError, OperationType.WRITE, `anime/batch-${batchNum}`);
      try {
        const settled = await withTimeout(
          Promise.allSettled(
            chunk.map((ep) =>
              Promise.all([
                setDoc(doc(db, `anime/${ep.animeId}/episodes`, ep.id), ep, { merge: true }),
                setDoc(doc(db, 'episodes', ep.id), ep, { merge: true }),
              ])
            )
          ),
          12000
        );
        const succeededInFallback = settled.filter((r) => r.status === 'fulfilled').length;
        const failedInFallback = chunk.length - succeededInFallback;
        savedCount += succeededInFallback;
        if (failedInFallback > 0) {
          errors.push(`Batch ${batchNum} partial write: ${failedInFallback} episode(s) failed to sync to Firestore.`);
        }
      } catch (singleErr: any) {
        errors.push(`Batch ${batchNum} failed: ${singleErr?.message || lastError?.message || 'Connection timeout'}`);
      }
    }

    if (onProgress) {
      const currentPct = Math.min(100, Math.round((savedCount / total) * 100));
      onProgress({
        currentBatch: batchNum,
        totalBatches,
        savedEpisodes: savedCount,
        totalEpisodes: total,
        percent: currentPct,
        statusText: `Batch ${batchNum}/${totalBatches} saved (${savedCount}/${total} episodes ready).`,
        isRetrying: false,
      });
    }

    if (bIndex < totalBatches - 1) {
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 16)));
    }
  }

  // Sync parent series document metadata & first episode stream (preserving total merged episode count)
  try {
    const firstUrl = mergedSorted[0]?.videoUrl || normalizedList[0]?.videoUrl;
    const firstStreamType = mergedSorted[0]?.streamType || normalizedList[0]?.streamType || 'mp4';
    if (parentId) {
      await withTimeout(
        setDoc(
          doc(db, 'anime', parentId),
          {
            type: 'TV Series',
            totalEpisodes: Math.max(total, mergedTotalEpisodes),
            totalSeasons: mergedMaxSeason,
            updatedAt: new Date().toISOString(),
            ...(firstUrl ? { videoUrl: firstUrl, streamType: firstStreamType } : {}),
          },
          { merge: true }
        ),
        6000
      ).catch(() => {});
    }
  } catch {
    // ignore
  }

  siblingAnimeIdsCache.clear();
  invalidateCatalogCaches();
  if (typeof window !== 'undefined' && parentId) {
    window.dispatchEvent(
      new CustomEvent('anivora-episodes-updated', {
        detail: {
          animeId: parentId,
          siblingIds: allAffectedIds,
          episodes: mergedSorted,
        },
      })
    );
  }

  return {
    success: errors.length === 0,
    savedCount,
    errors,
  };
}

export async function deleteEpisode(animeId: string, episodeId: string): Promise<void> {
  assertVerifiedOwnerForWrite('delete episodes');
  try {
    await withTimeout(
      Promise.all([
        deleteDoc(doc(db, `anime/${animeId}/episodes`, episodeId)),
        deleteDoc(doc(db, 'episodes', episodeId)),
      ]),
      10000
    );
  } catch (err: any) {
    const info = logFirestoreError(err, OperationType.DELETE, `anime/${animeId}/episodes/${episodeId}`);
    throw new Error(err?.message || `Failed to delete episode (${info})`);
  }
}

export type StreamFormatKind =
  | 'mp4'
  | 'hls'
  | 'mega'
  | 'gdrive'
  | 'dropbox'
  | 'telegram'
  | 'youtube'
  | 'stream'
  | 'invalid';

export interface VideoUrlValidationResult {
  valid: boolean;
  format: StreamFormatKind;
  detectedLabel: string;
  normalizedUrl?: string;
  error?: string;
}

// Universal video URL validator supporting MP4, HLS (.m3u8), Mega.nz (#KEY), Google Drive, Dropbox, Telegram, uploaded streams, CDN URLs & YouTube
export function validateVideoUrl(url: string): VideoUrlValidationResult {
  if (!url || !url.trim()) {
    return { valid: false, format: 'invalid', detectedLabel: 'Empty', error: 'Video URL cannot be empty.' };
  }
  const clean = url.trim();

  if (isFakeDemoStreamUrl(clean) || isLegacyInjectedFallbackVideo(clean)) {
    return {
      valid: false,
      format: 'invalid',
      detectedLabel: 'Blocked Demo URL',
      error: 'Demo/test streams (Big Buck Bunny, Mux test streams, etc.) are blocked. Enter a real video stream link.',
    };
  }

  if (isBlockedScraperUrl(clean)) {
    return {
      valid: false,
      format: 'invalid',
      detectedLabel: 'Blocked Host',
      error: 'Discontinued Render servers and third-party scraper embeds (vidsrc.cc, etc.) are disabled. Enter an active direct .mp4, .m3u8, or Google Drive stream link.',
    };
  }

  const lower = clean.toLowerCase();

  // Mega.nz / Mega.io / /api/stream/mega validation with explicit #KEY check
  if (lower.includes('/api/stream/mega') || /mega(?:\.co)?\.(?:nz|io)/i.test(lower)) {
    const megaInfo = parseMegaVideoLink(clean);
    if (!megaInfo) {
      return {
        valid: false,
        format: 'invalid',
        detectedLabel: 'Incomplete MEGA Link',
        error: 'MEGA link is missing its decryption #KEY (use format: https://mega.nz/file/FILE_ID#KEY).',
      };
    }
    return {
      valid: true,
      format: 'mega',
      detectedLabel: 'MEGA Cloud Stream (AES-CTR)',
      normalizedUrl: megaInfo.proxyStreamUrl,
    };
  }

  if (lower.startsWith('blob:') || lower.includes('/api/stream/uploaded-video/')) {
    return {
      valid: true,
      format: 'mp4',
      detectedLabel: 'Uploaded Video Stream (MP4)',
      normalizedUrl: clean,
    };
  }

  if (/^\/?stream\/[^/]+\/[^/\s]+/i.test(clean)) {
    return {
      valid: false,
      format: 'invalid',
      detectedLabel: 'Discontinued Render Path',
      error: 'Legacy relative /stream/ Render paths are discontinued. Paste an active HTTPS .mp4, .m3u8, or Google Drive link.',
    };
  }

  if (!clean.startsWith('http://') && !clean.startsWith('https://') && !clean.startsWith('/api/stream/')) {
    return {
      valid: false,
      format: 'invalid',
      detectedLabel: 'Invalid Protocol',
      error: 'Video URL must start with https://, http://, or /api/stream/',
    };
  }

  if (!clean.startsWith('/api/stream/')) {
    try {
      const parsed = new URL(clean);
      if (!parsed.hostname || parsed.hostname.length < 3 || !parsed.hostname.includes('.')) {
        return { valid: false, format: 'invalid', detectedLabel: 'Invalid Host', error: 'Invalid domain name in video URL.' };
      }
    } catch {
      return { valid: false, format: 'invalid', detectedLabel: 'Malformed URL', error: 'Malformed video URL format.' };
    }
  }

  const sanitized = sanitizeVideoStream(clean);

  if (lower.includes('.m3u8')) {
    return { valid: true, format: 'hls', detectedLabel: 'HLS Adaptive Stream (.m3u8)', normalizedUrl: sanitized.videoUrl || clean };
  }
  if (/(?:drive|docs)\.google\.com|drive\.usercontent\.google\.com/i.test(lower)) {
    return { valid: true, format: 'gdrive', detectedLabel: 'Google Drive Direct Stream', normalizedUrl: sanitized.videoUrl || clean };
  }
  if (lower.includes('dropbox.com') || lower.includes('dl.dropboxusercontent.com')) {
    return { valid: true, format: 'dropbox', detectedLabel: 'Dropbox Direct Video', normalizedUrl: sanitized.videoUrl || clean };
  }
  if (/(?:t\.me|telegram\.me)\//i.test(lower)) {
    return { valid: true, format: 'telegram', detectedLabel: 'Telegram Direct Stream', normalizedUrl: clean };
  }
  if (isYoutubeUrl(clean)) {
    return { valid: true, format: 'youtube', detectedLabel: 'YouTube Video / Trailer', normalizedUrl: sanitized.videoUrl || clean };
  }
  if (/\.(?:mp4|webm|mkv|mov|m4v|ts)(?:[?#]|$)/i.test(lower)) {
    return { valid: true, format: 'mp4', detectedLabel: 'Direct Video File (MP4/MKV/WebM)', normalizedUrl: clean };
  }
  return { valid: true, format: 'stream', detectedLabel: 'Direct HTTP(S) CDN Stream', normalizedUrl: clean };
}

// 5. Movies (Real-time Firestore 'movies' collection)
export async function getMovies(forceRefresh: boolean = false): Promise<Movie[]> {
  migrateAndCleanClientCatalogCaches(false);

  if (!forceRefresh && moviesCache && Date.now() - moviesCache.ts < FIRESTORE_CACHE_TTL_MS) {
    return moviesCache.data;
  }
  if (!forceRefresh && moviesInFlight) {
    return moviesInFlight;
  }

  moviesInFlight = (async () => {
    const deletedIds = readDeletedIds();
    const movieMap = new Map<string, Movie>();
    const seenTitleKeys = new Set<string>();

    // 1. Query full Firestore 'movie_overrides' and 'movies' collections (overrides take highest priority)
    const remoteDocs: Movie[] = [];
    try {
      const [overridesSnap, querySnapshot] = await Promise.all([
        withTimeout(getDocs(collection(db, 'movie_overrides')), 6000).catch(() => null),
        withTimeout(getDocs(collection(db, 'movies')), 10000),
      ]);
      const processSnap = (snap: any) => {
        if (!snap) return;
        snap.forEach((docSnap: any) => {
          const data = docSnap.data() as Record<string, any>;
          if (deletedIds.has(docSnap.id) || isNSFWOrInappropriateItem({ id: docSnap.id, ...data })) return;
          const rawTitleKey = normalizeTitleComparisonKey(data?.title || data?.name, docSnap.id).replace(/\s+hindi$/i, '').trim();
          if (rawTitleKey && deletedIds.has(`title:${rawTitleKey}`)) return;
          if (isEmptyPosterOrSeedDoc(docSnap.id, data)) {
            if (isMalformedJsonFragmentTitle(data?.title || data?.name || docSnap.id) && isCurrentUserVerifiedAdmin(auth.currentUser)) {
              void deleteDoc(doc(db, 'movies', docSnap.id)).catch(() => {});
            }
            return;
          }
          const normalized = normalizeRawMovieDoc(docSnap.id, data);
          if (
            normalized &&
            !isFakeDemoStreamUrl(normalized.videoUrl) &&
            !isLegacyInjectedFallbackVideo(normalized.videoUrl) &&
            !normalized.id.startsWith('yt-') &&
            (normalized as any).source !== 'youtube-official'
          ) {
            if (!movieMap.has(normalized.id)) {
              remoteDocs.push(normalized);
              movieMap.set(normalized.id, normalized);
              if (rawTitleKey) seenTitleKeys.add(rawTitleKey);
            }
          }
        });
      };
      processSnap(overridesSnap);
      processSnap(querySnapshot);
    } catch (err) {
      logFirestoreError(err, OperationType.LIST, 'movies');
    }

    const firestoreMovieIds = new Set(remoteDocs.map((d) => d.id));

    // 2. Merge locally stored movies (Firestore docs win unless Firestore is missing that doc or its stream URL)
    try {
      const c1 = localStorage.getItem(CUSTOM_MOVIES_KEY);
      const c2 = localStorage.getItem(LEGACY_CATALOG_KEY);
      const list1 = c1 ? JSON.parse(c1) : [];
      const list2 = c2 ? JSON.parse(c2) : [];
      for (const m of [...(Array.isArray(list1) ? list1 : []), ...(Array.isArray(list2) ? list2 : [])]) {
        if (!m?.id || deletedIds.has(m.id) || isEmptyPosterOrSeedDoc(m.id, m)) continue;
        const tKey = normalizeTitleComparisonKey(m.title, m.id).replace(/\s+hindi$/i, '').trim();
        if (tKey && deletedIds.has(`title:${tKey}`)) continue;
        if (isFakeDemoStreamUrl(m.videoUrl) || isLegacyInjectedFallbackVideo(m.videoUrl)) continue;
        const existing = movieMap.get(m.id);
        const isInFirestore = firestoreMovieIds.has(m.id);
        const localTime = Math.max(getTimestampMs(m.updatedAt), getTimestampMs(m.createdAt));
        const existingTime = existing ? Math.max(getTimestampMs(existing.updatedAt), getTimestampMs(existing.createdAt)) : -1;
        const normalized = normalizeRawMovieDoc(m.id, m);
        if (!normalized) continue;
        if (!existing) {
          movieMap.set(normalized.id, normalized);
          if (tKey) seenTitleKeys.add(tKey);
        } else {
          const localHasStream = Boolean(normalized.videoUrl && !isFakeDemoStreamUrl(normalized.videoUrl));
          const existingHasStream = Boolean(existing.videoUrl && !isFakeDemoStreamUrl(existing.videoUrl));
          const preferLocal =
            (localHasStream && !existingHasStream) ||
            (!isInFirestore && localTime > existingTime && (localHasStream || !existingHasStream));
          const primary = preferLocal ? normalized : existing;
          const secondary = preferLocal ? existing : normalized;
          movieMap.set(normalized.id, {
            ...secondary,
            ...primary,
            videoUrl: primary.videoUrl || secondary.videoUrl || '',
            streamType: primary.videoUrl ? primary.streamType : secondary.streamType || primary.streamType,
            servers: (primary.servers && primary.servers.length > 0) ? primary.servers : secondary.servers,
            posterUrl: primary.posterUrl || secondary.posterUrl || '',
            bannerUrl: primary.bannerUrl || secondary.bannerUrl || '',
          });
          if (tKey) seenTitleKeys.add(tKey);
        }
      }
    } catch {
      // ignore local parse errors
    }

    // 3. Curated Classic Movies Fallback (fills missing IDs AND backfills missing streams on matching titles)
    const movieTitleIdMap = new Map<string, string>();
    movieMap.forEach((mv, idKey) => {
      const tk = normalizeTitleComparisonKey(mv.title, mv.id).replace(/\s+hindi$/i, '').trim();
      if (tk && !movieTitleIdMap.has(tk)) movieTitleIdMap.set(tk, idKey);
    });
    for (const fb of USER_FIRESTORE_MOVIES_FALLBACK) {
      if (!fb.id || deletedIds.has(fb.id)) continue;
      const tKey = normalizeTitleComparisonKey(fb.data.title, fb.id).replace(/\s+hindi$/i, '').trim();
      if (tKey && deletedIds.has(`title:${tKey}`)) continue;
      const normalized = normalizeRawMovieDoc(fb.id, fb.data);
      if (!normalized) continue;
      const existingIdByTitle = !movieMap.has(normalized.id) && tKey ? movieTitleIdMap.get(tKey) : undefined;
      const existing = movieMap.get(normalized.id) || (existingIdByTitle ? movieMap.get(existingIdByTitle) : undefined);
      if (existing) {
        const isCuratedOverride =
          CURATED_ARCHIVE_STREAM_FIX_TMDB_IDS.has(Number(normalized.tmdbId) || 0) &&
          isMalformedNonIaArchiveStreamForCurated(existing.videoUrl, normalized.tmdbId);
        if ((!hasPlayableDirectStream(existing) || isCuratedOverride) && hasPlayableDirectStream(normalized)) {
          movieMap.set(existing.id, {
            ...existing,
            tmdbId: normalized.tmdbId || existing.tmdbId,
            videoUrl: normalized.videoUrl || existing.videoUrl || '',
            streamType: normalized.streamType || existing.streamType,
            servers: normalized.servers && normalized.servers.length > 0 ? normalized.servers : existing.servers,
          });
        }
        continue;
      }
      movieMap.set(normalized.id, normalized);
      if (tKey) {
        seenTitleKeys.add(tKey);
        movieTitleIdMap.set(tKey, normalized.id);
      }
    }

    // 4. 3,230+ Unique Real TMDB Movies (Hindi/Bollywood, Hollywood/English, Anime films)
    const seenPosterKeys = new Set<string>();
    movieMap.forEach((m) => {
      const pk = normalizePosterComparisonKey(m.posterUrl);
      if (pk) seenPosterKeys.add(pk);
    });
    for (const seedMovie of getMegaCatalogSeedMovies()) {
      if (!seedMovie?.id || deletedIds.has(seedMovie.id) || movieMap.has(seedMovie.id)) continue;
      const tKey = normalizeTitleComparisonKey(seedMovie.title, seedMovie.id).replace(/\s+hindi$/i, '').trim();
      if (tKey && (deletedIds.has(`title:${tKey}`) || seenTitleKeys.has(tKey))) continue;
      const pKey = normalizePosterComparisonKey(seedMovie.posterUrl);
      if (pKey && seenPosterKeys.has(pKey)) continue;
      movieMap.set(seedMovie.id, seedMovie);
      if (tKey) seenTitleKeys.add(tKey);
      if (pKey) seenPosterKeys.add(pKey);
    }

    const sortedRaw = sortLiveItemsNewestFirst(
      Array.from(movieMap.values()).filter(
        (it) => !it.id.startsWith('yt-') && (it as any).source !== 'youtube-official'
      )
    ).map((item) => {
      if ((item as any).isPreCleanedSeed) return item;
      const { videoUrl, streamType } = sanitizeVideoStream(
        item.videoUrl,
        item.streamType,
        item.id || item.title,
        isStrictAnimeItem(item)
      );
      return {
        ...item,
        title: item.title || item.id,
        videoUrl,
        streamType,
      };
    });

    const sorted = sanitizeCorruptedRepeatedPosters(sortedRaw);

    upsertPersistentList(
      CUSTOM_MOVIES_KEY,
      sorted.filter((m) => !(m as any).isPreCleanedSeed),
      false
    );

    moviesCache = { data: sorted, ts: Date.now() };
    return sorted;
  })().finally(() => {
    moviesInFlight = null;
  });

  return moviesInFlight;
}

const moviesRealtimeSubscribers = new Set<(movies: Movie[]) => void>();
let moviesRealtimeLatest: Movie[] | null = null;
let moviesRealtimeUnsubOverrides: (() => void) | null = null;
let moviesRealtimeUnsubPrimary: (() => void) | null = null;
let moviesRealtimeTeardownTimer: ReturnType<typeof setTimeout> | null = null;
let moviesRealtimeOverrideDocs: Array<{ id: string; data: Record<string, any> }> = [];
let moviesRealtimePrimaryDocs: Array<{ id: string; data: Record<string, any> }> = [];
const moviesRealtimeSecondaryDocs: Array<{ id: string; data: Record<string, any> }> = [];

function emitCombinedMoviesRealtime(): void {
  const deletedIds = readDeletedIds();
  const movieMap = new Map<string, Movie>();
  const seenTitleKeys = new Set<string>();

  const addDoc = (docId: string, data: Record<string, any>) => {
    if (!docId || deletedIds.has(docId)) return;
    const tKey = normalizeTitleComparisonKey(data?.title || data?.name, docId).replace(/\s+hindi$/i, '').trim();
    if (tKey && (deletedIds.has(`title:${tKey}`) || seenTitleKeys.has(tKey))) return;
    const normalized = normalizeRawMovieDoc(docId, data);
    if (normalized && !isFakeDemoStreamUrl(normalized.videoUrl) && !movieMap.has(normalized.id)) {
      movieMap.set(normalized.id, normalized);
      if (tKey) seenTitleKeys.add(tKey);
    }
  };

  for (const d of moviesRealtimeOverrideDocs) addDoc(d.id, d.data);
  for (const d of moviesRealtimeSecondaryDocs) addDoc(d.id, d.data);
  for (const d of moviesRealtimePrimaryDocs) addDoc(d.id, d.data);

  try {
    const c1 = localStorage.getItem(CUSTOM_MOVIES_KEY);
    if (c1) {
      const parsed = JSON.parse(c1);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item?.id && !deletedIds.has(item.id)) addDoc(item.id, item);
        }
      }
    }
  } catch {
    // ignore local storage parse error
  }

  const rtTitleIdMap = new Map<string, string>();
  movieMap.forEach((mv, idKey) => {
    const tk = normalizeTitleComparisonKey(mv.title, mv.id).replace(/\s+hindi$/i, '').trim();
    if (tk && !rtTitleIdMap.has(tk)) rtTitleIdMap.set(tk, idKey);
  });
  for (const fb of USER_FIRESTORE_MOVIES_FALLBACK) {
    if (!fb.id || deletedIds.has(fb.id)) continue;
    const tKey = normalizeTitleComparisonKey(fb.data.title, fb.id).replace(/\s+hindi$/i, '').trim();
    if (tKey && deletedIds.has(`title:${tKey}`)) continue;
    const normalized = normalizeRawMovieDoc(fb.id, fb.data);
    if (!normalized || isFakeDemoStreamUrl(normalized.videoUrl)) continue;
    const existingIdByTitle = !movieMap.has(normalized.id) && tKey ? rtTitleIdMap.get(tKey) : undefined;
    const existing = movieMap.get(normalized.id) || (existingIdByTitle ? movieMap.get(existingIdByTitle) : undefined);
    if (existing) {
      const isCuratedOverride =
        CURATED_ARCHIVE_STREAM_FIX_TMDB_IDS.has(Number(normalized.tmdbId) || 0) &&
        isMalformedNonIaArchiveStreamForCurated(existing.videoUrl, normalized.tmdbId);
      if ((!hasPlayableDirectStream(existing) || isCuratedOverride) && hasPlayableDirectStream(normalized)) {
        movieMap.set(existing.id, {
          ...existing,
          tmdbId: normalized.tmdbId || existing.tmdbId,
          videoUrl: normalized.videoUrl || existing.videoUrl || '',
          streamType: normalized.streamType || existing.streamType,
          servers: normalized.servers && normalized.servers.length > 0 ? normalized.servers : existing.servers,
        });
      }
      continue;
    }
    movieMap.set(normalized.id, normalized);
    if (tKey) {
      seenTitleKeys.add(tKey);
      rtTitleIdMap.set(tKey, normalized.id);
    }
  }

  const seenPosterKeys = new Set<string>();
  movieMap.forEach((m) => {
    const pk = normalizePosterComparisonKey(m.posterUrl);
    if (pk) seenPosterKeys.add(pk);
  });
  for (const seedMovie of getMegaCatalogSeedMovies()) {
    if (!seedMovie?.id || deletedIds.has(seedMovie.id) || movieMap.has(seedMovie.id)) continue;
    const tKey = normalizeTitleComparisonKey(seedMovie.title, seedMovie.id).replace(/\s+hindi$/i, '').trim();
    if (tKey && (deletedIds.has(`title:${tKey}`) || seenTitleKeys.has(tKey))) continue;
    const pKey = normalizePosterComparisonKey(seedMovie.posterUrl);
    if (pKey && seenPosterKeys.has(pKey)) continue;
    movieMap.set(seedMovie.id, seedMovie);
    if (tKey) seenTitleKeys.add(tKey);
    if (pKey) seenPosterKeys.add(pKey);
  }

  const sorted = sanitizeCorruptedRepeatedPosters(sortLiveItemsNewestFirst(Array.from(movieMap.values())));
  upsertPersistentList(
    CUSTOM_MOVIES_KEY,
    sorted.filter((m) => !(m as any).isPreCleanedSeed),
    false
  );
  moviesCache = { data: sorted, ts: Date.now() };
  catalogCache = null;
  moviesRealtimeLatest = sorted;
  moviesRealtimeSubscribers.forEach((cb) => cb(sorted));
}

function ensureMoviesRealtimeListeners(): void {
  if (moviesRealtimeTeardownTimer) {
    clearTimeout(moviesRealtimeTeardownTimer);
    moviesRealtimeTeardownTimer = null;
  }
  if (!moviesRealtimeUnsubOverrides) {
    try {
      moviesRealtimeUnsubOverrides = onSnapshot(
        collection(db, 'movie_overrides'),
        (snapshot) => {
          const docs: Array<{ id: string; data: Record<string, any> }> = [];
          snapshot.forEach((docSnap) => {
            docs.push({ id: docSnap.id, data: docSnap.data() as Record<string, any> });
          });
          moviesRealtimeOverrideDocs = docs;
          emitCombinedMoviesRealtime();
        },
        () => {}
      );
    } catch {
      // Non-blocking overrides listener fallback
    }
  }
  if (!moviesRealtimeUnsubPrimary) {
    try {
      moviesRealtimeUnsubPrimary = onSnapshot(
        collection(db, 'movies'),
        (snapshot) => {
          const docs: Array<{ id: string; data: Record<string, any> }> = [];
          snapshot.forEach((docSnap) => {
            docs.push({ id: docSnap.id, data: docSnap.data() as Record<string, any> });
          });
          moviesRealtimePrimaryDocs = docs;
          emitCombinedMoviesRealtime();
        },
        (err) => {
          logFirestoreError(err, OperationType.LIST, 'movies');
          emitCombinedMoviesRealtime();
        }
      );
    } catch {
      // Non-blocking primary movies realtime listener fallback
    }
  }
}

export function subscribeToMoviesRealtime(onUpdate: (movies: Movie[]) => void): () => void {
  moviesRealtimeSubscribers.add(onUpdate);
  if (moviesRealtimeLatest) {
    onUpdate(moviesRealtimeLatest);
  }
  ensureMoviesRealtimeListeners();

  return () => {
    moviesRealtimeSubscribers.delete(onUpdate);
    if (moviesRealtimeSubscribers.size > 0) return;
    if (moviesRealtimeTeardownTimer) clearTimeout(moviesRealtimeTeardownTimer);
    moviesRealtimeTeardownTimer = setTimeout(() => {
      if (moviesRealtimeSubscribers.size > 0) return;
      moviesRealtimeUnsubOverrides?.();
      moviesRealtimeUnsubPrimary?.();
      moviesRealtimeUnsubOverrides = null;
      moviesRealtimeUnsubPrimary = null;
      moviesRealtimeTeardownTimer = null;
    }, 1500);
  };
}

/**
 * Real-time catalog listener watching BOTH 'anime' and 'movies'.
 * Invalidates local TTL caches and triggers Homepage refresh immediately on any Admin or DB change.
 */
const catalogRealtimeSubscribers = new Set<() => void>();
let catalogRealtimeUnsubAnime: (() => void) | null = null;
let catalogRealtimeUnsubMovies: (() => void) | null = null;
let catalogRealtimeDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let catalogRealtimeTeardownTimer: ReturnType<typeof setTimeout> | null = null;

function triggerSharedCatalogRefresh(): void {
  if (catalogRealtimeDebounceTimer) clearTimeout(catalogRealtimeDebounceTimer);
  catalogRealtimeDebounceTimer = setTimeout(() => {
    catalogRealtimeDebounceTimer = null;
    invalidateCatalogCaches();
    catalogRealtimeSubscribers.forEach((cb) => cb());
  }, 100);
}

function ensureCatalogRealtimeListeners(): void {
  if (catalogRealtimeTeardownTimer) {
    clearTimeout(catalogRealtimeTeardownTimer);
    catalogRealtimeTeardownTimer = null;
  }
  if (!catalogRealtimeUnsubAnime) {
    try {
      catalogRealtimeUnsubAnime = onSnapshot(
        collection(db, 'anime'),
        (snapshot) => {
          const docs: Anime[] = [];
          const currentDeleted = readDeletedIds();
          snapshot.forEach((docSnap) => {
            const data = docSnap.data() as Record<string, any>;
            if (docSnap.id && !currentDeleted.has(docSnap.id) && !isEmptyPosterOrSeedDoc(docSnap.id, data)) {
              docs.push({ ...(data as Anime), id: docSnap.id });
            }
          });
          const cleanDocs = deduplicateAnimeList(docs);
          if (cleanDocs.length > 0) {
            upsertPersistentList(PERSISTENT_ANIME_KEY, cleanDocs, false);
          }
          triggerSharedCatalogRefresh();
        },
        (err) => {
          logFirestoreError(err, OperationType.LIST, 'anime');
        }
      );
    } catch {
      // Non-blocking realtime anime listener fallback
    }
  }
  if (!catalogRealtimeUnsubMovies) {
    try {
      catalogRealtimeUnsubMovies = onSnapshot(
        collection(db, 'movies'),
        (snapshot) => {
          const movieDocs: Movie[] = [];
          const currentDeleted = readDeletedIds();
          snapshot.forEach((docSnap) => {
            const data = docSnap.data() as Record<string, any>;
            if (docSnap.id && !currentDeleted.has(docSnap.id) && !isEmptyPosterOrSeedDoc(docSnap.id, data)) {
              const norm = normalizeRawMovieDoc(docSnap.id, data);
              if (norm) movieDocs.push(norm);
            }
          });
          if (movieDocs.length > 0) {
            upsertPersistentList(CUSTOM_MOVIES_KEY, movieDocs, false);
          }
          triggerSharedCatalogRefresh();
        },
        (err) => {
          logFirestoreError(err, OperationType.LIST, 'movies');
        }
      );
    } catch {
      // Non-blocking realtime movies listener fallback
    }
  }
}

export function subscribeToCatalogRealtime(onUpdate: () => void): () => void {
  catalogRealtimeSubscribers.add(onUpdate);
  ensureCatalogRealtimeListeners();

  return () => {
    catalogRealtimeSubscribers.delete(onUpdate);
    if (catalogRealtimeSubscribers.size > 0) return;
    if (catalogRealtimeTeardownTimer) clearTimeout(catalogRealtimeTeardownTimer);
    catalogRealtimeTeardownTimer = setTimeout(() => {
      if (catalogRealtimeSubscribers.size > 0) return;
      if (catalogRealtimeDebounceTimer) {
        clearTimeout(catalogRealtimeDebounceTimer);
        catalogRealtimeDebounceTimer = null;
      }
      catalogRealtimeUnsubAnime?.();
      catalogRealtimeUnsubMovies?.();
      catalogRealtimeUnsubAnime = null;
      catalogRealtimeUnsubMovies = null;
      catalogRealtimeTeardownTimer = null;
    }, 1500);
  };
}

export async function purgeEmptyPosterDocsFromFirestore(): Promise<{ deletedCount: number }> {
  return { deletedCount: 0 };
}

export async function fetchMovieVideoUrlFromFirestore(
  movieId: string,
  movieTitle?: string,
  options?: {
    tmdbId?: number;
    imdbId?: string;
    releaseYear?: number;
    forceRefresh?: boolean;
  }
): Promise<string | null> {
  const cleanId = String(movieId || '').trim().toLowerCase();
  const cleanTitle = String(movieTitle || '').trim().toLowerCase();
  const normCleanTitle = cleanTitle.replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9]/g, '');
  const rawId = String(movieId || '').trim();
  const targetTmdbId =
    Number(options?.tmdbId) > 0
      ? Number(options?.tmdbId)
      : (() => {
          const m = rawId.match(/^(?:tmdb|tmdb_auto|ext)[-_](\d+)$/i);
          return m?.[1] ? Number(m[1]) : 0;
        })();
  const targetImdbId = String(options?.imdbId || '').trim().toLowerCase();
  const cacheKey = `${cleanId}|${targetTmdbId}|${targetImdbId}|${normCleanTitle}`;

  if (!options?.forceRefresh) {
    const cached = movieStreamUrlCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.url;
    }
    if (cached) movieStreamUrlCache.delete(cacheKey);
  }

  const cacheAndReturn = (url: string | null): string | null => {
    movieStreamUrlCache.set(cacheKey, {
      url,
      expiresAt: Date.now() + (url ? MOVIE_STREAM_URL_CACHE_TTL_MS : 60_000),
    });
    return url;
  };

  const extractUrlFromRecord = (rec: any): string => {
    if (!rec || typeof rec !== 'object') return '';
    const srvUrl = Array.isArray(rec.servers)
      ? rec.servers.find((s: any) => s && typeof s.url === 'string' && s.url.trim())?.url
      : '';
    const raw =
      rec.videoUrl ||
      rec.video_url ||
      rec.streamUrl ||
      rec.stream_url ||
      rec.movieUrl ||
      rec.url ||
      srvUrl ||
      '';
    if (
      typeof raw !== 'string' ||
      !raw.trim() ||
      isFakeDemoStreamUrl(raw) ||
      isLegacyInjectedFallbackVideo(raw) ||
      isBlockedScraperUrl(raw) ||
      isContaminatedSharedStreamUrl(raw)
    ) {
      return '';
    }
    const { videoUrl } = sanitizeVideoStream(raw.trim(), rec.streamType);
    return videoUrl || '';
  };

  const targetYear = Number(options?.releaseYear) || 0;

  const isRecordSeriesType = (rec: any): boolean => {
    const t = String(rec?.type || '').trim().toLowerCase();
    const recId = String(rec?.id || '').trim().toLowerCase();
    return (
      t === 'tv series' ||
      t === 'series' ||
      t === 'tv' ||
      t === 'web series' ||
      recId.startsWith('tmdb-tv-') ||
      recId.startsWith('series-')
    );
  };

  const recordMatchesTarget = (rec: any, docId?: string): boolean => {
    if (!rec || typeof rec !== 'object') return false;
    if (isRecordSeriesType(rec)) return false;

    const recDocId = String(docId || rec.id || '').trim().toLowerCase();
    const recFieldId = String(rec.id || '').trim().toLowerCase();
    const recTmdb = Number(rec.tmdbId) || 0;
    const recImdb = String(rec.imdbId || '').trim().toLowerCase();
    const recYear = Number(rec.releaseYear) || 0;

    // Hard-reject any record whose TMDB ID or IMDb ID explicitly disagrees with the clicked movie
    if (targetTmdbId > 0 && recTmdb > 0 && recTmdb !== targetTmdbId) return false;
    if (targetImdbId && recImdb && recImdb !== targetImdbId) return false;

    if (cleanId && (recDocId === cleanId || recFieldId === cleanId)) return true;
    if (targetTmdbId > 0 && recTmdb === targetTmdbId) return true;
    if (targetImdbId && recImdb && recImdb === targetImdbId) return true;

    // Title fallback is ONLY allowed when release years agree (prevents 1931/1984/1994 originals from hijacking 2026 remakes)
    if (targetYear > 1920 && recYear > 1920 && Math.abs(recYear - targetYear) > 1) {
      return false;
    }
    if (targetTmdbId > 0 && targetYear > 1920 && recYear <= 1920) {
      return false;
    }
    const recTitle = String(rec.title || rec.name || '').trim().toLowerCase();
    if (cleanTitle && recTitle === cleanTitle) return true;
    const recNorm = recTitle.replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9]/g, '');
    if (normCleanTitle && recNorm && recNorm === normCleanTitle) return true;
    return false;
  };

  // 0. Curated verified Archive.org fast-start MP4 fast-path for Godzilla x Kong (823464) & The Amazing Spider-Man (1930)
  const curatedStreamFix = findCuratedStreamFixEntry({
    id: rawId,
    tmdbId: targetTmdbId || undefined,
    title: movieTitle,
  });
  const curatedFixTmdbId = Number(curatedStreamFix?.data?.tmdbId) || 0;

  // 1. Check local persistent Admin movie caches first for 0ms resolution (strict movie/non-anime match only)
  if (typeof window !== 'undefined') {
    try {
      for (const storageKey of [CUSTOM_MOVIES_KEY, PERSISTENT_ANIME_KEY, LEGACY_CATALOG_KEY]) {
        const rawList = localStorage.getItem(storageKey);
        if (!rawList) continue;
        const list = JSON.parse(rawList);
        if (!Array.isArray(list)) continue;
        const localHit = list.find((m: any) => !isStrictAnimeItem(m) && recordMatchesTarget(m));
        const hitUrl = extractUrlFromRecord(localHit);
        if (hitUrl && !isMalformedNonIaArchiveStreamForCurated(hitUrl, curatedFixTmdbId)) {
          return cacheAndReturn(hitUrl);
        }
      }
    } catch {
      // ignore local read errors
    }
  }

  if (curatedStreamFix?.data?.videoUrl) {
    return cacheAndReturn(curatedStreamFix.data.videoUrl);
  }

  // 1b. Fast O(1) lookup for deterministic curated seed library items (by ID, TMDB ID, or normalized title)
  const seedHit = getMegaSeedItemById(rawId);
  if (
    seedHit?.videoUrl &&
    !isStrictAnimeItem(seedHit) &&
    recordMatchesTarget(seedHit, seedHit.id) &&
    !isContaminatedSharedStreamUrl(seedHit.videoUrl) &&
    !isFakeDemoStreamUrl(seedHit.videoUrl)
  ) {
    return cacheAndReturn(seedHit.videoUrl);
  }

  // 2. Direct document fetch across movies and anime collections (by rawId AND canonical tmdb-{tmdbId} doc IDs)
  try {
    const candidateDocIds = Array.from(
      new Set(
        [
          rawId,
          targetTmdbId > 0 ? `tmdb-${targetTmdbId}` : '',
          targetTmdbId > 0 ? `tmdb_auto_${targetTmdbId}` : '',
        ].filter(Boolean)
      )
    );
    // Check verified bundled Archive.org direct-MP4 index (0ms in-memory map) before network queries
    try {
      const expQuickMatch = await findVerifiedExpandedStreamMatch({
        id: rawId,
        tmdbId: targetTmdbId || undefined,
        imdbId: targetImdbId || undefined,
        title: movieTitle,
        releaseYear: options?.releaseYear,
      });
      if (expQuickMatch?.videoUrl && !isContaminatedSharedStreamUrl(expQuickMatch.videoUrl)) {
        return cacheAndReturn(expQuickMatch.videoUrl);
      }
    } catch {
      // ignore expanded stream lookup errors
    }

    const directSnaps = await Promise.all(
      candidateDocIds.flatMap((docId) => [
        withTimeout(getDoc(doc(db, 'movie_overrides', docId)), 1200).catch(() => null),
        withTimeout(getDoc(doc(db, 'movies', docId)), 1200).catch(() => null),
        withTimeout(getDoc(doc(db, 'anime', docId)), 1200).catch(() => null),
      ])
    );

    for (const snap of directSnaps) {
      if (snap?.exists()) {
        const data = snap.data();
        if (isStrictAnimeItem(data) || !recordMatchesTarget(data, snap.id)) continue;
        const directUrl = extractUrlFromRecord(data);
        if (directUrl) return cacheAndReturn(directUrl);
      }
    }

    // Check companion `{id}-full` movie episode doc if Admin attached stream inside episodes subcollection
    if (rawId) {
      const [subEpSnap, rootEpSnap] = await Promise.all([
        withTimeout(getDoc(doc(db, `anime/${rawId}/episodes`, `${rawId}-full`)), 1000).catch(() => null),
        withTimeout(getDoc(doc(db, 'episodes', `${rawId}-full`)), 1000).catch(() => null),
      ]);
      for (const epSnap of [subEpSnap, rootEpSnap]) {
        if (epSnap?.exists()) {
          const epUrl = extractUrlFromRecord(epSnap.data());
          if (epUrl) return cacheAndReturn(epUrl);
        }
      }
    }
  } catch {
    // ignore direct getDoc error
  }

  // 3. Query full Firestore 'movies' and 'anime' collections by ID, TMDB ID, IMDb ID, or exact normalized title (fast 1200ms cap)
  try {
    const [overrideSnap, movieSnap, animeSnap] = await Promise.all([
      withTimeout(getDocs(collection(db, 'movie_overrides')), 1200).catch(() => null),
      withTimeout(getDocs(collection(db, 'movies')), 1200).catch(() => null),
      withTimeout(getDocs(collection(db, 'anime')), 1200).catch(() => null),
    ]);

    let matchedUrl: string | null = null;
    const inspectDocs = (snap: any) => {
      if (!snap || snap.empty) return;
      snap.forEach((docSnap: any) => {
        if (matchedUrl) return;
        const data = docSnap.data() as Record<string, any>;
        if (isEmptyPosterOrSeedDoc(docSnap.id, data) || isStrictAnimeItem(data)) return;
        const candidateUrl = extractUrlFromRecord(data);
        if (!candidateUrl) return;
        if (recordMatchesTarget(data, docSnap.id)) {
          matchedUrl = candidateUrl;
        }
      });
    };

    inspectDocs(overrideSnap);
    if (matchedUrl) return cacheAndReturn(matchedUrl);
    inspectDocs(movieSnap);
    if (matchedUrl) return cacheAndReturn(matchedUrl);
    inspectDocs(animeSnap);
    if (matchedUrl) return cacheAndReturn(matchedUrl);
  } catch (err) {
    logFirestoreError(err, OperationType.LIST, 'movies/anime');
  }

  // 4. Fallback to built-in verified movie items (ID, TMDB ID, or exact normalized title match)
  const fbMovie = USER_FIRESTORE_MOVIES_FALLBACK.find((item) =>
    recordMatchesTarget(item.data, item.id)
  );
  if (
    fbMovie?.data?.videoUrl &&
    !isContaminatedSharedStreamUrl(fbMovie.data.videoUrl) &&
    !isFakeDemoStreamUrl(fbMovie.data.videoUrl)
  ) {
    return cacheAndReturn(fbMovie.data.videoUrl);
  }

  // 5. Fallback to curated mega-catalog seed movie entries (ID, TMDB ID, or normalized title)
  const seedMatch = getMegaCatalogSeedAllItems().find(
    (item) => !isStrictAnimeItem(item) && recordMatchesTarget(item, item.id)
  );
  if (
    seedMatch?.videoUrl &&
    !isContaminatedSharedStreamUrl(seedMatch.videoUrl) &&
    !isFakeDemoStreamUrl(seedMatch.videoUrl)
  ) {
    return cacheAndReturn(seedMatch.videoUrl);
  }

  // 6. Fallback to verified bundled Archive.org direct-MP4 index (/public/data/expanded-movies-catalog.json)
  try {
    const expMatch = await findVerifiedExpandedStreamMatch({
      id: rawId,
      tmdbId: targetTmdbId || undefined,
      imdbId: targetImdbId || undefined,
      title: movieTitle,
      releaseYear: options?.releaseYear,
    });
    if (expMatch?.videoUrl && !isContaminatedSharedStreamUrl(expMatch.videoUrl)) {
      return cacheAndReturn(expMatch.videoUrl);
    }
  } catch {
    // ignore expanded stream lookup errors
  }

  return cacheAndReturn(null);
}

export async function saveMovie(movie: Movie): Promise<{ success: boolean; firestoreSynced: boolean; error?: string; movie?: Movie }> {
  if (!isCurrentUserVerifiedAdmin(auth.currentUser)) {
    return {
      success: false,
      firestoreSynced: false,
      error: 'Admin authentication required: Please sign in with a verified Admin account to publish or update movies permanently in Firestore.',
    };
  }

  invalidateCatalogCaches();

  // Duplicate movie protection: reuse existing matching ID if same title + releaseYear already exists
  let targetMovie = movie;
  // If editing an existing movie with an ID, keep that ID. Otherwise check if title/year already exists to overwrite seamlessly.
  if (!movie.id || movie.id.startsWith('temp_') || movie.id.startsWith('movie-')) {
    try {
      const normalizedTitle = movie.title.trim().toLowerCase();
      const cachedRaw = localStorage.getItem(CUSTOM_MOVIES_KEY);
      if (cachedRaw) {
        const existingList: Movie[] = JSON.parse(cachedRaw);
        const duplicateByTitleYear = existingList.find(
          (m) =>
            m.title.trim().toLowerCase() === normalizedTitle &&
            Number(m.releaseYear) === Number(movie.releaseYear)
        );
        if (duplicateByTitleYear) {
          targetMovie = {
            ...movie,
            id: duplicateByTitleYear.id,
            createdAt: duplicateByTitleYear.createdAt || movie.createdAt,
          };
        }
      }
    } catch {
      // non-fatal local check
    }
  }

  let cleanMovie: Movie;
  let companionAnime: Anime;
  let movieEpisode: Episode;

  try {
    cleanMovie = validateAndNormalizeMovie(targetMovie);
    companionAnime = validateAndNormalizeAnime({
      id: cleanMovie.id,
      title: cleanMovie.title,
      description: cleanMovie.description,
      posterUrl: cleanMovie.posterUrl,
      bannerUrl: cleanMovie.bannerUrl,
      rating: cleanMovie.rating,
      releaseYear: cleanMovie.releaseYear,
      genres: cleanMovie.genres,
      category: cleanMovie.category,
      originalLanguage: cleanMovie.originalLanguage,
      totalSeasons: 1,
      totalEpisodes: 1,
      audioLanguages: cleanMovie.audioLanguages,
      type: 'Movie',
      status: 'Completed',
      isPopular: cleanMovie.isPopular ?? true,
      isTrending: cleanMovie.isTrending ?? true,
      isFeatured: true,
      published: cleanMovie.published ?? true,
      tagline: `${cleanMovie.category || 'Full Movie'} • ${cleanMovie.duration}`,
      trailerUrl: cleanMovie.trailerUrl || '',
      videoUrl: cleanMovie.videoUrl || '',
      streamType: cleanMovie.streamType,
      servers: cleanMovie.servers || [],
      duration: cleanMovie.duration,
      tmdbId: cleanMovie.tmdbId,
      director: cleanMovie.director || '',
      createdAt: cleanMovie.createdAt,
      updatedAt: cleanMovie.updatedAt,
      isAdminPost: true,
    });

    movieEpisode = validateAndNormalizeEpisode({
      id: `${cleanMovie.id}-full`,
      animeId: cleanMovie.id,
      seasonNumber: 1,
      episodeNumber: 1,
      title: `${cleanMovie.title} (Full Movie)`,
      duration: cleanMovie.duration,
      thumbnailUrl: cleanMovie.posterUrl,
      videoUrl: cleanMovie.videoUrl || '',
      streamType: cleanMovie.streamType,
      subtitleUrl: cleanMovie.subtitleUrl || '',
      servers: cleanMovie.servers || [],
      audioLanguage: cleanMovie.audioLanguages?.[0] || 'Hindi Dub',
      quality: '1080p',
      published: cleanMovie.published ?? true,
    });
  } catch (validationErr: any) {
    const msg = validationErr?.message || 'Movie data validation failed';
    return { success: false, firestoreSynced: false, error: msg };
  }

  // 1. Immediately persist to local storage and broadcast synchronous state update (0ms latency)
  unmarkIdDeleted(cleanMovie.id);
  const savedTitleKey = normalizeTitleComparisonKey(cleanMovie.title, cleanMovie.id).replace(/\s+hindi$/i, '').trim();
  if (savedTitleKey) unmarkIdDeleted(`title:${savedTitleKey}`);
  upsertPersistentList(CUSTOM_MOVIES_KEY, [cleanMovie], true);
  upsertPersistentList(PERSISTENT_ANIME_KEY, [companionAnime], true);
  upsertPersistentList(LEGACY_CATALOG_KEY, [companionAnime], true);
  broadcastImmediateCatalogUpsert(companionAnime);

  let firestoreSynced = false;
  let firestoreError: string | undefined;
  try {
    await withTimeout(
      Promise.all([
        setDoc(doc(db, 'movies', cleanMovie.id), cleanMovie, { merge: true }),
        setDoc(doc(db, 'movie_overrides', cleanMovie.id), cleanMovie, { merge: true }),
        setDoc(doc(db, 'anime', cleanMovie.id), companionAnime, { merge: true }),
        setDoc(doc(db, `anime/${cleanMovie.id}/episodes`, movieEpisode.id), movieEpisode, { merge: true }),
        setDoc(doc(db, 'episodes', movieEpisode.id), movieEpisode, { merge: true }),
      ]),
      10000
    );
    firestoreSynced = true;
  } catch (err: any) {
    firestoreError = logFirestoreError(err, OperationType.WRITE, `movies/${cleanMovie.id}`);
  }

  invalidateCatalogCaches();
  broadcastImmediateCatalogUpsert(companionAnime);

  return { success: true, firestoreSynced, error: firestoreError, movie: cleanMovie };
}

export async function deleteMovie(id: string, title?: string): Promise<void> {
  assertVerifiedOwnerForWrite('delete movies');
  const cleanId = String(id || '').trim();
  const cleanTitle = String(title || '').trim().toLowerCase();
  const normDelTitleKey = normalizeTitleComparisonKey(title, cleanId).replace(/\s+hindi$/i, '').trim();

  // 1. Immediately mark deleted and purge from all local caches & vault (0ms UI sync)
  markIdDeleted(cleanId);
  if (normDelTitleKey) {
    markIdDeleted(`title:${normDelTitleKey}`);
  }
  for (const fb of USER_FIRESTORE_MOVIES_FALLBACK) {
    const fbTitleKey = normalizeTitleComparisonKey(fb.data.title, fb.id).replace(/\s+hindi$/i, '').trim();
    if (fb.id === cleanId || (normDelTitleKey && fbTitleKey === normDelTitleKey)) {
      markIdDeleted(fb.id);
    }
  }
  removeItemFromPermanentVault(cleanId, title);
  invalidateCatalogCaches();

  const deletedIdsToPurge = new Set<string>([cleanId]);

  try {
    for (const key of [
      CUSTOM_MOVIES_KEY,
      PERSISTENT_ANIME_KEY,
      LEGACY_CATALOG_KEY,
      'anivora_home_feed_cache_v3',
      'anivora_home_feed_cache_v2',
    ]) {
      const cached = localStorage.getItem(key);
      if (cached) {
        const list = JSON.parse(cached);
        if (Array.isArray(list)) {
          const filtered = list.filter((m: any) => {
            if (!m) return false;
            const matchId = String(m.id || '').trim() === cleanId || String(m.animeId || '').trim() === cleanId;
            const matchTitle = cleanTitle && String(m.title || '').trim().toLowerCase() === cleanTitle;
            if (matchId || matchTitle) {
              if (m.id) {
                deletedIdsToPurge.add(String(m.id).trim());
                markIdDeleted(String(m.id).trim());
              }
              return false;
            }
            return true;
          });
          localStorage.setItem(key, JSON.stringify(filtered));
        }
      }
    }
    localStorage.removeItem('anivora_home_feed_cache_v2');
    localStorage.removeItem('anivora_catalog_cache_v1');
  } catch (e) {
    console.warn('Local cache deletion notice:', e);
  }

  if (typeof window !== 'undefined') {
    deletedIdsToPurge.forEach((delId) => {
      window.dispatchEvent(new CustomEvent('anivora-catalog-deleted', { detail: { id: delId, title } }));
    });
  }

  // 2. Permanently delete from Firestore ('movies', 'anime', and associated 'episodes' documents)
  try {
    const deletePromises: Promise<any>[] = [];
    deletedIdsToPurge.forEach((targetId) => {
      deletePromises.push(deleteDoc(doc(db, 'movies', targetId)));
      deletePromises.push(deleteDoc(doc(db, 'anime', targetId)));
      deletePromises.push(deleteDoc(doc(db, `anime/${targetId}/episodes`, `${targetId}-full`)).catch(() => {}));
      deletePromises.push(deleteDoc(doc(db, 'episodes', `${targetId}-full`)).catch(() => {}));
    });

    // Also find and delete any duplicate movie/anime docs matching the same title in Firestore
    if (cleanTitle) {
      const [moviesSnap, animeSnap] = await Promise.all([
        getDocs(collection(db, 'movies')).catch(() => null),
        getDocs(collection(db, 'anime')).catch(() => null),
      ]);
      if (moviesSnap) {
        moviesSnap.forEach((d) => {
          const dTitle = String(d.data()?.title || '').trim().toLowerCase();
          if (d.id === cleanId || (cleanTitle && dTitle === cleanTitle)) {
            markIdDeleted(d.id);
            removeItemFromPermanentVault(d.id, title);
            deletePromises.push(deleteDoc(doc(db, 'movies', d.id)));
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('anivora-catalog-deleted', { detail: { id: d.id, title } }));
            }
          }
        });
      }
      if (animeSnap) {
        animeSnap.forEach((d) => {
          const data = d.data();
          const dTitle = String(data?.title || '').trim().toLowerCase();
          const isMovieDoc = data?.type === 'Movie' || String(data?.category || '').toLowerCase().includes('movie');
          if (d.id === cleanId || (cleanTitle && dTitle === cleanTitle && isMovieDoc)) {
            markIdDeleted(d.id);
            removeItemFromPermanentVault(d.id, title);
            deletePromises.push(deleteDoc(doc(db, 'anime', d.id)));
            deletePromises.push(deleteDoc(doc(db, `anime/${d.id}/episodes`, `${d.id}-full`)).catch(() => {}));
            deletePromises.push(deleteDoc(doc(db, 'episodes', `${d.id}-full`)).catch(() => {}));
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('anivora-catalog-deleted', { detail: { id: d.id, title } }));
            }
          }
        });
      }
    }

    await withTimeout(Promise.all(deletePromises), 10000);
  } catch (err: any) {
    const info = logFirestoreError(err, OperationType.DELETE, `movies/${cleanId}`);
    throw new Error(err?.message || `Failed to delete movie from Firestore (${info})`);
  }

  invalidateCatalogCaches();
}

// Bulk Import helper for Movies (supports quoted CSV, JSON Objects/Arrays, and Direct Stream Links)
export async function bulkImportMoviesFromCSV(rawInput: string): Promise<number> {
  assertVerifiedOwnerForWrite('bulk import movies');
  const { items } = parseBulkMoviesInput(rawInput);
  if (items.length === 0) return 0;

  let count = 0;
  for (const movie of items) {
    try {
      const res = await saveMovie(movie);
      if (res.success) count++;
    } catch (e) {
      console.warn('Bulk import movie row error:', e);
    }
  }
  return count;
}

/**
 * Owner-only Database Maintenance Utility:
 * - Removes fake demo entries & redundant duplicate documents in Firestore ('anime' & 'movies')
 * - Detects corrupted/repeated posters (e.g. a single movie poster stuck on every record)
 * - Re-resolves each document's own individual TMDB `poster_path` (or clears corrupted poster)
 * - Purges stale local catalog & TMDB caches
 */
export async function cleanupCorruptedCatalogDatabase(): Promise<{
  removedDuplicates: number;
  removedMockEntries: number;
  fixedPosters: number;
}> {
  assertVerifiedOwnerForWrite('clean up corrupted database entries');
  invalidateCatalogCaches();
  await consolidateOggySeriesAndEpisodes().catch(() => {});

  let removedDuplicates = 0;
  let removedMockEntries = 0;
  let fixedPosters = 0;

  try {
    const [animeSnap, moviesSnap, episodesSnap] = await Promise.all([
      withTimeout(getDocs(collection(db, 'anime')), 12000),
      withTimeout(getDocs(collection(db, 'movies')), 12000),
      withTimeout(getDocs(collection(db, 'episodes')), 12000),
    ]);

    const scanAndCleanCollection = async (colName: 'anime' | 'movies', snap: any) => {
      const allDocs: Array<{ id: string; data: Record<string, any> }> = [];
      snap.forEach((d: any) => {
        allDocs.push({ id: d.id, data: d.data() || {} });
      });

      // Count repeated posters across distinct titles in Firestore
      const posterTitleMap = new Map<string, Set<string>>();
      for (const entry of allDocs) {
        if (isEmptyPosterOrSeedDoc(entry.id, entry.data)) continue;
        const pUrl = entry.data.posterUrl || entry.data.poster_url || '';
        const pKey = normalizePosterComparisonKey(pUrl);
        if (!pKey || isBrokenOrGenericPoster(pUrl, entry.data.title)) continue;
        const tKey = normalizeTitleComparisonKey(entry.data.title || entry.data.name, entry.id);
        if (!posterTitleMap.has(pKey)) posterTitleMap.set(pKey, new Set());
        posterTitleMap.get(pKey)!.add(tKey);
      }

      const repeatedPosters = new Set<string>();
      posterTitleMap.forEach((titles, pKey) => {
        if (titles.size >= 2) repeatedPosters.add(pKey);
      });

      // Sort pinned Admin docs and newest entries first when deduplicating
      const ordered = [...allDocs].sort((a, b) => {
        const aPin = getHeroPinPriority({ id: a.id, title: a.data.title, isAdminPost: a.data.isAdminPost });
        const bPin = getHeroPinPriority({ id: b.id, title: b.data.title, isAdminPost: b.data.isAdminPost });
        if (bPin !== aPin) return bPin - aPin;
        const aTs = Math.max(getTimestampMs(a.data.updatedAt), getTimestampMs(a.data.createdAt));
        const bTs = Math.max(getTimestampMs(b.data.updatedAt), getTimestampMs(b.data.createdAt));
        return bTs - aTs;
      });

      const seenIdentity = new Set<string>();

      for (const entry of ordered) {
        const rawVideo = String(
          entry.data.videoUrl || entry.data.video_url || entry.data.streamUrl || entry.data.movieUrl || ''
        ).trim();

        const shouldPurgeCorruptOrSeed =
          isEmptyPosterOrSeedDoc(entry.id, entry.data) ||
          (rawVideo !== '' &&
            (isFakeDemoStreamUrl(rawVideo) ||
              isLegacyInjectedFallbackVideo(rawVideo) ||
              isBlockedScraperUrl(rawVideo)));

        if (shouldPurgeCorruptOrSeed && !PINNED_ADMIN_RESTORE_IDS.has(entry.id)) {
          await deleteDoc(doc(db, colName, entry.id));
          markIdDeleted(entry.id);
          removedMockEntries++;
          continue;
        }

        const rawTitle = String(entry.data.title || entry.data.name || entry.id).trim();
        const titleKey = normalizeTitleComparisonKey(rawTitle, entry.id);
        const yearKey = String(entry.data.releaseYear || entry.data.year || '');
        const tmdbKey = Number(entry.data.tmdbId) > 0 ? `tmdb:${entry.data.tmdbId}` : '';
        const identityKey = tmdbKey || `${titleKey}|${yearKey}`;

        if (titleKey && seenIdentity.has(identityKey) && !PINNED_ADMIN_RESTORE_IDS.has(entry.id)) {
          await deleteDoc(doc(db, colName, entry.id));
          removedDuplicates++;
          continue;
        }
        if (identityKey) seenIdentity.add(identityKey);

        const existingPoster = String(entry.data.posterUrl || entry.data.poster_url || '').trim();
        const pKey = normalizePosterComparisonKey(existingPoster);
        const needsPosterRepair =
          !existingPoster ||
          isBrokenOrGenericPoster(existingPoster, rawTitle) ||
          (pKey !== '' && repeatedPosters.has(pKey));

        if (needsPosterRepair) {
          clearSmartCacheEntry(entry.id, rawTitle);
          const smartMeta = await resolveSmartTmdbMetadata(
            {
              id: entry.id,
              title: rawTitle,
              videoUrl: String(rawVideo || ''),
              tmdbId: Number(entry.data.tmdbId) > 0 ? Number(entry.data.tmdbId) : undefined,
              type: colName === 'movies' || entry.data.type === 'Movie' ? 'Movie' : 'TV Series',
            },
            { excludeUrls: repeatedPosters, forceFreshLookup: true }
          ).catch(() => null);

          const nextPoster =
            smartMeta?.posterUrl && !repeatedPosters.has(normalizePosterComparisonKey(smartMeta.posterUrl))
              ? smartMeta.posterUrl
              : '';
          const nextBanner =
            smartMeta?.bannerUrl && !repeatedPosters.has(normalizePosterComparisonKey(smartMeta.bannerUrl))
              ? smartMeta.bannerUrl
              : nextPoster;

          await setDoc(
            doc(db, colName, entry.id),
            sanitizeFirestoreData({
              posterUrl: nextPoster,
              bannerUrl: nextBanner,
              ...(nextPoster ? {} : { poster_path: '' }),
              ...(smartMeta?.tmdbId ? { tmdbId: smartMeta.tmdbId } : {}),
              updatedAt: new Date().toISOString(),
            }),
            { merge: true }
          );
          fixedPosters++;
        }
      }
    };

    await scanAndCleanCollection('movies', moviesSnap);
    await scanAndCleanCollection('anime', animeSnap);

    // Clean orphaned, demo, glitched JSON, or blocked scraper docs from top-level 'episodes' collection
    for (const epDoc of episodesSnap.docs) {
      const epData = epDoc.data() || {};
      const epVideo = String(epData.videoUrl || epData.streamUrl || '').trim();
      const parentId = String(epData.animeId || '').trim();
      const isBadEp =
        CORRUPTED_REJECTED_DOC_IDS.has(parentId) ||
        CORRUPTED_REJECTED_DOC_IDS.has(epDoc.id) ||
        isMalformedJsonFragmentTitle(epData.title || epDoc.id) ||
        isBiggBossItem(epData || parentId) ||
        parentId.startsWith('yt-') ||
        parentId.startsWith('fallback-') ||
        (epVideo !== '' &&
          (isFakeDemoStreamUrl(epVideo) ||
            isLegacyInjectedFallbackVideo(epVideo) ||
            isBlockedScraperUrl(epVideo)));
      if (isBadEp) {
        await deleteDoc(doc(db, 'episodes', epDoc.id));
        if (parentId) {
          await deleteDoc(doc(db, `anime/${parentId}/episodes`, epDoc.id)).catch(() => {});
        }
        removedMockEntries++;
      }
    }
  } catch (err: any) {
    const info = logFirestoreError(err, OperationType.WRITE, 'anime/movies');
    throw new Error(err?.message || `Database cleanup failed (${info})`);
  }

  // Purge all stale local catalog caches and force clean reload
  clearAllLocalCatalogCaches(false);
  try {
    localStorage.setItem(CLIENT_CLEANUP_FLAG_KEY, '1');
  } catch {
    // ignore
  }

  return { removedDuplicates, removedMockEntries, fixedPosters };
}

async function commitBatchDeletes(refs: any[]): Promise<void> {
  const CHUNK_SIZE = 400;
  for (let i = 0; i < refs.length; i += CHUNK_SIZE) {
    const batch = writeBatch(db);
    const slice = refs.slice(i, i + CHUNK_SIZE);
    for (const r of slice) {
      batch.delete(r);
    }
    await withTimeout(batch.commit(), 15000);
  }
}

/**
 * Owner-only Full Catalog Flush:
 * Permanently deletes ALL catalog entries from Firestore ('anime', 'movies', 'episodes',
 * 'anime/{id}/episodes', 'banners', 'hero_banners') and wipes all browser caches/vaults
 * so Home Screen & Media Grid start 100% clean & blank with zero glitched/backup items.
 */
export async function flushEntireCatalogDatabase(): Promise<{
  deletedAnime: number;
  deletedMovies: number;
  deletedEpisodes: number;
  deletedBanners: number;
}> {
  assertVerifiedOwnerForWrite('flush entire catalog database');
  invalidateCatalogCaches();

  let deletedAnime = 0;
  let deletedMovies = 0;
  let deletedEpisodes = 0;
  let deletedBanners = 0;

  try {
    const [animeSnap, moviesSnap, episodesSnap, bannersSnap, heroBannersSnap] = await Promise.all([
      withTimeout(getDocs(collection(db, 'anime')), 12000),
      withTimeout(getDocs(collection(db, 'movies')), 12000),
      withTimeout(getDocs(collection(db, 'episodes')), 12000),
      withTimeout(getDocs(collection(db, 'banners')), 12000),
      withTimeout(getDocs(collection(db, 'hero_banners')), 12000),
    ]);

    const refsToDelete: any[] = [];

    // Delete any nested episodes subcollections under anime/*
    const parentIds = new Set<string>();
    animeSnap.forEach((d) => {
      parentIds.add(d.id);
      refsToDelete.push(doc(db, 'anime', d.id));
      deletedAnime++;
    });
    moviesSnap.forEach((d) => {
      parentIds.add(d.id);
      refsToDelete.push(doc(db, 'movies', d.id));
      deletedMovies++;
    });

    await Promise.all(
      Array.from(parentIds).map(async (pid) => {
        try {
          const subSnap = await withTimeout(getDocs(collection(db, `anime/${pid}/episodes`)), 6000);
          subSnap.forEach((subDoc) => {
            refsToDelete.push(doc(db, `anime/${pid}/episodes`, subDoc.id));
            deletedEpisodes++;
          });
        } catch {
          // ignore missing subcollection
        }
      })
    );

    episodesSnap.forEach((d) => {
      refsToDelete.push(doc(db, 'episodes', d.id));
      deletedEpisodes++;
    });
    bannersSnap.forEach((d) => {
      refsToDelete.push(doc(db, 'banners', d.id));
      deletedBanners++;
    });
    heroBannersSnap.forEach((d) => {
      refsToDelete.push(doc(db, 'hero_banners', d.id));
      deletedBanners++;
    });

    if (refsToDelete.length > 0) {
      await commitBatchDeletes(refsToDelete);
    }
  } catch (err: any) {
    const info = logFirestoreError(err, OperationType.DELETE, 'anime,movies,episodes,banners,hero_banners');
    throw new Error(err?.message || `Failed to flush catalog database (${info})`);
  }

  clearAllLocalCatalogCaches(true);
  try {
    localStorage.setItem(CLIENT_CLEANUP_FLAG_KEY, '1');
  } catch {
    // ignore
  }

  return { deletedAnime, deletedMovies, deletedEpisodes, deletedBanners };
}

/**
 * Owner-only Non-Destructive Firestore Persistence Lock:
 * Inspects Cloud Firestore (`movies`, `anime`, and `anime/{id}/episodes`) and permanently writes
 * any custom/restored titles, metadata, or episode streams from local storage & curated fallbacks
 * that are missing from Firestore — WITHOUT ever overwriting existing Firestore docs that already
 * hold valid stream URLs or user edits.
 */
export async function syncAndLockCatalogToFirestore(): Promise<{
  lockedMovies: number;
  lockedSeries: number;
  lockedEpisodes: number;
}> {
  if (!isCurrentUserVerifiedAdmin(auth.currentUser)) {
    return { lockedMovies: 0, lockedSeries: 0, lockedEpisodes: 0 };
  }

  const deletedIds = readDeletedIds();
  let lockedMovies = 0;
  let lockedSeries = 0;
  let lockedEpisodes = 0;

  try {
    const [moviesSnap, animeSnap] = await Promise.all([
      withTimeout(getDocs(collection(db, 'movies')), 10000),
      withTimeout(getDocs(collection(db, 'anime')), 10000),
    ]);

    const existingMoviesById = new Map<string, Record<string, any>>();
    moviesSnap.forEach((d) => existingMoviesById.set(d.id, d.data() || {}));

    const existingAnimeById = new Map<string, Record<string, any>>();
    animeSnap.forEach((d) => existingAnimeById.set(d.id, d.data() || {}));

    const hasRealStream = (rawUrl?: string): boolean => {
      const clean = String(rawUrl || '').trim();
      return Boolean(
        clean &&
          !isFakeDemoStreamUrl(clean) &&
          !isLegacyInjectedFallbackVideo(clean) &&
          !isBlockedScraperUrl(clean) &&
          !isYoutubeUrl(clean)
      );
    };

    // 1. Collect Movie candidates (custom localStorage + restored user fallbacks)
    const movieCandidates = new Map<string, Movie>();
    if (typeof window !== 'undefined') {
      try {
        const rawCustom = localStorage.getItem(CUSTOM_MOVIES_KEY);
        const list: any[] = rawCustom ? JSON.parse(rawCustom) : [];
        if (Array.isArray(list)) {
          for (const item of list) {
            if (!item?.id || deletedIds.has(String(item.id))) continue;
            const normalized = normalizeRawMovieDoc(String(item.id), item);
            if (normalized) movieCandidates.set(normalized.id, normalized);
          }
        }
      } catch {
        // ignore
      }
    }
    for (const fb of USER_FIRESTORE_MOVIES_FALLBACK) {
      if (!fb?.id || deletedIds.has(fb.id)) continue;
      const tKey = normalizeTitleComparisonKey(fb.data.title, fb.id).replace(/\s+hindi$/i, '').trim();
      if (tKey && deletedIds.has(`title:${tKey}`)) continue;
      if (!movieCandidates.has(fb.id)) {
        const normalized = normalizeRawMovieDoc(fb.id, fb.data);
        if (normalized) movieCandidates.set(normalized.id, normalized);
      }
    }

    const movieOps: Array<{ movie: Movie; anime: Anime }> = [];
    movieCandidates.forEach((candidate) => {
      const tKey = normalizeTitleComparisonKey(candidate.title, candidate.id).replace(/\s+hindi$/i, '').trim();
      if (tKey && deletedIds.has(`title:${tKey}`)) return;
      if (isEmptyPosterOrSeedDoc(candidate.id, candidate as any)) return;

      const fsMovie = existingMoviesById.get(candidate.id);
      const fsAnime = existingAnimeById.get(candidate.id);
      const fsHasMovieStream = hasRealStream(fsMovie?.videoUrl || fsMovie?.streamUrl);
      const fsHasAnimeStream = hasRealStream(fsAnime?.videoUrl || fsAnime?.streamUrl);
      const fsHasPoster = Boolean(fsMovie?.posterUrl && !isBrokenOrGenericPoster(fsMovie.posterUrl, fsMovie.title));

      if (!fsMovie || !fsAnime || (!fsHasMovieStream && hasRealStream(candidate.videoUrl)) || (!fsHasPoster && candidate.posterUrl)) {
        const mergedMovie = validateAndNormalizeMovie({
          ...candidate,
          ...(fsMovie || {}),
          id: candidate.id,
          title: fsMovie?.title || candidate.title,
          posterUrl: fsHasPoster ? fsMovie!.posterUrl : candidate.posterUrl,
          bannerUrl: fsMovie?.bannerUrl || candidate.bannerUrl || candidate.posterUrl,
          videoUrl: fsHasMovieStream ? fsMovie!.videoUrl : candidate.videoUrl,
          streamType: fsHasMovieStream ? (fsMovie!.streamType || candidate.streamType) : candidate.streamType,
          servers:
            Array.isArray(fsMovie?.servers) && fsMovie!.servers.length > 0
              ? fsMovie!.servers
              : candidate.servers && candidate.servers.length > 0
                ? candidate.servers
                : candidate.videoUrl
                  ? [{ id: 'srv-1', name: 'Direct HD', url: candidate.videoUrl, quality: '1080p' }]
                  : undefined,
          published: true,
          isAdminPost: true,
        });

        const companionAnime = validateAndNormalizeAnime({
          id: mergedMovie.id,
          tmdbId: mergedMovie.tmdbId,
          title: mergedMovie.title,
          originalTitle: mergedMovie.originalTitle,
          description: mergedMovie.description,
          posterUrl: mergedMovie.posterUrl,
          bannerUrl: mergedMovie.bannerUrl,
          rating: mergedMovie.rating,
          releaseYear: mergedMovie.releaseYear,
          genres: mergedMovie.genres,
          category: mergedMovie.category,
          originalLanguage: mergedMovie.originalLanguage,
          totalSeasons: 1,
          totalEpisodes: 1,
          audioLanguages: mergedMovie.audioLanguages,
          type: 'Movie',
          status: 'Completed',
          isFeatured: true,
          isPopular: true,
          isTrending: true,
          published: true,
          isAdminPost: true,
          tagline: `${mergedMovie.category || 'Full Movie'} • ${mergedMovie.duration || 'Full Movie'}`,
          videoUrl: mergedMovie.videoUrl || '',
          streamType: mergedMovie.streamType || 'mp4',
          servers: mergedMovie.servers,
          duration: mergedMovie.duration,
          createdAt: mergedMovie.createdAt,
          updatedAt: new Date().toISOString(),
        });
        movieOps.push({ movie: mergedMovie, anime: companionAnime });
      }
    });

    for (let i = 0; i < movieOps.length; i += 15) {
      const slice = movieOps.slice(i, i + 15);
      const batch = writeBatch(db);
      for (const { movie, anime } of slice) {
        batch.set(doc(db, 'movies', movie.id), movie, { merge: true });
        batch.set(doc(db, 'anime', anime.id), anime, { merge: true });
      }
      await withTimeout(batch.commit(), 10000);
      lockedMovies += slice.length;
    }

    // 2. Collect Series / Anime candidates (persistent localStorage + vault + fallback series)
    const seriesCandidates = new Map<string, Anime>();
    if (typeof window !== 'undefined') {
      try {
        const rawAnime = localStorage.getItem(PERSISTENT_ANIME_KEY);
        const rawLegacy = localStorage.getItem(LEGACY_CATALOG_KEY);
        const vaultList = getPermanentVaultItems();
        const combined = [
          ...(rawAnime ? JSON.parse(rawAnime) : []),
          ...(rawLegacy ? JSON.parse(rawLegacy) : []),
          ...(Array.isArray(vaultList) ? vaultList : []),
          ...USER_FIRESTORE_ANIME_FALLBACK,
        ];
        for (const item of combined) {
          if (!item?.id || deletedIds.has(String(item.id)) || isStrictAnimeItem(item)) continue;
          if (String(item.id).startsWith('yt-') || item.source === 'youtube-official') continue;
          if (String(item.type || '').toLowerCase() === 'movie' || movieCandidates.has(String(item.id))) continue;
          const tKey = normalizeTitleComparisonKey(item.title, item.id).replace(/\s+hindi$/i, '').trim();
          if (tKey && deletedIds.has(`title:${tKey}`)) continue;
          if (isEmptyPosterOrSeedDoc(item.id, item)) continue;
          const prev = seriesCandidates.get(item.id);
          if (!prev || (!hasRealStream(prev.videoUrl) && hasRealStream(item.videoUrl))) {
            seriesCandidates.set(item.id, item);
          }
        }
      } catch {
        // ignore
      }
    }

    const seriesOps: Anime[] = [];
    seriesCandidates.forEach((candidate) => {
      const fsAnime = existingAnimeById.get(candidate.id);
      const fsHasStream = hasRealStream(fsAnime?.videoUrl || fsAnime?.streamUrl);
      const fsHasPoster = Boolean(fsAnime?.posterUrl && !isBrokenOrGenericPoster(fsAnime.posterUrl, fsAnime.title));
      const candEps = Number(candidate.totalEpisodes) || 1;
      const fsEps = Number(fsAnime?.totalEpisodes) || 0;

      if (!fsAnime || (!fsHasStream && hasRealStream(candidate.videoUrl)) || (!fsHasPoster && candidate.posterUrl) || candEps > fsEps) {
        const mergedSeries = validateAndNormalizeAnime({
          ...candidate,
          ...(fsAnime || {}),
          id: candidate.id,
          title: fsAnime?.title || candidate.title,
          posterUrl: fsHasPoster ? fsAnime!.posterUrl : candidate.posterUrl,
          bannerUrl: fsAnime?.bannerUrl || candidate.bannerUrl || candidate.posterUrl,
          videoUrl: fsHasStream ? fsAnime!.videoUrl : candidate.videoUrl,
          streamType: fsHasStream ? (fsAnime!.streamType || candidate.streamType) : candidate.streamType,
          totalSeasons: Math.max(Number(candidate.totalSeasons) || 1, Number(fsAnime?.totalSeasons) || 1),
          totalEpisodes: Math.max(candEps, fsEps || 1),
          servers:
            Array.isArray(fsAnime?.servers) && fsAnime!.servers.length > 0
              ? fsAnime!.servers
              : candidate.servers && candidate.servers.length > 0
                ? candidate.servers
                : candidate.videoUrl
                  ? [{ id: 'srv-1', name: 'Direct HD', url: candidate.videoUrl, quality: '1080p' }]
                  : undefined,
          published: true,
          isAdminPost: true,
          updatedAt: new Date().toISOString(),
        });
        seriesOps.push(mergedSeries);
      }
    });

    for (let i = 0; i < seriesOps.length; i += 20) {
      const slice = seriesOps.slice(i, i + 20);
      const batch = writeBatch(db);
      for (const s of slice) {
        batch.set(doc(db, 'anime', s.id), s, { merge: true });
      }
      await withTimeout(batch.commit(), 10000);
      lockedSeries += slice.length;
    }

    // 3. Collect cached episode lists and lock missing episodes to Firestore (excluding Naruto/anime)
    const episodeGroups = new Map<string, Episode[]>();
    if (typeof window !== 'undefined') {
      try {
        for (let idx = 0; idx < localStorage.length; idx++) {
          const key = localStorage.key(idx);
          if (!key || !key.startsWith('anivora_local_episodes_')) continue;
          const animeId = key.slice('anivora_local_episodes_'.length).trim();
          if (!animeId || deletedIds.has(animeId)) continue;
          const raw = localStorage.getItem(key);
          const list: Episode[] = raw ? JSON.parse(raw) : [];
          if (!Array.isArray(list) || list.length === 0) continue;
          const validEps = list.filter((e) => e && e.id && hasRealStream(e.videoUrl));
          if (validEps.length > 0) {
            const existingGroup = episodeGroups.get(animeId) || [];
            const epById = new Map<string, Episode>();
            for (const e of [...existingGroup, ...validEps]) {
              if (e?.id) epById.set(e.id, validateAndNormalizeEpisode({ ...e, animeId }));
            }
            episodeGroups.set(animeId, Array.from(epById.values()));
          }
        }
      } catch {
        // ignore
      }
    }

    for (const [animeId, eps] of episodeGroups.entries()) {
      try {
        const subSnap = await withTimeout(getDocs(collection(db, `anime/${animeId}/episodes`)), 6000);
        const existingEpMap = new Map<string, Record<string, any>>();
        subSnap.forEach((d) => existingEpMap.set(d.id, d.data() || {}));

        const missingOrBroken = eps.filter((ep) => {
          const ex = existingEpMap.get(ep.id);
          if (!ex) return true;
          return !hasRealStream(ex.videoUrl || ex.streamUrl);
        });

        for (let i = 0; i < missingOrBroken.length; i += 15) {
          const slice = missingOrBroken.slice(i, i + 15);
          const batch = writeBatch(db);
          for (const ep of slice) {
            const payload = validateAndNormalizeEpisode({
              ...ep,
              servers:
                Array.isArray(ep.servers) && ep.servers.length > 0
                  ? ep.servers
                  : ep.videoUrl
                    ? [{ id: 'srv-1', name: 'Direct HD', url: ep.videoUrl, quality: ep.quality || '1080p' }]
                    : undefined,
            });
            batch.set(doc(db, `anime/${animeId}/episodes`, payload.id), payload, { merge: true });
            batch.set(doc(db, 'episodes', payload.id), payload, { merge: true });
          }
          await withTimeout(batch.commit(), 10000);
          lockedEpisodes += slice.length;
        }
      } catch {
        // non-fatal per-series episode sync
      }
    }

    if (lockedMovies > 0 || lockedSeries > 0 || lockedEpisodes > 0) {
      invalidateCatalogCaches();
    }
  } catch (err) {
    console.warn('syncAndLockCatalogToFirestore notice:', err);
  }

  return { lockedMovies, lockedSeries, lockedEpisodes };
}

// 6. Categories / Genres
export async function getCategories(): Promise<CategoryItem[]> {
  try {
    const snap = await withTimeout(getDocs(collection(db, 'categories')), 10000);
    if (!snap.empty) {
      const list: CategoryItem[] = [];
      snap.forEach((d) => list.push(d.data() as CategoryItem));
      return list;
    }
  } catch (err) {
    console.warn('Error fetching categories from Firestore:', err);
  }
  return [
    { id: 'cat-1', name: 'Action', slug: 'action', active: true },
    { id: 'cat-2', name: 'Sci-Fi', slug: 'sci-fi', active: true },
    { id: 'cat-3', name: 'Fantasy', slug: 'fantasy', active: true },
    { id: 'cat-4', name: 'Cyberpunk', slug: 'cyberpunk', active: true },
    { id: 'cat-5', name: 'Romance', slug: 'romance', active: true },
    { id: 'cat-6', name: 'Samurai', slug: 'samurai', active: true },
    { id: 'cat-7', name: 'Thriller', slug: 'thriller', active: true }
  ];
}

export async function saveCategory(category: CategoryItem): Promise<void> {
  assertVerifiedOwnerForWrite('save categories');
  try {
    await withTimeout(setDoc(doc(db, 'categories', category.id), sanitizeFirestoreData(category), { merge: true }), 10000);
  } catch (err: any) {
    const info = logFirestoreError(err, OperationType.WRITE, `categories/${category.id}`);
    throw new Error(err?.message || `Failed to save category (${info})`);
  }
}

export async function deleteCategory(id: string): Promise<void> {
  assertVerifiedOwnerForWrite('delete categories');
  try {
    await withTimeout(deleteDoc(doc(db, 'categories', id)), 10000);
  } catch (err: any) {
    const info = logFirestoreError(err, OperationType.DELETE, `categories/${id}`);
    throw new Error(err?.message || `Failed to delete category (${info})`);
  }
}

// 7. Banners
const LOCAL_HERO_BANNERS_CACHE_KEY = 'anivora_hero_banners_cache_v1';
const LOCAL_DELETED_HERO_BANNERS_KEY = 'anivora_deleted_hero_banners_v1';
const HERO_SLIDER_SESSION_CACHE_KEY = HERO_SLIDER_V4_CACHE_KEY;

function clearHeroSliderSessionCache(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(HERO_SLIDER_SESSION_CACHE_KEY);
    sessionStorage.removeItem('anivora_hero_banners_cache_v1');
    sessionStorage.removeItem('anivora_hero_banners_cache_v2');
    sessionStorage.removeItem('anivora_hero_banners_cache_v3');
  } catch {
    // ignore storage errors
  }
}

function readDeletedBannerIds(): Set<string> {
  if (typeof window === 'undefined') return new Set<string>();
  try {
    const raw = localStorage.getItem(LOCAL_DELETED_HERO_BANNERS_KEY);
    if (!raw) return new Set<string>();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set<string>(parsed.map((id) => String(id || '').trim()).filter(Boolean));
    }
  } catch {
    // ignore storage errors
  }
  return new Set<string>();
}

function writeDeletedBannerIds(ids: Set<string>): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(LOCAL_DELETED_HERO_BANNERS_KEY, JSON.stringify(Array.from(ids)));
  } catch {
    // ignore storage errors
  }
}

function normalizeBannerRecord(raw: any, fallbackDocId?: string): BannerItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const docId = String(fallbackDocId || raw._docId || '').trim();
  const id = String(raw.id || docId).trim();
  if (!id) return null;
  if (
    raw.deleted === true ||
    raw.isTombstone === true ||
    isHeroTombstoneDocId(id) ||
    isHeroTombstoneDocId(docId)
  ) {
    return null;
  }
  const imageUrl = String(raw.imageUrl || raw.bannerUrl || raw.posterUrl || '').trim();
  if (!imageUrl) return null;
  const title = String(raw.title || 'Featured Release').trim() || 'Featured Release';
  if (isMalformedJsonFragmentTitle(id) || isMalformedJsonFragmentTitle(title)) return null;
  return {
    ...raw,
    id,
    animeId: String(raw.animeId || id).trim() || id,
    title,
    description: raw.description,
    imageUrl,
    active: raw.active !== false,
    order: Number(raw.order) || 1,
    ...(docId ? { _docId: docId } : {}),
  } as BannerItem;
}

function isBannerMarkedDeleted(
  item: any,
  deletedIds: Set<string>,
  tombstones?: HeroBannerTombstone[]
): boolean {
  if (!item) return true;
  if (item.deleted === true || item.isTombstone === true) return true;
  return isHeroBannerTombstoned(item, tombstones, deletedIds);
}

function sortBannersList(items: BannerItem[]): BannerItem[] {
  return [...items].sort((a, b) => {
    const orderDiff = (Number(a.order) || 1) - (Number(b.order) || 1);
    if (orderDiff !== 0) return orderDiff;
    const aTs = Number((a as any).updatedAt) || 0;
    const bTs = Number((b as any).updatedAt) || 0;
    return bTs - aTs;
  });
}

function readLocalBannersCache(): BannerItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(LOCAL_HERO_BANNERS_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    const deletedIds = readDeletedBannerIds();
    const tombstones = readHeroBannerTombstones();
    if (Array.isArray(parsed)) {
      const cleaned: BannerItem[] = [];
      const seen = new Set<string>();
      for (const entry of parsed) {
        const normalized = normalizeBannerRecord(entry);
        if (!normalized || isBannerMarkedDeleted(normalized, deletedIds, tombstones) || seen.has(normalized.id)) continue;
        seen.add(normalized.id);
        cleaned.push(normalized);
      }
      return sortBannersList(cleaned);
    }
  } catch {
    // ignore storage errors
  }
  return [];
}

function writeLocalBannersCache(items: BannerItem[]): BannerItem[] {
  const deletedIds = readDeletedBannerIds();
  const tombstones = readHeroBannerTombstones();
  const cleaned: BannerItem[] = [];
  const seen = new Set<string>();
  for (const entry of items) {
    const normalized = normalizeBannerRecord(entry);
    if (!normalized || isBannerMarkedDeleted(normalized, deletedIds, tombstones) || seen.has(normalized.id)) continue;
    seen.add(normalized.id);
    cleaned.push(normalized);
  }
  const sorted = sortBannersList(cleaned);
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(LOCAL_HERO_BANNERS_CACHE_KEY, JSON.stringify(sorted));
    } catch {
      // ignore storage errors
    }
  }
  return sorted;
}

function ingestSnapshotTombstones(snap: any): HeroBannerTombstone[] {
  const collected: HeroBannerTombstone[] = [];
  if (snap && !snap.empty) {
    snap.forEach((d: any) => {
      const tomb = parseHeroTombstoneDoc(d.id, d.data() || {});
      if (tomb) collected.push(tomb);
    });
  }
  if (collected.length > 0) {
    const merged = upsertHeroBannerTombstones(collected);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('anivora-banner-tombstones-updated', { detail: { tombstones: merged } })
      );
    }
    return merged;
  }
  return readHeroBannerTombstones();
}

export function getImmediateLocalBanners(): BannerItem[] {
  if (bannersCache?.data) {
    const deletedIds = readDeletedBannerIds();
    const tombstones = readHeroBannerTombstones();
    return bannersCache.data.filter((item) => !isBannerMarkedDeleted(item, deletedIds, tombstones));
  }
  return readLocalBannersCache();
}

export async function getBanners(forceRefresh: boolean = false): Promise<BannerItem[]> {
  if (!forceRefresh && bannersCache && Date.now() - bannersCache.ts < FIRESTORE_CACHE_TTL_MS) {
    return bannersCache.data;
  }
  if (!forceRefresh && bannersInFlight) {
    return bannersInFlight;
  }

  bannersInFlight = (async () => {
    const deletedIds = readDeletedBannerIds();
    let tombstones = readHeroBannerTombstones();
    const merged = new Map<string, BannerItem>();

    // Seed with local cached banners so Admin saves/updates are immediately reflected
    for (const localItem of readLocalBannersCache()) {
      if (localItem.id && !isBannerMarkedDeleted(localItem, deletedIds, tombstones)) {
        merged.set(localItem.id, localItem);
      }
    }

    try {
      const [bannersRes, heroBannersRes] = await Promise.allSettled([
        withTimeout(getDocs(collection(db, 'banners')), 10000),
        withTimeout(getDocs(collection(db, 'hero_banners')), 10000),
      ]);

      // Ingest tombstones from both collections first before merging banners
      if (heroBannersRes.status === 'fulfilled') {
        tombstones = ingestSnapshotTombstones(heroBannersRes.value);
      }
      if (bannersRes.status === 'fulfilled') {
        tombstones = ingestSnapshotTombstones(bannersRes.value);
      }

      // Evict any locally-seeded banner that matched a remote tombstone
      for (const [k, v] of Array.from(merged.entries())) {
        if (isBannerMarkedDeleted(v, deletedIds, tombstones)) {
          merged.delete(k);
        }
      }

      const pushSnapshot = (res: PromiseSettledResult<any>) => {
        if (res.status === 'fulfilled' && res.value && !res.value.empty) {
          res.value.forEach((d: any) => {
            const normalized = normalizeBannerRecord(d.data() || {}, d.id);
            if (!normalized || isBannerMarkedDeleted(normalized, deletedIds, tombstones)) return;
            const existing = merged.get(normalized.id);
            if (!existing) {
              merged.set(normalized.id, normalized);
            } else {
              const existingTs = Number((existing as any).updatedAt) || 0;
              const incomingTs = Number((normalized as any).updatedAt) || 0;
              if (incomingTs > existingTs) {
                merged.set(normalized.id, normalized);
              }
            }
          });
        }
      };

      pushSnapshot(heroBannersRes);
      pushSnapshot(bannersRes);
    } catch (err) {
      logFirestoreError(err, OperationType.LIST, 'banners');
    }

    const sorted = writeLocalBannersCache(Array.from(merged.values()));
    bannersCache = { data: sorted, ts: Date.now() };
    return sorted;
  })().finally(() => {
    bannersInFlight = null;
  });

  return bannersInFlight;
}

const bannerRealtimeSubscribers = new Set<(banners: BannerItem[]) => void>();
const sharedBannerMap = new Map<string, BannerItem>();
const sharedHeroBannerMap = new Map<string, BannerItem>();
let sharedBannerUnsub: (() => void) | null = null;
let sharedHeroBannerUnsub: (() => void) | null = null;
let sharedBannerTeardownTimer: ReturnType<typeof setTimeout> | null = null;

function emitSharedBannersRealtime(): BannerItem[] {
  const deletedIds = readDeletedBannerIds();
  const tombstones = readHeroBannerTombstones();
  const merged = new Map<string, BannerItem>();
  for (const localItem of readLocalBannersCache()) {
    if (localItem.id && !isBannerMarkedDeleted(localItem, deletedIds, tombstones)) {
      merged.set(localItem.id, localItem);
    }
  }
  const mergeRemote = (remoteMap: Map<string, BannerItem>) => {
    remoteMap.forEach((v) => {
      if (!v?.id || isBannerMarkedDeleted(v, deletedIds, tombstones)) return;
      const existing = merged.get(v.id);
      if (!existing) {
        merged.set(v.id, v);
      } else {
        const existingTs = Number((existing as any).updatedAt) || 0;
        const incomingTs = Number((v as any).updatedAt) || 0;
        if (incomingTs > existingTs) {
          merged.set(v.id, v);
        }
      }
    });
  };
  mergeRemote(sharedHeroBannerMap);
  mergeRemote(sharedBannerMap);
  const sorted = writeLocalBannersCache(Array.from(merged.values()));
  bannersCache = { data: sorted, ts: Date.now() };
  bannerRealtimeSubscribers.forEach((cb) => cb(sorted));
  return sorted;
}

function ensureSharedBannersListeners(): void {
  if (sharedBannerTeardownTimer) {
    clearTimeout(sharedBannerTeardownTimer);
    sharedBannerTeardownTimer = null;
  }
  if (!sharedBannerUnsub) {
    try {
      sharedBannerUnsub = onSnapshot(
        collection(db, 'banners'),
        (snap) => {
          const deletedIds = readDeletedBannerIds();
          const tombstones = ingestSnapshotTombstones(snap);
          sharedBannerMap.clear();
          snap.forEach((d) => {
            const normalized = normalizeBannerRecord(d.data() || {}, d.id);
            if (!normalized || isBannerMarkedDeleted(normalized, deletedIds, tombstones)) return;
            sharedBannerMap.set(normalized.id, normalized);
          });
          emitSharedBannersRealtime();
        },
        (err) => logFirestoreError(err, OperationType.LIST, 'banners')
      );
    } catch {
      // ignore
    }
  }
  if (!sharedHeroBannerUnsub) {
    try {
      sharedHeroBannerUnsub = onSnapshot(
        collection(db, 'hero_banners'),
        (snap) => {
          const deletedIds = readDeletedBannerIds();
          const tombstones = ingestSnapshotTombstones(snap);
          sharedHeroBannerMap.clear();
          snap.forEach((d) => {
            const normalized = normalizeBannerRecord(d.data() || {}, d.id);
            if (!normalized || isBannerMarkedDeleted(normalized, deletedIds, tombstones)) return;
            sharedHeroBannerMap.set(normalized.id, normalized);
          });
          emitSharedBannersRealtime();
        },
        (err) => logFirestoreError(err, OperationType.LIST, 'hero_banners')
      );
    } catch {
      // ignore
    }
  }
}

export function subscribeToBannersRealtime(onUpdate: (banners: BannerItem[]) => void): () => void {
  bannerRealtimeSubscribers.add(onUpdate);
  const initial = getImmediateLocalBanners();
  onUpdate(initial);
  ensureSharedBannersListeners();

  return () => {
    bannerRealtimeSubscribers.delete(onUpdate);
    if (bannerRealtimeSubscribers.size > 0) return;
    if (sharedBannerTeardownTimer) clearTimeout(sharedBannerTeardownTimer);
    sharedBannerTeardownTimer = setTimeout(() => {
      if (bannerRealtimeSubscribers.size > 0) return;
      sharedBannerUnsub?.();
      sharedHeroBannerUnsub?.();
      sharedBannerUnsub = null;
      sharedHeroBannerUnsub = null;
      sharedBannerTeardownTimer = null;
    }, 1500);
  };
}

export async function saveBanner(banner: BannerItem): Promise<BannerItem[]> {
  assertVerifiedOwnerForWrite('save hero banners');
  const resolvedImageUrl = String(
    banner.imageUrl || (banner as any).bannerUrl || (banner as any).posterUrl || ''
  ).trim();
  if (!resolvedImageUrl) {
    throw new Error('Banner artwork is required. Pick a title or tap Auto Art first.');
  }

  const normalizedBanner: BannerItem & Record<string, any> = {
    ...(banner as any),
    id: String(banner.id || `banner-${Date.now()}`).trim(),
    animeId: String(banner.animeId || banner.id || `banner-${Date.now()}`).trim(),
    title: String(banner.title || 'Featured Release').trim() || 'Featured Release',
    imageUrl: resolvedImageUrl,
    posterUrl: String((banner as any).posterUrl || resolvedImageUrl).trim(),
    active: banner.active !== false,
    order: Math.max(1, Number(banner.order) || 1),
    updatedAt: Date.now(),
  };

  const deletedIds = readDeletedBannerIds();
  let deletedChanged = false;
  if (deletedIds.delete(normalizedBanner.id)) deletedChanged = true;
  if (normalizedBanner.animeId && deletedIds.delete(normalizedBanner.animeId)) deletedChanged = true;
  if (deletedChanged) writeDeletedBannerIds(deletedIds);

  const prevTombstones = readHeroBannerTombstones();
  const remainingTombstones = removeTombstonesMatchingBanner({
    id: normalizedBanner.id,
    _docId: (banner as any)._docId,
    animeId: normalizedBanner.animeId,
    tmdbId: normalizedBanner.tmdbId,
    title: normalizedBanner.title,
  });
  const removedTombstoneDocIds = prevTombstones
    .filter((t) => !remainingTombstones.some((r) => r.id === t.id))
    .map((t) => t.id);

  const existingLocal = readLocalBannersCache().filter((b) => b.id !== normalizedBanner.id);
  existingLocal.push(normalizedBanner);
  writeLocalBannersCache(existingLocal);
  sharedBannerMap.set(normalizedBanner.id, normalizedBanner);
  sharedHeroBannerMap.set(normalizedBanner.id, normalizedBanner);
  bannersCache = null;
  clearHeroSliderSessionCache();
  const nextList = emitSharedBannersRealtime();

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('anivora-banner-tombstones-updated', { detail: { tombstones: remainingTombstones } })
    );
    window.dispatchEvent(new CustomEvent('anivora-banners-updated', { detail: { banners: nextList } }));
  }

  if (auth.currentUser) {
    const payload = { ...normalizedBanner };
    delete payload._docId;
    const sanitized = sanitizeFirestoreData(payload);
    try {
      const writeOps: Promise<unknown>[] = [
        setDoc(doc(db, 'banners', normalizedBanner.id), sanitized, { merge: true }),
        setDoc(doc(db, 'hero_banners', normalizedBanner.id), sanitized, { merge: true }),
      ];
      const deterministicTombId = buildHeroTombstoneDocId({
        id: normalizedBanner.id,
        animeId: normalizedBanner.animeId,
        tmdbId: normalizedBanner.tmdbId,
        title: normalizedBanner.title,
      });
      const tombIdsToClear = Array.from(new Set([...removedTombstoneDocIds, deterministicTombId]));
      tombIdsToClear.forEach((tid) => {
        writeOps.push(deleteDoc(doc(db, 'banners', tid)));
        writeOps.push(deleteDoc(doc(db, 'hero_banners', tid)));
      });
      const results = await withTimeout(Promise.allSettled(writeOps), 8000);
      results.forEach((res, idx) => {
        if (res.status === 'rejected' && idx < 2) {
          logFirestoreError(
            res.reason,
            OperationType.WRITE,
            `${idx === 0 ? 'banners' : 'hero_banners'}/${normalizedBanner.id}`
          );
        }
      });
    } catch (err: any) {
      logFirestoreError(err, OperationType.WRITE, `banners/${normalizedBanner.id}`);
    }
  }

  return nextList;
}

export interface DeleteBannerTarget {
  id?: string;
  _docId?: string;
  animeId?: string;
  tmdbId?: number;
  title?: string;
}

export async function deleteBanner(
  idOrTarget: string | DeleteBannerTarget,
  docId?: string
): Promise<BannerItem[]> {
  assertVerifiedOwnerForWrite('delete hero banners');
  const target: DeleteBannerTarget =
    typeof idOrTarget === 'string'
      ? { id: idOrTarget, _docId: docId }
      : { ...idOrTarget, _docId: idOrTarget._docId || docId };

  const cleanId = String(target.id || '').trim();
  const cleanDocId = String(target._docId || '').trim();
  const cleanAnimeId = String(target.animeId || '').trim();
  const idsToRemove = new Set<string>();
  if (cleanId) idsToRemove.add(cleanId);
  if (cleanDocId) idsToRemove.add(cleanDocId);
  if (cleanAnimeId) idsToRemove.add(cleanAnimeId);

  let resolvedTmdbId = Number(target.tmdbId) || 0;
  let resolvedTitle = String(target.title || '').trim();

  const collectMatchingIds = (items: Iterable<BannerItem>) => {
    for (const item of items) {
      const extra = item as any;
      const itemId = String(item?.id || '').trim();
      const itemDocId = String(extra?._docId || '').trim();
      const itemAnimeId = String(item?.animeId || '').trim();
      if (
        (itemId && idsToRemove.has(itemId)) ||
        (itemDocId && idsToRemove.has(itemDocId)) ||
        (itemAnimeId && idsToRemove.has(itemAnimeId))
      ) {
        if (itemId) idsToRemove.add(itemId);
        if (itemDocId) idsToRemove.add(itemDocId);
        if (itemAnimeId) idsToRemove.add(itemAnimeId);
        if (!resolvedTmdbId && Number(extra?.tmdbId) > 0) resolvedTmdbId = Number(extra.tmdbId);
        if (!resolvedTitle && item?.title) resolvedTitle = item.title;
      }
    }
  };

  collectMatchingIds(readLocalBannersCache());
  collectMatchingIds(sharedBannerMap.values());
  collectMatchingIds(sharedHeroBannerMap.values());

  const tombstone = createHeroTombstoneFromTarget({
    id: cleanId,
    _docId: cleanDocId,
    animeId: cleanAnimeId || cleanId,
    tmdbId: resolvedTmdbId || undefined,
    title: resolvedTitle || undefined,
  });
  const nextTombstones = upsertHeroBannerTombstones([tombstone]);

  const deletedIds = readDeletedBannerIds();
  idsToRemove.forEach((targetId) => deletedIds.add(targetId));
  writeDeletedBannerIds(deletedIds);

  const remainingLocal = readLocalBannersCache().filter(
    (b) =>
      !isBannerMarkedDeleted(b, deletedIds, nextTombstones) &&
      !idsToRemove.has(b.id)
  );
  writeLocalBannersCache(remainingLocal);

  for (const [k, v] of Array.from(sharedBannerMap.entries())) {
    if (idsToRemove.has(k) || isBannerMarkedDeleted(v, deletedIds, nextTombstones)) {
      sharedBannerMap.delete(k);
    }
  }
  for (const [k, v] of Array.from(sharedHeroBannerMap.entries())) {
    if (idsToRemove.has(k) || isBannerMarkedDeleted(v, deletedIds, nextTombstones)) {
      sharedHeroBannerMap.delete(k);
    }
  }

  bannersCache = null;
  clearHeroSliderSessionCache();
  const nextList = emitSharedBannersRealtime();

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('anivora-banner-tombstones-updated', { detail: { tombstones: nextTombstones } })
    );
    window.dispatchEvent(new CustomEvent('anivora-banners-updated', { detail: { banners: nextList } }));
  }

  if (auth.currentUser) {
    try {
      const remoteOps: Promise<unknown>[] = [];
      const tombstoneDocPayload = sanitizeFirestoreData({
        id: tombstone.id,
        isTombstone: true,
        deleted: true,
        targetIds: tombstone.targetIds,
        animeIds: tombstone.animeIds,
        tmdbIds: tombstone.tmdbIds,
        normalizedTitles: tombstone.normalizedTitles,
        targetBannerId: cleanId || cleanDocId || tombstone.id,
        targetAnimeId: cleanAnimeId || '',
        targetTmdbId: resolvedTmdbId || 0,
        normalizedTitle: tombstone.normalizedTitles[0] || '',
        deletedAt: tombstone.deletedAt,
        updatedAt: tombstone.deletedAt,
      });

      // Persist cross-device tombstone document in hero_banners & banners
      remoteOps.push(setDoc(doc(db, 'hero_banners', tombstone.id), tombstoneDocPayload, { merge: true }));
      remoteOps.push(setDoc(doc(db, 'banners', tombstone.id), tombstoneDocPayload, { merge: true }));

      idsToRemove.forEach((targetId) => {
        if (!isHeroTombstoneDocId(targetId)) {
          remoteOps.push(deleteDoc(doc(db, 'banners', targetId)));
          remoteOps.push(deleteDoc(doc(db, 'hero_banners', targetId)));
        }
      });

      const sweepByField = async (
        colName: 'banners' | 'hero_banners',
        field: 'id' | 'animeId',
        val: string
      ) => {
        const snap = await getDocs(query(collection(db, colName), where(field, '==', val)));
        const extraDeletes: Promise<unknown>[] = [];
        snap.forEach((d) => {
          const data = d.data() || {};
          if (isHeroTombstoneDocId(d.id) || data.isTombstone === true || data.deleted === true) return;
          deletedIds.add(d.id);
          extraDeletes.push(deleteDoc(doc(db, colName, d.id)));
        });
        if (extraDeletes.length > 0) {
          writeDeletedBannerIds(deletedIds);
          await Promise.allSettled(extraDeletes);
        }
      };

      if (cleanId && !isHeroTombstoneDocId(cleanId)) {
        remoteOps.push(sweepByField('banners', 'id', cleanId));
        remoteOps.push(sweepByField('hero_banners', 'id', cleanId));
      }
      if (cleanAnimeId && !isHeroTombstoneDocId(cleanAnimeId)) {
        remoteOps.push(sweepByField('banners', 'animeId', cleanAnimeId));
        remoteOps.push(sweepByField('hero_banners', 'animeId', cleanAnimeId));
      }

      const results = await withTimeout(Promise.allSettled(remoteOps), 8000);
      results.forEach((res) => {
        if (res.status === 'rejected') {
          logFirestoreError(res.reason, OperationType.DELETE, `banners/${cleanId || tombstone.id}`);
        }
      });
    } catch (err: any) {
      logFirestoreError(err, OperationType.DELETE, `banners/${cleanId || tombstone.id}`);
    }
  }

  return nextList;
}

export async function restoreDefaultHeroBanners(): Promise<BannerItem[]> {
  assertVerifiedOwnerForWrite('restore default hero banners');
  const existingTombstones = readHeroBannerTombstones();
  clearHeroBannerTombstones();
  writeDeletedBannerIds(new Set<string>());
  bannersCache = null;
  clearHeroSliderSessionCache();

  if (auth.currentUser) {
    try {
      const tombIds = new Set<string>(existingTombstones.map((t) => t.id));
      const [bannersSnap, heroSnap] = await Promise.allSettled([
        withTimeout(getDocs(collection(db, 'banners')), 8000),
        withTimeout(getDocs(collection(db, 'hero_banners')), 8000),
      ]);
      const collectRemoteTombs = (res: PromiseSettledResult<any>) => {
        if (res.status !== 'fulfilled' || !res.value) return;
        res.value.forEach((d: any) => {
          const data = d.data() || {};
          if (isHeroTombstoneDocId(d.id) || data.isTombstone === true || data.deleted === true) {
            tombIds.add(d.id);
          }
        });
      };
      collectRemoteTombs(bannersSnap);
      collectRemoteTombs(heroSnap);

      if (tombIds.size > 0) {
        const ops: Promise<unknown>[] = [];
        tombIds.forEach((tid) => {
          ops.push(deleteDoc(doc(db, 'banners', tid)));
          ops.push(deleteDoc(doc(db, 'hero_banners', tid)));
        });
        await withTimeout(Promise.allSettled(ops), 8000);
      }
    } catch (err: any) {
      logFirestoreError(err, OperationType.DELETE, 'hero_banners/tombstones');
    }
  }

  const nextList = emitSharedBannersRealtime();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('anivora-banner-tombstones-updated', { detail: { tombstones: [] } })
    );
    window.dispatchEvent(new CustomEvent('anivora-banners-updated', { detail: { banners: nextList } }));
  }
  return nextList;
}

// 8. Watchlist
export async function getUserWatchlist(userId: string): Promise<string[]> {
  if (!userId) return [];
  const localKey = `anivora_watchlist_${userId}`;
  const readLocalWatchlist = (): string[] => {
    try {
      const raw = localStorage.getItem(localKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed.map(String);
      }
    } catch {
      // ignore
    }
    return [];
  };

  if (!auth.currentUser || auth.currentUser.uid !== userId) {
    return readLocalWatchlist();
  }

  try {
    const q = query(collection(db, 'watchlist'), where('userId', '==', userId));
    const snap = await withTimeout(getDocs(q), 2000);
    const ids: string[] = [];
    snap.forEach((d) => {
      const data = d.data() as Watchlist;
      if (data.animeId) ids.push(data.animeId);
    });
    try {
      localStorage.setItem(localKey, JSON.stringify(ids));
    } catch {
      // ignore
    }
    return ids;
  } catch {
    return readLocalWatchlist();
  }
}

export async function toggleWatchlistItem(userId: string, animeId: string): Promise<boolean> {
  if (!userId || !animeId) return false;
  const localKey = `anivora_watchlist_${userId}`;
  let addedLocally = true;
  try {
    const raw = localStorage.getItem(localKey);
    const list: string[] = raw ? JSON.parse(raw) : [];
    const safeList = Array.isArray(list) ? list : [];
    if (safeList.includes(animeId)) {
      addedLocally = false;
      localStorage.setItem(localKey, JSON.stringify(safeList.filter((id) => id !== animeId)));
    } else {
      addedLocally = true;
      localStorage.setItem(localKey, JSON.stringify([...safeList, animeId]));
    }
  } catch {
    // ignore
  }

  if (!auth.currentUser || auth.currentUser.uid !== userId) {
    return addedLocally;
  }

  const docId = `${userId}_${animeId}`;
  const ref = doc(db, 'watchlist', docId);
  try {
    const snap = await withTimeout(getDoc(ref), 2000);
    if (snap.exists()) {
      await deleteDoc(ref);
      return false;
    } else {
      await setDoc(ref, {
        userId,
        animeId,
        addedAt: new Date().toISOString()
      });
      return true;
    }
  } catch {
    return addedLocally;
  }
}

// Watch History helper functions
export async function getWatchHistory(userId: string): Promise<any[]> {
  if (!userId) return [];
  const readLocalHistory = (): any[] => {
    try {
      const local = localStorage.getItem(`anivora_history_${userId}`);
      return local ? JSON.parse(local) : [];
    } catch {
      return [];
    }
  };

  if (!auth.currentUser || auth.currentUser.uid !== userId) {
    return readLocalHistory();
  }

  try {
    const q = query(collection(db, 'watch_history'), where('userId', '==', userId));
    const snap = await withTimeout(getDocs(q), 2000);
    const list: any[] = [];
    snap.forEach((d) => list.push(d.data()));
    return list;
  } catch {
    return readLocalHistory();
  }
}

export async function saveWatchHistory(
  userId: string,
  item: {
    animeId: string;
    episodeId: string;
    progress: number;
    duration: number;
    title: string;
    poster: string;
    seasonNumber?: number;
    episodeNumber?: number;
    episodeTitle?: string;
    isMovie?: boolean;
  }
): Promise<void> {
  if (!userId) return;
  const nowIso = new Date().toISOString();
  try {
    const localKey = `anivora_history_${userId}`;
    const local = localStorage.getItem(localKey);
    const list = local ? JSON.parse(local) : [];
    const safeList = Array.isArray(list) ? list : [];
    const filtered = safeList.filter(
      (i: any) => i.animeId !== item.animeId || i.episodeId !== item.episodeId
    );
    filtered.unshift({ ...item, updatedAt: nowIso });
    localStorage.setItem(localKey, JSON.stringify(filtered.slice(0, 60)));
  } catch {
    // ignore local watch history storage error
  }

  if (!auth.currentUser || auth.currentUser.uid !== userId) {
    return;
  }

  try {
    const docId = `${userId}_${item.animeId}_${item.episodeId}`;
    await setDoc(
      doc(db, 'watch_history', docId),
      sanitizeFirestoreData({
        userId,
        ...item,
        updatedAt: nowIso,
      })
    );
  } catch {
    // non-fatal
  }
}

export async function removeWatchHistoryItem(
  userId: string,
  animeId: string,
  episodeId?: string
): Promise<void> {
  if (!userId || !animeId) return;
  try {
    const localKey = `anivora_history_${userId}`;
    const local = localStorage.getItem(localKey);
    if (local) {
      const parsed = JSON.parse(local);
      if (Array.isArray(parsed)) {
        const next = parsed.filter((i: any) =>
          episodeId ? !(i.animeId === animeId && i.episodeId === episodeId) : i.animeId !== animeId
        );
        localStorage.setItem(localKey, JSON.stringify(next));
      }
    }
  } catch {
    // ignore
  }

  if (!auth.currentUser || auth.currentUser.uid !== userId) {
    return;
  }

  try {
    if (episodeId) {
      await deleteDoc(doc(db, 'watch_history', `${userId}_${animeId}_${episodeId}`));
    } else {
      const q = query(collection(db, 'watch_history'), where('userId', '==', userId));
      const snap = await withTimeout(getDocs(q), 2500);
      const deletes: Promise<void>[] = [];
      snap.forEach((d) => {
        if (d.data()?.animeId === animeId) {
          deletes.push(deleteDoc(d.ref));
        }
      });
      await Promise.all(deletes);
    }
  } catch {
    // non-fatal
  }
}

// 9. Notifications
export async function getNotifications(): Promise<NotificationItem[]> {
  try {
    const snap = await withTimeout(getDocs(collection(db, 'notifications')), 2000);
    if (!snap.empty) {
      const list: NotificationItem[] = [];
      snap.forEach((d) => {
        const data = d.data() as Record<string, any>;
        const ts =
          typeof data.createdAt === 'string'
            ? data.createdAt
            : typeof data.createdAt?.toDate === 'function'
              ? data.createdAt.toDate().toISOString()
              : new Date().toISOString();
        list.push({
          id: data.id || d.id,
          title: data.title || '',
          message: data.message || '',
          target: data.target || 'all',
          createdAt: ts,
        });
      });
      return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }
  } catch (err) {
    console.warn('Error fetching notifications:', err);
  }
  return [];
}

export async function sendNotification(notif: NotificationItem): Promise<void> {
  try {
    await setDoc(doc(db, 'notifications', notif.id), sanitizeFirestoreData(notif));
  } catch (err) {
    console.warn('Notice: Notification saved locally:', err);
  }
}

// 10. App Settings
export async function getAppSettings(): Promise<Record<string, any>> {
  try {
    const snap = await withTimeout(getDocs(collection(db, 'app_settings')), 2000);
    const map: Record<string, any> = {};
    snap.forEach((d) => {
      map[d.id] = d.data().value;
    });
    return map;
  } catch (err) {
    console.warn('Error fetching app settings:', err);
  }
  return {};
}

export async function setAppSetting(key: string, value: any): Promise<void> {
  await setDoc(
    doc(db, 'app_settings', key),
    { key, value, updatedAt: new Date().toISOString() },
    { merge: true }
  );
}

// 11. Live TV Channels (Multi-Source IPTV-org M3U Playlists + Custom M3U / Stream Channels)
// Known dead/stalling/CORS-blocked IPTV hosts to exclude from Live TV streams
const KNOWN_DEAD_LIVE_STREAM_PATTERNS: readonly RegExp[] = EXPANDED_DEAD_LIVE_STREAM_PATTERNS;

export function isKnownDeadLiveStreamUrl(rawUrl?: string | null): boolean {
  const clean = String(rawUrl || '').trim();
  if (!clean) return true;
  return KNOWN_DEAD_LIVE_STREAM_PATTERNS.some((rx) => rx.test(clean));
}

export function mapGroupTitleToCategoryClient(
  rawGroup: string,
  channelName: string,
  forcedCategory?: string
): string {
  const combined = `${rawGroup} ${channelName}`.toLowerCase();
  if (forcedCategory) return forcedCategory;
  if (/(bangla\s*natok|natok|telefilm|ananda\s*tv|atn\s*bangla|deshi\s*tv|zodiak\s*tv|boishakhi|maasranga|ntv\s*bangla|banglavision|rtv\s*bangla)/i.test(combined)) {
    return 'Bangla Natok';
  }
  if (/(bangla\s*serial|enterr\s*10\s*bangla|aakaash\s*aath|zee\s*bangla|star\s*jalsha|colors\s*bangla|ktv\s*bangla|sonar\s*bangla|rupashi\s*bangla|sun\s*bangla|deepto)/i.test(combined)) {
    return 'Bangla Serial';
  }
  if (/(hindi\s*serial|star\s*plus|starplus|utsav\s*plus|colors\s*(tv|hd|mena|apac|rishtey)|shemaroo\s*tv|shemaroo\s*umang|dangal|zee\s*tv|sony\s*set|sony\s*sab|sony\s*pal|star\s*bharat|&tv|dd\s*national|manoranjan\s*grand)/i.test(combined)) {
    return 'Hindi Serial';
  }
  if (/(lifestyle|travel|food|cooking|tlc|living|wellness|home)/i.test(combined)) {
    return 'Lifestyle';
  }
  if (
    /(kids|cartoon|animation|anime|nick|pogo|disney|hungama|sonic|baby|discovery kids|chutti|kochutv|wow\s*kidz|gubbare|green\s*gold)/i.test(
      combined
    )
  ) {
    return 'Anime/Cartoon';
  }
  if (
    /(movie|cinema|film|bollywood|hollywood|action|classic|talkies|pictures|box office|b4u movies|zee cinema|sony max|star gold|&pictures)/i.test(
      combined
    )
  ) {
    return 'Movies';
  }
  if (
    /(news|business|weather|aaj tak|ndtv|republic|india tv|abp|zee news|dd news|times now|cnbc|wion|bbc|cnn|al jazeera|samachar)/i.test(
      combined
    )
  ) {
    return 'News';
  }
  if (
    /(sport|cricket|football|soccer|wrestling|ten sports|star sports|sony ten|dd sports|eurosport|fancode|motor|golf)/i.test(
      combined
    )
  ) {
    return 'Sports';
  }
  if (/(music|mtv|9xm|vh1|b4u music|mastiii|zing|sangeet|melody|radio|hits|song)/i.test(combined)) {
    return 'Music';
  }
  return 'Entertainment';
}

export function parseM3uClientFallback(
  m3uContent: string,
  forcedCategory?: string,
  sourceLabel: string = 'Global'
): LiveChannel[] {
  const lines = m3uContent.split(/\r?\n/);
  const parsed: Array<LiveChannel & { _sortWeight: number }> = [];
  const seenUrls = new Set<string>();
  let pendingMeta: {
    name: string;
    logoUrl: string;
    groupTitle: string;
    tvgId: string;
    isGeoBlocked: boolean;
    isNot247: boolean;
  } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    if (line.startsWith('#EXTINF:')) {
      const logoMatch = line.match(/tvg-logo="([^"]*)"/i);
      const groupMatch = line.match(/group-title="([^"]*)"/i);
      const idMatch = line.match(/tvg-id="([^"]*)"/i);
      const commaIdx = line.lastIndexOf(',');
      const rawName = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : 'Live Channel';
      const isGeoBlocked = /\[geo-?blocked\]/i.test(rawName);
      const isNot247 = /\[not\s*24\/7\]/i.test(rawName);
      const cleanName = rawName.replace(/\s*\[[^\]]*\]\s*/g, ' ').replace(/\s+/g, ' ').trim();

      pendingMeta = {
        name: cleanName || rawName || 'Live Channel',
        logoUrl: logoMatch ? logoMatch[1].trim() : '',
        groupTitle: groupMatch ? groupMatch[1].trim() : forcedCategory || 'General',
        tvgId: idMatch ? idMatch[1].trim() : '',
        isGeoBlocked,
        isNot247,
      };
    } else if (!line.startsWith('#') && /^https?:\/\//i.test(line)) {
      if (
        pendingMeta &&
        !seenUrls.has(line) &&
        !isKnownDeadLiveStreamUrl(line) &&
        !pendingMeta.isGeoBlocked &&
        !pendingMeta.isNot247
      ) {
        seenUrls.add(line);
        const category = mapGroupTitleToCategoryClient(
          pendingMeta.groupTitle,
          pendingMeta.name,
          forcedCategory
        );
        const isHttps = line.toLowerCase().startsWith('https://');
        const sortWeight =
          (isHttps ? 120 : -50) +
          (pendingMeta.logoUrl ? 8 : 0);
        parsed.push({
          id: `iptv-${parsed.length + 1}-${(pendingMeta.tvgId || pendingMeta.name)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .slice(0, 32)}`,
          name: pendingMeta.name,
          logoUrl: pendingMeta.logoUrl,
          groupTitle: pendingMeta.groupTitle || category,
          category,
          language: sourceLabel,
          streamUrl: line,
          streamType: line.toLowerCase().includes('.mp4') ? 'mp4' : 'hls',
          isLive: true,
          viewerCount: 'LIVE',
          currentProgram: `${category} • Live Broadcast`,
          _sortWeight: sortWeight,
        });
      }
      pendingMeta = null;
    }
  }
  parsed.sort((a, b) => b._sortWeight - a._sortWeight);
  return parsed.map(({ _sortWeight: _w, ...ch }) => ch);
}

function normalizeLiveChannelCategory(
  rawCategory?: string,
  groupTitle?: string,
  name: string = ''
): LiveChannel['category'] {
  const c = (rawCategory || '').trim();
  if (c === 'Kids/Cartoon' || c === 'Kids & Cartoons') return 'Anime/Cartoon';
  if (c === 'Anime & Movies') return 'Movies';
  if (
    c === 'Hindi News' ||
    c === 'Regional News' ||
    c === 'World News' ||
    c === 'National News' ||
    c === 'Business News' ||
    c === 'Tech News'
  ) {
    return 'News';
  }
  if (
    c === 'Bangla Natok' ||
    c === 'Bangla Serial' ||
    c === 'Hindi Serial' ||
    c === 'Anime/Cartoon' ||
    c === 'Movies' ||
    c === 'News' ||
    c === 'Entertainment' ||
    c === 'Sports' ||
    c === 'Music' ||
    c === 'Lifestyle'
  ) {
    return c;
  }
  return mapGroupTitleToCategoryClient(groupTitle || c, name);
}

function sanitizeChannelId(rawId?: string, fallbackPrefix: string = 'ch'): string {
  const cleaned = String(rawId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
  if (cleaned) return cleaned;
  return `${fallbackPrefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

export function normalizeFirestoreLiveChannelDoc(
  docId: string,
  raw: Record<string, any>
): LiveChannel | null {
  const streamUrl = typeof raw.streamUrl === 'string' ? raw.streamUrl.trim() : '';
  if (!streamUrl || isFakeDemoStreamUrl(streamUrl)) return null;
  const rawCat = typeof raw.category === 'string' ? raw.category.trim() : 'Entertainment';
  const groupTitle = typeof raw.groupTitle === 'string' && raw.groupTitle.trim() ? raw.groupTitle.trim() : rawCat;
  const lower = streamUrl.toLowerCase();
  const streamType: LiveChannel['streamType'] =
    raw.streamType === 'embed' || raw.streamType === 'mp4' || raw.streamType === 'hls'
      ? raw.streamType
      : lower.includes('.m3u8')
        ? 'hls'
        : /\.(mp4|webm|mkv|mov)(\?|$)/i.test(lower)
          ? 'mp4'
          : 'hls';

  const sortOrderNum =
    typeof raw.sortOrder === 'number' && Number.isFinite(raw.sortOrder)
      ? raw.sortOrder
      : undefined;

  return {
    id: docId,
    name: String(raw.name || 'Live Channel').trim(),
    logoUrl: typeof raw.logoUrl === 'string' ? raw.logoUrl.trim() : '',
    groupTitle,
    category: normalizeLiveChannelCategory(rawCat, groupTitle, String(raw.name || '')),
    language: typeof raw.language === 'string' && raw.language.trim() ? raw.language.trim() : 'Global',
    streamUrl,
    fallbackStreamUrls: Array.isArray(raw.fallbackStreamUrls)
      ? raw.fallbackStreamUrls.filter((u: any) => typeof u === 'string' && u.trim().length > 0)
      : undefined,
    streamType,
    isLive: raw.isLive !== false,
    viewerCount: typeof raw.viewerCount === 'string' ? raw.viewerCount : 'CUSTOM',
    currentProgram:
      typeof raw.currentProgram === 'string' && raw.currentProgram.trim()
        ? raw.currentProgram.trim()
        : `${groupTitle || 'Live'} • Stream`,
    ...(sortOrderNum !== undefined ? { sortOrder: sortOrderNum } : {}),
  };
}

function compareLiveChannelsOrder(
  a: LiveChannel & { _sortTs: number },
  b: LiveChannel & { _sortTs: number }
): number {
  const aHasOrder = typeof a.sortOrder === 'number' && Number.isFinite(a.sortOrder);
  const bHasOrder = typeof b.sortOrder === 'number' && Number.isFinite(b.sortOrder);
  if (aHasOrder && bHasOrder && a.sortOrder !== b.sortOrder) {
    return (a.sortOrder as number) - (b.sortOrder as number);
  }
  if (aHasOrder && !bHasOrder) return -1;
  if (!aHasOrder && bHasOrder) return 1;
  return b._sortTs - a._sortTs;
}

export async function getFirestoreLiveChannels(): Promise<LiveChannel[]> {
  try {
    const snap = await getDocs(collection(db, 'live_channels'));
    const items: Array<LiveChannel & { _sortTs: number }> = [];
    snap.forEach((d) => {
      const raw = d.data() as Record<string, any>;
      const ch = normalizeFirestoreLiveChannelDoc(d.id, raw);
      if (!ch) return;
      const sortTs = Date.parse(raw.updatedAt || raw.createdAt || '') || 0;
      items.push({ ...ch, _sortTs: sortTs });
    });
    items.sort(compareLiveChannelsOrder);
    return items.map(({ _sortTs: _ignored, ...rest }) => rest);
  } catch (err) {
    const info = logFirestoreError(err, OperationType.LIST, 'live_channels');
    throw new Error(info);
  }
}

const liveChannelsSubscribers = new Map<
  (channels: LiveChannel[]) => void,
  ((error: Error) => void) | undefined
>();
let liveChannelsRealtimeLatest: LiveChannel[] | null = null;
let liveChannelsRealtimeUnsub: (() => void) | null = null;
let liveChannelsTeardownTimer: ReturnType<typeof setTimeout> | null = null;

function ensureLiveChannelsRealtimeListener(): void {
  if (liveChannelsTeardownTimer) {
    clearTimeout(liveChannelsTeardownTimer);
    liveChannelsTeardownTimer = null;
  }
  if (liveChannelsRealtimeUnsub) return;
  try {
    liveChannelsRealtimeUnsub = onSnapshot(
      collection(db, 'live_channels'),
      (snap) => {
        const items: Array<LiveChannel & { _sortTs: number }> = [];
        snap.forEach((d) => {
          const raw = d.data() as Record<string, any>;
          const ch = normalizeFirestoreLiveChannelDoc(d.id, raw);
          if (!ch) return;
          const sortTs = Date.parse(raw.updatedAt || raw.createdAt || '') || 0;
          items.push({ ...ch, _sortTs: sortTs });
        });
        items.sort(compareLiveChannelsOrder);
        channelsCache = null;
        const cleaned = items.map(({ _sortTs: _ignored, ...rest }) => rest);
        liveChannelsRealtimeLatest = cleaned;
        liveChannelsSubscribers.forEach((_onErr, onUpdate) => onUpdate(cleaned));
      },
      (err) => {
        const info = logFirestoreError(err, OperationType.LIST, 'live_channels');
        const errorObj = new Error(info);
        liveChannelsSubscribers.forEach((onError) => {
          if (onError) onError(errorObj);
        });
      }
    );
  } catch {
    // Non-blocking fallback
  }
}

export function subscribeToFirestoreLiveChannels(
  onUpdate: (channels: LiveChannel[]) => void,
  onError?: (error: Error) => void
): () => void {
  liveChannelsSubscribers.set(onUpdate, onError);
  if (liveChannelsRealtimeLatest) {
    onUpdate(liveChannelsRealtimeLatest);
  }
  ensureLiveChannelsRealtimeListener();

  return () => {
    liveChannelsSubscribers.delete(onUpdate);
    if (liveChannelsSubscribers.size > 0) return;
    if (liveChannelsTeardownTimer) clearTimeout(liveChannelsTeardownTimer);
    liveChannelsTeardownTimer = setTimeout(() => {
      if (liveChannelsSubscribers.size > 0) return;
      liveChannelsRealtimeUnsub?.();
      liveChannelsRealtimeUnsub = null;
      liveChannelsTeardownTimer = null;
    }, 1500);
  };
}

let publicChannelsCache: { data: LiveChannel[]; ts: number } | null = null;
let publicChannelsInFlight: Promise<LiveChannel[]> | null = null;

export async function getHiddenPublicChannelUrls(): Promise<Set<string>> {
  try {
    const snap = await withTimeout(getDoc(doc(db, 'app_settings', 'live_tv_hidden')), 2000);
    if (snap.exists()) {
      const val = snap.data()?.value;
      if (Array.isArray(val)) {
        return new Set(val.filter((u): u is string => typeof u === 'string' && u.trim().length > 0));
      }
    }
  } catch {
    // non-fatal
  }
  return new Set();
}

export async function hidePublicChannelUrl(streamUrl: string): Promise<void> {
  assertVerifiedOwnerForWrite('remove a public Live TV channel');
  const cleanUrl = streamUrl.trim();
  if (!cleanUrl) return;
  const current = await getHiddenPublicChannelUrls();
  current.add(cleanUrl);
  try {
    await setDoc(doc(db, 'app_settings', 'live_tv_hidden'), {
      key: 'live_tv_hidden',
      value: Array.from(current).slice(0, 500),
      updatedAt: new Date().toISOString(),
    });
    channelsCache = null;
  } catch (err) {
    const info = logFirestoreError(err, OperationType.WRITE, 'app_settings/live_tv_hidden');
    throw new Error(info);
  }
}

export function mergeLiveChannels(
  dbChannels: LiveChannel[],
  publicChannels: LiveChannel[],
  hiddenUrls?: Set<string>
): LiveChannel[] {
  const merged: LiveChannel[] = [];
  const seenKeys = new Set<string>();
  const seenThirdPartyUrls = new Set<string>();

  const pushUnique = (ch: LiveChannel, ignoreHidden: boolean) => {
    if (!ch?.streamUrl || isFakeDemoStreamUrl(ch.streamUrl) || (!ignoreHidden && isKnownDeadLiveStreamUrl(ch.streamUrl))) return;
    const urlKey = ch.streamUrl.trim();
    const isCurated = Boolean(ch.id && ch.id.startsWith('curated-'));
    if (!ignoreHidden && (hiddenUrls?.has(ch.id) || (!isCurated && hiddenUrls?.has(urlKey)))) {
      return;
    }
    const normCategory = normalizeLiveChannelCategory(ch.category, ch.groupTitle, ch.name);
    const nameKey = `${(ch.name || '').toLowerCase().trim()}::${normCategory}`;
    if (seenKeys.has(nameKey)) return;
    if (!isCurated && !ignoreHidden && seenThirdPartyUrls.has(urlKey)) return;

    seenKeys.add(nameKey);
    seenThirdPartyUrls.add(urlKey);
    merged.push({
      ...ch,
      category: normCategory,
      groupTitle: ch.groupTitle || ch.category,
      streamUrl: urlKey,
      fallbackStreamUrls: Array.isArray(ch.fallbackStreamUrls)
        ? ch.fallbackStreamUrls.filter(
            (u) => typeof u === 'string' && u.trim().length > 0 && !isKnownDeadLiveStreamUrl(u)
          )
        : undefined,
    });
  };

  for (const ch of dbChannels) {
    pushUnique(ch, true);
  }
  for (const ch of publicChannels) {
    pushUnique(ch, false);
  }
  return merged;
}

export const VERIFIED_CURATED_LIVE_CHANNELS: LiveChannel[] = FRESH_VERIFIED_LIVE_CHANNELS;

export async function getPublicIptvChannels(forceRefresh: boolean = false): Promise<LiveChannel[]> {
  if (!forceRefresh && publicChannelsCache && Date.now() - publicChannelsCache.ts < 10 * 60_000) {
    return publicChannelsCache.data;
  }
  if (!forceRefresh && publicChannelsInFlight) {
    return publicChannelsInFlight;
  }

  publicChannelsInFlight = (async () => {
    const list: LiveChannel[] = [];
    const seenKeys = new Set<string>();
    const seenThirdPartyUrls = new Set<string>();

    const addUnique = (ch: LiveChannel) => {
      if (!ch?.streamUrl || isFakeDemoStreamUrl(ch.streamUrl) || isKnownDeadLiveStreamUrl(ch.streamUrl)) return;
      const urlKey = ch.streamUrl.trim();
      const normCategory = normalizeLiveChannelCategory(ch.category, ch.groupTitle, ch.name);
      const nameKey = `${(ch.name || '').toLowerCase().trim()}::${normCategory}`;
      const isCurated = Boolean(ch.id && ch.id.startsWith('curated-'));

      if (seenKeys.has(nameKey)) return;
      if (!isCurated && seenThirdPartyUrls.has(urlKey)) return;

      seenKeys.add(nameKey);
      seenThirdPartyUrls.add(urlKey);
      list.push({
        ...ch,
        category: normCategory,
        groupTitle: ch.groupTitle || ch.category,
        streamUrl: urlKey,
        fallbackStreamUrls: Array.isArray(ch.fallbackStreamUrls)
          ? ch.fallbackStreamUrls.filter(
              (u) => typeof u === 'string' && u.trim().length > 0 && !isKnownDeadLiveStreamUrl(u)
            )
          : undefined,
      });
    };

    // Always seed verified instant-play CORS-* Live TV channels first
    for (const curated of VERIFIED_CURATED_LIVE_CHANNELS) {
      addUnique(curated);
    }

    try {
      const res = await fetch(resolveBackendApiUrl('/api/iptv/channels'));
      const ct = String(res.headers.get('content-type') || '').toLowerCase();
      if (res.ok && ct.includes('application/json')) {
        const data = await res.json();
        if (Array.isArray(data?.channels) && data.channels.length > 0) {
          for (const ch of data.channels) {
            addUnique({
              id: ch.id,
              name: ch.name,
              logoUrl: ch.logoUrl || '',
              groupTitle: ch.groupTitle || ch.category,
              category: ch.category || 'Entertainment',
              language: ch.language || 'Global',
              streamUrl: ch.streamUrl,
              fallbackStreamUrls: Array.isArray(ch.fallbackStreamUrls)
                ? ch.fallbackStreamUrls
                : undefined,
              streamType: ch.streamType || 'hls',
              isLive: true,
              viewerCount: ch.quality || 'LIVE',
              currentProgram: `${ch.groupTitle || ch.category} • Live Stream`,
            });
          }
        }
      }
    } catch (err) {
      console.warn('Server IPTV fetch fallback triggered:', err);
    }

    if (list.length < 150) {
      try {
        const clientSources: Array<{ url: string; category?: string; label: string }> = [
          { url: 'https://iptv-org.github.io/iptv/languages/ben.m3u', label: 'Bangla' },
          { url: 'https://iptv-org.github.io/iptv/countries/bd.m3u', label: 'Bangladesh' },
          { url: 'https://iptv-org.github.io/iptv/languages/hin.m3u', label: 'Hindi' },
          { url: 'https://iptv-org.github.io/iptv/countries/in.m3u', label: 'India' },
          { url: 'https://iptv-org.github.io/iptv/languages/eng.m3u', label: 'English' },
          { url: 'https://iptv-org.github.io/iptv/categories/news.m3u', category: 'News', label: 'Global' },
          { url: 'https://iptv-org.github.io/iptv/categories/movies.m3u', category: 'Movies', label: 'Global' },
          { url: 'https://iptv-org.github.io/iptv/categories/sports.m3u', category: 'Sports', label: 'Global' },
          { url: 'https://iptv-org.github.io/iptv/categories/kids.m3u', category: 'Anime/Cartoon', label: 'Global' },
          { url: 'https://iptv-org.github.io/iptv/categories/animation.m3u', category: 'Anime/Cartoon', label: 'Global' },
          { url: 'https://iptv-org.github.io/iptv/categories/entertainment.m3u', category: 'Entertainment', label: 'Global' },
          { url: 'https://iptv-org.github.io/iptv/categories/music.m3u', category: 'Music', label: 'Global' },
          { url: 'https://iptv-org.github.io/iptv/categories/lifestyle.m3u', category: 'Lifestyle', label: 'Global' },
          { url: 'https://iptv-org.github.io/iptv/index.m3u', label: 'Global' },
        ];

        const settled = await Promise.allSettled(clientSources.map((s) => fetch(s.url)));
        for (let i = 0; i < settled.length; i++) {
          const r = settled[i];
          const srcMeta = clientSources[i];
          if (r.status === 'fulfilled' && r.value.ok) {
            const rawText = await r.value.text();
            const sliced = srcMeta.url.endsWith('index.m3u')
              ? rawText.split('\n').slice(0, 2500).join('\n')
              : rawText;
            const parsed = parseM3uClientFallback(sliced, srcMeta.category, srcMeta.label);
            for (const ch of parsed) {
              addUnique(ch);
            }
          }
        }
      } catch (e) {
        console.warn('Direct M3U fallback error:', e);
      }
    }

    publicChannelsCache = { data: list, ts: Date.now() };
    return list;
  })().finally(() => {
    publicChannelsInFlight = null;
  });

  return publicChannelsInFlight;
}

export async function getLiveChannels(forceRefresh: boolean = false): Promise<LiveChannel[]> {
  if (!forceRefresh && channelsCache && Date.now() - channelsCache.ts < 5 * 60_000) {
    return channelsCache.data;
  }
  if (!forceRefresh && channelsInFlight) {
    return channelsInFlight;
  }

  channelsInFlight = (async () => {
    const [dbChannels, publicChannels, hiddenUrls] = await Promise.all([
      withTimeout(getFirestoreLiveChannels(), 3500).catch(() => [] as LiveChannel[]),
      getPublicIptvChannels(forceRefresh),
      getHiddenPublicChannelUrls(),
    ]);

    const merged = mergeLiveChannels(dbChannels, publicChannels, hiddenUrls);
    channelsCache = { data: merged, ts: Date.now() };
    return merged;
  })().finally(() => {
    channelsInFlight = null;
  });

  return channelsInFlight;
}

export async function importCustomM3uOrStream(params: {
  urlOrContent: string;
  customName?: string;
  customCategory?: string;
  customLogoUrl?: string;
  customLanguage?: string;
}): Promise<{ addedCount: number; channels: LiveChannel[]; firstChannel: LiveChannel | null }> {
  assertVerifiedOwnerForWrite('import custom M3U playlists and stream URLs');
  channelsCache = null;

  const raw = params.urlOrContent.trim();
  if (!raw) {
    throw new Error('Please paste a valid .m3u playlist URL, #EXTM3U text, or direct stream URL.');
  }

  const chosenCategory = params.customCategory?.trim() || 'Entertainment';
  const chosenLanguage = params.customLanguage?.trim() || 'Custom';
  let parsedChannels: LiveChannel[] = [];

  // Case 1: Admin pasted raw #EXTM3U content directly
  if (raw.includes('#EXTM3U') || raw.includes('#EXTINF:')) {
    parsedChannels = parseM3uClientFallback(raw, params.customCategory, chosenLanguage);
  } else if (raw.startsWith('http://') || raw.startsWith('https://')) {
    const lower = raw.toLowerCase();
    const looksLikeM3uPlaylist =
      (lower.endsWith('.m3u') || lower.includes('.m3u?') || lower.includes('playlist')) &&
      !lower.includes('.m3u8');

    if (looksLikeM3uPlaylist) {
      try {
        const res = await authorizedAdminFetch(
          `/api/iptv/parse-custom?url=${encodeURIComponent(raw)}${
            params.customCategory ? `&category=${encodeURIComponent(params.customCategory)}` : ''
          }`
        );
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data?.channels) && data.channels.length > 0) {
            parsedChannels = data.channels.map((ch: any, idx: number) => ({
              id: sanitizeChannelId(ch.id, `custom-m3u-${idx}`),
              name: ch.name || `Custom Channel ${idx + 1}`,
              logoUrl: ch.logoUrl || params.customLogoUrl?.trim() || '',
              groupTitle: ch.groupTitle || chosenCategory,
              category: ch.category || chosenCategory,
              language: chosenLanguage === 'Custom' ? 'Custom M3U' : chosenLanguage,
              streamUrl: ch.streamUrl,
              streamType: ch.streamType || 'hls',
              isLive: true,
              viewerCount: 'CUSTOM',
              currentProgram: 'Custom M3U Playlist',
            }));
          }
        }
      } catch {
        // Fallback to direct client fetch if CORS allows
      }

      if (parsedChannels.length === 0) {
        const directRes = await fetch(raw);
        if (directRes.ok) {
          const text = await directRes.text();
          if (text.includes('#EXTINF:')) {
            parsedChannels = parseM3uClientFallback(text, params.customCategory, chosenLanguage);
          }
        }
      }
    }

    // Direct single stream (.m3u8, .mp4, or embed URL)
    if (parsedChannels.length === 0) {
      const inferredName =
        params.customName?.trim() ||
        raw
          .split('/')
          .filter(Boolean)
          .pop()
          ?.replace(/\.(m3u8|mp4|m3u).*$/i, '')
          .replace(/[-_]+/g, ' ') ||
        'Custom Live Stream';

      const singleChannel: LiveChannel = {
        id: sanitizeChannelId(`custom-stream-${Date.now()}`),
        name: inferredName,
        logoUrl: params.customLogoUrl?.trim() || '',
        groupTitle: chosenCategory,
        category: chosenCategory,
        language: chosenLanguage,
        streamUrl: raw,
        streamType: lower.includes('.m3u8')
          ? 'hls'
          : /\.(mp4|webm|mkv|mov)(\?|$)/i.test(lower)
            ? 'mp4'
            : lower.includes('embed')
              ? 'embed'
              : 'hls',
        isLive: true,
        viewerCount: 'CUSTOM',
        currentProgram: 'Direct Custom Stream',
      };

      await saveLiveChannel(singleChannel);
      return {
        addedCount: 1,
        channels: [singleChannel],
        firstChannel: singleChannel,
      };
    }
  } else {
    throw new Error('URL must start with http:// or https://, or contain #EXTM3U playlist entries.');
  }

  // Persist up to 200 playlist channels directly to Firestore 'live_channels' in atomic batches
  const batchLimit = parsedChannels.slice(0, 200);
  const nowIso = new Date().toISOString();
  const savedChannels: LiveChannel[] = batchLimit.map((ch, idx) => ({
    ...ch,
    id: sanitizeChannelId(ch.id || `custom-m3u-${Date.now()}-${idx}`, `custom-m3u-${idx}`),
    logoUrl: ch.logoUrl || params.customLogoUrl?.trim() || '',
    groupTitle: ch.groupTitle || chosenCategory,
    category: ch.category || chosenCategory,
    language: ch.language || chosenLanguage,
    viewerCount: 'CUSTOM',
    isLive: true,
  }));

  try {
    const CHUNK_SIZE = 400;
    for (let i = 0; i < savedChannels.length; i += CHUNK_SIZE) {
      const chunk = savedChannels.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      for (const ch of chunk) {
        const docPayload = sanitizeFirestoreData({
          ...ch,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        batch.set(doc(db, 'live_channels', ch.id), docPayload, { merge: true });
      }
      await batch.commit();
    }
  } catch (err) {
    const info = logFirestoreError(err, OperationType.WRITE, 'live_channels');
    throw new Error(info);
  }

  return {
    addedCount: savedChannels.length,
    channels: savedChannels,
    firstChannel: savedChannels[0] || null,
  };
}

export async function saveLiveChannel(channel: LiveChannel): Promise<void> {
  assertVerifiedOwnerForWrite('save live TV channels or custom streams');
  channelsCache = null;
  const safeId = sanitizeChannelId(channel.id, 'ch');
  const nowIso = new Date().toISOString();
  const cleanChannel = sanitizeFirestoreData({
    ...channel,
    id: safeId,
    name: channel.name.trim(),
    streamUrl: channel.streamUrl.trim(),
    logoUrl: (channel.logoUrl || '').trim(),
    groupTitle: (channel.groupTitle || channel.category || 'Entertainment').trim(),
    updatedAt: nowIso,
    createdAt: (channel as any).createdAt || nowIso,
  });

  try {
    await setDoc(doc(db, 'live_channels', safeId), cleanChannel, { merge: true });
  } catch (err) {
    const info = logFirestoreError(err, OperationType.WRITE, `live_channels/${safeId}`);
    throw new Error(info);
  }
}

export async function reorderLiveChannels(orderedChannels: LiveChannel[]): Promise<void> {
  assertVerifiedOwnerForWrite('reorder live TV channels');
  channelsCache = null;
  const nowIso = new Date().toISOString();
  try {
    await Promise.all(
      orderedChannels.map((ch, idx) => {
        const safeId = sanitizeChannelId(ch.id, 'ch');
        return setDoc(
          doc(db, 'live_channels', safeId),
          { sortOrder: idx, updatedAt: nowIso },
          { merge: true }
        );
      })
    );
  } catch (err) {
    const info = logFirestoreError(err, OperationType.WRITE, 'live_channels/reorder');
    throw new Error(info);
  }
}

export async function deleteLiveChannel(id: string): Promise<void> {
  assertVerifiedOwnerForWrite('delete live TV channels or custom streams');
  channelsCache = null;
  const cleanId = id.trim();
  if (!cleanId) throw new Error('Invalid channel ID.');
  try {
    await deleteDoc(doc(db, 'live_channels', cleanId));
  } catch (err) {
    const info = logFirestoreError(err, OperationType.DELETE, `live_channels/${cleanId}`);
    throw new Error(info);
  }
}

function normalizeTicketTimestamp(val: any): string {
  if (!val) return new Date().toISOString();
  if (typeof val === 'string') return val;
  if (typeof val?.toDate === 'function') return val.toDate().toISOString();
  if (typeof val?.seconds === 'number') return new Date(val.seconds * 1000).toISOString();
  return new Date().toISOString();
}

export function isSupportTicketOpen(ticket?: Partial<SupportTicket> | Record<string, any> | null): boolean {
  if (!ticket) return false;
  const st = String(ticket.status || 'open').trim().toLowerCase();
  return st !== 'resolved' && st !== 'dismissed';
}

const LOCAL_DELETED_SUPPORT_TICKETS_KEY = 'anivora_deleted_support_tickets_v1';

function readDeletedSupportTicketIds(): Set<string> {
  if (typeof window === 'undefined') return new Set<string>();
  try {
    const raw = localStorage.getItem(LOCAL_DELETED_SUPPORT_TICKETS_KEY);
    if (!raw) return new Set<string>();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set<string>(parsed.map((id) => String(id || '').trim()).filter(Boolean));
    }
  } catch {
    // ignore storage errors
  }
  return new Set<string>();
}

function writeDeletedSupportTicketIds(ids: Set<string>): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(LOCAL_DELETED_SUPPORT_TICKETS_KEY, JSON.stringify(Array.from(ids)));
  } catch {
    // ignore storage errors
  }
}

function emitSupportTicketsUpdatedEvent(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent('anivora-support-tickets-updated'));
  } catch {
    // ignore
  }
}

function upsertTicketInLocalCache(ticket: SupportTicket) {
  try {
    const deletedIds = readDeletedSupportTicketIds();
    if (deletedIds.has(ticket.id)) {
      deletedIds.delete(ticket.id);
      writeDeletedSupportTicketIds(deletedIds);
    }
    const existing = localStorage.getItem('anivora_support_tickets');
    const tickets: SupportTicket[] = existing ? JSON.parse(existing) : [];
    const filtered = tickets.filter((t) => t.id !== ticket.id && !deletedIds.has(t.id));
    filtered.unshift(ticket);
    localStorage.setItem('anivora_support_tickets', JSON.stringify(filtered));
    emitSupportTicketsUpdatedEvent();
  } catch (err) {
    console.warn('Error updating local support ticket cache:', err);
  }
}

export async function saveSupportTicket(
  ticket: SupportTicket,
  options?: { skipFirestore?: boolean }
): Promise<void> {
  upsertTicketInLocalCache(ticket);

  if (typeof window !== 'undefined' && typeof fetch !== 'undefined') {
    void fetch(resolveBackendApiUrl('/api/support/tickets'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(ticket),
    }).catch(() => {});
  }

  if (options?.skipFirestore || !auth.currentUser) {
    return;
  }

  try {
    await withTimeout(
      setDoc(doc(db, 'support_tickets', ticket.id), {
        id: ticket.id,
        userId: ticket.userId,
        userEmail: ticket.userEmail,
        message: ticket.message,
        userMessage: ticket.message,
        aiReply: ticket.aiReply || '',
        status: ticket.status || 'open',
        createdAt: ticket.createdAt || new Date().toISOString(),
        createdAtIso: ticket.createdAt || new Date().toISOString(),
      }),
      2500
    );
  } catch (err) {
    console.warn('Firestore saveSupportTicket notice (cached locally):', err);
  }
}

export async function getSupportTickets(): Promise<SupportTicket[]> {
  const deletedIds = readDeletedSupportTicketIds();
  const merged = new Map<string, SupportTicket>();

  // 1. Read local cache first so UI has immediate tickets and local status updates
  try {
    const existing = localStorage.getItem('anivora_support_tickets');
    if (existing) {
      const localList: SupportTicket[] = JSON.parse(existing);
      for (const localItem of localList) {
        if (localItem?.id && !deletedIds.has(localItem.id)) {
          merged.set(localItem.id, localItem);
        }
      }
    }
  } catch (err) {
    console.warn('Error fetching support tickets from local storage:', err);
  }

  // 2. Fetch from backend persistent support tickets registry
  if (typeof window !== 'undefined' && typeof fetch !== 'undefined') {
    try {
      const res = await fetch(resolveBackendApiUrl('/api/support/tickets'), {
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.tickets)) {
          for (const raw of data.tickets) {
            const id = String(raw?.id || '').trim();
            if (!id || deletedIds.has(id)) continue;
            const item: SupportTicket = {
              id,
              userId: String(raw.userId || ''),
              userEmail: String(raw.userEmail || 'viewer@anivora.com'),
              message: String(raw.message || raw.userMessage || ''),
              aiReply: raw.aiReply ? String(raw.aiReply) : undefined,
              status: (raw.status as SupportTicket['status']) || 'open',
              createdAt: normalizeTicketTimestamp(raw.createdAtIso || raw.createdAt),
            };
            merged.set(id, item);
          }
        }
      }
    } catch {
      // ignore backend network error
    }
  }

  // 3. Fetch from Firestore `support_tickets`
  if (auth.currentUser) {
    try {
      const isOwner = isCurrentUserVerifiedAdmin(auth.currentUser) || hasPersistedVerifiedAdminSession();
      const qRef = isOwner
        ? collection(db, 'support_tickets')
        : query(collection(db, 'support_tickets'), where('userId', '==', auth.currentUser.uid));
      const snap = await withTimeout(getDocs(qRef), 2500);
      snap.forEach((d) => {
        const raw = d.data() as Record<string, any>;
        const id = String(raw.id || d.id).trim();
        if (!id || deletedIds.has(id)) return;
        const item: SupportTicket = {
          id,
          userId: raw.userId || '',
          userEmail: raw.userEmail || 'viewer@anivora.com',
          message: raw.message || raw.userMessage || '',
          aiReply: raw.aiReply || undefined,
          status: (raw.status as SupportTicket['status']) || 'open',
          createdAt: normalizeTicketTimestamp(raw.createdAtIso || raw.createdAt),
        };
        merged.set(item.id, item);
      });
    } catch {
      // Fall back to local/backend cache silently
    }
  }

  const combined = Array.from(merged.values()).sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );

  try {
    localStorage.setItem('anivora_support_tickets', JSON.stringify(combined));
  } catch {
    // ignore storage quota errors
  }

  return combined;
}

export function subscribeToSupportTickets(
  onUpdate: (tickets: SupportTicket[]) => void
): () => void {
  let disposed = false;
  let unsubFirestore: (() => void) | null = null;

  const refreshAll = async () => {
    if (disposed) return;
    try {
      const list = await getSupportTickets();
      if (!disposed) {
        onUpdate(list);
      }
    } catch {
      // ignore
    }
  };

  // Emit cached tickets immediately on subscribe
  try {
    const deletedIds = readDeletedSupportTicketIds();
    const raw = typeof window !== 'undefined' ? localStorage.getItem('anivora_support_tickets') : null;
    if (raw) {
      const parsed = (JSON.parse(raw) as SupportTicket[]).filter((t) => t?.id && !deletedIds.has(t.id));
      onUpdate(parsed);
    }
  } catch {
    // ignore
  }

  void refreshAll();

  const attachFirestoreListener = () => {
    if (disposed || unsubFirestore) return;
    if (!auth.currentUser) return;
    try {
      const isOwner = isCurrentUserVerifiedAdmin(auth.currentUser) || hasPersistedVerifiedAdminSession();
      const qRef = isOwner
        ? collection(db, 'support_tickets')
        : query(collection(db, 'support_tickets'), where('userId', '==', auth.currentUser.uid));
      unsubFirestore = onSnapshot(
        qRef,
        (snap) => {
          if (disposed) return;
          const deletedIds = readDeletedSupportTicketIds();
          const merged = new Map<string, SupportTicket>();
          try {
            const existing = localStorage.getItem('anivora_support_tickets');
            if (existing) {
              for (const localItem of JSON.parse(existing) as SupportTicket[]) {
                if (localItem?.id && !deletedIds.has(localItem.id)) {
                  merged.set(localItem.id, localItem);
                }
              }
            }
          } catch {
            // ignore
          }
          snap.forEach((d) => {
            const raw = d.data() as Record<string, any>;
            const id = String(raw.id || d.id).trim();
            if (!id || deletedIds.has(id)) return;
            merged.set(id, {
              id,
              userId: raw.userId || '',
              userEmail: raw.userEmail || 'viewer@anivora.com',
              message: raw.message || raw.userMessage || '',
              aiReply: raw.aiReply || undefined,
              status: (raw.status as SupportTicket['status']) || 'open',
              createdAt: normalizeTicketTimestamp(raw.createdAtIso || raw.createdAt),
            });
          });
          const sorted = Array.from(merged.values()).sort(
            (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
          );
          try {
            localStorage.setItem('anivora_support_tickets', JSON.stringify(sorted));
          } catch {
            // ignore
          }
          onUpdate(sorted);
        },
        () => {
          void refreshAll();
        }
      );
    } catch {
      // ignore
    }
  };

  attachFirestoreListener();

  const handleUpdated = () => {
    void refreshAll();
  };
  const handleAdminSession = () => {
    if (!unsubFirestore) attachFirestoreListener();
    void refreshAll();
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('anivora-support-tickets-updated', handleUpdated);
    window.addEventListener('anivora-admin-session-updated', handleAdminSession);
  }

  const pollTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    if (!unsubFirestore) attachFirestoreListener();
    void refreshAll();
  }, 12_000);

  return () => {
    disposed = true;
    clearInterval(pollTimer);
    if (unsubFirestore) {
      unsubFirestore();
      unsubFirestore = null;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('anivora-support-tickets-updated', handleUpdated);
      window.removeEventListener('anivora-admin-session-updated', handleAdminSession);
    }
  };
}

export async function updateSupportTicketStatus(
  ticketId: string,
  status: 'open' | 'Pending Admin Review' | 'resolved' | 'dismissed'
): Promise<void> {
  try {
    const existing = localStorage.getItem('anivora_support_tickets');
    if (existing) {
      const tickets: SupportTicket[] = JSON.parse(existing);
      const updated = tickets.map((t) => (t.id === ticketId ? { ...t, status } : t));
      localStorage.setItem('anivora_support_tickets', JSON.stringify(updated));
    }
  } catch (err) {
    console.warn('Error updating ticket status in local storage:', err);
  }

  emitSupportTicketsUpdatedEvent();

  if (typeof window !== 'undefined' && typeof fetch !== 'undefined') {
    void fetch(resolveBackendApiUrl(`/api/support/tickets/${encodeURIComponent(ticketId)}`), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    }).catch(() => {});
  }

  if (auth.currentUser) {
    try {
      await withTimeout(updateDoc(doc(db, 'support_tickets', ticketId), { status }), 2500);
    } catch (err) {
      console.warn('Firestore updateSupportTicketStatus notice:', err);
    }
  }
}

export async function deleteSupportTicket(ticketId: string): Promise<void> {
  const deletedIds = readDeletedSupportTicketIds();
  deletedIds.add(ticketId);
  writeDeletedSupportTicketIds(deletedIds);

  try {
    const existing = localStorage.getItem('anivora_support_tickets');
    if (existing) {
      const tickets: SupportTicket[] = JSON.parse(existing);
      const filtered = tickets.filter((t) => t.id !== ticketId);
      localStorage.setItem('anivora_support_tickets', JSON.stringify(filtered));
    }
  } catch (err) {
    console.warn('Error deleting support ticket from local storage:', err);
  }

  emitSupportTicketsUpdatedEvent();

  if (typeof window !== 'undefined' && typeof fetch !== 'undefined') {
    void fetch(resolveBackendApiUrl(`/api/support/tickets/${encodeURIComponent(ticketId)}`), {
      method: 'DELETE',
    }).catch(() => {});
  }

  if (auth.currentUser) {
    try {
      await withTimeout(deleteDoc(doc(db, 'support_tickets', ticketId)), 2500);
    } catch (err) {
      console.warn('Firestore deleteSupportTicket notice:', err);
    }
  }
}

export interface ServerVideoValidationResult {
  valid: boolean;
  reachable: boolean;
  streamType?: 'hls' | 'mp4' | 'embed';
  detectedQualities?: Array<{ label: string; url: string }>;
  thumbnailValid?: boolean;
  statusCode?: number | null;
  error?: string;
}

export async function validateStreamUrlWithServer(params: {
  videoUrl: string;
  thumbnailUrl?: string;
  requestedStreamType?: 'hls' | 'mp4' | 'embed';
}): Promise<ServerVideoValidationResult> {
  const videoUrl = params.videoUrl.trim();
  const thumbnailUrl = params.thumbnailUrl?.trim();

  if (!/^https?:\/\/.+/i.test(videoUrl)) {
    return { valid: false, reachable: false, error: 'Video URL must start with http:// or https://.' };
  }
  if (isFakeDemoStreamUrl(videoUrl)) {
    return {
      valid: false,
      reachable: false,
      error: 'Demo or sample streams are blocked. Please supply an authorized video URL.',
    };
  }
  if (thumbnailUrl && isFakeDemoStreamUrl(thumbnailUrl)) {
    return {
      valid: false,
      reachable: false,
      thumbnailValid: false,
      error: 'Placeholder thumbnail domains are blocked. Please supply a real thumbnail image URL.',
    };
  }

  try {
    await auth.authStateReady();
  } catch {
    // proceed to check currentUser
  }

  const user = auth.currentUser;
  if (!user) {
    return {
      valid: false,
      reachable: false,
      error: 'Sign in with a verified Admin account to validate stream URLs.',
    };
  }

  try {
    const res = await authorizedAdminFetch('/api/videos/validate-url', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        videoUrl,
        ...(thumbnailUrl ? { thumbnailUrl } : {}),
        ...(params.requestedStreamType ? { requestedStreamType: params.requestedStreamType } : {}),
      }),
    });

    const data = await res.json().catch(() => null);
    if (!res.ok) {
      return {
        valid: false,
        reachable: false,
        statusCode: res.status,
        error: data?.error || `Stream validation failed (HTTP ${res.status}).`,
      };
    }

    return {
      valid: Boolean(data?.valid),
      reachable: Boolean(data?.reachable),
      streamType: data?.streamType,
      detectedQualities: Array.isArray(data?.detectedQualities) ? data.detectedQualities : undefined,
      thumbnailValid: data?.thumbnailValid,
      statusCode: data?.statusCode ?? 200,
      error: data?.error,
    };
  } catch (err: any) {
    return {
      valid: false,
      reachable: false,
      error: err?.message || 'Unable to reach URL validation service.',
    };
  }
}

export async function getSyncHistoryLogs(): Promise<SyncHistory[]> {
  if (!isCurrentUserVerifiedAdmin(auth.currentUser)) {
    return [];
  }
  try {
    const snap = await withTimeout(getDocs(collection(db, 'sync_history')), 5000);
    const rows: SyncHistory[] = [];
    snap.forEach((d) => {
      const data = d.data() as SyncHistory;
      rows.push({
        id: data.id || d.id,
        timestamp: data.timestamp || new Date().toISOString(),
        moviesFound: Number(data.moviesFound) || 0,
        moviesImported: Number(data.moviesImported) || 0,
        status: data.status === 'error' ? 'error' : 'success',
        error: data.error,
        trigger: data.trigger === 'manual' ? 'manual' : 'automatic',
      });
    });
    return rows.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp)).slice(0, 15);
  } catch {
    return [];
  }
}

/**
 * Owner-only TMDB Auto-Sync Persistence:
 * Fetches Trending + Hollywood + Bollywood + Anime movies from /api/tmdb/sync (with client TMDB fallback)
 * and permanently persists every record into Cloud Firestore (`movies`, `anime`, `episodes`, `sync_history`),
 * respecting previously deleted IDs unless `respectDeleted = false`.
 */
export async function syncTmdbMoviesToFirestore(options?: {
  trigger?: 'manual' | 'automatic';
  respectDeleted?: boolean;
}): Promise<{
  moviesFound: number;
  moviesImported: number;
  hollywoodCount: number;
  bollywoodCount: number;
  animeCount: number;
  syncedMovies: Movie[];
}> {
  assertVerifiedOwnerForWrite('sync TMDB movies to Firestore');
  const trigger = options?.trigger || 'manual';
  const respectDeleted = options?.respectDeleted ?? true;
  const deletedIds = respectDeleted ? readDeletedIds() : new Set<string>();

  let rawList: any[] = [];
  let serverPersisted = false;

  try {
    const res = await authorizedAdminFetch('/api/tmdb/sync', { method: 'POST' });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data?.syncedMovies)) {
        rawList = data.syncedMovies;
        serverPersisted = Boolean(data.serverPersisted);
      }
    }
  } catch {
    // Fallback to direct TMDB showcase discovery
  }

  if (rawList.length === 0) {
    rawList = await fetchTmdbCategoryShowcase(true);
  }

  const existingMovies = await getMovies(true).catch(() => [] as Movie[]);
  const existingById = new Map(existingMovies.map((m) => [m.id, m]));
  const existingByTmdb = new Map(
    existingMovies.filter((m) => m.tmdbId).map((m) => [Number(m.tmdbId), m])
  );

  const candidates = rawList.filter((item) => {
    const id = String(item?.id || `tmdb-${item?.tmdbId || ''}`);
    if (!id || (respectDeleted && deletedIds.has(id))) return false;
    return Boolean(item?.title && item?.posterUrl);
  });

  let importedCount = 0;
  const persistedMovies: Movie[] = [];
  const persistedAnime: Anime[] = [];

  if (!serverPersisted && candidates.length > 0) {
    // Write permanently via authenticated owner Firestore client SDK in safe batches
    const CHUNK_SIZE = 15;
    for (let start = 0; start < candidates.length; start += CHUNK_SIZE) {
      const chunk = candidates.slice(start, start + CHUNK_SIZE);
      const batch = writeBatch(db);

      for (const raw of chunk) {
        const tmdbId = Number(raw.tmdbId) || undefined;
        const existingMatch =
          existingById.get(String(raw.id)) ||
          (tmdbId ? existingByTmdb.get(tmdbId) : undefined);

        const isNew = !existingMatch;
        if (isNew) importedCount++;

        const cleanMovie = validateAndNormalizeMovie({
          ...(existingMatch || {}),
          ...raw,
          id: existingMatch?.id || String(raw.id || `tmdb-${tmdbId}`),
          tmdbId,
          // Preserve custom video URL if owner already attached one manually
          videoUrl: existingMatch?.isAdminPost && existingMatch.videoUrl
            ? existingMatch.videoUrl
            : raw.videoUrl,
          isAdminPost: existingMatch?.isAdminPost ?? false,
          isApproved: existingMatch?.isApproved ?? true,
          published: existingMatch?.published ?? true,
          createdAt: existingMatch?.createdAt || raw.createdAt || new Date().toISOString(),
        });

        const companionAnime = validateAndNormalizeAnime({
          id: cleanMovie.id,
          tmdbId: cleanMovie.tmdbId,
          title: cleanMovie.title,
          originalTitle: cleanMovie.originalTitle,
          description: cleanMovie.description,
          posterUrl: cleanMovie.posterUrl,
          bannerUrl: cleanMovie.bannerUrl,
          rating: cleanMovie.rating,
          releaseYear: cleanMovie.releaseYear,
          genres: cleanMovie.genres,
          category: cleanMovie.category,
          originalLanguage: cleanMovie.originalLanguage,
          totalSeasons: 1,
          totalEpisodes: raw.type === 'TV Series' ? 12 : 1,
          audioLanguages: cleanMovie.audioLanguages,
          type: raw.type === 'TV Series' ? 'TV Series' : 'Movie',
          status: 'Completed',
          isPopular: cleanMovie.isPopular ?? true,
          isTrending: cleanMovie.isTrending ?? true,
          published: cleanMovie.published ?? true,
          tagline: `${cleanMovie.category || 'Full Movie'} • ${cleanMovie.duration}`,
          videoUrl: cleanMovie.videoUrl || '',
          streamType: cleanMovie.streamType || 'embed',
          duration: cleanMovie.duration,
          createdAt: cleanMovie.createdAt,
          updatedAt: cleanMovie.updatedAt,
          isAdminPost: cleanMovie.isAdminPost ?? false,
        });

        batch.set(doc(db, 'movies', cleanMovie.id), cleanMovie, { merge: true });
        batch.set(doc(db, 'anime', companionAnime.id), companionAnime, { merge: true });
        persistedMovies.push(cleanMovie);
        persistedAnime.push(companionAnime);
      }

      try {
        await withTimeout(batch.commit(), 15000);
      } catch (err: any) {
        const info = logFirestoreError(err, OperationType.WRITE, 'movies');
        throw new Error(err?.message || `Failed to save synced TMDB movies (${info})`);
      }
    }
  } else {
    for (const raw of candidates) {
      const cleanMovie = validateAndNormalizeMovie(raw);
      persistedMovies.push(cleanMovie);
      if (!existingById.has(cleanMovie.id)) importedCount++;
    }
  }

  // Record sync history log in Firestore
  const syncId = `sync-${Date.now()}`;
  try {
    const historyEntry: SyncHistory = {
      id: syncId,
      timestamp: new Date().toISOString(),
      moviesFound: candidates.length,
      moviesImported: importedCount,
      status: 'success',
      trigger,
    };
    await setDoc(doc(db, 'sync_history', syncId), historyEntry, { merge: true });
  } catch {
    // Non-fatal history write error
  }

  for (const m of persistedMovies) unmarkIdDeleted(m.id);
  upsertPersistentList(CUSTOM_MOVIES_KEY, persistedMovies, true);
  if (persistedAnime.length > 0) {
    upsertPersistentList(PERSISTENT_ANIME_KEY, persistedAnime, true);
    upsertPersistentList(LEGACY_CATALOG_KEY, persistedAnime, true);
  }
  invalidateCatalogCaches();

  const hollywoodCount = persistedMovies.filter(
    (m) => classifyCatalogCategory(m) === 'Hollywood Movies'
  ).length;
  const bollywoodCount = persistedMovies.filter(
    (m) => classifyCatalogCategory(m) === 'Bollywood Movies'
  ).length;
  const animeCount = persistedMovies.filter(
    (m) => classifyCatalogCategory(m) === 'Anime'
  ).length;

  return {
    moviesFound: candidates.length,
    moviesImported: importedCount,
    hollywoodCount,
    bollywoodCount,
    animeCount,
    syncedMovies: persistedMovies,
  };
}



// 13. CRICKET LIVE CHANNEL Section (Isolated from existing Live TV categories & channels)
const CRICKET_SETTINGS_DOC_ID = 'cricket_live_channels';

const CRICKET_NAME_REGEX =
  /\b(cricket|willow|star\s*sports|sony\s*(ten|sports)|ten\s*(sports|cricket)|dd\s*sports|ptv\s*sports|a\s*sports|t\s*sports|tsports|sky\s*sports\s*cricket|fox\s*cricket|astro\s*cricket|supersport\s*cricket|geo\s*super|fancode|icc|ipl)\b/i;

const DEAD_CRICKET_STREAM_PATTERNS = [
  'd36r8jifhgsk5j.cloudfront.net',
  'tvsen5.aynaott.com',
  'tvsen5.aynascope.net',
  '103.250.28.74',
  '121.91.61.106',
  'real-vk.proxy.nellaiiptv.com',
  'r2.amml.in',
];

export function isDeadOrBlockedCricketUrl(url?: string): boolean {
  if (!url || typeof url !== 'string') return true;
  const trimmed = url.trim().toLowerCase();
  if (!trimmed.startsWith('https://')) return true;
  return DEAD_CRICKET_STREAM_PATTERNS.some((pattern) => trimmed.includes(pattern));
}

export const VERIFIED_CRICKET_LIVE_CHANNELS: LiveChannel[] = [
  {
    id: 'cricket-master-gold-hd',
    name: 'Cricket Gold HD (1080p)',
    category: 'Cricket Live',
    groupTitle: 'Cricket Master',
    logoUrl: '',
    streamUrl:
      'https://streams2.sofast.tv/ptnr-yupptv/title-cricketgold/v1/master/611d79b11b77e2f571934fd80ca1413453772ac7/b2048bb8-1686-4432-aa50-647245383e0c/manifest.m3u8',
    fallbackStreamUrls: [
      'https://cdn.pishow.tv/ott/live/1161/master.m3u8',
      'https://30a-tv.com/feeds/vidaa/golf.m3u8',
    ],
    streamType: 'hls',
    language: 'English • 1080p HD',
    isLive: true,
    viewerCount: '1080p HD',
    currentProgram: '24/7 Live International Cricket & Classic Test/ODI Matches',
  },
  {
    id: 'cricket-master-dd-sports-hd',
    name: 'DD Sports HD (1080p)',
    category: 'Cricket Live',
    groupTitle: 'Cricket Master',
    logoUrl: '',
    streamUrl: 'https://cdn.pishow.tv/ott/live/1161/master.m3u8',
    fallbackStreamUrls: [
      'https://streams2.sofast.tv/ptnr-yupptv/title-cricketgold/v1/master/611d79b11b77e2f571934fd80ca1413453772ac7/b2048bb8-1686-4432-aa50-647245383e0c/manifest.m3u8',
      'https://30a-tv.com/feeds/vidaa/golf.m3u8',
    ],
    streamType: 'hls',
    language: 'India • 1080p HD',
    isLive: true,
    viewerCount: '1080p HD',
    currentProgram: 'Team India Live Cricket & National Sports Broadcast',
  },
  {
    id: 'cricket-master-star-sports-2',
    name: 'Star Sports 2 Cricket',
    category: 'Cricket Live',
    groupTitle: 'Cricket Master',
    logoUrl: '',
    streamUrl:
      'https://streams2.sofast.tv/ptnr-yupptv/title-cricketgold/v1/master/611d79b11b77e2f571934fd80ca1413453772ac7/b2048bb8-1686-4432-aa50-647245383e0c/manifest.m3u8',
    fallbackStreamUrls: [
      'https://cdn.pishow.tv/ott/live/1161/master.m3u8',
      'https://live-us1.thaimomo.com/live-as/chtsport-1/playlist.m3u8',
    ],
    streamType: 'hls',
    language: 'India • Live HD',
    isLive: true,
    viewerCount: 'LIVE HD',
    currentProgram: 'Live Cricket Series, IPL Highlights & Match Center',
  },
  {
    id: 'cricket-master-atg-sports',
    name: 'ATG Live Sports Arena (720p)',
    category: 'Cricket Live',
    groupTitle: 'Cricket Master',
    logoUrl: '',
    streamUrl:
      'https://kanal75xto-llhls.akamaized.net/live/Data/atg-kanal-15-02a-rr/HLS-Legacy-HL/atg-kanal-15-02a-rr.m3u8',
    fallbackStreamUrls: [
      'https://cdn.pishow.tv/ott/live/1161/master.m3u8',
      'https://streams2.sofast.tv/ptnr-yupptv/title-cricketgold/v1/master/611d79b11b77e2f571934fd80ca1413453772ac7/b2048bb8-1686-4432-aa50-647245383e0c/manifest.m3u8',
    ],
    streamType: 'hls',
    language: 'Global • 720p HD',
    isLive: true,
    viewerCount: '720p HD',
    currentProgram: 'Live Sports Arena & Tournament Feed',
  },
  {
    id: 'cricket-master-tsports-live',
    name: 'T Sports 7 Live HD',
    category: 'Cricket Live',
    groupTitle: 'Cricket Master',
    logoUrl: '',
    streamUrl: 'https://live-us1.thaimomo.com/live-as/chtsport-1/playlist.m3u8',
    fallbackStreamUrls: [
      'https://streams2.sofast.tv/ptnr-yupptv/title-cricketgold/v1/master/611d79b11b77e2f571934fd80ca1413453772ac7/b2048bb8-1686-4432-aa50-647245383e0c/manifest.m3u8',
      'https://cdn.pishow.tv/ott/live/1161/master.m3u8',
    ],
    streamType: 'hls',
    language: 'Sports HD',
    isLive: true,
    viewerCount: '720p HD',
    currentProgram: 'Live Cricket & International Sports Action',
  },
  {
    id: 'cricket-master-sports-hq',
    name: 'Sports HQ Live Arena (1080p)',
    category: 'Cricket Live',
    groupTitle: 'Cricket Master',
    logoUrl: '',
    streamUrl: 'https://30a-tv.com/feeds/vidaa/golf.m3u8',
    fallbackStreamUrls: [
      'https://cdn.pishow.tv/ott/live/1161/master.m3u8',
      'https://streams2.sofast.tv/ptnr-yupptv/title-cricketgold/v1/master/611d79b11b77e2f571934fd80ca1413453772ac7/b2048bb8-1686-4432-aa50-647245383e0c/manifest.m3u8',
    ],
    streamType: 'hls',
    language: 'Global • 1080p HD',
    isLive: true,
    viewerCount: '1080p HD',
    currentProgram: 'Live Sports Scores, Highlights & Tournament Desk',
  },
];

export function isCricketBroadcastChannel(ch: LiveChannel): boolean {
  if (!ch || !ch.streamUrl || isFakeDemoStreamUrl(ch.streamUrl)) return false;
  if (isDeadOrBlockedCricketUrl(ch.streamUrl)) return false;
  const name = String(ch.name || '').trim();
  const group = String(ch.groupTitle || '').trim();
  if (CRICKET_NAME_REGEX.test(name)) return true;
  if (/\b(cricket|willow|ipl|icc)\b/i.test(group)) return true;
  return false;
}

function normalizeCricketChannelItem(raw: any, idx: number): LiveChannel | null {
  if (!raw || typeof raw !== 'object') return null;
  let streamUrl = typeof raw.streamUrl === 'string' ? raw.streamUrl.trim() : '';
  if (!streamUrl || !/^https?:\/\/.+/i.test(streamUrl) || isFakeDemoStreamUrl(streamUrl)) return null;
  if (isDeadOrBlockedCricketUrl(streamUrl)) {
    streamUrl = VERIFIED_CRICKET_LIVE_CHANNELS[idx % VERIFIED_CRICKET_LIVE_CHANNELS.length].streamUrl;
  }
  const lower = streamUrl.toLowerCase();
  const streamType: LiveChannel['streamType'] =
    raw.streamType === 'mp4' || raw.streamType === 'hls' || raw.streamType === 'embed'
      ? raw.streamType
      : lower.includes('.m3u8')
        ? 'hls'
        : /\.(mp4|webm|mkv|mov)(\?|$)/i.test(lower)
          ? 'mp4'
          : 'hls';

  return {
    id: sanitizeChannelId(raw.id || `cricket-${idx}`, `cricket-${idx}`),
    name: String(raw.name || 'Cricket Live').trim(),
    category: 'Cricket Live',
    groupTitle: 'Cricket Master',
    logoUrl: typeof raw.logoUrl === 'string' ? raw.logoUrl.trim() : '',
    streamUrl,
    streamType,
    language: typeof raw.language === 'string' && raw.language.trim() ? raw.language.trim() : 'Cricket Live',
    isLive: true,
    viewerCount: typeof raw.viewerCount === 'string' && raw.viewerCount.trim() ? raw.viewerCount.trim() : 'CRICKET',
    currentProgram:
      typeof raw.currentProgram === 'string' && raw.currentProgram.trim()
        ? raw.currentProgram.trim()
        : 'Live Cricket Broadcast',
  };
}

export async function getCricketMasterChannels(): Promise<LiveChannel[]> {
  try {
    const snap = await withTimeout(getDoc(doc(db, 'app_settings', CRICKET_SETTINGS_DOC_ID)), 4000);
    if (!snap.exists()) return VERIFIED_CRICKET_LIVE_CHANNELS;
    const list = snap.data()?.value;
    if (!Array.isArray(list) || list.length === 0) return VERIFIED_CRICKET_LIVE_CHANNELS;
    const parsed = list
      .map((item, idx) => normalizeCricketChannelItem(item, idx))
      .filter((ch): ch is LiveChannel => Boolean(ch));
    return parsed.length > 0 ? parsed : VERIFIED_CRICKET_LIVE_CHANNELS;
  } catch (err) {
    logFirestoreError(err, OperationType.GET, `app_settings/${CRICKET_SETTINGS_DOC_ID}`);
    return VERIFIED_CRICKET_LIVE_CHANNELS;
  }
}

const cricketChannelsSubscribers = new Set<(channels: LiveChannel[]) => void>();
let cricketChannelsRealtimeLatest: LiveChannel[] | null = null;
let cricketChannelsRealtimeUnsub: (() => void) | null = null;
let cricketChannelsTeardownTimer: ReturnType<typeof setTimeout> | null = null;

function ensureCricketChannelsListener(): void {
  if (cricketChannelsTeardownTimer) {
    clearTimeout(cricketChannelsTeardownTimer);
    cricketChannelsTeardownTimer = null;
  }
  if (cricketChannelsRealtimeUnsub) return;
  try {
    cricketChannelsRealtimeUnsub = onSnapshot(
      doc(db, 'app_settings', CRICKET_SETTINGS_DOC_ID),
      (snap) => {
        let resolved: LiveChannel[] = VERIFIED_CRICKET_LIVE_CHANNELS;
        if (snap.exists()) {
          const list = snap.data()?.value;
          if (Array.isArray(list) && list.length > 0) {
            const parsed = list
              .map((item, idx) => normalizeCricketChannelItem(item, idx))
              .filter((ch): ch is LiveChannel => Boolean(ch));
            if (parsed.length > 0) {
              resolved = parsed;
            }
          }
        }
        cricketChannelsRealtimeLatest = resolved;
        cricketChannelsSubscribers.forEach((cb) => cb(resolved));
      },
      (err) => {
        logFirestoreError(err, OperationType.GET, `app_settings/${CRICKET_SETTINGS_DOC_ID}`);
        cricketChannelsRealtimeLatest = VERIFIED_CRICKET_LIVE_CHANNELS;
        cricketChannelsSubscribers.forEach((cb) => cb(VERIFIED_CRICKET_LIVE_CHANNELS));
      }
    );
  } catch {
    // Non-blocking fallback
  }
}

export function subscribeToCricketMasterChannels(
  onUpdate: (channels: LiveChannel[]) => void
): () => void {
  cricketChannelsSubscribers.add(onUpdate);
  if (cricketChannelsRealtimeLatest) {
    onUpdate(cricketChannelsRealtimeLatest);
  }
  ensureCricketChannelsListener();

  return () => {
    cricketChannelsSubscribers.delete(onUpdate);
    if (cricketChannelsSubscribers.size > 0) return;
    if (cricketChannelsTeardownTimer) clearTimeout(cricketChannelsTeardownTimer);
    cricketChannelsTeardownTimer = setTimeout(() => {
      if (cricketChannelsSubscribers.size > 0) return;
      cricketChannelsRealtimeUnsub?.();
      cricketChannelsRealtimeUnsub = null;
      cricketChannelsTeardownTimer = null;
    }, 1500);
  };
}

export async function saveCricketMasterChannel(channel: LiveChannel): Promise<LiveChannel[]> {
  assertVerifiedOwnerForWrite('save Cricket Live channels');
  const normalized = normalizeCricketChannelItem(channel, 0);
  if (!normalized) {
    throw new Error('Please enter a valid HTTP/HTTPS Cricket stream URL (.m3u8 / .mp4).');
  }
  const existing = await getCricketMasterChannels();
  const nextList = [normalized, ...existing.filter((c) => c.id !== normalized.id)].slice(0, 80);

  try {
    await setDoc(doc(db, 'app_settings', CRICKET_SETTINGS_DOC_ID), {
      key: CRICKET_SETTINGS_DOC_ID,
      value: sanitizeFirestoreData(nextList),
      updatedAt: new Date().toISOString(),
    });
    return nextList;
  } catch (err) {
    const info = logFirestoreError(err, OperationType.WRITE, `app_settings/${CRICKET_SETTINGS_DOC_ID}`);
    throw new Error(info);
  }
}

export async function deleteCricketMasterChannel(channelId: string): Promise<LiveChannel[]> {
  assertVerifiedOwnerForWrite('delete Cricket Live channels');
  const cleanId = channelId.trim();
  const existing = await getCricketMasterChannels();
  const nextList = existing.filter((c) => c.id !== cleanId);

  try {
    await setDoc(doc(db, 'app_settings', CRICKET_SETTINGS_DOC_ID), {
      key: CRICKET_SETTINGS_DOC_ID,
      value: sanitizeFirestoreData(nextList),
      updatedAt: new Date().toISOString(),
    });
    return nextList;
  } catch (err) {
    const info = logFirestoreError(err, OperationType.WRITE, `app_settings/${CRICKET_SETTINGS_DOC_ID}`);
    throw new Error(info);
  }
}


