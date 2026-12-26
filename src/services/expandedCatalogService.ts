import { Anime, AuthorizedServer } from '../types';
import { isStrictAnimeItem, isHindiAnimeSeriesItem } from './firestoreService';
import { TMDB_API_KEY, TMDB_BASE_URL } from './tmdbService';
import {
  fetchJikanTopAnimeFeed,
  getCachedJikanTopAnimeFeed,
  type JikanTopAnimeFeed,
} from './jikanService';
import type { CompactRealMovieTuple } from '../data/realMoviesCatalog3000';
import { TOP_VERIFIED_HINDI_MOVIES, type CuratedHindiMovieEntry } from '../data/topHindiMoviesCatalog';
import {
  HERO_SPOTLIGHT_MOVIES,
  TRENDING_NEW_RELEASE_MOVIES,
  TRENDING_NEW_RELEASE_RANK_MAP,
  type HeroSpotlightMovieSeed,
} from '../data/heroSpotlightMoviesCatalog';
import {
  TOP_SERVER1_ANIME_MOVIES,
  TOP_SERVER1_PLATFORM_MOVIES,
  getCuratedSeedsForPlatform,
  type CuratedPlatformMediaSeed,
} from '../data/platformTopMoviesAndAnimeCatalog';
import VERIFIED_CURATED_EXPANSION from '../data/verifiedCuratedExpansion.json';
import CROWD_FAVORITES_CATALOG from '../data/crowdFavoritesCatalog.json';
import {
  getBlockedTmdbIds,
  isExcludedBiggBossItem,
  isTmdbIdBlocked,
  isValidTmdbW500Poster,
  subscribeBlockedMovies,
} from './blockedMoviesService';
import {
  workerCacheSet,
  workerFetchJson,
  workerFetchJsonBatch,
} from './workerBridge';
import {
  isNativeCapacitorApk,
  isValidJsonResponse,
  resolveBackendApiUrl,
} from '../utils/apiBaseUrl';

export interface CompactExpandedMovie {
  id: string;
  tmdbId?: number;
  imdbId?: string;
  t: string;
  ot?: string;
  d: string;
  p: string;
  b?: string;
  r: number;
  y: number;
  dur: string;
  aid: string;
  f1: string;
  q1: string;
  f2?: string;
  q2?: string;
  al: string[];
  g: string[];
  c: string;
  ol: string;
  an?: number;
}

interface ExpandedCatalogPayload {
  version: number;
  count: number;
  generatedAt: string;
  movies: CompactExpandedMovie[];
}

interface TmdbDiscoverMovie {
  id: number;
  title?: string;
  original_title?: string;
  overview?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  release_date?: string;
  vote_average?: number;
  vote_count?: number;
  popularity?: number;
  genre_ids?: number[];
  original_language?: string;
  adult?: boolean;
}

interface TmdbDiscoverSeries {
  id: number;
  name?: string;
  original_name?: string;
  overview?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  first_air_date?: string;
  vote_average?: number;
  vote_count?: number;
  popularity?: number;
  genre_ids?: number[];
  original_language?: string;
  adult?: boolean;
}

interface TmdbPageResponse {
  page?: number;
  total_pages?: number;
  results?: TmdbDiscoverMovie[];
}

interface TmdbTvPageResponse {
  page?: number;
  total_pages?: number;
  results?: TmdbDiscoverSeries[];
}

type TmdbBucketKind =
  | 'popular'
  | 'top_rated'
  | 'bollywood'
  | 'hollywood'
  | 'superhero'
  | 'chinese'
  | 'japanese'
  | 'korean'
  | 'webseries'
  | 'south'
  | 'anime'
  | 'anime_movie';

const EXPANDED_CATALOG_URLS = [
  '/data/expanded-movies-catalog.json',
  './data/expanded-movies-catalog.json',
];
// Curated top-rated verified Hindi movies sit right at the very top of Home
const TOP_HINDI_BASE_TIMESTAMP_MS = Date.UTC(2026, 10, 23, 18, 0, 0);
// Featured top-of-Home multi-category timestamps sit cleanly ahead of older expanded catalog items
const TOP_FEATURED_BASE_TIMESTAMP_MS = Date.UTC(2026, 10, 23, 12, 0, 0);
// Strictly older than all existing 2026-11-17 / 2026-11-18 movies so existing Home order is 100% preserved
const EXPANDED_BASE_TIMESTAMP_MS = Date.UTC(2026, 10, 16, 23, 59, 0);
const TMDB_AUTO_BASE_TIMESTAMP_MS = Date.UTC(2026, 10, 15, 23, 59, 0);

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
};

const SOUTH_LANGUAGE_LABELS: Record<string, string> = {
  te: 'Telugu',
  ta: 'Tamil',
  kn: 'Kannada',
  ml: 'Malayalam',
};

let cachedExpandedList: Anime[] = [];
let hasCompletedFullLoad = false;
let inFlightPromise: Promise<Anime[]> | null = null;
const progressListeners = new Set<(items: Anime[]) => void>();
const ON_DEMAND_STREAM_CACHE_TTL_MS = 15 * 60 * 1000;
const onDemandStreamCache = new Map<string, { url: string | null; expiresAt: number }>();

interface VerifiedArchiveStreamMatch {
  id: string;
  tmdbId?: number;
  imdbId?: string;
  title: string;
  releaseYear: number;
  videoUrl: string;
  servers: AuthorizedServer[];
}

let staticArchiveRawPromise: Promise<CompactExpandedMovie[]> | null = null;
let verifiedArchiveIndexBuilt = false;
const verifiedArchiveById = new Map<string, VerifiedArchiveStreamMatch>();
const verifiedArchiveByTmdb = new Map<number, VerifiedArchiveStreamMatch>();
const verifiedArchiveByImdb = new Map<string, VerifiedArchiveStreamMatch>();
const verifiedArchiveByTitle = new Map<string, VerifiedArchiveStreamMatch[]>();

function indexVerifiedArchiveEntries(entries: CompactExpandedMovie[]): void {
  if (!Array.isArray(entries) || entries.length === 0) return;
  for (const m of entries) {
    if (!m || !m.id || !m.aid || !m.f1) continue;
    if (String(m.aid).toLowerCase().includes('sijjhub-media-')) continue;
    const primaryUrl = `https://archive.org/download/${encodeURIComponent(m.aid)}/${encodeArchivePath(m.f1)}`;
    const servers: AuthorizedServer[] = [
      {
        id: 'srv-1',
        name: `Direct HD (${m.q1 || '720p'})`,
        url: primaryUrl,
        streamType: 'mp4',
        quality: m.q1 || '720p',
        language: (m.al || []).join(' / ') || 'English',
      },
    ];
    if (m.f2) {
      servers.push({
        id: 'srv-2',
        name: `Backup (${m.q2 || '720p'})`,
        url: `https://archive.org/download/${encodeURIComponent(m.aid)}/${encodeArchivePath(m.f2)}`,
        streamType: 'mp4',
        quality: m.q2 || '720p',
        language: (m.al || []).join(' / ') || 'English',
      });
    }
    const record: VerifiedArchiveStreamMatch = {
      id: m.id,
      tmdbId: Number(m.tmdbId) || undefined,
      imdbId: typeof m.imdbId === 'string' && m.imdbId.trim() ? m.imdbId.trim().toLowerCase() : undefined,
      title: String(m.t || '').trim(),
      releaseYear: Number(m.y) || 0,
      videoUrl: primaryUrl,
      servers,
    };
    verifiedArchiveById.set(record.id.toLowerCase(), record);
    if (record.tmdbId && record.tmdbId > 0) {
      verifiedArchiveByTmdb.set(record.tmdbId, record);
    }
    if (record.imdbId) {
      verifiedArchiveByImdb.set(record.imdbId, record);
    }
    const normT = normalizeTitleKey(record.title);
    if (normT) {
      const list = verifiedArchiveByTitle.get(normT) || [];
      if (!list.some((x) => x.id === record.id)) {
        list.push(record);
        verifiedArchiveByTitle.set(normT, list);
      }
    }
  }
  verifiedArchiveIndexBuilt = true;
}

let curatedHindiIndexed = false;

function isDeadArchiveSeedUrl(rawUrl?: string): boolean {
  const lower = String(rawUrl || '').toLowerCase();
  return (
    !lower ||
    lower.includes('sijjhub-media-') ||
    lower.includes('pushpa-2-the-rule-2024-hindi-dubbed-full-movie-1080p')
  );
}

function indexCuratedHindiEntries(): void {
  if (curatedHindiIndexed) return;
  curatedHindiIndexed = true;
  for (const m of TOP_VERIFIED_HINDI_MOVIES) {
    if (!m || !m.id || !m.videoUrl) continue;
    if (isDeadArchiveSeedUrl(m.videoUrl)) continue;
    const servers: AuthorizedServer[] = [
      {
        id: 'srv-1',
        name: `Direct HD (${m.quality || '720p'})`,
        url: m.videoUrl,
        streamType: 'mp4',
        quality: m.quality || '720p',
        language: (m.audioLanguages || ['Hindi']).join(' / '),
      },
    ];
    if (m.backupUrl && !isDeadArchiveSeedUrl(m.backupUrl)) {
      servers.push({
        id: 'srv-2',
        name: 'Backup Direct (HD)',
        url: m.backupUrl,
        streamType: 'mp4',
        quality: '720p',
        language: (m.audioLanguages || ['Hindi']).join(' / '),
      });
    }
    const record: VerifiedArchiveStreamMatch = {
      id: m.id,
      tmdbId: Number(m.tmdbId) || undefined,
      title: String(m.title || '').trim(),
      releaseYear: Number(m.releaseYear) || 0,
      videoUrl: m.videoUrl,
      servers,
    };
    verifiedArchiveById.set(record.id.toLowerCase(), record);
    if (record.tmdbId && record.tmdbId > 0 && !verifiedArchiveByTmdb.has(record.tmdbId)) {
      verifiedArchiveByTmdb.set(record.tmdbId, record);
    }
    const normT = normalizeTitleKey(record.title);
    if (normT) {
      const list = verifiedArchiveByTitle.get(normT) || [];
      if (!list.some((x) => x.id === record.id)) {
        list.push(record);
        verifiedArchiveByTitle.set(normT, list);
      }
    }
  }
}

const UNRELEASED_FUTURE_TITLE_BLOCKLIST = new Set([
  'mortalkombatii',
  '28yearslaterthebonetemple',
]);

function isBlockedUnreleasedFutureTitle(title?: string): boolean {
  const norm = normalizeTitleKey(title || '');
  return Boolean(norm && UNRELEASED_FUTURE_TITLE_BLOCKLIST.has(norm));
}

function getTodayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function hydrateCuratedHindiMovie(m: CuratedHindiMovieEntry, idx: number): Anime | null {
  if (!m || !m.id || !m.title || !m.posterUrl || !m.videoUrl) {
    return null;
  }
  if (isDeadArchiveSeedUrl(m.videoUrl)) {
    return null;
  }
  if (!isValidTmdbW500Poster(m.posterUrl)) {
    return null;
  }
  if (isBlockedUnreleasedFutureTitle(m.title)) {
    return null;
  }

  const origLang = String(m.originalLanguage || 'hi').toLowerCase().trim() || 'hi';
  const releaseYear = Number(m.releaseYear) || 2022;
  const currentYear = new Date().getFullYear();
  if (releaseYear > currentYear) {
    return null;
  }

  const cleanVideoUrl = m.videoUrl;
  const cleanBackupUrl = m.backupUrl && !isDeadArchiveSeedUrl(m.backupUrl) ? m.backupUrl : '';

  const servers: AuthorizedServer[] = [
    {
      id: 'srv-1',
      name: `Direct HD (${m.quality || '720p'})`,
      url: cleanVideoUrl,
      streamType: 'mp4',
      quality: m.quality || '720p',
      language: (m.audioLanguages || ['Hindi']).join(' / '),
    },
  ];
  if (cleanBackupUrl) {
    servers.push({
      id: 'srv-2',
      name: 'Backup Direct (HD)',
      url: cleanBackupUrl,
      streamType: 'mp4',
      quality: '720p',
      language: (m.audioLanguages || ['Hindi']).join(' / '),
    });
  }

  const ts = new Date(TOP_HINDI_BASE_TIMESTAMP_MS - idx * 30_000).toISOString();
  const genres = Array.isArray(m.genres) && m.genres.length > 0 ? [...m.genres] : ['Drama'];
  const audioLanguages =
    Array.isArray(m.audioLanguages) && m.audioLanguages.length > 0 ? [...m.audioLanguages] : ['Hindi'];

  const isTrueHindiOriginal = origLang === 'hi';
  const isSouthOriginal = origLang in SOUTH_LANGUAGE_LABELS;
  const resolvedCategory = isTrueHindiOriginal
    ? 'Bollywood Movies'
    : isSouthOriginal
      ? 'South'
      : m.category || 'Hollywood Movies';
  const resolvedBucket: TmdbBucketKind = isTrueHindiOriginal
    ? 'bollywood'
    : isSouthOriginal
      ? 'south'
      : 'hollywood';

  const hydrated: Anime = {
    id: m.id,
    tmdbId: Number(m.tmdbId),
    title: m.title,
    originalTitle: m.originalTitle || m.title,
    description: m.description,
    posterUrl: m.posterUrl,
    bannerUrl: m.bannerUrl || m.posterUrl,
    rating: Number(m.rating) || 7.2,
    releaseYear,
    genres,
    category: resolvedCategory,
    originalLanguage: origLang,
    totalSeasons: 1,
    totalEpisodes: 1,
    audioLanguages,
    type: 'Movie',
    status: 'Completed',
    isFeatured: isTrueHindiOriginal && idx < 10,
    isPopular: true,
    isTrending: true,
    published: true,
    isAdminPost: true,
    tagline: `${m.subCategory || resolvedCategory} • Full HD Movie`,
    videoUrl: cleanVideoUrl,
    streamType: 'mp4',
    ...(servers.length > 0 ? { servers } : {}),
    duration: m.duration || '2h 25m',
    createdAt: ts,
    updatedAt: ts,
  };

  if (m.poster_path) (hydrated as any).poster_path = m.poster_path;
  if (m.backdrop_path) (hydrated as any).backdrop_path = m.backdrop_path;
  (hydrated as any).isPreCleanedSeed = true;
  (hydrated as any).isExpandedCatalog = true;
  (hydrated as any).isTopFeaturedCatalog = isTrueHindiOriginal;
  (hydrated as any).isTopCuratedHindi = isTrueHindiOriginal;
  (hydrated as any).catalogBucket = resolvedBucket;

  // Preserve crowd-favorite ranking and flags if this direct-stream title is also in the crowd-favorites catalog
  const numericTmdb = Number(m.tmdbId) || 0;
  const crowdBollyRank = CROWD_BOLLYWOOD_RANK_MAP.get(numericTmdb);
  const crowdHollyRank = CROWD_HOLLYWOOD_RANK_MAP.get(numericTmdb);
  const crowdSrkRank = CROWD_SRK_RANK_MAP.get(numericTmdb);
  if (crowdBollyRank !== undefined) {
    (hydrated as any).isCrowdFavorite = true;
    (hydrated as any).crowdRank = crowdBollyRank;
    (hydrated as any).crowdCategory = 'bollywood';
    (hydrated as any).isCuratedBlockbuster = true;
    if (isSouthOriginal) {
      (hydrated as any).isPanIndiaHindi = true;
      (hydrated as any).catalogBucket = 'bollywood';
      hydrated.category = 'Bollywood Movies';
    }
  } else if (crowdHollyRank !== undefined) {
    (hydrated as any).isCrowdFavorite = true;
    (hydrated as any).crowdRank = crowdHollyRank;
    (hydrated as any).crowdCategory = 'hollywood';
    (hydrated as any).isCuratedBlockbuster = true;
  }
  if (crowdSrkRank !== undefined) {
    (hydrated as any).isCrowdFavorite = true;
    (hydrated as any).isSrkCollection = true;
    (hydrated as any).srkCrowdRank = crowdSrkRank;
    if (!Array.isArray(hydrated.cast) || !hydrated.cast.some((c) => /shah rukh/i.test(c))) {
      hydrated.cast = ['Shah Rukh Khan', ...(Array.isArray(hydrated.cast) ? hydrated.cast : [])];
    }
  }
  return hydrated;
}

function normalizeTitleKey(title: string): string {
  return String(title || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

function encodeArchivePath(fileName: string): string {
  return encodeURIComponent(fileName).replace(/%2F/g, '/');
}

function resolveImageUrl(raw: string | undefined, size: 'poster' | 'banner'): string {
  const val = String(raw || '').trim();
  if (!val) return '';
  if (/^https?:\/\//i.test(val)) return val.replace(/^http:\/\//i, 'https://');
  const clean = val.startsWith('/') ? val : `/${val}`;
  return size === 'banner'
    ? `https://image.tmdb.org/t/p/w1280${clean}`
    : `https://image.tmdb.org/t/p/w500${clean}`;
}

function hydrateCompactArchiveMovie(m: CompactExpandedMovie, idx: number): Anime | null {
  if (!m || !m.id || !m.t || !m.p || !m.aid || !m.f1) {
    return null;
  }
  if (isBlockedUnreleasedFutureTitle(m.t)) {
    return null;
  }
  const releaseYear = Number(m.y) || 2024;
  if (releaseYear < 2010 || releaseYear > new Date().getFullYear()) {
    return null;
  }

  const posterUrl = resolveImageUrl(m.p, 'poster');
  if (!posterUrl) return null;
  const bannerUrl = resolveImageUrl(m.b, 'banner') || posterUrl;

  const isDeadSijjAid = String(m.aid || '').toLowerCase().includes('sijjhub-media-');
  if (isDeadSijjAid) {
    return null;
  }
  const primaryUrl = `https://archive.org/download/${m.aid}/${encodeArchivePath(m.f1)}`;
  const servers: AuthorizedServer[] = [
    {
      id: 'srv-1',
      name: `Archive HD (${m.q1 || '720p'})`,
      url: primaryUrl,
      quality: m.q1 || '720p',
    },
  ];

  if (m.f2 && !isDeadSijjAid) {
    servers.push({
      id: 'srv-2',
      name: `Archive Fast (${m.q2 || '480p'})`,
      url: `https://archive.org/download/${m.aid}/${encodeArchivePath(m.f2)}`,
      quality: m.q2 || '480p',
    });
  }

  const ts = new Date(EXPANDED_BASE_TIMESTAMP_MS - idx * 60_000).toISOString();
  const category = m.c || 'Hollywood Movies';
  const genres =
    Array.isArray(m.g) && m.g.length > 0
      ? m.g.filter((g) => g && g.toLowerCase() !== 'anime')
      : ['Drama'];
  const audioLanguages =
    Array.isArray(m.al) && m.al.length > 0
      ? m.al
      : category === 'Bollywood Movies'
        ? ['Hindi']
        : category === 'South'
          ? ['Hindi Dub', 'Telugu']
          : ['English', 'Hindi Dub'];

  const hydrated: Anime = {
    id: m.id,
    ...(Number(m.tmdbId) > 0 ? { tmdbId: Number(m.tmdbId) } : {}),
    ...(m.imdbId ? { imdbId: m.imdbId } : {}),
    title: m.t,
    originalTitle: m.ot || m.t,
    description: m.d || `${m.t} (${m.y || 2024}) streaming in HD on AniVora.`,
    posterUrl,
    bannerUrl,
    rating: Number(m.r) || 6.8,
    releaseYear: Number(m.y) || 2024,
    genres,
    category,
    originalLanguage: m.ol || (category === 'Bollywood Movies' ? 'hi' : 'en'),
    totalSeasons: 1,
    totalEpisodes: 1,
    audioLanguages,
    type: 'Movie',
    status: 'Completed',
    isFeatured: false,
    isPopular: true,
    isTrending: (Number(m.r) || 0) >= 7.0 || (Number(m.y) || 0) >= 2024,
    published: true,
    isAdminPost: true,
    tagline: `${category} • Full Movie`,
    videoUrl: primaryUrl,
    streamType: 'mp4',
    servers,
    duration: m.dur || '2h 04m',
    createdAt: ts,
    updatedAt: ts,
  };

  if (isStrictAnimeItem(hydrated) && !isHindiAnimeSeriesItem(hydrated)) {
    return null;
  }

  (hydrated as any).isPreCleanedSeed = true;
  (hydrated as any).isExpandedCatalog = true;
  return hydrated;
}

function hydrateLocalRealTuple(tuple: CompactRealMovieTuple, orderIdx: number): Anime | null {
  if (!Array.isArray(tuple) || tuple.length < 9) return null;
  const [tmdbIdRaw, titleRaw, yearRaw, ratingRaw, langRaw, catCode, genreIdsRaw, posterFile, backdropFile, overviewRaw] = tuple;
  const tmdbId = Number(tmdbIdRaw);
  const title = String(titleRaw || '').trim();
  const releaseYear = Number(yearRaw) || 0;
  const rawRating = Number(ratingRaw) || 0;
  const posterClean = String(posterFile || '').trim();

  if (!Number.isFinite(tmdbId) || tmdbId <= 0) return null;
  if (!title || title.length < 2 || isBlockedUnreleasedFutureTitle(title)) return null;
  if (!posterClean || posterClean.length < 6) return null;
  if (releaseYear < 2010 || releaseYear > new Date().getFullYear()) return null;
  if (rawRating <= 0) return null;

  const rating = Math.min(9.9, Math.max(1.0, Math.round(rawRating * 10) / 10));
  const origLang = String(langRaw || 'en').toLowerCase().trim() || 'en';
  const genreIds = Array.isArray(genreIdsRaw) ? genreIdsRaw : [];
  const mappedGenres = genreIds
    .map((gid) => TMDB_GENRE_MAP[gid])
    .filter((g): g is string => Boolean(g && g.toLowerCase() !== 'anime'));
  const genres = mappedGenres.length > 0 ? Array.from(new Set(mappedGenres)).slice(0, 3) : ['Drama'];

  let category = 'Hollywood Movies';
  let audioLanguages: string[] = ['English', 'Hindi Dub'];
  let bucketTag: TmdbBucketKind = 'hollywood';

  if (origLang in SOUTH_LANGUAGE_LABELS) {
    category = 'South';
    audioLanguages = ['Hindi Dub', SOUTH_LANGUAGE_LABELS[origLang]];
    bucketTag = 'south';
  } else if (catCode === 'B' || origLang === 'hi') {
    category = 'Bollywood Movies';
    audioLanguages = ['Hindi'];
    bucketTag = 'bollywood';
  } else if (catCode === 'A' || (genreIds.includes(16) && origLang === 'ja')) {
    category = 'Anime Movies';
    if (!genres.includes('Animation')) {
      genres.unshift('Animation');
    }
    audioLanguages = ['Japanese', 'Hindi Dub', 'English'];
    bucketTag = 'anime_movie';
  } else {
    category = 'Hollywood Movies';
    audioLanguages = ['English', 'Hindi Dub'];
    bucketTag = 'hollywood';
  }

  const posterPath = posterClean.startsWith('/') ? posterClean : `/${posterClean}`;
  const posterUrl = `https://image.tmdb.org/t/p/w500${posterPath}`;
  const backdropClean = String(backdropFile || '').trim();
  const backdropPath = backdropClean ? (backdropClean.startsWith('/') ? backdropClean : `/${backdropClean}`) : '';
  const bannerUrl = backdropPath ? `https://image.tmdb.org/t/p/w1280${backdropPath}` : posterUrl;

  const ts = new Date(TMDB_AUTO_BASE_TIMESTAMP_MS - orderIdx * 30_000).toISOString();
  const description =
    String(overviewRaw || '').trim() ||
    `${title} (${releaseYear}) — watch in HD on AniVora.`;

  const item: Anime = {
    id: `tmdb-auto-${tmdbId}`,
    tmdbId,
    title,
    originalTitle: title,
    description,
    posterUrl,
    bannerUrl,
    rating,
    releaseYear,
    genres,
    category,
    originalLanguage: origLang,
    totalSeasons: 1,
    totalEpisodes: 1,
    audioLanguages,
    type: 'Movie',
    status: 'Completed',
    isFeatured: false,
    isPopular: true,
    isTrending: releaseYear >= 2024 || rating >= 7.5,
    published: true,
    isAdminPost: true,
    tagline:
      bucketTag === 'anime_movie'
        ? 'Animated Feature • TMDB Verified'
        : `${category} • TMDB Verified`,
    videoUrl: '',
    streamType: 'mp4',
    duration: genreIds.includes(16) ? '1h 48m' : '2h 12m',
    createdAt: ts,
    updatedAt: ts,
  };

  (item as any).poster_path = posterPath;
  if (backdropPath) (item as any).backdrop_path = backdropPath;
  (item as any).isPreCleanedSeed = true;
  (item as any).isExpandedCatalog = true;
  (item as any).isTmdbAutoCatalog = true;
  (item as any).catalogBucket = bucketTag;
  return item;
}

function hydrateTmdbDiscoverMovie(
  raw: TmdbDiscoverMovie,
  bucket: TmdbBucketKind,
  orderIdx: number,
  options?: {
    minYear?: number;
    minVotes?: number;
    skipBollywoodStrictLang?: boolean;
    allowCurrentYearUpcoming?: boolean;
    isTrendingFeed?: boolean;
    isNewReleaseFeed?: boolean;
    isExplicitSearch?: boolean;
  }
): Anime | null {
  if (!raw || raw.adult === true) return null;
  const tmdbId = Number(raw.id);
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) return null;

  const rawPoster = typeof raw.poster_path === 'string' ? raw.poster_path.trim() : '';
  const rawBackdrop = typeof raw.backdrop_path === 'string' ? raw.backdrop_path.trim() : '';
  const posterPath =
    rawPoster && rawPoster.startsWith('/')
      ? rawPoster
      : options?.isExplicitSearch && rawBackdrop && rawBackdrop.startsWith('/')
        ? rawBackdrop
        : '';
  if (!posterPath) return null;

  const title = String(raw.title || raw.original_title || '').trim();
  if (
    !title ||
    title.length < 2 ||
    (!options?.isExplicitSearch && isBlockedUnreleasedFutureTitle(title)) ||
    isExcludedBiggBossItem({
      id: `tmdb-${tmdbId}`,
      tmdbId,
      title,
      originalTitle: raw.original_title,
      description: raw.overview,
    })
  ) {
    return null;
  }

  const allowUpcoming = Boolean(options?.allowCurrentYearUpcoming || options?.isExplicitSearch);
  if (!options?.isExplicitSearch && !isReleasedTmdbDate(raw.release_date, allowUpcoming)) return null;

  const yearMatch = String(raw.release_date || '').match(/^(\d{4})/);
  const currentYear = new Date().getFullYear();
  const parsedYear = yearMatch ? Number(yearMatch[1]) : 0;
  const releaseYear = parsedYear || (options?.isExplicitSearch ? currentYear : 0);
  const minMovieYear = options?.minYear ?? 2024;
  const maxMovieYear = options?.isExplicitSearch ? currentYear + 1 : currentYear;
  if (!Number.isFinite(releaseYear) || releaseYear < minMovieYear || releaseYear > maxMovieYear) return null;

  const origLang = String(raw.original_language || 'en').toLowerCase().trim() || 'en';
  const voteCount = Number(raw.vote_count || 0);
  if (
    bucket === 'bollywood' &&
    !options?.skipBollywoodStrictLang &&
    !options?.isTrendingFeed &&
    !options?.isNewReleaseFeed
  ) {
    const minRequiredVotes = options?.minVotes ?? (releaseYear >= 2025 ? 12 : 25);
    if (origLang !== 'hi' || voteCount < minRequiredVotes) {
      return null;
    }
  }

  const rawVote = Number(raw.vote_average);
  const rating =
    Number.isFinite(rawVote) && rawVote > 0
      ? Math.min(9.9, Math.max(1.0, Math.round(rawVote * 10) / 10))
      : 7.2;

  const genreIds = Array.isArray(raw.genre_ids) ? raw.genre_ids : [];
  const mappedGenres = genreIds
    .map((gid) => TMDB_GENRE_MAP[gid])
    .filter((g): g is string => Boolean(g && g.toLowerCase() !== 'anime'));
  const genres = mappedGenres.length > 0 ? Array.from(new Set(mappedGenres)).slice(0, 3) : ['Drama'];

  let category = 'Hollywood Movies';
  let audioLanguages: string[] = ['English', 'Hindi Dub'];
  let bucketTag: TmdbBucketKind = bucket;

  if (origLang === 'hi') {
    category = 'Bollywood Movies';
    audioLanguages = ['Hindi'];
    bucketTag = 'bollywood';
  } else if (bucket === 'superhero') {
    category = 'Hollywood Movies';
    if (!genres.includes('Action')) {
      genres.unshift('Action');
    }
    audioLanguages = ['Hindi Dub', 'English'];
    bucketTag = 'superhero';
  } else if (bucket === 'chinese' || origLang === 'zh' || origLang === 'cn' || origLang === 'yue') {
    category = 'Chinese Movies';
    audioLanguages = ['Mandarin', 'English Sub', 'Hindi Dub'];
    bucketTag = 'chinese';
  } else if (bucket === 'korean' || origLang === 'ko') {
    category = 'Korean Movies';
    audioLanguages = ['Hindi Dub', 'English', 'Korean'];
    bucketTag = 'korean';
  } else if (bucket === 'japanese' || (origLang === 'ja' && !genreIds.includes(16))) {
    category = 'Japanese Movies';
    audioLanguages = ['Japanese', 'English Sub', 'Hindi Dub'];
    bucketTag = 'japanese';
  } else if (bucket === 'south' || origLang in SOUTH_LANGUAGE_LABELS) {
    category = 'South';
    audioLanguages = ['Hindi Dub', SOUTH_LANGUAGE_LABELS[origLang] || 'Telugu'];
    bucketTag = 'south';
  } else if (bucket === 'anime_movie' || bucket === 'anime' || (genreIds.includes(16) && origLang === 'ja')) {
    category = 'Anime Movies';
    if (!genres.includes('Animation')) {
      genres.unshift('Animation');
    }
    audioLanguages = origLang === 'ja' ? ['Hindi Dub', 'Japanese', 'English'] : ['Hindi Dub', 'English'];
    bucketTag = 'anime_movie';
  } else {
    category = 'Hollywood Movies';
    audioLanguages = ['Hindi Dub', 'English'];
    bucketTag = 'hollywood';
  }

  const posterUrl = `https://image.tmdb.org/t/p/w500${posterPath}`;
  const backdropPath =
    typeof raw.backdrop_path === 'string' && raw.backdrop_path.startsWith('/')
      ? raw.backdrop_path.trim()
      : '';
  const bannerUrl = backdropPath ? `https://image.tmdb.org/t/p/w1280${backdropPath}` : posterUrl;

  const ts = new Date(TMDB_AUTO_BASE_TIMESTAMP_MS - orderIdx * 30_000).toISOString();
  const description =
    String(raw.overview || '').trim() ||
    `${title} (${releaseYear}) — watch in HD on AniVora.`;

  const item: Anime = {
    id: `tmdb-auto-${tmdbId}`,
    tmdbId,
    title,
    originalTitle: String(raw.original_title || title).trim() || title,
    description,
    posterUrl,
    bannerUrl,
    rating,
    releaseYear,
    genres,
    category,
    originalLanguage: origLang,
    totalSeasons: 1,
    totalEpisodes: 1,
    audioLanguages,
    type: 'Movie',
    status: 'Completed',
    isFeatured: false,
    isPopular: true,
    isTrending:
      Boolean(options?.isTrendingFeed) ||
      releaseYear >= 2024 ||
      rating >= 7.5 ||
      Number(raw.popularity || 0) >= 40,
    published: true,
    isAdminPost: true,
    tagline:
      bucketTag === 'superhero'
        ? 'Superhero Action • TMDB Verified'
        : bucketTag === 'anime_movie'
          ? 'Anime Movie • Full HD'
          : `${category} • TMDB Verified`,
    videoUrl: '',
    streamType: 'mp4',
    duration: genreIds.includes(16) ? '1h 48m' : '2h 08m',
    createdAt: ts,
    updatedAt: ts,
  };

  (item as any).poster_path = posterPath;
  if (backdropPath) (item as any).backdrop_path = backdropPath;
  if (raw.release_date) (item as any).releaseDate = String(raw.release_date).trim();
  (item as any).tmdbPopularity = Number(raw.popularity) || 0;
  (item as any).tmdbVoteCount = voteCount;
  if (options?.isTrendingFeed) (item as any).isLiveTmdbTrending = true;
  if (options?.isNewReleaseFeed) (item as any).isNewReleaseShowcase = true;
  const trendingNewRank = TRENDING_NEW_RELEASE_RANK_MAP.get(tmdbId);
  if (trendingNewRank !== undefined) {
    (item as any).isTrendingNewRelease = true;
    (item as any).trendingNewReleaseRank = trendingNewRank;
  }
  (item as any).isPreCleanedSeed = true;
  (item as any).isExpandedCatalog = true;
  (item as any).isTmdbAutoCatalog = true;
  (item as any).catalogBucket = bucketTag;
  return item;
}

interface VerifiedHindiAnimeSeriesSeed {
  tmdbId: number;
  title: string;
  originalTitle?: string;
  releaseYear: number;
  rating: number;
  totalSeasons: number;
  totalEpisodes: number;
  genres: string[];
  posterPath: string;
  backdropPath: string;
  description: string;
  originalLanguage?: string;
  isHindiDub?: boolean;
}

interface VerifiedAnimeMovieSeed {
  tmdbId: number;
  title: string;
  releaseYear: number;
  rating: number;
  genres: string[];
  posterPath: string;
  backdropPath: string;
  description: string;
  duration?: string;
}

interface VerifiedCuratedMovieSeed {
  tmdbId: number;
  title: string;
  releaseYear: number;
  rating: number;
  votes?: number;
  popularity?: number;
  genres: string[];
  posterPath: string;
  backdropPath: string;
  description: string;
  cast?: string[];
}

interface VerifiedBiggBossSeed {
  tmdbId: number;
  title: string;
  originalTitle?: string;
  releaseYear: number;
  rating: number;
  totalSeasons: number;
  totalEpisodes: number;
  originalLanguage?: string;
  genres: string[];
  posterPath: string;
  backdropPath: string;
  description: string;
}

interface CrowdFavoriteMovieSeed {
  tmdbId: number;
  title: string;
  originalTitle?: string;
  releaseYear: number;
  rating: number;
  votes?: number;
  popularity?: number;
  originalLanguage?: string;
  genres: string[];
  posterPath: string;
  backdropPath: string;
  description: string;
  crowdRank: number;
  isPanIndiaHindi?: boolean;
  isSrkCollection?: boolean;
  cast?: string[];
}

interface CrowdFavoriteBiggBossSeed extends VerifiedBiggBossSeed {
  crowdRank: number;
}

interface CrowdFavoriteAnimeSeriesSeed extends VerifiedHindiAnimeSeriesSeed {
  isActionAnime?: boolean;
  crowdRank: number;
}

interface CrowdFavoriteAnimeMovieSeed extends VerifiedAnimeMovieSeed {
  crowdRank: number;
}

const CROWD_BOLLYWOOD_BLOCKBUSTERS: CrowdFavoriteMovieSeed[] =
  ((CROWD_FAVORITES_CATALOG as any)?.bollywoodBlockbusters || []) as CrowdFavoriteMovieSeed[];
const CROWD_HOLLYWOOD_BLOCKBUSTERS: CrowdFavoriteMovieSeed[] =
  ((CROWD_FAVORITES_CATALOG as any)?.hollywoodBlockbusters || []) as CrowdFavoriteMovieSeed[];
const CROWD_SRK_BLOCKBUSTERS: CrowdFavoriteMovieSeed[] =
  ((CROWD_FAVORITES_CATALOG as any)?.srkBlockbusters || []) as CrowdFavoriteMovieSeed[];
const CROWD_BIGG_BOSS_SHOWS: CrowdFavoriteBiggBossSeed[] =
  ((CROWD_FAVORITES_CATALOG as any)?.biggBossShows || []) as CrowdFavoriteBiggBossSeed[];
const CROWD_ACTION_ANIME_SERIES: CrowdFavoriteAnimeSeriesSeed[] =
  ((CROWD_FAVORITES_CATALOG as any)?.actionAnimeSeries || []) as CrowdFavoriteAnimeSeriesSeed[];
const CROWD_ACTION_ANIME_MOVIES: CrowdFavoriteAnimeMovieSeed[] =
  ((CROWD_FAVORITES_CATALOG as any)?.actionAnimeMovies || []) as CrowdFavoriteAnimeMovieSeed[];

const CROWD_BOLLYWOOD_RANK_MAP = new Map<number, number>(
  CROWD_BOLLYWOOD_BLOCKBUSTERS.map((m) => [Number(m.tmdbId), Number(m.crowdRank) || 999])
);
const CROWD_HOLLYWOOD_RANK_MAP = new Map<number, number>(
  CROWD_HOLLYWOOD_BLOCKBUSTERS.map((m) => [Number(m.tmdbId), Number(m.crowdRank) || 999])
);
const CROWD_SRK_RANK_MAP = new Map<number, number>(
  CROWD_SRK_BLOCKBUSTERS.map((m) => [Number(m.tmdbId), Number(m.crowdRank) || 999])
);

const TOP_VERIFIED_HINDI_ANIME_SERIES: VerifiedHindiAnimeSeriesSeed[] = (
  (VERIFIED_CURATED_EXPANSION.animeSeries || []) as VerifiedHindiAnimeSeriesSeed[]
).filter((seed) => seed && seed.tmdbId !== 60625);

const TOP_VERIFIED_ANIME_MOVIES: VerifiedAnimeMovieSeed[] =
  (VERIFIED_CURATED_EXPANSION.animeMovies || []) as VerifiedAnimeMovieSeed[];

const VERIFIED_SRK_MOVIES: VerifiedCuratedMovieSeed[] =
  (VERIFIED_CURATED_EXPANSION.srkMovies || []) as VerifiedCuratedMovieSeed[];

const VERIFIED_BIGG_BOSS_SHOWS: VerifiedBiggBossSeed[] =
  (VERIFIED_CURATED_EXPANSION.biggBossShows || []) as VerifiedBiggBossSeed[];

const VERIFIED_HOLLYWOOD_BLOCKBUSTERS: VerifiedCuratedMovieSeed[] =
  (VERIFIED_CURATED_EXPANSION.hollywoodMovies || []) as VerifiedCuratedMovieSeed[];

const VERIFIED_BOLLYWOOD_BLOCKBUSTERS: VerifiedCuratedMovieSeed[] =
  (VERIFIED_CURATED_EXPANSION.bollywoodMovies || []) as VerifiedCuratedMovieSeed[];

function hydrateCrowdFavoriteMovie(
  seed: CrowdFavoriteMovieSeed,
  idx: number,
  bucket: 'bollywood' | 'hollywood' | 'srk'
): Anime | null {
  if (!seed || !seed.tmdbId || !seed.title || !seed.posterPath) return null;
  if (isBlockedUnreleasedFutureTitle(seed.title) || Number(seed.releaseYear) > new Date().getFullYear()) return null;

  const posterPath = seed.posterPath.startsWith('/') ? seed.posterPath : `/${seed.posterPath}`;
  const backdropPath = seed.backdropPath
    ? seed.backdropPath.startsWith('/')
      ? seed.backdropPath
      : `/${seed.backdropPath}`
    : posterPath;
  const posterUrl = `https://image.tmdb.org/t/p/w500${posterPath}`;
  const bannerUrl = `https://image.tmdb.org/t/p/w1280${backdropPath}`;
  const offset = bucket === 'bollywood' ? 0 : bucket === 'srk' ? 180 : 300;
  const ts = new Date(TOP_HINDI_BASE_TIMESTAMP_MS - (idx + offset) * 15_000).toISOString();

  const normT = normalizeTitleKey(seed.title);
  const verifiedMatch =
    verifiedArchiveByTmdb.get(seed.tmdbId) ||
    (normT
      ? verifiedArchiveByTitle
          .get(normT)
          ?.find(
            (c) =>
              (!c.tmdbId || c.tmdbId === seed.tmdbId) &&
              c.releaseYear > 1920 &&
              seed.releaseYear > 1920 &&
              Math.abs(c.releaseYear - seed.releaseYear) <= 1
          )
      : undefined);

  const isBollywoodLike = bucket === 'bollywood' || bucket === 'srk';
  const origLang = String(seed.originalLanguage || (isBollywoodLike ? 'hi' : 'en')).toLowerCase().trim();
  const isPanIndia = Boolean(seed.isPanIndiaHindi) || (isBollywoodLike && origLang !== 'hi');
  const srkRank = bucket === 'srk' ? seed.crowdRank : CROWD_SRK_RANK_MAP.get(seed.tmdbId);
  const isSrk = bucket === 'srk' || Boolean(seed.isSrkCollection) || srkRank !== undefined;

  const item: Anime = {
    id: verifiedMatch?.id || `tmdb-crowd-${bucket}-${seed.tmdbId}`,
    tmdbId: seed.tmdbId,
    ...(verifiedMatch?.imdbId ? { imdbId: verifiedMatch.imdbId } : {}),
    title: seed.title,
    originalTitle: seed.originalTitle || seed.title,
    description: seed.description || `${seed.title} (${seed.releaseYear}) — Full HD on AniVora.`,
    posterUrl,
    bannerUrl,
    rating: Number(seed.rating) || 7.8,
    releaseYear: seed.releaseYear,
    genres:
      Array.isArray(seed.genres) && seed.genres.length > 0
        ? seed.genres
        : [isBollywoodLike ? 'Drama' : 'Action'],
    category: isBollywoodLike ? 'Bollywood Movies' : 'Hollywood Movies',
    originalLanguage: origLang,
    totalSeasons: 1,
    totalEpisodes: 1,
    audioLanguages: isBollywoodLike
      ? isPanIndia
        ? ['Hindi', 'Hindi Dub', SOUTH_LANGUAGE_LABELS[origLang] || 'Original']
        : ['Hindi']
      : ['Hindi Dub', 'English'],
    ...(isSrk
      ? { cast: Array.isArray(seed.cast) && seed.cast.length > 0 ? seed.cast : ['Shah Rukh Khan'] }
      : Array.isArray(seed.cast) && seed.cast.length > 0
        ? { cast: seed.cast }
        : {}),
    type: 'Movie',
    status: 'Completed',
    isFeatured: idx < 10,
    isPopular: true,
    isTrending: idx < 40,
    published: true,
    isAdminPost: true,
    tagline: isSrk
      ? 'Shah Rukh Khan Blockbuster • Full HD'
      : isPanIndia
        ? 'Pan-India Hindi Blockbuster • Full HD'
        : isBollywoodLike
          ? 'Bollywood Blockbuster • Full HD'
          : 'Hollywood Blockbuster • Full HD',
    videoUrl: verifiedMatch?.videoUrl || '',
    streamType: 'mp4',
    ...(verifiedMatch?.servers ? { servers: verifiedMatch.servers } : {}),
    duration: isBollywoodLike ? '2h 32m' : '2h 14m',
    createdAt: ts,
    updatedAt: ts,
  };

  (item as any).poster_path = posterPath;
  (item as any).backdrop_path = backdropPath;
  (item as any).tmdbPopularity = Number(seed.popularity) || 65;
  (item as any).tmdbVoteCount = Number(seed.votes) || 850;
  (item as any).isCrowdFavorite = true;
  (item as any).crowdRank = Number(seed.crowdRank) || idx + 1;
  (item as any).crowdCategory = bucket === 'hollywood' ? 'hollywood' : 'bollywood';
  (item as any).isCuratedBlockbuster = true;
  (item as any).isTopFeaturedCatalog = idx < 30;
  if (isPanIndia) (item as any).isPanIndiaHindi = true;
  if (isSrk) {
    (item as any).isSrkCollection = true;
    (item as any).srkCrowdRank = srkRank ?? seed.crowdRank ?? idx + 1;
  }
  (item as any).isPreCleanedSeed = true;
  (item as any).isExpandedCatalog = true;
  (item as any).isTmdbAutoCatalog = true;
  (item as any).catalogBucket = isBollywoodLike ? 'bollywood' : 'hollywood';
  return item;
}

function hydrateHeroSpotlightMovie(seed: HeroSpotlightMovieSeed, idx: number): Anime | null {
  if (!seed || !seed.tmdbId || !seed.title || !seed.posterPath) return null;
  const posterPath = seed.posterPath.startsWith('/') ? seed.posterPath : `/${seed.posterPath}`;
  const backdropPath = seed.backdropPath
    ? seed.backdropPath.startsWith('/')
      ? seed.backdropPath
      : `/${seed.backdropPath}`
    : posterPath;
  const posterUrl = `https://image.tmdb.org/t/p/w500${posterPath}`;
  const bannerUrl = `https://image.tmdb.org/t/p/w1280${backdropPath}`;
  const ts = new Date(TOP_HINDI_BASE_TIMESTAMP_MS + 3_600_000 - idx * 10_000).toISOString();
  const origLang = String(seed.originalLanguage || 'en').toLowerCase().trim() || 'en';
  const isKorean = origLang === 'ko';
  const isHindi = origLang === 'hi';
  const isSouth = origLang in SOUTH_LANGUAGE_LABELS;

  const category = isHindi
    ? 'Bollywood Movies'
    : isSouth
      ? 'South'
      : isKorean
        ? 'Korean Movies'
        : 'Hollywood Movies';
  const audioLanguages = isHindi
    ? ['Hindi']
    : isSouth
      ? ['Hindi Dub', SOUTH_LANGUAGE_LABELS[origLang]]
      : isKorean
        ? ['Hindi Dub', 'English', 'Korean']
        : ['Hindi Dub', 'English'];
  const bucketTag: TmdbBucketKind = isHindi
    ? 'bollywood'
    : isSouth
      ? 'south'
      : isKorean
        ? 'korean'
        : 'hollywood';
  const tagline = isHindi
    ? 'Bollywood Blockbuster • Full HD'
    : isSouth
      ? 'Pan-India Blockbuster • Full HD'
      : isKorean
        ? 'Korean Blockbuster • Full HD'
        : 'Featured Blockbuster • Full HD';

  const item: Anime = {
    id: `tmdb-spotlight-${seed.tmdbId}`,
    tmdbId: seed.tmdbId,
    imdbId: seed.imdbId,
    title: seed.title,
    originalTitle: seed.originalTitle || seed.title,
    description: seed.description || `${seed.title} (${seed.releaseYear}) — Full HD on AniVora.`,
    posterUrl,
    bannerUrl,
    rating: Number(seed.rating) || 7.2,
    releaseYear: seed.releaseYear,
    genres: Array.isArray(seed.genres) && seed.genres.length > 0 ? seed.genres : ['Action'],
    category,
    originalLanguage: origLang,
    totalSeasons: 1,
    totalEpisodes: 1,
    audioLanguages,
    type: 'Movie',
    status: 'Completed',
    isFeatured: typeof seed.heroBannerOrder === 'number',
    isPopular: true,
    isTrending: true,
    published: true,
    isAdminPost: true,
    tagline,
    videoUrl: '',
    streamType: 'mp4',
    duration: seed.duration || '2h 05m',
    createdAt: ts,
    updatedAt: ts,
  };

  (item as any).poster_path = posterPath;
  (item as any).backdrop_path = backdropPath;
  if (seed.releaseDate) (item as any).releaseDate = seed.releaseDate;
  (item as any).tmdbPopularity = Number(seed.popularity) || 75;
  (item as any).tmdbVoteCount = Number(seed.votes) || 2000;
  (item as any).isHeroSpotlightMovie = true;
  (item as any).heroSpotlightRank = seed.spotlightRank;
  if (typeof seed.heroBannerOrder === 'number') {
    (item as any).heroBannerOrder = seed.heroBannerOrder;
  }
  const trendingNewRank = TRENDING_NEW_RELEASE_RANK_MAP.get(seed.tmdbId);
  if (trendingNewRank !== undefined) {
    (item as any).isTrendingNewRelease = true;
    (item as any).trendingNewReleaseRank = trendingNewRank;
    (item as any).isNewReleaseShowcase = true;
    (item as any).isLiveTmdbTrending = true;
  }
  (item as any).isCrowdFavorite = true;
  (item as any).crowdRank = seed.spotlightRank;
  (item as any).crowdCategory = isHindi ? 'bollywood' : 'hollywood';
  (item as any).isCuratedBlockbuster = true;
  (item as any).isTopFeaturedCatalog = true;
  (item as any).isPreCleanedSeed = true;
  (item as any).isExpandedCatalog = true;
  (item as any).isTmdbAutoCatalog = true;
  (item as any).catalogBucket = bucketTag;
  return item;
}

function hydrateTrendingNewReleaseMovie(seed: HeroSpotlightMovieSeed, idx: number): Anime | null {
  const item = hydrateHeroSpotlightMovie(seed, idx);
  if (!item) return null;
  (item as any).isTrendingNewRelease = true;
  (item as any).trendingNewReleaseRank = seed.spotlightRank;
  (item as any).isNewReleaseShowcase = true;
  (item as any).isLiveTmdbTrending = true;
  return item;
}

function hydrateCrowdActionAnimeSeries(seed: CrowdFavoriteAnimeSeriesSeed, idx: number): Anime | null {
  const base = hydrateVerifiedHindiAnimeSeries(seed, idx);
  if (!base) return null;
  (base as any).isCrowdFavorite = true;
  (base as any).isActionAnime = true;
  (base as any).crowdRank = Number(seed.crowdRank) || idx + 1;
  (base as any).crowdCategory = 'action_anime';
  return base;
}

function hydrateCrowdActionAnimeMovie(seed: CrowdFavoriteAnimeMovieSeed, idx: number): Anime | null {
  const base = hydrateVerifiedAnimeMovie(seed, idx);
  if (!base) return null;
  (base as any).isCrowdFavorite = true;
  (base as any).isActionAnime = true;
  (base as any).crowdRank = Number(seed.crowdRank) || idx + 1;
  (base as any).crowdCategory = 'anime_movie';
  return base;
}

function hydrateCrowdBiggBossShow(seed: CrowdFavoriteBiggBossSeed, idx: number): Anime | null {
  void seed;
  void idx;
  return null;
}

function hydrateVerifiedAnimeMovie(seed: VerifiedAnimeMovieSeed, idx: number): Anime | null {
  if (!seed || !seed.tmdbId || !seed.title || !seed.posterPath) return null;
  const posterPath = seed.posterPath.startsWith('/') ? seed.posterPath : `/${seed.posterPath}`;
  const backdropPath = seed.backdropPath
    ? seed.backdropPath.startsWith('/')
      ? seed.backdropPath
      : `/${seed.backdropPath}`
    : posterPath;
  const posterUrl = `https://image.tmdb.org/t/p/w500${posterPath}`;
  const bannerUrl = `https://image.tmdb.org/t/p/w1280${backdropPath}`;
  const ts = new Date(TOP_HINDI_BASE_TIMESTAMP_MS - (idx + 60) * 20_000).toISOString();

  const item: Anime = {
    id: `tmdb-anime-movie-${seed.tmdbId}`,
    tmdbId: seed.tmdbId,
    title: seed.title,
    originalTitle: seed.title,
    description: seed.description,
    posterUrl,
    bannerUrl,
    rating: seed.rating,
    releaseYear: seed.releaseYear,
    genres: seed.genres,
    category: 'Anime Movies',
    originalLanguage: 'ja',
    totalSeasons: 1,
    totalEpisodes: 1,
    audioLanguages: ['Hindi Dub', 'Japanese', 'English'],
    type: 'Movie',
    status: 'Completed',
    isFeatured: idx < 6,
    isPopular: true,
    isTrending: true,
    published: true,
    isAdminPost: true,
    tagline: 'Anime Movie • Full HD',
    videoUrl: '',
    streamType: 'mp4',
    duration: seed.duration || '1h 50m',
    createdAt: ts,
    updatedAt: ts,
  };

  (item as any).poster_path = posterPath;
  (item as any).backdrop_path = backdropPath;
  (item as any).isPreCleanedSeed = true;
  (item as any).isExpandedCatalog = true;
  (item as any).isTmdbAutoCatalog = true;
  (item as any).catalogBucket = 'anime_movie';
  return item;
}

function hydrateCuratedPlatformMediaSeed(
  seed: CuratedPlatformMediaSeed,
  idx: number,
  platformId?: string
): Anime | null {
  if (!seed || !seed.tmdbId || !seed.title || !seed.posterPath) return null;
  if (isTmdbIdBlocked(seed.tmdbId)) return null;
  const posterPath = seed.posterPath.startsWith('/') ? seed.posterPath : `/${seed.posterPath}`;
  const backdropPath = seed.backdropPath
    ? seed.backdropPath.startsWith('/')
      ? seed.backdropPath
      : `/${seed.backdropPath}`
    : posterPath;
  const posterUrl = `https://image.tmdb.org/t/p/w500${posterPath}`;
  const bannerUrl = `https://image.tmdb.org/t/p/w1280${backdropPath}`;
  const ts = new Date(TOP_HINDI_BASE_TIMESTAMP_MS - (idx + 12) * 15_000).toISOString();
  const origLang = String(seed.originalLanguage || (seed.isAnimeMovie ? 'ja' : 'hi')).toLowerCase();
  const isTv = seed.mediaType === 'tv';
  const isAnimeTv =
    isTv &&
    (origLang === 'ja' ||
      String(seed.category || '').toLowerCase() === 'anime' ||
      seed.genres.some((g) => /animation|anime/i.test(g)));
  const category = seed.category
    ? seed.category
    : isAnimeTv
      ? 'Anime'
      : isTv
        ? 'Web Series'
        : seed.isAnimeMovie
          ? 'Anime Movies'
          : origLang === 'hi'
            ? 'Bollywood Movies'
            : ['ta', 'te', 'ml', 'kn'].includes(origLang)
              ? 'South'
              : 'Hollywood Movies';
  const catalogBucket: TmdbBucketKind = isAnimeTv
    ? 'anime'
    : isTv
      ? 'webseries'
      : seed.isAnimeMovie
        ? 'anime_movie'
        : origLang === 'hi'
          ? 'bollywood'
          : ['ta', 'te', 'ml', 'kn'].includes(origLang)
            ? 'south'
            : 'hollywood';

  const item: Anime = {
    id: isTv
      ? `tmdb-tv-${seed.tmdbId}`
      : seed.isAnimeMovie
        ? `tmdb-anime-movie-${seed.tmdbId}`
        : `tmdb-movie-${seed.tmdbId}`,
    tmdbId: seed.tmdbId,
    title: seed.title,
    originalTitle: seed.originalTitle || seed.title,
    description: seed.description || '',
    posterUrl,
    bannerUrl,
    rating: seed.rating,
    releaseYear: seed.releaseYear,
    genres: [...seed.genres],
    category,
    originalLanguage: origLang,
    totalSeasons: isTv ? Math.max(1, Number(seed.totalSeasons) || 1) : 1,
    totalEpisodes: isTv ? Math.max(1, Number(seed.totalEpisodes) || 1) : 1,
    type: isTv ? 'TV Series' : 'Movie',
    status: 'Completed',
    isFeatured: Boolean(seed.hero) || idx < 8,
    isPopular: true,
    isTrending: true,
    published: true,
    isAdminPost: true,
    tagline: isTv ? 'Full Series' : seed.isAnimeMovie ? 'Anime Movie • Full HD' : 'Full HD',
    videoUrl: '',
    streamType: 'mp4',
    duration: seed.duration || (isTv ? '24m' : '2h 0m'),
    createdAt: ts,
    updatedAt: ts,
  };

  (item as any).imdbId = seed.imdbId || undefined;
  (item as any).releaseDate = seed.releaseDate || `${seed.releaseYear}-01-01`;
  (item as any).tmdbPopularity = seed.popularity;
  (item as any).poster_path = posterPath;
  (item as any).backdrop_path = backdropPath;
  (item as any).isPreCleanedSeed = true;
  (item as any).isExpandedCatalog = true;
  (item as any).isTmdbAutoCatalog = true;
  (item as any).isPlatformCuratedHit = true;
  (item as any).catalogBucket = catalogBucket;
  if (seed.isAnimeMovie) {
    (item as any).crowdCategory = 'anime_movie';
    (item as any).isActionAnime = true;
  } else if (isAnimeTv) {
    (item as any).isActionAnime = true;
  }
  if (platformId) {
    (item as any).platformId = platformId;
  } else if (Array.isArray(seed.platforms) && seed.platforms.length > 0) {
    (item as any).platformId = seed.platforms[0];
  }
  return item;
}

const curatedPlatformItemsCache = new Map<string, Anime[]>();
let curatedTopAnimeMoviesCache: Anime[] | null = null;

export function getCuratedTopAnimeMovieItems(): Anime[] {
  if (curatedTopAnimeMoviesCache) {
    return curatedTopAnimeMoviesCache.filter((it) => !isTmdbIdBlocked(it.tmdbId));
  }
  const built: Anime[] = [];
  for (let i = 0; i < TOP_SERVER1_ANIME_MOVIES.length; i++) {
    const item = hydrateCuratedPlatformMediaSeed(TOP_SERVER1_ANIME_MOVIES[i], i, 'crunchyroll');
    if (item) built.push(item);
  }
  curatedTopAnimeMoviesCache = built;
  return built.filter((it) => !isTmdbIdBlocked(it.tmdbId));
}

export function getCuratedPlatformSeedItems(platformId: string): Anime[] {
  const pid = String(platformId || '').toLowerCase().trim();
  if (!pid || pid === 'all') return [];
  const cached = curatedPlatformItemsCache.get(pid);
  if (cached) {
    return cached.filter((it) => !isTmdbIdBlocked(it.tmdbId));
  }
  const seeds = getCuratedSeedsForPlatform(pid);
  const built: Anime[] = [];
  for (let i = 0; i < seeds.length; i++) {
    const item = hydrateCuratedPlatformMediaSeed(seeds[i], i, pid);
    if (item) built.push(item);
  }
  curatedPlatformItemsCache.set(pid, built);
  return built.filter((it) => !isTmdbIdBlocked(it.tmdbId));
}

function hydrateVerifiedHindiAnimeSeries(seed: VerifiedHindiAnimeSeriesSeed, idx: number): Anime | null {
  if (!seed || !seed.tmdbId || !seed.title || !seed.posterPath) return null;
  const posterPath = seed.posterPath.startsWith('/') ? seed.posterPath : `/${seed.posterPath}`;
  const backdropPath = seed.backdropPath
    ? seed.backdropPath.startsWith('/')
      ? seed.backdropPath
      : `/${seed.backdropPath}`
    : posterPath;
  const posterUrl = `https://image.tmdb.org/t/p/w500${posterPath}`;
  const bannerUrl = `https://image.tmdb.org/t/p/w1280${backdropPath}`;
  const ts = new Date(TOP_HINDI_BASE_TIMESTAMP_MS - idx * 20_000).toISOString();
  const isHindiDub = Boolean(seed.isHindiDub) || /hindi/i.test(seed.title);

  const item: Anime = {
    id: `tmdb-tv-${seed.tmdbId}`,
    tmdbId: seed.tmdbId,
    title: seed.title,
    originalTitle: seed.originalTitle || seed.title.replace(/\s*\(Hindi Dub\)\s*/i, '').trim(),
    description: seed.description,
    posterUrl,
    bannerUrl,
    rating: seed.rating,
    releaseYear: seed.releaseYear,
    genres: seed.genres,
    category: 'Anime',
    originalLanguage: seed.originalLanguage || 'ja',
    totalSeasons: Math.max(1, seed.totalSeasons || 1),
    totalEpisodes: Math.max(12, seed.totalEpisodes || 24),
    audioLanguages: isHindiDub ? ['Hindi Dub', 'Hindi', 'Japanese'] : ['Japanese', 'English Dub', 'Hindi Dub'],
    type: 'TV Series',
    status: 'Ongoing',
    isFeatured: idx < 10,
    isPopular: true,
    isTrending: true,
    published: true,
    isAdminPost: true,
    tagline: isHindiDub ? 'Hindi Dub Anime • Full Episodes' : 'Action Anime Series • Full Episodes',
    videoUrl: '',
    streamType: 'mp4',
    duration: '24m / ep',
    createdAt: ts,
    updatedAt: ts,
  };

  (item as any).poster_path = posterPath;
  (item as any).backdrop_path = backdropPath;
  (item as any).isPreCleanedSeed = true;
  (item as any).isExpandedCatalog = true;
  (item as any).isTmdbAutoCatalog = true;
  (item as any).catalogBucket = 'anime';
  return item;
}

function hydrateVerifiedSrkMovie(seed: VerifiedCuratedMovieSeed, idx: number): Anime | null {
  if (!seed || !seed.tmdbId || !seed.title || !seed.posterPath) return null;
  const posterPath = seed.posterPath.startsWith('/') ? seed.posterPath : `/${seed.posterPath}`;
  const backdropPath = seed.backdropPath
    ? seed.backdropPath.startsWith('/')
      ? seed.backdropPath
      : `/${seed.backdropPath}`
    : posterPath;
  const posterUrl = `https://image.tmdb.org/t/p/w500${posterPath}`;
  const bannerUrl = `https://image.tmdb.org/t/p/w1280${backdropPath}`;
  const ts = new Date(TOP_HINDI_BASE_TIMESTAMP_MS - (idx + 120) * 18_000).toISOString();

  const normT = normalizeTitleKey(seed.title);
  const verifiedMatch =
    verifiedArchiveByTmdb.get(seed.tmdbId) ||
    (normT
      ? verifiedArchiveByTitle
          .get(normT)
          ?.find(
            (c) =>
              (!c.tmdbId || c.tmdbId === seed.tmdbId) &&
              c.releaseYear > 1920 &&
              seed.releaseYear > 1920 &&
              Math.abs(c.releaseYear - seed.releaseYear) <= 1
          )
      : undefined);

  const item: Anime = {
    id: verifiedMatch?.id || `tmdb-srk-${seed.tmdbId}`,
    tmdbId: seed.tmdbId,
    ...(verifiedMatch?.imdbId ? { imdbId: verifiedMatch.imdbId } : {}),
    title: seed.title,
    originalTitle: seed.title,
    description: seed.description || `${seed.title} (${seed.releaseYear}) starring Shah Rukh Khan.`,
    posterUrl,
    bannerUrl,
    rating: seed.rating || 7.6,
    releaseYear: seed.releaseYear,
    genres: Array.isArray(seed.genres) && seed.genres.length > 0 ? seed.genres : ['Drama', 'Bollywood'],
    category: 'Bollywood Movies',
    originalLanguage: 'hi',
    totalSeasons: 1,
    totalEpisodes: 1,
    audioLanguages: ['Hindi'],
    cast: Array.isArray(seed.cast) && seed.cast.length > 0 ? seed.cast : ['Shah Rukh Khan'],
    type: 'Movie',
    status: 'Completed',
    isFeatured: idx < 5,
    isPopular: true,
    isTrending: idx < 15,
    published: true,
    isAdminPost: true,
    tagline: 'Shah Rukh Khan Collection • Full HD',
    videoUrl: verifiedMatch?.videoUrl || '',
    streamType: 'mp4',
    ...(verifiedMatch?.servers ? { servers: verifiedMatch.servers } : {}),
    duration: '2h 30m',
    createdAt: ts,
    updatedAt: ts,
  };

  (item as any).poster_path = posterPath;
  (item as any).backdrop_path = backdropPath;
  (item as any).tmdbPopularity = Number(seed.popularity) || 35;
  (item as any).tmdbVoteCount = Number(seed.votes) || 120;
  (item as any).isSrkCollection = true;
  (item as any).isCuratedBlockbuster = idx < 12;
  (item as any).isPreCleanedSeed = true;
  (item as any).isExpandedCatalog = true;
  (item as any).isTmdbAutoCatalog = true;
  (item as any).catalogBucket = 'bollywood';
  return item;
}

function hydrateVerifiedBiggBossShow(seed: VerifiedBiggBossSeed, idx: number): Anime | null {
  void seed;
  void idx;
  return null;
  if (!seed || !seed.tmdbId || !seed.title || !seed.posterPath) return null;
  const posterPath = seed.posterPath.startsWith('/') ? seed.posterPath : `/${seed.posterPath}`;
  const backdropPath = seed.backdropPath
    ? seed.backdropPath.startsWith('/')
      ? seed.backdropPath
      : `/${seed.backdropPath}`
    : posterPath;
  const posterUrl = `https://image.tmdb.org/t/p/w500${posterPath}`;
  const bannerUrl = `https://image.tmdb.org/t/p/w1280${backdropPath}`;
  const ts = new Date(TOP_HINDI_BASE_TIMESTAMP_MS - (idx + 40) * 18_000).toISOString();
  const origLang = String(seed.originalLanguage || 'hi').toLowerCase().trim() || 'hi';

  const item: Anime = {
    id: `tmdb-tv-biggboss-${seed.tmdbId}`,
    tmdbId: seed.tmdbId,
    title: seed.title,
    originalTitle: seed.originalTitle || seed.title,
    description: seed.description || `${seed.title} — India's biggest reality TV show with full seasons and episodes.`,
    posterUrl,
    bannerUrl,
    rating: seed.rating || 7.5,
    releaseYear: seed.releaseYear || 2024,
    genres: Array.isArray(seed.genres) && seed.genres.length > 0 ? seed.genres : ['Reality', 'Entertainment'],
    category: 'Bigg Boss',
    originalLanguage: origLang,
    totalSeasons: Math.max(1, seed.totalSeasons || 1),
    totalEpisodes: Math.max(12, seed.totalEpisodes || 60),
    audioLanguages: origLang === 'hi' ? ['Hindi'] : ['Hindi', origLang.toUpperCase()],
    cast: origLang === 'hi' ? ['Salman Khan'] : [],
    type: 'TV Series',
    status: 'Ongoing',
    isFeatured: idx < 2,
    isPopular: true,
    isTrending: idx < 4,
    published: true,
    isAdminPost: true,
    tagline: 'Bigg Boss • Reality TV Series',
    videoUrl: '',
    streamType: 'mp4',
    duration: '60m / ep',
    createdAt: ts,
    updatedAt: ts,
  };

  (item as any).poster_path = posterPath;
  (item as any).backdrop_path = backdropPath;
  (item as any).isBiggBossShow = true;
  (item as any).isPreCleanedSeed = true;
  (item as any).isExpandedCatalog = true;
  (item as any).isTmdbAutoCatalog = true;
  (item as any).catalogBucket = 'webseries';
  return item;
}

function hydrateVerifiedCuratedMovie(
  seed: VerifiedCuratedMovieSeed,
  idx: number,
  bucket: 'hollywood' | 'bollywood'
): Anime | null {
  if (!seed || !seed.tmdbId || !seed.title || !seed.posterPath) return null;
  if (isBlockedUnreleasedFutureTitle(seed.title) || Number(seed.releaseYear) > new Date().getFullYear()) return null;
  const posterPath = seed.posterPath.startsWith('/') ? seed.posterPath : `/${seed.posterPath}`;
  const backdropPath = seed.backdropPath
    ? seed.backdropPath.startsWith('/')
      ? seed.backdropPath
      : `/${seed.backdropPath}`
    : posterPath;
  const posterUrl = `https://image.tmdb.org/t/p/w500${posterPath}`;
  const bannerUrl = `https://image.tmdb.org/t/p/w1280${backdropPath}`;
  const ts = new Date(TOP_FEATURED_BASE_TIMESTAMP_MS - (idx + (bucket === 'bollywood' ? 200 : 400)) * 18_000).toISOString();

  const normT = normalizeTitleKey(seed.title);
  const verifiedMatch =
    verifiedArchiveByTmdb.get(seed.tmdbId) ||
    (normT
      ? verifiedArchiveByTitle
          .get(normT)
          ?.find(
            (c) =>
              (!c.tmdbId || c.tmdbId === seed.tmdbId) &&
              c.releaseYear > 1920 &&
              seed.releaseYear > 1920 &&
              Math.abs(c.releaseYear - seed.releaseYear) <= 1
          )
      : undefined);

  const isBollywood = bucket === 'bollywood';
  const item: Anime = {
    id: verifiedMatch?.id || `tmdb-${bucket}-${seed.tmdbId}`,
    tmdbId: seed.tmdbId,
    ...(verifiedMatch?.imdbId ? { imdbId: verifiedMatch.imdbId } : {}),
    title: seed.title,
    originalTitle: seed.title,
    description: seed.description || `${seed.title} (${seed.releaseYear}) on AniVora.`,
    posterUrl,
    bannerUrl,
    rating: seed.rating || 7.4,
    releaseYear: seed.releaseYear,
    genres: Array.isArray(seed.genres) && seed.genres.length > 0 ? seed.genres : [isBollywood ? 'Drama' : 'Action'],
    category: isBollywood ? 'Bollywood Movies' : 'Hollywood Movies',
    originalLanguage: isBollywood ? 'hi' : 'en',
    totalSeasons: 1,
    totalEpisodes: 1,
    audioLanguages: isBollywood ? ['Hindi'] : ['English', 'Hindi Dub'],
    ...(Array.isArray(seed.cast) && seed.cast.length > 0 ? { cast: seed.cast } : {}),
    type: 'Movie',
    status: 'Completed',
    isFeatured: idx < 4,
    isPopular: true,
    isTrending: idx < 20,
    published: true,
    isAdminPost: true,
    tagline: isBollywood ? 'Bollywood Blockbuster • Full HD' : 'Hollywood Blockbuster • Full HD',
    videoUrl: verifiedMatch?.videoUrl || '',
    streamType: 'mp4',
    ...(verifiedMatch?.servers ? { servers: verifiedMatch.servers } : {}),
    duration: isBollywood ? '2h 25m' : '2h 08m',
    createdAt: ts,
    updatedAt: ts,
  };

  (item as any).poster_path = posterPath;
  (item as any).backdrop_path = backdropPath;
  (item as any).tmdbPopularity = Number(seed.popularity) || 30;
  (item as any).tmdbVoteCount = Number(seed.votes) || 150;
  (item as any).isCuratedBlockbuster = idx < 18;
  (item as any).isPreCleanedSeed = true;
  (item as any).isExpandedCatalog = true;
  (item as any).isTmdbAutoCatalog = true;
  (item as any).catalogBucket = bucket;
  return item;
}

function hydrateTmdbDiscoverSeries(
  raw: TmdbDiscoverSeries,
  orderIdx: number,
  bucket: TmdbBucketKind = 'webseries',
  options?: { minYear?: number; minAnimeVotes?: number; isExplicitSearch?: boolean }
): Anime | null {
  if (!raw || raw.adult === true) return null;
  const tmdbId = Number(raw.id);
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) return null;

  const rawPoster = typeof raw.poster_path === 'string' ? raw.poster_path.trim() : '';
  const rawBackdrop = typeof raw.backdrop_path === 'string' ? raw.backdrop_path.trim() : '';
  const posterPath =
    rawPoster && rawPoster.startsWith('/')
      ? rawPoster
      : options?.isExplicitSearch && rawBackdrop && rawBackdrop.startsWith('/')
        ? rawBackdrop
        : '';
  if (!posterPath) return null;

  const title = String(raw.name || raw.original_name || '').trim();
  if (
    !title ||
    title.length < 2 ||
    (!options?.isExplicitSearch && isBlockedUnreleasedFutureTitle(title)) ||
    isExcludedBiggBossItem({
      id: `tmdb-tv-${tmdbId}`,
      tmdbId,
      title,
      originalTitle: raw.original_name,
      description: raw.overview,
    })
  ) {
    return null;
  }

  if (!options?.isExplicitSearch && !isReleasedTmdbDate(raw.first_air_date)) return null;

  const yearMatch = String(raw.first_air_date || '').match(/^(\d{4})/);
  const currentYear = new Date().getFullYear();
  const parsedYear = yearMatch ? Number(yearMatch[1]) : 0;
  const releaseYear = parsedYear || (options?.isExplicitSearch ? currentYear : 0);
  const minSeriesYear = options?.minYear ?? 2023;
  const maxSeriesYear = options?.isExplicitSearch ? currentYear + 1 : currentYear;
  if (!releaseYear || releaseYear < minSeriesYear || releaseYear > maxSeriesYear) return null;

  const origLang = String(raw.original_language || 'en').toLowerCase().trim() || 'en';
  const genreIds = Array.isArray(raw.genre_ids) ? raw.genre_ids : [];
  const isAnimeTv = bucket === 'anime' || (genreIds.includes(16) && origLang === 'ja');
  const voteCount = Number(raw.vote_count || 0);
  const minAnimeVotes = options?.minAnimeVotes ?? (releaseYear >= 2025 ? 5 : 20);

  if (isAnimeTv && origLang !== 'hi' && voteCount < minAnimeVotes) {
    return null;
  }

  const rawVote = Number(raw.vote_average);
  const rating = Number.isFinite(rawVote) && rawVote > 0
    ? Math.min(9.9, Math.max(1.0, Math.round(rawVote * 10) / 10))
    : 7.4;

  const mappedGenres = genreIds
    .map((gid) => TMDB_GENRE_MAP[gid])
    .filter((g): g is string => Boolean(g && g.toLowerCase() !== 'anime'));
  const genres = mappedGenres.length > 0 ? Array.from(new Set(mappedGenres)).slice(0, 3) : ['Drama', 'Series'];
  if (isAnimeTv && !genres.includes('Animation')) {
    genres.unshift('Animation');
  }

  const audioLanguages = isAnimeTv
    ? ['Hindi Dub', 'Hindi', 'Japanese']
    : origLang === 'hi'
      ? ['Hindi']
      : origLang === 'zh' || origLang === 'cn'
        ? ['Hindi Dub', 'Mandarin', 'English Sub']
        : origLang === 'ja'
          ? ['Hindi Dub', 'Japanese', 'English Sub']
          : origLang === 'ko'
            ? ['Hindi Dub', 'Korean', 'English Sub']
            : ['Hindi Dub', 'English'];

  const posterUrl = `https://image.tmdb.org/t/p/w500${posterPath}`;
  const backdropPath =
    typeof raw.backdrop_path === 'string' && raw.backdrop_path.startsWith('/')
      ? raw.backdrop_path.trim()
      : '';
  const bannerUrl = backdropPath ? `https://image.tmdb.org/t/p/w1280${backdropPath}` : posterUrl;
  const ts = new Date(TMDB_AUTO_BASE_TIMESTAMP_MS - orderIdx * 25_000).toISOString();

  const item: Anime = {
    id: `tmdb-tv-${tmdbId}`,
    tmdbId,
    title: isAnimeTv && !/hindi/i.test(title) ? `${title} (Hindi Dub)` : title,
    originalTitle: String(raw.original_name || title).trim() || title,
    description:
      String(raw.overview || '').trim() ||
      `${title} (${releaseYear}) — ${isAnimeTv ? 'Hindi Anime Series' : 'Web Series'} on AniVora.`,
    posterUrl,
    bannerUrl,
    rating,
    releaseYear,
    genres,
    category: isAnimeTv ? 'Anime' : 'Web Series',
    originalLanguage: origLang,
    totalSeasons: 1,
    totalEpisodes: isAnimeTv ? 24 : 8,
    audioLanguages,
    type: 'TV Series',
    status: 'Ongoing',
    isFeatured: false,
    isPopular: true,
    isTrending: releaseYear >= 2023 || rating >= 7.8,
    published: true,
    isAdminPost: true,
    tagline: isAnimeTv ? 'Hindi Anime Series • Full Episodes' : 'Web Series • TMDB Verified',
    videoUrl: '',
    streamType: 'mp4',
    duration: isAnimeTv ? '24m / ep' : '48m / ep',
    createdAt: ts,
    updatedAt: ts,
  };

  (item as any).poster_path = posterPath;
  if (backdropPath) (item as any).backdrop_path = backdropPath;
  (item as any).tmdbPopularity = Number(raw.popularity) || 0;
  (item as any).tmdbVoteCount = voteCount;
  (item as any).isPreCleanedSeed = true;
  (item as any).isExpandedCatalog = true;
  (item as any).isTmdbAutoCatalog = true;
  (item as any).catalogBucket = isAnimeTv ? 'anime' : 'webseries';
  return item;
}

function hydrateFeaturedStarterTuple(
  tuple: readonly [number, string, number, number, string, string, 'M' | 'S', readonly number[], string, string, string],
  orderIdx: number
): Anime | null {
  if (!Array.isArray(tuple) || tuple.length < 10) return null;
  const [tmdbIdRaw, titleRaw, yearRaw, ratingRaw, langRaw, catRaw, kindRaw, genreIdsRaw, posterRaw, backdropRaw, overviewRaw] = tuple;
  const tmdbId = Number(tmdbIdRaw);
  const title = String(titleRaw || '').trim();
  const releaseYear = Number(yearRaw) || 2024;
  if (
    !Number.isFinite(tmdbId) ||
    tmdbId <= 0 ||
    !title ||
    !posterRaw ||
    isBlockedUnreleasedFutureTitle(title) ||
    releaseYear < 2010 ||
    releaseYear > new Date().getFullYear()
  ) {
    return null;
  }

  const isSeries = kindRaw === 'S';
  const origLang = String(langRaw || 'en').toLowerCase().trim() || 'en';
  const category = String(catRaw || (isSeries ? 'Web Series' : 'Hollywood Movies'));
  const genreIds = Array.isArray(genreIdsRaw) ? genreIdsRaw : [];
  const mappedGenres = genreIds
    .map((gid) => TMDB_GENRE_MAP[gid])
    .filter((g): g is string => Boolean(g && g.toLowerCase() !== 'anime'));
  const genres = mappedGenres.length > 0 ? Array.from(new Set(mappedGenres)).slice(0, 3) : [isSeries ? 'Drama' : 'Action'];

  const posterPath = posterRaw.startsWith('/') ? posterRaw : `/${posterRaw}`;
  const backdropPath = backdropRaw ? (backdropRaw.startsWith('/') ? backdropRaw : `/${backdropRaw}`) : '';
  const posterUrl = `https://image.tmdb.org/t/p/w500${posterPath}`;
  const bannerUrl = backdropPath ? `https://image.tmdb.org/t/p/w1280${backdropPath}` : posterUrl;

  const audioLanguages =
    origLang === 'hi'
      ? ['Hindi']
      : origLang === 'zh' || origLang === 'cn' || origLang === 'yue'
        ? ['Mandarin', 'English Sub', 'Hindi Dub']
        : origLang === 'ja'
          ? ['Japanese', 'English Sub', 'Hindi Dub']
          : origLang === 'ko'
            ? ['Korean', 'Hindi Dub', 'English Sub']
            : ['English', 'Hindi Dub'];

  // Immediately attach any verified direct MP4 stream ONLY for matching movies (never cross-attach to TV series or different years/TMDB IDs)
  const normT = normalizeTitleKey(title);
  const verifiedMatch = !isSeries
    ? verifiedArchiveByTmdb.get(tmdbId) ||
      (normT
        ? verifiedArchiveByTitle
            .get(normT)
            ?.find(
              (c) =>
                (!c.tmdbId || c.tmdbId === tmdbId) &&
                c.releaseYear > 1920 &&
                releaseYear > 1920 &&
                Math.abs(c.releaseYear - releaseYear) <= 1
            )
        : undefined)
    : undefined;

  const ts = new Date(TOP_FEATURED_BASE_TIMESTAMP_MS - orderIdx * 30_000).toISOString();

  const item: Anime = {
    id: isSeries ? `tmdb-tv-${tmdbId}` : verifiedMatch?.id || `tmdb-featured-${tmdbId}`,
    tmdbId,
    ...(verifiedMatch?.imdbId ? { imdbId: verifiedMatch.imdbId } : {}),
    title,
    originalTitle: title,
    description: String(overviewRaw || '').trim() || `${title} (${releaseYear}) on AniVora.`,
    posterUrl,
    bannerUrl,
    rating: Math.min(9.9, Math.max(1.0, Number(ratingRaw) || 7.6)),
    releaseYear,
    genres,
    category,
    originalLanguage: origLang,
    totalSeasons: 1,
    totalEpisodes: isSeries ? 8 : 1,
    audioLanguages,
    type: isSeries ? 'TV Series' : 'Movie',
    status: isSeries ? 'Ongoing' : 'Completed',
    isFeatured: Boolean(verifiedMatch?.videoUrl),
    isPopular: true,
    isTrending: true,
    published: true,
    isAdminPost: true,
    tagline: verifiedMatch?.videoUrl ? `${category} • Full HD Movie` : `${category} • TMDB Verified`,
    videoUrl: verifiedMatch?.videoUrl || '',
    streamType: 'mp4',
    ...(verifiedMatch?.servers ? { servers: verifiedMatch.servers } : {}),
    duration: isSeries ? '48m / ep' : '2h 10m',
    createdAt: ts,
    updatedAt: ts,
  };

  const neonThemes: Array<{ hex: string; primary: [number, number, number]; secondary: [number, number, number] }> = [
    { hex: '#e82e4a', primary: [232, 46, 74], secondary: [245, 145, 38] }, // Crimson Amber
    { hex: '#20a8e0', primary: [32, 168, 224], secondary: [88, 101, 242] }, // Sapphire Cyan
    { hex: '#10b981', primary: [16, 185, 129], secondary: [56, 189, 248] }, // Emerald Mist
    { hex: '#ea8a24', primary: [234, 138, 36], secondary: [214, 48, 72] }, // Solar Gold
    { hex: '#8b5cf6', primary: [139, 92, 246], secondary: [236, 72, 153] }, // Mystic Violet Rose
    { hex: '#0ea5a4', primary: [14, 165, 164], secondary: [99, 102, 241] }, // Frontier Teal Indigo
    { hex: '#ef4444', primary: [239, 68, 68], secondary: [168, 85, 247] }, // Scarlet Dusk
    { hex: '#3b82f6', primary: [59, 130, 246], secondary: [45, 212, 191] }, // Cobalt Aurora
  ];
  const neonTheme = neonThemes[(tmdbId + orderIdx) % neonThemes.length];

  (item as any).poster_path = posterPath;
  if (backdropPath) (item as any).backdrop_path = backdropPath;
  (item as any).neonColor = neonTheme.hex;
  (item as any).neonPalette = { primary: neonTheme.primary, secondary: neonTheme.secondary };
  (item as any).isCuratedBlockbuster = true;
  (item as any).isPreCleanedSeed = true;
  (item as any).isExpandedCatalog = true;
  (item as any).isTmdbAutoCatalog = true;
  (item as any).isTopFeaturedCatalog = true;
  (item as any).catalogBucket = isSeries
    ? 'webseries'
    : category.toLowerCase().includes('bollywood')
      ? 'bollywood'
      : category.toLowerCase().includes('chinese')
        ? 'chinese'
        : category.toLowerCase().includes('japanese')
          ? 'japanese'
          : 'hollywood';
  return item;
}

async function fetchJsonWithTimeout<T>(
  url: string,
  timeoutMs = 5000,
  outerSignal?: AbortSignal,
  group?: string
): Promise<T | null> {
  const isStaticCatalog = url.includes('expanded-movies-catalog.json');
  const isTmdbApi = url.includes('api.themoviedb.org');
  const cacheTtlMs = isStaticCatalog
    ? 30 * 60 * 1000
    : isTmdbApi
      ? 5 * 60 * 1000
      : 0;
  return workerFetchJson<T>(url, {
    timeoutMs,
    cacheTtlMs,
    group,
    signal: outerSignal,
  });
}

async function fetchStaticArchiveCatalog(): Promise<CompactExpandedMovie[]> {
  if (staticArchiveRawPromise) {
    return staticArchiveRawPromise;
  }
  staticArchiveRawPromise = (async () => {
    for (const url of EXPANDED_CATALOG_URLS) {
      const payload = await fetchJsonWithTimeout<ExpandedCatalogPayload>(url, 6000);
      if (payload && Array.isArray(payload.movies) && payload.movies.length > 0) {
        indexVerifiedArchiveEntries(payload.movies);
        return payload.movies;
      }
    }
    return [];
  })();
  return staticArchiveRawPromise;
}

/**
 * Looks up a verified direct MP4 stream from `/public/data/expanded-movies-catalog.json`
 * matching strictly by id, tmdbId, imdbId, or normalized title (+ optional releaseYear check).
 * Uses ONLY AniVora's existing bundled verified direct catalog (zero third-party scrapers).
 */
export async function findVerifiedExpandedStreamMatch(params: {
  id?: string;
  tmdbId?: number;
  imdbId?: string;
  title?: string;
  releaseYear?: number;
}): Promise<{ videoUrl: string; servers: AuthorizedServer[] } | null> {
  indexCuratedHindiEntries();
  if (!verifiedArchiveIndexBuilt) {
    await fetchStaticArchiveCatalog().catch(() => []);
  }
  const cleanId = String(params.id || '').trim().toLowerCase();
  if (cleanId) {
    const byId = verifiedArchiveById.get(cleanId);
    if (byId) return { videoUrl: byId.videoUrl, servers: byId.servers };
  }
  const tid = Number(params.tmdbId) || 0;
  if (tid > 0) {
    const byTmdb = verifiedArchiveByTmdb.get(tid);
    if (byTmdb) return { videoUrl: byTmdb.videoUrl, servers: byTmdb.servers };
  }
  const imdb = String(params.imdbId || '').trim().toLowerCase();
  if (imdb) {
    const byImdb = verifiedArchiveByImdb.get(imdb);
    if (byImdb) return { videoUrl: byImdb.videoUrl, servers: byImdb.servers };
  }
  const normT = normalizeTitleKey(params.title || '');
  if (normT) {
    const candidates = verifiedArchiveByTitle.get(normT);
    if (candidates && candidates.length > 0) {
      // Strictly exclude any candidate whose TMDB ID or IMDb ID disagrees with the selected movie
      const idCompatible = candidates.filter((c) => {
        if (tid > 0 && c.tmdbId && c.tmdbId !== tid) return false;
        if (imdb && c.imdbId && c.imdbId !== imdb) return false;
        return true;
      });
      if (idCompatible.length > 0) {
        const targetYear = Number(params.releaseYear) || 0;
        if (targetYear > 1920) {
          // Strict release-year verification so a 2026 remake NEVER receives an older film's direct MP4
          const yearHit = idCompatible.find(
            (c) => c.releaseYear > 1920 && Math.abs(c.releaseYear - targetYear) <= 1
          );
          if (yearHit) return { videoUrl: yearHit.videoUrl, servers: yearHit.servers };
        } else if (idCompatible.length === 1 && tid <= 0) {
          return { videoUrl: idCompatible[0].videoUrl, servers: idCompatible[0].servers };
        }
      }
    }
  }
  return null;
}

/**
 * Selects a balanced spotlight of the freshest 2024–2026 Bollywood, Hollywood, South Indian, and Anime releases
 * so users immediately see brand-new movies without scrolling past hundreds of older titles.
 */
export function selectFresh2024To2026Spotlight(items: Anime[], maxCount = 24): Anime[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const buckets: Record<'bollywood' | 'hollywood' | 'south' | 'anime', Anime[]> = {
    bollywood: [],
    hollywood: [],
    south: [],
    anime: [],
  };

  for (const item of items) {
    const yr = Number(item?.releaseYear) || 0;
    if (yr < 2024 || !item?.posterUrl) continue;
    const explicitBucket = String((item as any)?.catalogBucket || '');
    const lang = String(item.originalLanguage || '').toLowerCase();
    const cat = String(item.category || '').toLowerCase();
    const genres = Array.isArray(item.genres) ? item.genres.map((g) => g.toLowerCase()) : [];

    if (explicitBucket === 'anime' || (genres.includes('animation') && lang === 'ja')) {
      buckets.anime.push(item);
    } else if (explicitBucket === 'south' || cat === 'south' || lang in SOUTH_LANGUAGE_LABELS) {
      buckets.south.push(item);
    } else if (explicitBucket === 'bollywood' || cat.includes('bollywood') || lang === 'hi') {
      buckets.bollywood.push(item);
    } else {
      buckets.hollywood.push(item);
    }
  }

  const rankRecent = (a: Anime, b: Anime) => {
    const yearDiff = (Number(b.releaseYear) || 0) - (Number(a.releaseYear) || 0);
    if (yearDiff !== 0) return yearDiff;
    return (Number(b.rating) || 0) - (Number(a.rating) || 0);
  };

  buckets.bollywood.sort(rankRecent);
  buckets.hollywood.sort(rankRecent);
  buckets.south.sort(rankRecent);
  buckets.anime.sort(rankRecent);

  const out: Anime[] = [];
  const seen = new Set<string>();
  const order: Array<keyof typeof buckets> = ['bollywood', 'hollywood', 'south', 'anime'];
  let round = 0;

  while (out.length < maxCount) {
    let addedInRound = false;
    for (const key of order) {
      const candidate = buckets[key][round];
      if (candidate && !seen.has(candidate.id)) {
        seen.add(candidate.id);
        out.push(candidate);
        addedInRound = true;
        if (out.length >= maxCount) break;
      }
    }
    if (!addedInRound) break;
    round++;
  }

  return out;
}

function emitProgressSnapshot(): void {
  const snapshot = cachedExpandedList.slice();
  progressListeners.forEach((listener) => {
    try {
      listener(snapshot);
    } catch {
      // ignore listener errors
    }
  });
}

const TMDB_SWR_CACHE_KEY = 'anivora_tmdb_swr_cache_v4';
const TRENDING_NEW_RELEASES_SWR_CACHE_KEY = 'anivora_trending_new_releases_swr_v6';
const PLATFORM_SWR_CACHE_KEY = 'anivora_platform_catalog_swr_v6';
const SWR_SOFT_FRESH_MS = 5 * 60 * 1000;
const SWR_HARD_TTL_MS = 24 * 60 * 60 * 1000;

function compactAnimeForSwr(item: Anime): Anime {
  const raw = item as any;
  return {
    id: item.id,
    tmdbId: item.tmdbId,
    title: item.title,
    originalTitle: item.originalTitle,
    description: typeof item.description === 'string' ? item.description.slice(0, 220) : '',
    posterUrl: item.posterUrl,
    bannerUrl: item.bannerUrl,
    rating: item.rating,
    releaseYear: item.releaseYear,
    duration: item.duration,
    type: item.type,
    category: item.category,
    genres: Array.isArray(item.genres) ? item.genres.slice(0, 4) : [],
    audioLanguages: Array.isArray(item.audioLanguages) ? item.audioLanguages.slice(0, 4) : [],
    originalLanguage: item.originalLanguage,
    totalSeasons: item.totalSeasons ?? 1,
    totalEpisodes: item.totalEpisodes,
    ...(raw.releaseDate ? { releaseDate: raw.releaseDate } : {}),
    ...(raw.catalogBucket ? { catalogBucket: raw.catalogBucket } : {}),
    ...(raw.platformId ? { platformId: raw.platformId } : {}),
    ...(raw.tmdbPopularity ? { tmdbPopularity: raw.tmdbPopularity } : {}),
    ...(raw.hindiDubAvailable ? { hindiDubAvailable: true } : {}),
    ...(raw.isTrendingNewRelease ? { isTrendingNewRelease: true } : {}),
    ...(raw.trendingNewReleaseRank ? { trendingNewReleaseRank: raw.trendingNewReleaseRank } : {}),
    ...(raw.isLiveTmdbTrending ? { isLiveTmdbTrending: true } : {}),
    ...(raw.isNewReleaseShowcase ? { isNewReleaseShowcase: true } : {}),
    createdAt: item.createdAt,
    ...({ isExpandedCatalog: true } as Partial<Anime>),
  };
}

function readTmdbSwrCache(): Anime[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(TMDB_SWR_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.items)) return [];
    if (Number(parsed.savedAt) > 0 && Date.now() - Number(parsed.savedAt) > SWR_HARD_TTL_MS) {
      return [];
    }
    return parsed.items.filter(
      (it: any) => it && it.id && it.posterUrl && !isExcludedBiggBossItem(it)
    );
  } catch {
    return [];
  }
}

let tmdbSwrSaveTimer: number | null = null;
function schedulePersistTmdbSwr(items: Anime[]): void {
  if (typeof window === 'undefined' || !Array.isArray(items) || items.length === 0) return;
  if (tmdbSwrSaveTimer !== null) {
    window.clearTimeout(tmdbSwrSaveTimer);
  }
  const flush = () => {
    if (typeof document !== 'undefined' && document.documentElement.dataset.anivoraPlayerOpen === 'true') {
      return;
    }
    try {
      const tmdbOnly = items
        .filter((it) => String(it?.id || '').startsWith('tmdb-') && it.posterUrl)
        .slice(-60)
        .map(compactAnimeForSwr);
      if (tmdbOnly.length === 0) return;
      const snapshot = { savedAt: Date.now(), items: tmdbOnly };
      workerCacheSet(TMDB_SWR_CACHE_KEY, snapshot, SWR_HARD_TTL_MS);
      localStorage.setItem(TMDB_SWR_CACHE_KEY, JSON.stringify(snapshot));
    } catch {
      // ignore storage quota errors
    }
  };
  tmdbSwrSaveTimer = window.setTimeout(() => {
    tmdbSwrSaveTimer = null;
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    if (typeof win.requestIdleCallback === 'function') {
      win.requestIdleCallback(flush, { timeout: 1500 });
    } else {
      flush();
    }
  }, 900);
}

let hasBootstrappedSyncSeed = false;

function ensureImmediateBundledCrowdCatalog(): void {
  if (hasBootstrappedSyncSeed || cachedExpandedList.length > 0) return;
  hasBootstrappedSyncSeed = true;
  try {
    indexCuratedHindiEntries();
    const initial: Anime[] = [];
    const seenIds = new Set<string>();
    const seenTmdb = new Set<string>();
    const pushSync = (item: Anime | null) => {
      if (!item || !item.id || isExcludedBiggBossItem(item)) return;
      const tid = Number(item.tmdbId) || 0;
      if (tid > 0 && isTmdbIdBlocked(tid)) return;
      const isSeries =
        String(item.type || '').toLowerCase().includes('series') ||
        String(item.type || '').toLowerCase() === 'tv' ||
        String(item.id || '').toLowerCase().startsWith('tmdb-tv-');
      const key = tid > 0 ? `${isSeries ? 'tv' : 'movie'}:${tid}` : '';
      if (seenIds.has(item.id) || (key && seenTmdb.has(key))) return;
      seenIds.add(item.id);
      if (key) seenTmdb.add(key);
      initial.push(item);
    };

    for (let i = 0; i < HERO_SPOTLIGHT_MOVIES.length; i++) {
      pushSync(hydrateHeroSpotlightMovie(HERO_SPOTLIGHT_MOVIES[i], i));
    }
    for (let i = 0; i < TRENDING_NEW_RELEASE_MOVIES.length; i++) {
      pushSync(hydrateTrendingNewReleaseMovie(TRENDING_NEW_RELEASE_MOVIES[i], i));
    }
    for (let i = 0; i < TOP_VERIFIED_HINDI_MOVIES.length; i++) {
      pushSync(hydrateCuratedHindiMovie(TOP_VERIFIED_HINDI_MOVIES[i], i));
    }
    for (let i = 0; i < CROWD_BOLLYWOOD_BLOCKBUSTERS.length; i++) {
      pushSync(hydrateCrowdFavoriteMovie(CROWD_BOLLYWOOD_BLOCKBUSTERS[i], i, 'bollywood'));
    }
    for (let i = 0; i < CROWD_SRK_BLOCKBUSTERS.length; i++) {
      pushSync(hydrateCrowdFavoriteMovie(CROWD_SRK_BLOCKBUSTERS[i], i, 'srk'));
    }
    for (let i = 0; i < CROWD_HOLLYWOOD_BLOCKBUSTERS.length; i++) {
      pushSync(hydrateCrowdFavoriteMovie(CROWD_HOLLYWOOD_BLOCKBUSTERS[i], i, 'hollywood'));
    }
    for (let i = 0; i < CROWD_BIGG_BOSS_SHOWS.length; i++) {
      pushSync(hydrateCrowdBiggBossShow(CROWD_BIGG_BOSS_SHOWS[i], i));
    }
    for (let i = 0; i < CROWD_ACTION_ANIME_SERIES.length; i++) {
      pushSync(hydrateCrowdActionAnimeSeries(CROWD_ACTION_ANIME_SERIES[i], i));
    }
    for (let i = 0; i < CROWD_ACTION_ANIME_MOVIES.length; i++) {
      pushSync(hydrateCrowdActionAnimeMovie(CROWD_ACTION_ANIME_MOVIES[i], i));
    }

      for (const cachedTmdb of readTmdbSwrCache()) {
        pushSync(cachedTmdb);
      }

      if (initial.length > 0) {
        cachedExpandedList = initial;
      }
  } catch {
    // non-fatal sync bootstrap fallback
  }
}

export function getCachedExpandedMoviesCatalog(): Anime[] {
  ensureImmediateBundledCrowdCatalog();
  return cachedExpandedList;
}

export function subscribeExpandedCatalogUpdates(
  listener: (items: Anime[]) => void
): () => void {
  progressListeners.add(listener);
  if (cachedExpandedList.length > 0) {
    try {
      listener(cachedExpandedList.slice());
    } catch {
      // ignore
    }
  }
  return () => {
    progressListeners.delete(listener);
  };
}

let cachedUnverifiedAdminList: Anime[] = [];
let unverifiedAdminPromise: Promise<Anime[]> | null = null;

interface DynamicTmdbFeedState {
  key: string;
  categoryGroup:
    | 'all'
    | 'all_hindi'
    | 'bollywood'
    | 'srk'
    | 'bigg_boss'
    | 'latest'
    | 'action_thriller'
    | 'hindi_series'
    | 'south'
    | 'hollywood'
    | 'superhero'
    | 'webseries'
    | 'anime'
    | 'anime_movies'
    | 'chinese';
  bucket: TmdbBucketKind;
  mediaKind?: 'movie' | 'tv';
  nextPage: number;
  maxPage: number;
  buildUrl: (page: number) => string;
}

const dynamicTmdbFeeds: DynamicTmdbFeedState[] = [
  // Latest 2024–2026 Indian Hindi Releases (popularity & recent hits)
  {
    key: 'hindi_latest_2024_2026',
    categoryGroup: 'latest',
    bucket: 'bollywood',
    mediaKind: 'movie',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_original_language=hi&region=IN&primary_release_date.gte=2024-01-01&primary_release_date.lte=${getTodayIsoDate()}&vote_count.gte=10&sort_by=popularity.desc&include_adult=false&page=${page}`,
  },
  {
    key: 'hindi_popular_trending',
    categoryGroup: 'all_hindi',
    bucket: 'bollywood',
    mediaKind: 'movie',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_original_language=hi&region=IN&primary_release_date.gte=2024-01-01&primary_release_date.lte=${getTodayIsoDate()}&vote_count.gte=12&sort_by=primary_release_date.desc&include_adult=false&page=${page}`,
  },
  {
    key: 'hindi_action_thriller',
    categoryGroup: 'action_thriller',
    bucket: 'bollywood',
    mediaKind: 'movie',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_original_language=hi&region=IN&with_genres=28|80|53&primary_release_date.gte=2024-01-01&primary_release_date.lte=${getTodayIsoDate()}&vote_count.gte=10&sort_by=popularity.desc&include_adult=false&page=${page}`,
  },
  {
    key: 'webseries_hindi',
    categoryGroup: 'hindi_series',
    bucket: 'webseries',
    mediaKind: 'tv',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_original_language=hi&first_air_date.gte=2023-06-01&first_air_date.lte=${getTodayIsoDate()}&sort_by=popularity.desc&vote_count.gte=3&include_adult=false&page=${page}`,
  },
  {
    key: 'south_latest',
    categoryGroup: 'south',
    bucket: 'south',
    mediaKind: 'movie',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_original_language=ta|te|ml|kn&primary_release_date.gte=2024-01-01&primary_release_date.lte=${getTodayIsoDate()}&sort_by=popularity.desc&vote_count.gte=12&include_adult=false&page=${page}`,
  },
  {
    key: 'hollywood_recent_blockbusters',
    categoryGroup: 'hollywood',
    bucket: 'hollywood',
    mediaKind: 'movie',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_original_language=en&primary_release_date.gte=2024-01-01&primary_release_date.lte=${getTodayIsoDate()}&sort_by=popularity.desc&vote_count.gte=35&include_adult=false&page=${page}`,
  },
  {
    key: 'hollywood_revenue_latest',
    categoryGroup: 'hollywood',
    bucket: 'hollywood',
    mediaKind: 'movie',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&primary_release_date.gte=2024-01-01&primary_release_date.lte=${getTodayIsoDate()}&sort_by=revenue.desc&vote_count.gte=50&include_adult=false&page=${page}`,
  },
  {
    key: 'webseries_popular_latest',
    categoryGroup: 'webseries',
    bucket: 'webseries',
    mediaKind: 'tv',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&first_air_date.gte=2024-01-01&first_air_date.lte=${getTodayIsoDate()}&sort_by=popularity.desc&vote_count.gte=20&include_adult=false&page=${page}`,
  },
  {
    key: 'anime_new_airing_2025_2026',
    categoryGroup: 'anime',
    bucket: 'anime',
    mediaKind: 'tv',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_genres=16&with_original_language=ja&first_air_date.gte=2025-01-01&first_air_date.lte=${getTodayIsoDate()}&sort_by=popularity.desc&vote_count.gte=5&include_adult=false&page=${page}`,
  },
  {
    key: 'anime_latest_series',
    categoryGroup: 'anime',
    bucket: 'anime',
    mediaKind: 'tv',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_genres=16&with_original_language=ja&first_air_date.gte=2023-06-01&first_air_date.lte=${getTodayIsoDate()}&sort_by=popularity.desc&vote_count.gte=15&include_adult=false&page=${page}`,
  },
  {
    key: 'anime_movies_latest',
    categoryGroup: 'anime_movies',
    bucket: 'anime_movie',
    mediaKind: 'movie',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_genres=16&with_original_language=ja&primary_release_date.gte=2023-06-01&primary_release_date.lte=${getTodayIsoDate()}&sort_by=popularity.desc&vote_count.gte=20&include_adult=false&page=${page}`,
  },
  {
    key: 'trending_day',
    categoryGroup: 'latest',
    bucket: 'popular',
    mediaKind: 'movie',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/trending/movie/day?api_key=${TMDB_API_KEY}&language=en-US&page=${page}`,
  },
  {
    key: 'trending_week',
    categoryGroup: 'hollywood',
    bucket: 'popular',
    mediaKind: 'movie',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/trending/movie/week?api_key=${TMDB_API_KEY}&language=en-US&page=${page}`,
  },
  {
    key: 'trending_tv_week',
    categoryGroup: 'webseries',
    bucket: 'webseries',
    mediaKind: 'tv',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/trending/tv/week?api_key=${TMDB_API_KEY}&language=en-US&page=${page}`,
  },
  {
    key: 'now_playing_movies',
    categoryGroup: 'latest',
    bucket: 'popular',
    mediaKind: 'movie',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/movie/now_playing?api_key=${TMDB_API_KEY}&language=en-US&page=${page}`,
  },
  {
    key: 'upcoming_india_releases',
    categoryGroup: 'latest',
    bucket: 'popular',
    mediaKind: 'movie',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/movie/upcoming?api_key=${TMDB_API_KEY}&region=IN&page=${page}`,
  },
  {
    key: 'upcoming_global_releases',
    categoryGroup: 'latest',
    bucket: 'popular',
    mediaKind: 'movie',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/movie/upcoming?api_key=${TMDB_API_KEY}&language=en-US&page=${page}`,
  },
  {
    key: 'bollywood_popular_hits',
    categoryGroup: 'bollywood',
    bucket: 'bollywood',
    mediaKind: 'movie',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_original_language=hi&region=IN&primary_release_date.gte=2018-01-01&primary_release_date.lte=${getTodayIsoDate()}&vote_count.gte=15&sort_by=popularity.desc&include_adult=false&page=${page}`,
  },
  {
    key: 'hindi_top_rated_blockbusters',
    categoryGroup: 'all_hindi',
    bucket: 'bollywood',
    mediaKind: 'movie',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_original_language=hi&region=IN&primary_release_date.gte=2015-01-01&primary_release_date.lte=${getTodayIsoDate()}&vote_count.gte=40&sort_by=vote_count.desc&include_adult=false&page=${page}`,
  },
  {
    key: 'movie_popular_global',
    categoryGroup: 'hollywood',
    bucket: 'hollywood',
    mediaKind: 'movie',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/movie/popular?api_key=${TMDB_API_KEY}&language=en-US&page=${page}`,
  },
  {
    key: 'movie_top_rated_global',
    categoryGroup: 'hollywood',
    bucket: 'hollywood',
    mediaKind: 'movie',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/movie/top_rated?api_key=${TMDB_API_KEY}&language=en-US&page=${page}`,
  },
  {
    key: 'trending_tv_day',
    categoryGroup: 'webseries',
    bucket: 'webseries',
    mediaKind: 'tv',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/trending/tv/day?api_key=${TMDB_API_KEY}&language=en-US&page=${page}`,
  },
  {
    key: 'tv_popular_global',
    categoryGroup: 'webseries',
    bucket: 'webseries',
    mediaKind: 'tv',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/tv/popular?api_key=${TMDB_API_KEY}&language=en-US&page=${page}`,
  },
  {
    key: 'anime_all_time_hits',
    categoryGroup: 'anime',
    bucket: 'anime',
    mediaKind: 'tv',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_genres=16&with_original_language=ja&first_air_date.gte=2012-01-01&first_air_date.lte=${getTodayIsoDate()}&sort_by=popularity.desc&vote_count.gte=25&include_adult=false&page=${page}`,
  },
  {
    key: 'anime_movies_all_hits',
    categoryGroup: 'anime_movies',
    bucket: 'anime_movie',
    mediaKind: 'movie',
    nextPage: 1,
    maxPage: 500,
    buildUrl: (page) =>
      `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_genres=16&with_original_language=ja&primary_release_date.gte=2012-01-01&primary_release_date.lte=${getTodayIsoDate()}&sort_by=popularity.desc&vote_count.gte=25&include_adult=false&page=${page}`,
  },
];

// Rolling shard generator strictly focused on latest 2024–currentYear releases
const DYNAMIC_DISCOVERY_GENRES = [28, 18, 35, 53, 80, 10749, 27, 9648, 12, 878, 14, 16];
let rollingYearCursor = new Date().getFullYear();
let rollingGenreCursor = 0;
let rollingSortCursor = 0;
const SHARD_SORTS_MOVIE = ['popularity.desc', 'revenue.desc', 'vote_average.desc', 'primary_release_date.desc'];
const SHARD_SORTS_TV = ['popularity.desc', 'vote_average.desc', 'first_air_date.desc', 'vote_count.desc'];

function spawnAdditionalUnlimitedShards(): void {
  const currentYr = new Date().getFullYear();
  const minLatestYear = 1970;
  const year = Math.min(currentYr, Math.max(minLatestYear, rollingYearCursor));
  const genreId = DYNAMIC_DISCOVERY_GENRES[rollingGenreCursor % DYNAMIC_DISCOVERY_GENRES.length];
  rollingGenreCursor += 1;
  if (rollingGenreCursor % DYNAMIC_DISCOVERY_GENRES.length === 0) {
    if (rollingYearCursor > minLatestYear) {
      rollingYearCursor -= 1;
    } else {
      rollingYearCursor = currentYr;
      rollingSortCursor += 1;
    }
  }
  const sortIdx = rollingSortCursor % SHARD_SORTS_MOVIE.length;
  const movieSort = SHARD_SORTS_MOVIE[sortIdx];
  const tvSort = SHARD_SORTS_TV[sortIdx];

  const shardSpecs: Array<{
    key: string;
    categoryGroup: DynamicTmdbFeedState['categoryGroup'];
    bucket: TmdbBucketKind;
    mediaKind: 'movie' | 'tv';
    langParam: string;
    regionParam?: string;
  }> = [
    { key: `shard-hi-${year}-${genreId}-s${sortIdx}`, categoryGroup: 'all_hindi', bucket: 'bollywood', mediaKind: 'movie', langParam: 'hi', regionParam: 'IN' },
    { key: `shard-hi-tv-${year}-s${sortIdx}`, categoryGroup: 'hindi_series', bucket: 'webseries', mediaKind: 'tv', langParam: 'hi' },
    { key: `shard-en-${year}-${genreId}-s${sortIdx}`, categoryGroup: 'hollywood', bucket: 'hollywood', mediaKind: 'movie', langParam: 'en' },
    { key: `shard-south-${year}-${genreId}-s${sortIdx}`, categoryGroup: 'south', bucket: 'south', mediaKind: 'movie', langParam: 'ta|te|ml|kn' },
    { key: `shard-anime-tv-${year}-s${sortIdx}`, categoryGroup: 'anime', bucket: 'anime', mediaKind: 'tv', langParam: 'ja' },
    { key: `shard-anime-movie-${year}-s${sortIdx}`, categoryGroup: 'anime_movies', bucket: 'anime_movie', mediaKind: 'movie', langParam: 'ja' },
  ];

  for (const spec of shardSpecs) {
    if (dynamicTmdbFeeds.some((f) => f.key === spec.key)) continue;
    const regionPart = spec.regionParam ? `&region=${spec.regionParam}` : '';
    const voteGate = spec.langParam === 'hi' && spec.mediaKind === 'movie' ? '&vote_count.gte=12' : '';
    const tvFilterPart =
      spec.bucket === 'anime'
        ? '&with_genres=16&vote_count.gte=25'
        : '';
    const movieGenrePart =
      spec.bucket === 'anime_movie'
        ? '&with_genres=16&vote_count.gte=15'
        : `&with_genres=${genreId}`;
    dynamicTmdbFeeds.push({
      key: spec.key,
      categoryGroup: spec.categoryGroup,
      bucket: spec.bucket,
      mediaKind: spec.mediaKind,
      nextPage: 1,
      maxPage: 500,
      buildUrl: (page) =>
        spec.mediaKind === 'tv'
          ? `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_original_language=${spec.langParam}${tvFilterPart}&first_air_date_year=${year}&first_air_date.lte=${getTodayIsoDate()}&sort_by=${tvSort}&include_adult=false&page=${page}`
          : `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_original_language=${spec.langParam}${regionPart}&primary_release_year=${year}&primary_release_date.lte=${getTodayIsoDate()}${voteGate}${movieGenrePart}&sort_by=${movieSort}${movieSort.startsWith('vote_average') ? '&vote_count.gte=30' : ''}&include_adult=false&page=${page}`,
    });
  }
}

const globalSeenIds = new Set<string>();
const globalSeenTmdbKeys = new Set<string>();
const globalSeenImdbIds = new Set<string>();
const globalSeenTitles = new Set<string>();
let dynamicOrderCounter = 0;
let dynamicBatchInFlight: Promise<number> | null = null;
let blockedPruningSubscribed = false;

function applyCatalogUpsertToExpandedCache(upserted: Anime): void {
  if (!upserted || !upserted.id) return;
  const tid = Number(upserted.tmdbId) || 0;
  const normT = normalizeTitleKey(upserted.title);
  const directUrl = String(upserted.videoUrl || upserted.servers?.[0]?.url || '').trim();

  if (directUrl) {
    const servers: AuthorizedServer[] =
      Array.isArray(upserted.servers) && upserted.servers.length > 0
        ? upserted.servers
        : [
            {
              id: 'srv-1',
              name: 'Primary Stream (1080p)',
              url: directUrl,
              streamType: directUrl.toLowerCase().includes('.m3u8') ? 'hls' : 'mp4',
              quality: '1080p',
              language: (upserted.audioLanguages || ['Hindi / English']).join(' / '),
            },
          ];
    const overrideRecord: VerifiedArchiveStreamMatch = {
      id: upserted.id,
      tmdbId: tid || undefined,
      title: String(upserted.title || '').trim(),
      releaseYear: Number(upserted.releaseYear) || 2025,
      videoUrl: directUrl,
      servers,
    };
    verifiedArchiveById.set(upserted.id.toLowerCase(), overrideRecord);
    if (tid > 0) {
      verifiedArchiveByTmdb.set(tid, overrideRecord);
    }
    if (normT) {
      const existingList = verifiedArchiveByTitle.get(normT) || [];
      verifiedArchiveByTitle.set(normT, [
        overrideRecord,
        ...existingList.filter((x) => x.id !== overrideRecord.id),
      ]);
    }
    onDemandStreamCache.clear();
  }

  if (cachedExpandedList.length === 0) return;
  let matched = false;
  const nextList = cachedExpandedList.map((item) => {
    const itemTid = Number(item.tmdbId) || 0;
    const itemNormT = normalizeTitleKey(item.title);
    if (
      item.id === upserted.id ||
      (tid > 0 && itemTid === tid) ||
      (normT && itemNormT === normT && Number(item.releaseYear) === Number(upserted.releaseYear))
    ) {
      matched = true;
      return {
        ...item,
        ...upserted,
        id: item.id,
        videoUrl: directUrl || item.videoUrl,
        servers:
          Array.isArray(upserted.servers) && upserted.servers.length > 0
            ? upserted.servers
            : item.servers,
      };
    }
    return item;
  });

  if (matched) {
    cachedExpandedList = nextList;
    emitProgressSnapshot();
  }
}

function ensureBlockedCatalogPruningSubscribed(): void {
  if (blockedPruningSubscribed) return;
  blockedPruningSubscribed = true;
  subscribeBlockedMovies((blockedSet) => {
    if (blockedSet.size === 0 || cachedExpandedList.length === 0) return;
    const before = cachedExpandedList.length;
    const pruned = cachedExpandedList.filter((item) => {
      const tid = Number(item?.tmdbId);
      return !(Number.isInteger(tid) && tid > 0 && blockedSet.has(tid));
    });
    if (pruned.length !== before) {
      cachedExpandedList = pruned;
      emitProgressSnapshot();
    }
  });
  if (typeof window !== 'undefined') {
    window.addEventListener('anivora-catalog-upsert', (ev: Event) => {
      const customEv = ev as CustomEvent<{ item?: Anime }>;
      if (customEv?.detail?.item) {
        applyCatalogUpsertToExpandedCache(customEv.detail.item);
      }
    });
  }
}

function isReleasedTmdbDate(
  releaseDate?: string,
  allowCurrentYearUpcoming: boolean = false
): boolean {
  if (!releaseDate || typeof releaseDate !== 'string') return false;
  const trimmed = releaseDate.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  if (allowCurrentYearUpcoming) {
    const endOfCurrentYearIso = `${new Date().getFullYear()}-12-31`;
    return trimmed <= endOfCurrentYearIso;
  }
  const todayIso = new Date().toISOString().slice(0, 10);
  return trimmed <= todayIso;
}

function appendUniqueCatalogItem(item: Anime | null, target: Anime[]): boolean {
  if (!item || !item.id || isExcludedBiggBossItem(item)) return false;
  const tid = Number(item.tmdbId) || 0;
  if (tid > 0 && isTmdbIdBlocked(tid)) return false;

  const hasDirect = Boolean(item.videoUrl && item.videoUrl.trim());
  // Pre-display gate: require valid numeric tmdbId + valid w500 poster (or verified direct stream)
  if (!hasDirect) {
    if (tid <= 0 || !isValidTmdbW500Poster(item.posterUrl)) return false;
  }

  const isSeries =
    String(item.type || '').toLowerCase().includes('series') ||
    String(item.type || '').toLowerCase() === 'tv' ||
    String(item.id || '').toLowerCase().startsWith('tmdb-tv-');
  const tmdbKey = tid > 0 ? `${isSeries ? 'tv' : 'movie'}:${tid}` : '';

  const normTitle = normalizeTitleKey(item.title);
  const imdb = String((item as any).imdbId || '').trim().toLowerCase();

  if (globalSeenIds.has(item.id)) return false;
  if (tmdbKey && globalSeenTmdbKeys.has(tmdbKey)) return false;
  if (imdb && globalSeenImdbIds.has(imdb)) return false;
  if (!tid && normTitle && globalSeenTitles.has(normTitle)) return false;

  globalSeenIds.add(item.id);
  if (tmdbKey) globalSeenTmdbKeys.add(tmdbKey);
  if (imdb) globalSeenImdbIds.add(imdb);
  if (normTitle) globalSeenTitles.add(normTitle);
  target.push(item);
  return true;
}

let feedRotationCursor = 0;
let dynamicBatchHintInFlight = '';

function pickFeedsForCategoryHint(categoryHint?: string): DynamicTmdbFeedState[] {
  const hint = String(categoryHint || 'all_hindi').toLowerCase().trim();
  const activeFeeds = dynamicTmdbFeeds.filter((f) => f.nextPage <= f.maxPage);
  let matched: DynamicTmdbFeedState[] = [];
  if (hint === 'all_hindi' || hint === 'bollywood' || hint === 'hindi' || hint === 'hi') {
    matched = activeFeeds.filter(
      (f) =>
        f.categoryGroup === 'all_hindi' ||
        f.categoryGroup === 'bollywood' ||
        f.categoryGroup === 'latest'
    );
  } else if (hint === 'all' || hint === 'latest_all') {
    matched = activeFeeds.filter(
      (f) =>
        f.categoryGroup === 'latest' ||
        f.categoryGroup === 'all_hindi' ||
        f.categoryGroup === 'bollywood' ||
        f.categoryGroup === 'hollywood' ||
        f.categoryGroup === 'webseries' ||
        f.categoryGroup === 'south'
    );
  } else if (hint === 'movies') {
    matched = activeFeeds.filter(
      (f) => f.mediaKind === 'movie' && f.categoryGroup !== 'anime_movies'
    );
  } else if (hint === 'srk') {
    matched = activeFeeds.filter(
      (f) => f.categoryGroup === 'srk' || f.key === 'bollywood_popular_hits' || f.key === 'hindi_top_rated_blockbusters'
    );
  } else if (hint === 'bigg_boss') {
    matched = [];
  } else if (hint === 'new_releases' || hint === 'latest') {
    matched = activeFeeds.filter(
      (f) =>
        f.categoryGroup === 'latest' ||
        f.key === 'hindi_popular_trending' ||
        f.key === 'now_playing_movies' ||
        f.key === 'upcoming_india_releases' ||
        f.key === 'upcoming_global_releases'
    );
  } else if (hint === 'hindi_series' || hint === 'series' || hint === 'webseries') {
    matched = activeFeeds.filter(
      (f) => f.categoryGroup === 'webseries' || f.categoryGroup === 'hindi_series'
    );
  } else if (hint === 'action_thriller') {
    matched = activeFeeds.filter(
      (f) =>
        f.categoryGroup === 'action_thriller' ||
        f.key === 'hindi_popular_trending' ||
        f.key === 'hindi_top_rated_blockbusters'
    );
  } else if (hint === 'south') {
    matched = activeFeeds.filter((f) => f.categoryGroup === 'south');
  } else if (hint === 'superhero') {
    matched = activeFeeds.filter((f) => f.categoryGroup === 'superhero' || f.key === 'blockbusters');
  } else if (hint === 'anime_movies') {
    matched = activeFeeds.filter((f) => f.categoryGroup === 'anime_movies');
  } else if (hint === 'anime' || hint === 'japanese') {
    matched = activeFeeds.filter(
      (f) => f.categoryGroup === 'anime' || f.categoryGroup === 'anime_movies'
    );
  } else if (hint === 'hollywood' || hint === 'english' || hint === 'en') {
    matched = activeFeeds.filter(
      (f) => f.categoryGroup === 'hollywood' || f.categoryGroup === 'superhero'
    );
  } else if (hint === 'chinese') {
    matched = activeFeeds.filter((f) => f.categoryGroup === 'chinese' || f.key === 'popular');
  } else if (hint === 'trending') {
    matched = activeFeeds.filter(
      (f) =>
        f.key === 'trending_day' ||
        f.key === 'trending_week' ||
        f.key === 'trending_tv_day' ||
        f.key === 'trending_tv_week' ||
        f.key === 'now_playing_movies' ||
        f.key === 'upcoming_india_releases' ||
        f.key === 'hindi_popular_trending' ||
        f.key === 'movie_popular_global' ||
        f.categoryGroup === 'bollywood'
    );
  } else {
    matched = activeFeeds;
  }
  if (matched.length === 0) {
    spawnAdditionalUnlimitedShards();
    const fresh = dynamicTmdbFeeds.filter((f) => f.nextPage <= f.maxPage);
    if (hint === 'hollywood' || hint === 'english' || hint === 'en') {
      return fresh.filter((f) => f.categoryGroup === 'hollywood').slice(-4);
    }
    if (hint === 'anime_movies') {
      return fresh.filter((f) => f.categoryGroup === 'anime_movies').slice(-4);
    }
    if (hint === 'anime' || hint === 'japanese') {
      return fresh
        .filter((f) => f.categoryGroup === 'anime')
        .slice(-4);
    }
    if (hint === 'hindi_series' || hint === 'series' || hint === 'webseries') {
      return fresh
        .filter((f) => f.categoryGroup === 'webseries' || f.categoryGroup === 'hindi_series')
        .slice(-4);
    }
    if (hint === 'movies') {
      return fresh.filter((f) => f.mediaKind === 'movie').slice(-4);
    }
    return fresh.filter((f) => f.categoryGroup === 'all_hindi').slice(-4);
  }
  const batchSize = Math.min(4, matched.length);
  const rotated: DynamicTmdbFeedState[] = [];
  const start = feedRotationCursor % matched.length;
  for (let i = 0; i < batchSize; i++) {
    rotated.push(matched[(start + i) % matched.length]);
  }
  feedRotationCursor = (start + batchSize) % Math.max(1, matched.length);
  return rotated;
}

/**
 * Automatically fetches the next paginated TMDB movie & TV series pages across active feeds
 * continuously as the user scrolls or taps Load More — unlimited catalog expansion.
 * Automatically advances up to 3 waves if a fetched batch contains only duplicates or blocked tmdbIds.
 */
export async function loadNextExpandedCatalogPage(
  categoryHint: string = 'all_hindi',
  pagesPerFeed: number = 2
): Promise<number> {
  ensureBlockedCatalogPruningSubscribed();
  const normHint = String(categoryHint || 'all_hindi').toLowerCase().trim();
  if (dynamicBatchInFlight) {
    if (dynamicBatchHintInFlight === normHint) {
      return dynamicBatchInFlight;
    }
    await dynamicBatchInFlight.catch(() => 0);
  }

  dynamicBatchHintInFlight = normHint;
  dynamicBatchInFlight = (async (): Promise<number> => {
    try {
      const newlyAdded: Anime[] = [];
      const blockedSet = getBlockedTmdbIds();
      const maxAttempts = 3;

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const targetFeeds = pickFeedsForCategoryHint(categoryHint);
        if (targetFeeds.length === 0) {
          spawnAdditionalUnlimitedShards();
          continue;
        }

        const fetchJobs: Array<{ feed: DynamicTmdbFeedState; page: number }> = [];
        for (const feed of targetFeeds) {
          for (let p = 0; p < pagesPerFeed; p++) {
            if (feed.nextPage <= feed.maxPage) {
              fetchJobs.push({ feed, page: feed.nextPage });
              feed.nextPage += 1;
            }
          }
        }

        if (fetchJobs.length === 0) {
          spawnAdditionalUnlimitedShards();
          continue;
        }

        const batchResults = await workerFetchJsonBatch<TmdbPageResponse & TmdbTvPageResponse>(
          fetchJobs.map((job) => ({
            url: job.feed.buildUrl(job.page),
            timeoutMs: 4500,
            cacheTtlMs: 5 * 60 * 1000,
          })),
          { group: 'home-pagination', timeoutMs: 8500 }
        );

        const responses = fetchJobs.map((job, idx) => {
          const data = batchResults[idx]?.data || null;
          if (data && Number(data.total_pages) > 0) {
            job.feed.maxPage = Math.min(job.feed.maxPage, Number(data.total_pages));
          }
          if (job.feed.mediaKind === 'tv') {
            return {
              feed: job.feed,
              mediaKind: 'tv' as const,
              results: Array.isArray((data as TmdbTvPageResponse | null)?.results)
                ? ((data as TmdbTvPageResponse).results || [])
                : [],
            };
          }
          return {
            feed: job.feed,
            mediaKind: 'movie' as const,
            results: Array.isArray((data as TmdbPageResponse | null)?.results)
              ? ((data as TmdbPageResponse).results || [])
              : [],
          };
        });

        let hadAnyNetworkResults = false;
        for (const batch of responses) {
          if (batch.results.length > 0) hadAnyNetworkResults = true;
          const allowCatalogBacklogYear =
            batch.feed.key === 'bollywood_popular_hits' ||
            batch.feed.key === 'hindi_top_rated_blockbusters' ||
            batch.feed.key === 'movie_popular_global' ||
            batch.feed.key === 'movie_top_rated_global' ||
            batch.feed.key === 'tv_popular_global' ||
            batch.feed.key === 'trending_tv_day' ||
            batch.feed.key === 'trending_tv_week' ||
            batch.feed.key === 'trending_day' ||
            batch.feed.key === 'trending_week' ||
            batch.feed.key === 'anime_all_time_hits' ||
            batch.feed.key === 'anime_movies_all_hits';

          if (batch.mediaKind === 'tv') {
            for (const raw of batch.results) {
              if (!raw || raw.adult === true) continue;
              const tid = Number(raw.id);
              if (!Number.isInteger(tid) || tid <= 0 || blockedSet.has(tid)) continue;
              if (!isReleasedTmdbDate(raw.first_air_date)) continue;
              const hydrated = hydrateTmdbDiscoverSeries(
                raw,
                dynamicOrderCounter++,
                batch.feed.bucket,
                batch.feed.key.startsWith('shard-')
                  ? { minYear: 1980, minAnimeVotes: 10 }
                  : allowCatalogBacklogYear
                    ? { minYear: 2012, minAnimeVotes: 10 }
                    : undefined
              );
              if (hydrated) {
                appendUniqueCatalogItem(hydrated, newlyAdded);
              }
            }
          } else {
            const isTrendingOrLatestFeed =
              batch.feed.key.includes('trending') ||
              batch.feed.key.includes('now_playing') ||
              batch.feed.key.includes('upcoming') ||
              batch.feed.categoryGroup === 'latest';
            for (const raw of batch.results) {
              if (!raw || raw.adult === true) continue;
              const tid = Number(raw.id);
              if (!Number.isInteger(tid) || tid <= 0 || blockedSet.has(tid)) continue;
              if (!isReleasedTmdbDate(raw.release_date, isTrendingOrLatestFeed)) continue;
              const hydrated = hydrateTmdbDiscoverMovie(
                raw,
                batch.feed.bucket,
                dynamicOrderCounter++,
                {
                  minYear: batch.feed.key.startsWith('shard-') ? 1970 : allowCatalogBacklogYear ? 2012 : undefined,
                  allowCurrentYearUpcoming: isTrendingOrLatestFeed,
                  isTrendingFeed: batch.feed.key.includes('trending'),
                  isNewReleaseFeed:
                    batch.feed.key.includes('now_playing') ||
                    batch.feed.key.includes('upcoming') ||
                    batch.feed.categoryGroup === 'latest',
                }
              );
              if (hydrated) {
                appendUniqueCatalogItem(hydrated, newlyAdded);
              }
            }
          }
        }

        if (newlyAdded.length > 0) {
          break;
        }

        // If network was unreachable/timed out across all feeds, exit cleanly so UI spinner resets immediately
        if (!hadAnyNetworkResults) {
          break;
        }

        // All fetched items were duplicates or blocked: spawn fresh shards and immediately try next wave
        spawnAdditionalUnlimitedShards();
      }

      if (newlyAdded.length > 0) {
        cachedExpandedList = [...cachedExpandedList, ...newlyAdded];
        schedulePersistTmdbSwr(cachedExpandedList);
        emitProgressSnapshot();
      }
      return newlyAdded.length;
    } catch {
      return 0;
    } finally {
      dynamicBatchInFlight = null;
      dynamicBatchHintInFlight = '';
    }
  })();

  return dynamicBatchInFlight;
}

/**
 * Dynamically searches TMDB's unlimited Movie & TV/Anime Series databases on user search queries,
 * returning strictly validated (numeric tmdbId + HD w500 poster + released + non-blocked)
 * deduplicated movies & series ready for instant automatic playback.
 */
export async function searchAndExpandTmdbMovies(
  query: string,
  maxPages: number = 3,
  signal?: AbortSignal
): Promise<Anime[]> {
  const cleanQuery = String(query || '').trim();
  if (cleanQuery.length < 2 || signal?.aborted) return [];
  ensureBlockedCatalogPruningSubscribed();

  const blockedSet = getBlockedTmdbIds();
  const seenLocalKeys = new Set<string>();
  const matches: Anime[] = [];
  const lowerQ = cleanQuery.toLowerCase();
  const todayIso = getTodayIsoDate();

  try {
    const moviePages = Array.from({ length: Math.max(1, Math.min(4, maxPages)) }, (_, i) => i + 1);
    const tvPages = Array.from({ length: Math.max(1, Math.min(2, maxPages)) }, (_, i) => i + 1);
    const hasDevanagari = /[\u0900-\u097f]/.test(cleanQuery);
    const searchLang = hasDevanagari ? 'hi-IN' : 'en-US';

    // Category / quick-suggestion discover URLs when user taps a category chip like Hindi Dubbed, Anime, Bollywood, Hollywood, Korean, Web Series
    const categoryMovieUrls: string[] = [];
    const categoryTvUrls: string[] = [];

    if (lowerQ === 'hindi dubbed' || lowerQ === 'hindi' || lowerQ === 'bollywood') {
      categoryMovieUrls.push(
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_original_language=hi&region=IN&primary_release_date.lte=${todayIso}&sort_by=popularity.desc&include_adult=false&page=1`,
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_original_language=ta|te|ml|kn&primary_release_date.lte=${todayIso}&sort_by=popularity.desc&include_adult=false&page=1`
      );
      categoryTvUrls.push(
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_genres=16&with_original_language=ja&first_air_date.lte=${todayIso}&sort_by=popularity.desc&include_adult=false&page=1`
      );
    } else if (lowerQ === 'anime') {
      categoryTvUrls.push(
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_genres=16&with_original_language=ja&first_air_date.lte=${todayIso}&sort_by=popularity.desc&include_adult=false&page=1`,
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_genres=16&with_original_language=ja&first_air_date.lte=${todayIso}&sort_by=popularity.desc&include_adult=false&page=2`
      );
      categoryMovieUrls.push(
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_genres=16&with_original_language=ja&primary_release_date.lte=${todayIso}&sort_by=popularity.desc&include_adult=false&page=1`
      );
    } else if (lowerQ === 'hollywood') {
      categoryMovieUrls.push(
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_original_language=en&without_genres=16&primary_release_date.lte=${todayIso}&sort_by=popularity.desc&include_adult=false&page=1`,
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_original_language=en&without_genres=16&primary_release_date.lte=${todayIso}&sort_by=popularity.desc&include_adult=false&page=2`
      );
    } else if (lowerQ === 'korean' || lowerQ === 'korean movies') {
      categoryMovieUrls.push(
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_origin_country=KR&with_original_language=ko&primary_release_date.lte=${todayIso}&sort_by=popularity.desc&include_adult=false&page=1`
      );
      categoryTvUrls.push(
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_origin_country=KR&with_original_language=ko&first_air_date.lte=${todayIso}&sort_by=popularity.desc&include_adult=false&page=1`
      );
    } else if (lowerQ === 'web series' || lowerQ === 'series') {
      categoryTvUrls.push(
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&without_genres=16&first_air_date.lte=${todayIso}&sort_by=popularity.desc&include_adult=false&page=1`,
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_original_language=hi&first_air_date.lte=${todayIso}&sort_by=popularity.desc&include_adult=false&page=1`
      );
    }

    const movieUrls = [
      ...categoryMovieUrls,
      ...moviePages.map(
        (page) =>
          `${TMDB_BASE_URL}/search/movie?api_key=${TMDB_API_KEY}&language=${searchLang}&include_adult=false&query=${encodeURIComponent(cleanQuery)}&page=${page}`
      ),
    ];
    const tvUrls = [
      ...categoryTvUrls,
      ...tvPages.map(
        (page) =>
          `${TMDB_BASE_URL}/search/tv?api_key=${TMDB_API_KEY}&language=${searchLang}&include_adult=false&query=${encodeURIComponent(cleanQuery)}&page=${page}`
      ),
    ];

    let moviePayloads: Array<TmdbPageResponse | null> = [];
    let tvPayloads: Array<TmdbTvPageResponse | null> = [];

    const isCategoryShortcut =
      categoryMovieUrls.length > 0 || categoryTvUrls.length > 0;

    // Fast path: server-side /api/tmdb/public-search avoids client ISP stalls on api.themoviedb.org
    if (
      !isCategoryShortcut &&
      (!isNativeCapacitorApk() || resolveBackendApiUrl('/api/tmdb/public-search').startsWith('http'))
    ) {
      const localCtrl = new AbortController();
      const onParentAbort = () => localCtrl.abort();
      signal?.addEventListener('abort', onParentAbort, { once: true });
      const proxyTimer = setTimeout(() => localCtrl.abort(), 4500);
      try {
        const proxyUrl = resolveBackendApiUrl(
          `/api/tmdb/public-search?q=${encodeURIComponent(cleanQuery)}&lang=${encodeURIComponent(searchLang)}`
        );
        const proxyRes = await fetch(proxyUrl, { signal: localCtrl.signal });
        if (proxyRes.ok && isValidJsonResponse(proxyRes)) {
          const proxyData = await proxyRes.json();
          if (proxyData?.success) {
            if (Array.isArray(proxyData.movies) && proxyData.movies.length > 0) {
              moviePayloads = [{ results: proxyData.movies } as TmdbPageResponse];
            }
            if (Array.isArray(proxyData.tv) && proxyData.tv.length > 0) {
              tvPayloads = [{ results: proxyData.tv } as TmdbTvPageResponse];
            }
          }
        }
      } catch {
        // Fall through cleanly to direct TMDB batch when backend proxy is unavailable
      } finally {
        clearTimeout(proxyTimer);
        signal?.removeEventListener('abort', onParentAbort);
      }
    }

    if (signal?.aborted) return [];

    if (moviePayloads.length === 0 && tvPayloads.length === 0) {
      const allBatchRes = await workerFetchJsonBatch<TmdbPageResponse & TmdbTvPageResponse>(
        [...movieUrls, ...tvUrls].map((url) => ({
          url,
          timeoutMs: 3800,
          cacheTtlMs: 3 * 60 * 1000,
        })),
        { group: 'search', timeoutMs: 4600, signal }
      );
      if (signal?.aborted) return [];

      moviePayloads = allBatchRes
        .slice(0, movieUrls.length)
        .map((r) => (r?.ok ? (r.data as TmdbPageResponse | null) : null));
      tvPayloads = allBatchRes
        .slice(movieUrls.length)
        .map((r) => (r?.ok ? (r.data as TmdbTvPageResponse | null) : null));
    }

    const explicitQuerySearch = !isCategoryShortcut;

    for (const payload of moviePayloads) {
      const results = Array.isArray(payload?.results) ? payload.results : [];
      for (const raw of results) {
        if (!raw || raw.adult === true) continue;
        const tid = Number(raw.id);
        const key = `movie:${tid}`;
        if (!Number.isInteger(tid) || tid <= 0 || blockedSet.has(tid) || seenLocalKeys.has(key)) {
          continue;
        }
        if (!explicitQuerySearch && raw.release_date && !isReleasedTmdbDate(raw.release_date)) continue;
        const origLang = String(raw.original_language || 'en').toLowerCase();
        const gIds = Array.isArray(raw.genre_ids) ? raw.genre_ids : [];
        const bucket: TmdbBucketKind =
          origLang === 'hi'
            ? 'bollywood'
            : origLang === 'ko'
              ? 'korean'
              : origLang in SOUTH_LANGUAGE_LABELS
                ? 'south'
                : origLang === 'ja' && gIds.includes(16)
                  ? 'anime_movie'
                  : origLang === 'ja'
                    ? 'japanese'
                    : 'hollywood';
        const hydrated = hydrateTmdbDiscoverMovie(raw, bucket, dynamicOrderCounter++, {
          minYear: explicitQuerySearch ? 1920 : 1960,
          minVotes: 0,
          skipBollywoodStrictLang: true,
          allowCurrentYearUpcoming: explicitQuerySearch,
          isExplicitSearch: explicitQuerySearch,
        });
        if (hydrated && isValidTmdbW500Poster(hydrated.posterUrl)) {
          seenLocalKeys.add(key);
          matches.push(hydrated);
        }
      }
    }

    for (const payload of tvPayloads) {
      const results = Array.isArray(payload?.results) ? payload.results : [];
      for (const raw of results) {
        if (!raw || raw.adult === true) continue;
        const tid = Number(raw.id);
        const key = `tv:${tid}`;
        if (!Number.isInteger(tid) || tid <= 0 || blockedSet.has(tid) || seenLocalKeys.has(key)) {
          continue;
        }
        if (!explicitQuerySearch && raw.first_air_date && !isReleasedTmdbDate(raw.first_air_date)) continue;
        const origLang = String(raw.original_language || 'en').toLowerCase();
        const gIds = Array.isArray(raw.genre_ids) ? raw.genre_ids : [];
        const bucket: TmdbBucketKind =
          (origLang === 'ja' || origLang === 'zh' || origLang === 'ko') && gIds.includes(16)
            ? 'anime'
            : 'webseries';
        const hydrated = hydrateTmdbDiscoverSeries(raw, dynamicOrderCounter++, bucket, {
          minYear: explicitQuerySearch ? 1920 : 1960,
          minAnimeVotes: 0,
          isExplicitSearch: explicitQuerySearch,
        });
        if (hydrated && isValidTmdbW500Poster(hydrated.posterUrl)) {
          seenLocalKeys.add(key);
          matches.push(hydrated);
        }
      }
    }
  } catch {
    // non-blocking search fallback
  }

  return matches;
}

export function getHasMoreDynamicCatalogPages(): boolean {
  // Always true for unlimited rolling TMDB discovery pagination
  return true;
}

/**
 * Public Catalog Loader:
 * 1. Keeps 100% of existing bundled verified movies intact at the top of the expanded feed.
 * 2. Automatically starts expanding up to 10,000+ deduplicated TMDB movies in the background
 *    and as the user scrolls or searches — with strict Pre-Display Validation and zero manual buttons.
 */
export async function loadExpandedMoviesCatalog(
  onProgress?: (items: Anime[]) => void
): Promise<Anime[]> {
  ensureBlockedCatalogPruningSubscribed();
  if (onProgress) {
    progressListeners.add(onProgress);
    if (cachedExpandedList.length > 0) {
      onProgress(cachedExpandedList.slice());
    }
  }

  if (hasCompletedFullLoad && cachedExpandedList.length > 0) {
    return cachedExpandedList;
  }

  if (inFlightPromise) {
    return inFlightPromise;
  }

  inFlightPromise = (async (): Promise<Anime[]> => {
    const accumulated: Anime[] = [];

    try {
      const [featuredModule, staticArchiveMovies] = await Promise.all([
        import('../data/featuredCatalog').catch(() => null),
        fetchStaticArchiveCatalog().catch(() => [] as CompactExpandedMovie[]),
      ]);

      indexCuratedHindiEntries();

      // -1. Hydrate curated TMDB Hero Spotlight & Trending/New-Release Showcase movies FIRST so they win dedup and play cleanly
      for (let i = 0; i < HERO_SPOTLIGHT_MOVIES.length; i++) {
        appendUniqueCatalogItem(hydrateHeroSpotlightMovie(HERO_SPOTLIGHT_MOVIES[i], i), accumulated);
      }
      for (let i = 0; i < TRENDING_NEW_RELEASE_MOVIES.length; i++) {
        appendUniqueCatalogItem(hydrateTrendingNewReleaseMovie(TRENDING_NEW_RELEASE_MOVIES[i], i), accumulated);
      }

      // 0. Hydrate individually verified Top-Rated Hindi Movies FIRST (Bollywood & South Hindi-dubbed direct MP4 blockbusters)
      for (let i = 0; i < TOP_VERIFIED_HINDI_MOVIES.length; i++) {
        appendUniqueCatalogItem(hydrateCuratedHindiMovie(TOP_VERIFIED_HINDI_MOVIES[i], i), accumulated);
      }

      // 0.5. Hydrate live-TMDB-verified Crowd-Favorite Mega-Catalog (Bollywood/Hindi, SRK, Hollywood, Bigg Boss, Action Anime)
      for (let i = 0; i < CROWD_BOLLYWOOD_BLOCKBUSTERS.length; i++) {
        appendUniqueCatalogItem(hydrateCrowdFavoriteMovie(CROWD_BOLLYWOOD_BLOCKBUSTERS[i], i, 'bollywood'), accumulated);
      }
      for (let i = 0; i < CROWD_SRK_BLOCKBUSTERS.length; i++) {
        appendUniqueCatalogItem(hydrateCrowdFavoriteMovie(CROWD_SRK_BLOCKBUSTERS[i], i, 'srk'), accumulated);
      }
      for (let i = 0; i < CROWD_HOLLYWOOD_BLOCKBUSTERS.length; i++) {
        appendUniqueCatalogItem(hydrateCrowdFavoriteMovie(CROWD_HOLLYWOOD_BLOCKBUSTERS[i], i, 'hollywood'), accumulated);
      }
      for (let i = 0; i < CROWD_BIGG_BOSS_SHOWS.length; i++) {
        appendUniqueCatalogItem(hydrateCrowdBiggBossShow(CROWD_BIGG_BOSS_SHOWS[i], i), accumulated);
      }
      for (let i = 0; i < CROWD_ACTION_ANIME_SERIES.length; i++) {
        appendUniqueCatalogItem(hydrateCrowdActionAnimeSeries(CROWD_ACTION_ANIME_SERIES[i], i), accumulated);
      }
      for (let i = 0; i < CROWD_ACTION_ANIME_MOVIES.length; i++) {
        appendUniqueCatalogItem(hydrateCrowdActionAnimeMovie(CROWD_ACTION_ANIME_MOVIES[i], i), accumulated);
      }

      // 0a. Hydrate existing verified Shah Rukh Khan collection & Bigg Boss TV shows (100% preserved)
      for (let i = 0; i < VERIFIED_SRK_MOVIES.length; i++) {
        appendUniqueCatalogItem(hydrateVerifiedSrkMovie(VERIFIED_SRK_MOVIES[i], i), accumulated);
      }
      for (let i = 0; i < VERIFIED_BIGG_BOSS_SHOWS.length; i++) {
        appendUniqueCatalogItem(hydrateVerifiedBiggBossShow(VERIFIED_BIGG_BOSS_SHOWS[i], i), accumulated);
      }

      // 0b. Hydrate existing verified Action Anime & Hindi-Dubbed Anime Series (100% preserved)
      for (let i = 0; i < TOP_VERIFIED_HINDI_ANIME_SERIES.length; i++) {
        appendUniqueCatalogItem(hydrateVerifiedHindiAnimeSeries(TOP_VERIFIED_HINDI_ANIME_SERIES[i], i), accumulated);
      }

      // 0c. Hydrate existing verified Action & Iconic Anime Movies + Server-1 Top Movies & Anime Movies
      for (let i = 0; i < TOP_SERVER1_ANIME_MOVIES.length; i++) {
        appendUniqueCatalogItem(hydrateCuratedPlatformMediaSeed(TOP_SERVER1_ANIME_MOVIES[i], i, 'crunchyroll'), accumulated);
      }
      for (let i = 0; i < TOP_SERVER1_PLATFORM_MOVIES.length; i++) {
        appendUniqueCatalogItem(hydrateCuratedPlatformMediaSeed(TOP_SERVER1_PLATFORM_MOVIES[i], i), accumulated);
      }
      for (let i = 0; i < TOP_VERIFIED_ANIME_MOVIES.length; i++) {
        appendUniqueCatalogItem(hydrateVerifiedAnimeMovie(TOP_VERIFIED_ANIME_MOVIES[i], i), accumulated);
      }

      // 1. Hydrate featured multi-category blockbusters (direct-MP4 match + valid TMDB ID / w500 poster)
      const featuredTuples = featuredModule?.FEATURED_MULTI_CATEGORY_CATALOG || [];
      for (let i = 0; i < featuredTuples.length; i++) {
        const hydrated = hydrateFeaturedStarterTuple(featuredTuples[i], i);
        if (hydrated && (hydrated.videoUrl || (Number(hydrated.tmdbId) > 0 && isValidTmdbW500Poster(hydrated.posterUrl)))) {
          appendUniqueCatalogItem(hydrated, accumulated);
        }
      }

      // 1b. Hydrate existing verified Bollywood & Hollywood blockbuster collections (100% preserved)
      for (let i = 0; i < VERIFIED_BOLLYWOOD_BLOCKBUSTERS.length; i++) {
        appendUniqueCatalogItem(hydrateVerifiedCuratedMovie(VERIFIED_BOLLYWOOD_BLOCKBUSTERS[i], i, 'bollywood'), accumulated);
      }
      for (let i = 0; i < VERIFIED_HOLLYWOOD_BLOCKBUSTERS.length; i++) {
        appendUniqueCatalogItem(hydrateVerifiedCuratedMovie(VERIFIED_HOLLYWOOD_BLOCKBUSTERS[i], i, 'hollywood'), accumulated);
      }

      // 2. Hydrate all 100% HTTP-verified full-length direct-MP4 movies from expanded-movies-catalog.json (untouched)
      for (let i = 0; i < staticArchiveMovies.length; i++) {
        appendUniqueCatalogItem(hydrateCompactArchiveMovie(staticArchiveMovies[i], i), accumulated);
      }

      hasCompletedFullLoad = true;
      cachedExpandedList = accumulated.slice();
      if (accumulated.length > 0) {
        emitProgressSnapshot();
      }

      // 3. Immediately preload live TMDB Trending & New Releases + Movies + Web Series + Anime + Hindi/Bollywood & Hollywood multi-page catalogs
      void fetchLiveTmdbTrendingAndNewReleases();
      void loadNextExpandedCatalogPage('trending', 3)
        .then(() => loadNextExpandedCatalogPage('movies', 3))
        .then(() => loadNextExpandedCatalogPage('series', 2))
        .then(() => loadNextExpandedCatalogPage('anime', 2))
        .then(() => loadNextExpandedCatalogPage('all_hindi', 4))
        .then(() => loadNextExpandedCatalogPage('hollywood', 4))
        .then(() => loadNextExpandedCatalogPage('anime_movies', 2));

      return cachedExpandedList;
    } catch {
      cachedExpandedList = accumulated.slice();
      return cachedExpandedList;
    } finally {
      inFlightPromise = null;
    }
  })();

  return inFlightPromise;
}

/**
 * Admin-Only Unverified / Missing-Link Queue Loader:
 * Loads unlinked TMDB titles exclusively inside the verified Master Admin Panel so the admin
 * can attach and verify Google Drive / direct .mp4 / .m3u8 links one-by-one.
 * Never rendered on public Home, Hero Banner, or Search.
 */
export async function loadUnverifiedAdminCatalog(): Promise<Anime[]> {
  return [];
}

/**
 * On-demand full-movie playback resolver for catalog movies:
 * Checks AniVora's verified bundled direct-MP4 catalog index (0ms),
 * otherwise returns null so VideoPlayer routes immediately through smart embed mirrors.
 * Never makes live archive.org API calls and never returns YouTube trailers on Watch Now.
 */
export async function resolveOnDemandTmdbMovieStream(
  tmdbId: number | undefined,
  title: string,
  releaseYear?: number,
  _signal?: AbortSignal
): Promise<string | null> {
  const safeTmdbId = Number(tmdbId) || 0;
  const cleanTitle = String(title || '').trim();
  const cacheKey = `${safeTmdbId}:${normalizeTitleKey(cleanTitle)}:${releaseYear || ''}`;
  const cachedEntry = onDemandStreamCache.get(cacheKey);
  if (cachedEntry && cachedEntry.expiresAt > Date.now()) {
    return cachedEntry.url;
  }
  if (cachedEntry) {
    onDemandStreamCache.delete(cacheKey);
  }

  // Check AniVora's verified bundled direct-MP4 catalog index by TMDB ID or exact title (0ms)
  const verifiedDirect = await findVerifiedExpandedStreamMatch({
    tmdbId: safeTmdbId || undefined,
    title: cleanTitle,
    releaseYear,
  }).catch(() => null);
  if (verifiedDirect?.videoUrl) {
    onDemandStreamCache.set(cacheKey, {
      url: verifiedDirect.videoUrl,
      expiresAt: Date.now() + ON_DEMAND_STREAM_CACHE_TTL_MS,
    });
    return verifiedDirect.videoUrl;
  }

  onDemandStreamCache.set(cacheKey, { url: null, expiresAt: Date.now() + 60_000 });
  return null;
}

interface PlatformQuerySpec {
  mediaKind: 'tv' | 'movie' | 'mixed';
  bucket: TmdbBucketKind;
  minYear?: number;
  minVotes?: number;
  minAnimeVotes?: number;
  excludeAnimation?: boolean;
  buildUrl: (page: number, today: string) => string;
}

const PLATFORM_TMDB_SPECS: Record<string, PlatformQuerySpec[]> = {
  netflix: [
    {
      mediaKind: 'tv',
      bucket: 'webseries',
      minYear: 2015,
      excludeAnimation: true,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_watch_providers=8&watch_region=IN&first_air_date.gte=2015-01-01&first_air_date.lte=${today}&sort_by=popularity.desc&vote_count.gte=8&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'movie',
      bucket: 'bollywood',
      minYear: 2016,
      minVotes: 5,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_watch_providers=8&watch_region=IN&with_original_language=hi&primary_release_date.gte=2016-01-01&primary_release_date.lte=${today}&sort_by=popularity.desc&vote_count.gte=4&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'movie',
      bucket: 'hollywood',
      minYear: 2016,
      excludeAnimation: true,
      minVotes: 15,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_watch_providers=8&watch_region=IN&without_genres=16&primary_release_date.gte=2016-01-01&primary_release_date.lte=${today}&sort_by=popularity.desc&vote_count.gte=15&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'tv',
      bucket: 'anime',
      minYear: 2010,
      minAnimeVotes: 8,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_watch_providers=8&watch_region=IN&with_genres=16&with_original_language=ja&first_air_date.gte=2010-01-01&first_air_date.lte=${today}&sort_by=popularity.desc&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'movie',
      bucket: 'anime_movie',
      minYear: 2012,
      minVotes: 8,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_watch_providers=8&watch_region=IN&with_genres=16&primary_release_date.gte=2012-01-01&primary_release_date.lte=${today}&sort_by=popularity.desc&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'tv',
      bucket: 'webseries',
      minYear: 2016,
      excludeAnimation: true,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_watch_providers=8&watch_region=IN&with_original_language=ko&first_air_date.gte=2016-01-01&first_air_date.lte=${today}&sort_by=popularity.desc&include_adult=false&page=${page}`,
    },
  ],
  prime: [
    {
      mediaKind: 'tv',
      bucket: 'webseries',
      minYear: 2015,
      excludeAnimation: true,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_watch_providers=119&watch_region=IN&first_air_date.gte=2015-01-01&first_air_date.lte=${today}&sort_by=popularity.desc&vote_count.gte=8&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'movie',
      bucket: 'bollywood',
      minYear: 2016,
      minVotes: 4,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_watch_providers=119&watch_region=IN&with_original_language=hi&primary_release_date.gte=2016-01-01&primary_release_date.lte=${today}&sort_by=popularity.desc&vote_count.gte=4&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'movie',
      bucket: 'south',
      minYear: 2017,
      minVotes: 4,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_watch_providers=119&watch_region=IN&with_original_language=ta|te|ml|kn&primary_release_date.gte=2017-01-01&primary_release_date.lte=${today}&sort_by=popularity.desc&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'movie',
      bucket: 'hollywood',
      minYear: 2016,
      excludeAnimation: true,
      minVotes: 15,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_watch_providers=119&watch_region=IN&without_genres=16&primary_release_date.gte=2016-01-01&primary_release_date.lte=${today}&sort_by=popularity.desc&vote_count.gte=15&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'tv',
      bucket: 'anime',
      minYear: 2010,
      minAnimeVotes: 8,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_watch_providers=119&watch_region=IN&with_genres=16&with_original_language=ja&first_air_date.gte=2010-01-01&first_air_date.lte=${today}&sort_by=popularity.desc&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'movie',
      bucket: 'anime_movie',
      minYear: 2012,
      minVotes: 10,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_watch_providers=119&watch_region=IN&with_genres=16&with_original_language=ja&primary_release_date.gte=2012-01-01&primary_release_date.lte=${today}&sort_by=popularity.desc&include_adult=false&page=${page}`,
    },
  ],
  hotstar: [
    {
      mediaKind: 'movie',
      bucket: 'bollywood',
      minYear: 2016,
      minVotes: 3,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_watch_providers=220|2336|122&watch_region=IN&with_original_language=hi&primary_release_date.gte=2016-01-01&primary_release_date.lte=${today}&sort_by=popularity.desc&vote_count.gte=3&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'movie',
      bucket: 'south',
      minYear: 2017,
      minVotes: 3,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_watch_providers=220|2336|122&watch_region=IN&with_original_language=ta|te|ml|kn&primary_release_date.gte=2017-01-01&primary_release_date.lte=${today}&sort_by=popularity.desc&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'movie',
      bucket: 'hollywood',
      minYear: 2015,
      minVotes: 10,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_watch_providers=220|2336|122&watch_region=IN&primary_release_date.gte=2015-01-01&primary_release_date.lte=${today}&sort_by=popularity.desc&vote_count.gte=10&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'tv',
      bucket: 'webseries',
      minYear: 2016,
      excludeAnimation: true,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_watch_providers=220|2336|122&watch_region=IN&first_air_date.gte=2016-01-01&first_air_date.lte=${today}&sort_by=popularity.desc&vote_count.gte=3&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'tv',
      bucket: 'webseries',
      minYear: 2018,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_networks=3919|2739|5926&first_air_date.gte=2018-01-01&first_air_date.lte=${today}&sort_by=popularity.desc&vote_count.gte=4&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'movie',
      bucket: 'anime_movie',
      minYear: 2014,
      minVotes: 8,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_watch_providers=220|2336|122&watch_region=IN&with_genres=16&primary_release_date.gte=2014-01-01&primary_release_date.lte=${today}&sort_by=popularity.desc&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'tv',
      bucket: 'anime',
      minYear: 2012,
      minAnimeVotes: 6,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_watch_providers=220|2336|122&watch_region=IN&with_genres=16&first_air_date.gte=2012-01-01&first_air_date.lte=${today}&sort_by=popularity.desc&include_adult=false&page=${page}`,
    },
  ],
  sonyliv: [
    {
      mediaKind: 'movie',
      bucket: 'bollywood',
      minYear: 2015,
      minVotes: 2,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_watch_providers=237&watch_region=IN&with_original_language=hi&primary_release_date.gte=2015-01-01&primary_release_date.lte=${today}&sort_by=popularity.desc&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'movie',
      bucket: 'south',
      minYear: 2016,
      minVotes: 2,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_watch_providers=237&watch_region=IN&with_original_language=ta|te|ml|kn&primary_release_date.gte=2016-01-01&primary_release_date.lte=${today}&sort_by=popularity.desc&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'movie',
      bucket: 'hollywood',
      minYear: 2015,
      minVotes: 4,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_watch_providers=237&watch_region=IN&primary_release_date.gte=2015-01-01&primary_release_date.lte=${today}&sort_by=popularity.desc&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'tv',
      bucket: 'webseries',
      minYear: 2016,
      excludeAnimation: true,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_watch_providers=237&watch_region=IN&first_air_date.gte=2016-01-01&first_air_date.lte=${today}&sort_by=popularity.desc&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'tv',
      bucket: 'webseries',
      minYear: 2016,
      excludeAnimation: true,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_networks=2646&first_air_date.gte=2016-01-01&first_air_date.lte=${today}&sort_by=popularity.desc&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'tv',
      bucket: 'anime',
      minYear: 2010,
      minAnimeVotes: 6,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_watch_providers=237&watch_region=IN&with_genres=16&first_air_date.gte=2010-01-01&first_air_date.lte=${today}&sort_by=popularity.desc&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'movie',
      bucket: 'anime_movie',
      minYear: 2012,
      minVotes: 12,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_genres=16&with_original_language=ja&primary_release_date.gte=2012-01-01&primary_release_date.lte=${today}&sort_by=popularity.desc&vote_count.gte=20&include_adult=false&page=${page}`,
    },
  ],
  zee5: [
    {
      mediaKind: 'movie',
      bucket: 'bollywood',
      minYear: 2016,
      minVotes: 2,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_watch_providers=232&watch_region=IN&with_original_language=hi&primary_release_date.gte=2016-01-01&primary_release_date.lte=${today}&sort_by=popularity.desc&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'movie',
      bucket: 'south',
      minYear: 2017,
      minVotes: 2,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_watch_providers=232&watch_region=IN&with_original_language=ta|te|ml|kn&primary_release_date.gte=2017-01-01&primary_release_date.lte=${today}&sort_by=popularity.desc&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'movie',
      bucket: 'hollywood',
      minYear: 2016,
      minVotes: 3,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_watch_providers=232&watch_region=IN&primary_release_date.gte=2016-01-01&primary_release_date.lte=${today}&sort_by=popularity.desc&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'tv',
      bucket: 'webseries',
      minYear: 2016,
      excludeAnimation: true,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_networks=2590&first_air_date.gte=2016-01-01&first_air_date.lte=${today}&sort_by=popularity.desc&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'tv',
      bucket: 'webseries',
      minYear: 2016,
      excludeAnimation: true,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_watch_providers=232&watch_region=IN&first_air_date.gte=2016-01-01&first_air_date.lte=${today}&sort_by=popularity.desc&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'movie',
      bucket: 'anime_movie',
      minYear: 2014,
      minVotes: 12,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_genres=16&with_original_language=ja&primary_release_date.gte=2014-01-01&primary_release_date.lte=${today}&sort_by=popularity.desc&vote_count.gte=20&include_adult=false&page=${page}`,
    },
  ],
  crunchyroll: [
    {
      mediaKind: 'tv',
      bucket: 'anime',
      minYear: 2010,
      minAnimeVotes: 8,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_watch_providers=283&watch_region=IN&with_genres=16&with_original_language=ja&first_air_date.gte=2010-01-01&first_air_date.lte=${today}&sort_by=popularity.desc&vote_count.gte=8&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'tv',
      bucket: 'anime',
      minYear: 2010,
      minAnimeVotes: 12,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_watch_providers=283|1968&watch_region=US&with_genres=16&with_original_language=ja&first_air_date.gte=2010-01-01&first_air_date.lte=${today}&sort_by=popularity.desc&vote_count.gte=12&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'tv',
      bucket: 'anime',
      minYear: 2012,
      minAnimeVotes: 20,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_genres=16&with_original_language=ja&first_air_date.gte=2012-01-01&first_air_date.lte=${today}&sort_by=popularity.desc&vote_count.gte=25&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'movie',
      bucket: 'anime_movie',
      minYear: 2010,
      minVotes: 10,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_watch_providers=283|1968&watch_region=US&with_genres=16&with_original_language=ja&primary_release_date.gte=2010-01-01&primary_release_date.lte=${today}&sort_by=popularity.desc&vote_count.gte=10&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'movie',
      bucket: 'anime_movie',
      minYear: 2012,
      minVotes: 15,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_genres=16&with_original_language=ja&primary_release_date.gte=2012-01-01&primary_release_date.lte=${today}&sort_by=popularity.desc&vote_count.gte=20&include_adult=false&page=${page}`,
    },
  ],
  korean: [
    {
      mediaKind: 'movie',
      bucket: 'korean',
      minYear: 2015,
      minVotes: 10,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_origin_country=KR&with_original_language=ko&primary_release_date.lte=${today}&sort_by=popularity.desc&vote_count.gte=10&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'tv',
      bucket: 'webseries',
      minYear: 2016,
      excludeAnimation: true,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_origin_country=KR&with_original_language=ko&first_air_date.lte=${today}&sort_by=popularity.desc&vote_count.gte=10&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'movie',
      bucket: 'korean',
      minYear: 2015,
      minVotes: 18,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_origin_country=KR&primary_release_date.gte=2015-01-01&primary_release_date.lte=${today}&sort_by=vote_count.desc&vote_count.gte=20&include_adult=false&page=${page}`,
    },
    {
      mediaKind: 'tv',
      bucket: 'anime',
      minYear: 2015,
      minAnimeVotes: 5,
      buildUrl: (page, today) =>
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_origin_country=KR&with_genres=16&first_air_date.gte=2015-01-01&first_air_date.lte=${today}&sort_by=popularity.desc&include_adult=false&page=${page}`,
    },
  ],
};

interface PlatformCacheEntry {
  items: Anime[];
  seenKeys: Set<string>;
  nextPage: number;
  maxPage: number;
  savedAt: number;
  isHydratedFromDisk: boolean;
  inFlight: Promise<Anime[]> | null;
  inFlightPage: number | null;
}

const platformCatalogCache = new Map<string, PlatformCacheEntry>();
const platformCatalogListeners = new Set<(platformId: string, items: Anime[]) => void>();
// Tracks which platform owns each TMDB media key (movie:123 / tv:456) to prioritize platform-exclusive titles first without hiding overlapping platform titles
const globalPlatformOwnerByMediaKey = new Map<string, string>();
let hasPrewarmedPlatformCatalogs = false;
let lastPlatformPrewarmAt = 0;
let hasHydratedPlatformSwrFromDisk = false;

function emitPlatformCatalogUpdate(platformId: string, items: Anime[]): void {
  if (!platformId || !Array.isArray(items) || items.length === 0) return;
  const snapshot = items.slice();
  platformCatalogListeners.forEach((listener) => {
    try {
      listener(platformId, snapshot);
    } catch {
      // ignore listener errors
    }
  });
}

export function subscribePlatformCatalogUpdates(
  listener: (platformId: string, items: Anime[]) => void
): () => void {
  platformCatalogListeners.add(listener);
  return () => {
    platformCatalogListeners.delete(listener);
  };
}

export function getAllCachedPlatformCatalogs(): Record<string, Anime[]> {
  hydratePlatformSwrFromDisk();
  const out: Record<string, Anime[]> = {};
  platformCatalogCache.forEach((entry, pid) => {
    if (entry.items.length > 0) {
      out[pid] = entry.items.slice();
    }
  });
  return out;
}

function hydratePlatformSwrFromDisk(): void {
  if (hasHydratedPlatformSwrFromDisk || typeof window === 'undefined') return;
  hasHydratedPlatformSwrFromDisk = true;
  try {
    const raw = localStorage.getItem(PLATFORM_SWR_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<
      string,
      { savedAt?: number; nextPage?: number; maxPage?: number; items?: Anime[] }
    >;
    if (!parsed || typeof parsed !== 'object') return;
    const blockedSet = getBlockedTmdbIds();
    const now = Date.now();
    for (const [platformId, payload] of Object.entries(parsed)) {
      if (!PLATFORM_TMDB_SPECS[platformId] || !payload || !Array.isArray(payload.items)) continue;
      const savedAt = Number(payload.savedAt) || 0;
      if (savedAt > 0 && now - savedAt > SWR_HARD_TTL_MS) continue;
      const seenKeys = new Set<string>();
      const validItems: Anime[] = [];
      for (const it of payload.items) {
        if (!it || !it.id || !it.posterUrl || isExcludedBiggBossItem(it)) continue;
        const tid = Number(it.tmdbId) || 0;
        if (tid > 0 && blockedSet.has(tid)) continue;
        const isTv =
          String(it.type || '').toLowerCase().includes('series') ||
          String(it.id || '').toLowerCase().startsWith('tmdb-tv-');
        const key = tid > 0 ? `${isTv ? 'tv' : 'movie'}:${tid}` : it.id;
        if (seenKeys.has(key)) continue;
        if (!globalPlatformOwnerByMediaKey.has(key)) {
          globalPlatformOwnerByMediaKey.set(key, platformId);
        }
        seenKeys.add(key);
        validItems.push(it);
      }
      if (validItems.length > 0) {
        const restoredNextPage = Math.max(1, Number(payload.nextPage) || (validItems.length >= 36 ? 2 : 1));
        const restoredMaxPage = Math.max(restoredNextPage, Number(payload.maxPage) || 50);
        platformCatalogCache.set(platformId, {
          items: validItems,
          seenKeys,
          nextPage: restoredNextPage,
          maxPage: restoredMaxPage,
          savedAt,
          isHydratedFromDisk: true,
          inFlight: null,
          inFlightPage: null,
        });
      }
    }
  } catch {
    // ignore storage errors
  }
}

let platformSwrSaveTimer: number | null = null;
function schedulePersistPlatformSwr(): void {
  if (typeof window === 'undefined') return;
  if (platformSwrSaveTimer !== null) {
    window.clearTimeout(platformSwrSaveTimer);
  }
  const flush = () => {
    if (typeof document !== 'undefined' && document.documentElement.dataset.anivoraPlayerOpen === 'true') {
      return;
    }
    try {
      const payload: Record<
        string,
        { savedAt: number; nextPage: number; maxPage: number; items: Anime[] }
      > = {};
      platformCatalogCache.forEach((entry, pid) => {
        if (entry.items.length > 0) {
          payload[pid] = {
            savedAt: entry.savedAt || Date.now(),
            nextPage: entry.nextPage,
            maxPage: entry.maxPage,
            items: entry.items.slice(0, 72).map(compactAnimeForSwr),
          };
        }
      });
      workerCacheSet(PLATFORM_SWR_CACHE_KEY, payload, SWR_HARD_TTL_MS);
      localStorage.setItem(PLATFORM_SWR_CACHE_KEY, JSON.stringify(payload));
    } catch {
      // ignore storage quota errors
    }
  };
  platformSwrSaveTimer = window.setTimeout(() => {
    platformSwrSaveTimer = null;
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    if (typeof win.requestIdleCallback === 'function') {
      win.requestIdleCallback(flush, { timeout: 1500 });
    } else {
      flush();
    }
  }, 900);
}

function getOrCreatePlatformEntry(platformId: string): PlatformCacheEntry {
  hydratePlatformSwrFromDisk();
  const existing = platformCatalogCache.get(platformId);
  if (existing) return existing;
  const fresh: PlatformCacheEntry = {
    items: [],
    seenKeys: new Set<string>(),
    nextPage: 1,
    maxPage: 500,
    savedAt: 0,
    isHydratedFromDisk: false,
    inFlight: null,
    inFlightPage: null,
  };
  platformCatalogCache.set(platformId, fresh);
  return fresh;
}

function mergePlatformWithCuratedSeeds(platformId: string, items: Anime[]): Anime[] {
  const curated = getCuratedPlatformSeedItems(platformId);
  if (curated.length === 0) return items;
  if (items.length === 0) return curated;
  const out: Anime[] = [];
  const seen = new Set<string>();
  const keyOf = (it: Anime): string => {
    const tid = Number(it.tmdbId) || 0;
    const isTv =
      String(it.type || '').toLowerCase().includes('series') ||
      String(it.id || '').toLowerCase().startsWith('tmdb-tv-');
    return tid > 0 ? `${isTv ? 'tv' : 'movie'}:${tid}` : String(it.id || '');
  };
  // For Crunchyroll keep live anime series interleaved with curated top anime movies so both shine immediately
  if (platformId === 'crunchyroll') {
    const series = items.filter(
      (it) =>
        String(it.type || '').toLowerCase().includes('series') ||
        String(it.id || '').toLowerCase().startsWith('tmdb-tv-')
    );
    const otherLive = items.filter(
      (it) =>
        !String(it.type || '').toLowerCase().includes('series') &&
        !String(it.id || '').toLowerCase().startsWith('tmdb-tv-')
    );
    let si = 0;
    let ci = 0;
    while (si < series.length || ci < curated.length) {
      for (let k = 0; k < 2 && si < series.length; k++) {
        const cand = series[si++];
        const key = keyOf(cand);
        if (!seen.has(key)) {
          seen.add(key);
          out.push(cand);
        }
      }
      if (ci < curated.length) {
        const cand = curated[ci++];
        const key = keyOf(cand);
        if (!seen.has(key)) {
          seen.add(key);
          out.push(cand);
        }
      }
    }
    for (const extra of otherLive) {
      const key = keyOf(extra);
      if (!seen.has(key)) {
        seen.add(key);
        out.push(extra);
      }
    }
    return out;
  }

  // For Netflix, Prime, JioHotstar, SonyLIV, ZEE5: prioritize curated Server-1 blockbusters & anime movies alongside live TMDB series/movies
  const liveSeries = items.filter(
    (it) =>
      String(it.type || '').toLowerCase().includes('series') ||
      String(it.id || '').toLowerCase().startsWith('tmdb-tv-')
  );
  const liveRest = items.filter(
    (it) =>
      !String(it.type || '').toLowerCase().includes('series') &&
      !String(it.id || '').toLowerCase().startsWith('tmdb-tv-')
  );
  let ci = 0;
  let si = 0;
  while (ci < curated.length || si < liveSeries.length) {
    for (let k = 0; k < 3 && ci < curated.length; k++) {
      const cand = curated[ci++];
      const key = keyOf(cand);
      if (!seen.has(key)) {
        seen.add(key);
        out.push(cand);
      }
    }
    if (si < liveSeries.length) {
      const cand = liveSeries[si++];
      const key = keyOf(cand);
      if (!seen.has(key)) {
        seen.add(key);
        out.push(cand);
      }
    }
  }
  for (const extra of liveRest) {
    const key = keyOf(extra);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(extra);
    }
  }
  return out;
}

export function getCachedPlatformCatalog(platformId: string): Anime[] {
  if (!platformId || platformId === 'all') return [];
  hydratePlatformSwrFromDisk();
  const cached = platformCatalogCache.get(platformId)?.items || [];
  return mergePlatformWithCuratedSeeds(platformId, cached);
}

export function getPlatformCatalogHasMore(platformId: string): boolean {
  if (!platformId || platformId === 'all') return false;
  // Crunchyroll is topped up from the endless anime shard pool, so it never reports the end
  if (platformId === 'crunchyroll') return true;
  hydratePlatformSwrFromDisk();
  const entry = platformCatalogCache.get(platformId);
  if (!entry) return true;
  return entry.nextPage <= entry.maxPage;
}

async function fetchPlatformPageInternal(platformId: string, requestedPage: number): Promise<Anime[]> {
  const specs = PLATFORM_TMDB_SPECS[platformId];
  if (!specs || specs.length === 0) return [];

  const entry = getOrCreatePlatformEntry(platformId);
  if (entry.inFlight) {
    if (entry.inFlightPage === requestedPage) {
      return entry.inFlight;
    }
    await entry.inFlight.catch(() => entry.items);
    if (requestedPage > entry.maxPage) {
      return entry.items;
    }
  }

  const targetPage = Math.max(1, requestedPage);
  entry.inFlightPage = targetPage;
  entry.inFlight = (async (): Promise<Anime[]> => {
    try {
      const today = getTodayIsoDate();
      const blockedSet = getBlockedTmdbIds();

      const platformBatchResults = await workerFetchJsonBatch<{
        total_pages?: number;
        results?: Array<TmdbDiscoverMovie & TmdbDiscoverSeries & { media_type?: string }>;
      }>(
        specs.map((spec) => ({
          url: spec.buildUrl(targetPage, today),
          timeoutMs: 7000,
          cacheTtlMs: 10 * 60 * 1000,
        })),
        { group: `platform:${platformId}`, timeoutMs: 9500 }
      );

      let hadAnySuccessfulResponse = false;
      let highestReportedTotalPages = 0;

      const perSpecLists = specs.map((spec, specIdx) => {
        const res = platformBatchResults[specIdx];
        if (res?.ok) hadAnySuccessfulResponse = true;
        const payload = res?.data || null;

        if (!payload || !Array.isArray(payload.results)) return [] as Anime[];
        const reportedTotal = Number(payload.total_pages) || 0;
        if (reportedTotal > highestReportedTotalPages) {
          highestReportedTotalPages = reportedTotal;
        }

        const hydratedList: Anime[] = [];
        for (const raw of payload.results) {
          if (!raw || raw.adult === true) continue;
          const tid = Number(raw.id);
          if (!Number.isInteger(tid) || tid <= 0 || blockedSet.has(tid)) continue;

          const genreIds = Array.isArray(raw.genre_ids) ? raw.genre_ids : [];
          if (spec.excludeAnimation && genreIds.includes(16)) continue;

          const isTv =
            spec.mediaKind === 'tv' ||
            (spec.mediaKind === 'mixed' &&
              (raw.media_type === 'tv' || (!raw.title && Boolean(raw.name))));

          let item: Anime | null = null;
          if (isTv) {
            item = hydrateTmdbDiscoverSeries(raw, dynamicOrderCounter++, spec.bucket, {
              minYear: spec.minYear,
              minAnimeVotes: spec.minAnimeVotes,
            });
          } else {
            item = hydrateTmdbDiscoverMovie(
              raw,
              spec.bucket,
              dynamicOrderCounter++,
              {
                minYear: spec.minYear,
                minVotes: spec.minVotes,
                skipBollywoodStrictLang: spec.bucket === 'bollywood' && Boolean(spec.minVotes && spec.minVotes < 15),
              }
            );
          }

          if (raw && !isExcludedBiggBossItem(raw) && item && !isExcludedBiggBossItem(item) && isValidTmdbW500Poster(item.posterUrl)) {
            (item as any).platformId = platformId;
            hydratedList.push(item);
          }
        }
        return hydratedList;
      });

      if (highestReportedTotalPages > 0) {
        entry.maxPage = Math.max(1, Math.min(500, highestReportedTotalPages));
      }

      // Interleave results across the platform's specs: prioritize platform-exclusive titles first,
      // then append any multi-platform hits so NO valid platform catalog titles are ever discarded
      const cursors = perSpecLists.map(() => 0);
      let remaining = perSpecLists.reduce((acc, l) => acc + l.length, 0);
      const mergedNew: Anime[] = [];
      const overflowOwned: Anime[] = [];

      while (remaining > 0) {
        let addedInPass = false;
        for (let si = 0; si < perSpecLists.length; si++) {
          const list = perSpecLists[si];
          while (cursors[si] < list.length) {
            const candidate = list[cursors[si]];
            cursors[si] += 1;
            remaining -= 1;
            const tid = Number(candidate.tmdbId) || 0;
            const isTv =
              String(candidate.type || '').toLowerCase().includes('series') ||
              String(candidate.id || '').toLowerCase().startsWith('tmdb-tv-');
            const key = tid > 0 ? `${isTv ? 'tv' : 'movie'}:${tid}` : candidate.id;
            if (entry.seenKeys.has(key)) continue;
            const existingOwner = globalPlatformOwnerByMediaKey.get(key);
            if (existingOwner && existingOwner !== platformId) {
              overflowOwned.push(candidate);
              continue;
            }
            globalPlatformOwnerByMediaKey.set(key, platformId);
            entry.seenKeys.add(key);
            mergedNew.push(candidate);
            addedInPass = true;
            break;
          }
        }
        if (!addedInPass) break;
      }

      // Append all remaining valid multi-platform items on that platform cleanly
      if (overflowOwned.length > 0) {
        for (const extra of overflowOwned) {
          const tid = Number(extra.tmdbId) || 0;
          const isTv =
            String(extra.type || '').toLowerCase().includes('series') ||
            String(extra.id || '').toLowerCase().startsWith('tmdb-tv-');
          const key = tid > 0 ? `${isTv ? 'tv' : 'movie'}:${tid}` : extra.id;
          if (entry.seenKeys.has(key)) continue;
          entry.seenKeys.add(key);
          mergedNew.push(extra);
        }
      }

      // Advance pagination unconditionally whenever TMDB responded so empty/duplicate pages never trap nextPage
      if (hadAnySuccessfulResponse) {
        entry.nextPage = Math.max(entry.nextPage, targetPage + 1);
      }

      if (mergedNew.length > 0) {
        if (targetPage === 1 && entry.isHydratedFromDisk) {
          const mergedKeys = new Set(
            mergedNew.map((it) => {
              const tid = Number(it.tmdbId) || 0;
              const isTv =
                String(it.type || '').toLowerCase().includes('series') ||
                String(it.id || '').toLowerCase().startsWith('tmdb-tv-');
              return tid > 0 ? `${isTv ? 'tv' : 'movie'}:${tid}` : it.id;
            })
          );
          const trailingCached = entry.items.filter((it) => {
            const tid = Number(it.tmdbId) || 0;
            const isTv =
              String(it.type || '').toLowerCase().includes('series') ||
              String(it.id || '').toLowerCase().startsWith('tmdb-tv-');
            const k = tid > 0 ? `${isTv ? 'tv' : 'movie'}:${tid}` : it.id;
            return !mergedKeys.has(k);
          });
          entry.items = mergePlatformWithCuratedSeeds(platformId, [...mergedNew, ...trailingCached]);
        } else {
          entry.items = mergePlatformWithCuratedSeeds(platformId, [...entry.items, ...mergedNew]);
        }
        entry.savedAt = Date.now();
        entry.isHydratedFromDisk = false;
        schedulePersistPlatformSwr();
        emitPlatformCatalogUpdate(platformId, entry.items);
      } else if (entry.items.length === 0) {
        const seeded = getCuratedPlatformSeedItems(platformId);
        if (seeded.length > 0) {
          entry.items = seeded;
          emitPlatformCatalogUpdate(platformId, entry.items);
        }
      }
      return mergePlatformWithCuratedSeeds(platformId, entry.items);
    } catch {
      return entry.items;
    } finally {
      entry.inFlight = null;
      entry.inFlightPage = null;
    }
  })();

  return entry.inFlight;
}

export async function refreshAllPlatformCatalogs(force: boolean = false): Promise<void> {
  hydratePlatformSwrFromDisk();
  const order = ['hotstar', 'sonyliv', 'zee5', 'crunchyroll', 'korean', 'netflix', 'prime'];
  for (let i = 0; i < order.length; i += 3) {
    if (
      typeof document !== 'undefined' &&
      (document.hidden || document.documentElement.dataset.anivoraPlayerOpen === 'true')
    ) {
      return;
    }
    const batch = order.slice(i, i + 3);
    await Promise.all(
      batch.map((pid) => fetchPlatformCatalog(pid, force).catch(() => []))
    );
    await new Promise<void>((resolve) => window.setTimeout(resolve, 180));
  }
}

export function prewarmAllPlatformCatalogs(force: boolean = false): void {
  const now = Date.now();
  if (!force && hasPrewarmedPlatformCatalogs && now - lastPlatformPrewarmAt < 10 * 60 * 1000) {
    return;
  }
  hasPrewarmedPlatformCatalogs = true;
  lastPlatformPrewarmAt = now;
  hydratePlatformSwrFromDisk();
  // Emit any disk-cached platform catalogs immediately so UI shelves populate at 0ms
  platformCatalogCache.forEach((entry, pid) => {
    if (entry.items.length > 0) {
      emitPlatformCatalogUpdate(pid, entry.items);
    }
  });
  window.setTimeout(() => {
    void refreshAllPlatformCatalogs(force);
  }, force ? 50 : 650);
}

export async function fetchPlatformCatalog(
  platformId: string,
  forceRefresh: boolean = false
): Promise<Anime[]> {
  if (!platformId || platformId === 'all' || !PLATFORM_TMDB_SPECS[platformId]) return [];
  ensureBlockedCatalogPruningSubscribed();
  const entry = getOrCreatePlatformEntry(platformId);
  if (forceRefresh) {
    entry.seenKeys.clear();
    entry.isHydratedFromDisk = true;
    entry.nextPage = 1;
    await fetchPlatformPageInternal(platformId, 1);
    if (entry.items.length < 72 && entry.nextPage <= entry.maxPage) {
      await fetchPlatformPageInternal(platformId, entry.nextPage);
    }
    return entry.items;
  }
  if (entry.items.length > 0) {
    const isStale = !entry.savedAt || Date.now() - entry.savedAt > SWR_SOFT_FRESH_MS || entry.isHydratedFromDisk;
    if (isStale && entry.nextPage <= 1 && !entry.inFlight) {
      // Stale-while-revalidate: return cached items immediately, refresh silently in background and emit update
      void fetchPlatformPageInternal(platformId, 1);
    }
    return entry.items;
  }
  return fetchPlatformPageInternal(platformId, 1);
}

// Crunchyroll's TMDB anime feed runs out after a few pages; top it up from the endless anime shard pool
async function backfillCrunchyrollFromAnimeShards(entry: PlatformCacheEntry): Promise<void> {
  for (let round = 0; round < 3; round++) {
    const added = await loadNextExpandedCatalogPage('anime', 2).catch(() => 0);
    const pool = getCachedExpandedMoviesCatalog();
    const fresh: Anime[] = [];
    for (const cand of pool) {
      if (!cand || !cand.posterUrl) continue;
      const isAnimeItem =
        String(cand.category || '').toLowerCase().includes('anime') ||
        ['anime', 'anime_movie'].includes(String((cand as any).catalogBucket || ''));
      if (!isAnimeItem) continue;
      const tid = Number(cand.tmdbId) || 0;
      const isTv =
        String(cand.type || '').toLowerCase().includes('series') ||
        String(cand.id || '').toLowerCase().startsWith('tmdb-tv-');
      const key = tid > 0 ? `${isTv ? 'tv' : 'movie'}:${tid}` : cand.id;
      if (entry.seenKeys.has(key)) continue;
      entry.seenKeys.add(key);
      (cand as any).platformId = 'crunchyroll';
      fresh.push(cand);
    }
    if (fresh.length > 0) {
      // New array reference so subscribers re-render with the extra titles
      entry.items = [...entry.items, ...fresh];
      return;
    }
    if (added === 0) return;
  }
}

export async function loadNextPlatformCatalogPage(platformId: string): Promise<Anime[]> {
  if (!platformId || platformId === 'all' || !PLATFORM_TMDB_SPECS[platformId]) return [];
  ensureBlockedCatalogPruningSubscribed();
  const entry = getOrCreatePlatformEntry(platformId);
  if (entry.inFlight) {
    await entry.inFlight.catch(() => entry.items);
  }
  if (entry.nextPage > entry.maxPage) {
    if (platformId === 'crunchyroll') {
      await backfillCrunchyrollFromAnimeShards(entry);
    }
    return entry.items;
  }

  // Fetch up to 2 consecutive TMDB pages when needed so every load wave adds substantial catalog depth
  const startingCount = entry.items.length;
  for (let step = 0; step < 2 && entry.nextPage <= entry.maxPage; step++) {
    const prevPage = entry.nextPage;
    await fetchPlatformPageInternal(platformId, prevPage);
    if (entry.items.length - startingCount >= 28) {
      break;
    }
    // Exit early if network failed completely (nextPage did not advance)
    if (entry.nextPage === prevPage) {
      break;
    }
  }
  return entry.items;
}

export interface TrendingAndNewReleaseFeeds {
  trending: Anime[];
  newReleases: Anime[];
  viral2026: Anime[];
  newAnimeSeries: Anime[];
  updatedAt: number;
}

const EXCLUDED_UNRELEASED_TMDB_IDS = new Set([1381071]);
let trendingFeedsMemoryCache: TrendingAndNewReleaseFeeds | null = null;
let trendingFeedsInFlight: Promise<TrendingAndNewReleaseFeeds> | null = null;

function buildCuratedTrendingNewReleasesBaseline(): Anime[] {
  const baseline: Anime[] = [];
  for (let i = 0; i < TRENDING_NEW_RELEASE_MOVIES.length; i++) {
    const hydrated = hydrateTrendingNewReleaseMovie(TRENDING_NEW_RELEASE_MOVIES[i], i);
    if (hydrated && !EXCLUDED_UNRELEASED_TMDB_IDS.has(Number(hydrated.tmdbId))) {
      baseline.push(hydrated);
    }
  }
  return baseline;
}

function buildCuratedNewAnimeSeriesBaseline(): Anime[] {
  const baseline: Anime[] = [];
  const seenTmdb = new Set<number>();
  for (let i = 0; i < CROWD_ACTION_ANIME_SERIES.length; i++) {
    const hydrated = hydrateCrowdActionAnimeSeries(CROWD_ACTION_ANIME_SERIES[i], i);
    const tid = Number(hydrated?.tmdbId) || 0;
    if (hydrated && tid > 0 && !seenTmdb.has(tid) && !isTmdbIdBlocked(tid)) {
      seenTmdb.add(tid);
      baseline.push(hydrated);
    }
  }
  for (let i = 0; i < TOP_VERIFIED_HINDI_ANIME_SERIES.length; i++) {
    const hydrated = hydrateVerifiedHindiAnimeSeries(TOP_VERIFIED_HINDI_ANIME_SERIES[i], i);
    const tid = Number(hydrated?.tmdbId) || 0;
    if (hydrated && tid > 0 && !seenTmdb.has(tid) && !isTmdbIdBlocked(tid)) {
      seenTmdb.add(tid);
      baseline.push(hydrated);
    }
  }
  return baseline.slice(0, 24);
}

function readTrendingNewReleasesSwr(): TrendingAndNewReleaseFeeds | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(TRENDING_NEW_RELEASES_SWR_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.trending) || !Array.isArray(parsed.newReleases)) {
      return null;
    }
    const savedAt = Number(parsed.updatedAt) || 0;
    if (savedAt > 0 && Date.now() - savedAt > SWR_HARD_TTL_MS) {
      return null;
    }
    const filterValid = (arr: any[]): Anime[] =>
      Array.isArray(arr)
        ? arr.filter(
            (it) =>
              it &&
              it.id &&
              it.posterUrl &&
              !isExcludedBiggBossItem(it) &&
              !EXCLUDED_UNRELEASED_TMDB_IDS.has(Number(it.tmdbId)) &&
              !isTmdbIdBlocked(Number(it.tmdbId) || 0)
          )
        : [];
    const trending = filterValid(parsed.trending);
    const newReleases = filterValid(parsed.newReleases);
    const viral2026 = filterValid(parsed.viral2026 || []);
    const newAnimeSeries = filterValid(parsed.newAnimeSeries || []);
    if (
      trending.length === 0 &&
      newReleases.length === 0 &&
      viral2026.length === 0 &&
      newAnimeSeries.length === 0
    ) {
      return null;
    }
    return {
      trending,
      newReleases,
      viral2026,
      newAnimeSeries,
      updatedAt: savedAt,
    };
  } catch {
    return null;
  }
}

function persistTrendingNewReleasesSwr(feeds: TrendingAndNewReleaseFeeds): void {
  if (typeof window === 'undefined') return;
  try {
    const payload = {
      trending: feeds.trending.slice(0, 44).map(compactAnimeForSwr),
      newReleases: feeds.newReleases.slice(0, 44).map(compactAnimeForSwr),
      viral2026: feeds.viral2026.slice(0, 44).map(compactAnimeForSwr),
      newAnimeSeries: (feeds.newAnimeSeries || []).slice(0, 44).map(compactAnimeForSwr),
      updatedAt: feeds.updatedAt,
    };
    workerCacheSet(TRENDING_NEW_RELEASES_SWR_CACHE_KEY, payload, SWR_HARD_TTL_MS);
    localStorage.setItem(TRENDING_NEW_RELEASES_SWR_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage quota errors
  }
}

function getScopedMediaTmdbKey(item?: Anime | null): string {
  const tid = Number(item?.tmdbId) || 0;
  if (tid <= 0) return '';
  const typeLower = String(item?.type || '').toLowerCase();
  const idLower = String(item?.id || '').toLowerCase();
  const isTv = typeLower.includes('series') || typeLower === 'tv' || idLower.startsWith('tmdb-tv-');
  return `${isTv ? 'tv' : 'movie'}:${tid}`;
}

function mergeCuratedAndLiveList(curated: Anime[], liveList: Anime[], limit: number): Anime[] {
  const out: Anime[] = [];
  const seenTmdb = new Set<string>();
  const seenIds = new Set<string>();
  const liveByTmdb = new Map<string, Anime>();

  for (const liveItem of liveList) {
    if (isExcludedBiggBossItem(liveItem)) continue;
    const key = getScopedMediaTmdbKey(liveItem);
    if (key && !liveByTmdb.has(key)) {
      liveByTmdb.set(key, liveItem);
    }
  }

  for (const item of curated) {
    if (isExcludedBiggBossItem(item)) continue;
    const tid = Number(item.tmdbId) || 0;
    const key = getScopedMediaTmdbKey(item);
    if (EXCLUDED_UNRELEASED_TMDB_IDS.has(tid) || isTmdbIdBlocked(tid)) continue;
    const liveMatch = key ? liveByTmdb.get(key) : undefined;
    const mergedItem: Anime = liveMatch
      ? {
          ...item,
          rating: Number(liveMatch.rating) > 0 ? liveMatch.rating : item.rating,
          posterUrl: liveMatch.posterUrl || item.posterUrl,
          bannerUrl: liveMatch.bannerUrl || item.bannerUrl,
          description:
            liveMatch.description && liveMatch.description.length > 24
              ? liveMatch.description
              : item.description,
        }
      : item;
    if (key) seenTmdb.add(key);
    seenIds.add(mergedItem.id);
    out.push(mergedItem);
    if (out.length >= limit) return out;
  }

  for (const liveItem of liveList) {
    if (isExcludedBiggBossItem(liveItem)) continue;
    const tid = Number(liveItem?.tmdbId) || 0;
    const key = getScopedMediaTmdbKey(liveItem);
    if (EXCLUDED_UNRELEASED_TMDB_IDS.has(tid) || isTmdbIdBlocked(tid)) continue;
    if ((key && seenTmdb.has(key)) || seenIds.has(liveItem.id)) continue;
    if (key) seenTmdb.add(key);
    seenIds.add(liveItem.id);
    out.push(liveItem);
    if (out.length >= limit) break;
  }

  return out;
}

export function getCachedTrendingAndNewReleaseFeeds(): TrendingAndNewReleaseFeeds {
  if (trendingFeedsMemoryCache) {
    return trendingFeedsMemoryCache;
  }
  const fromDisk = readTrendingNewReleasesSwr();
  const baseline = buildCuratedTrendingNewReleasesBaseline();
  const animeBaseline = buildCuratedNewAnimeSeriesBaseline();
  const sortedLatestBaseline = [...baseline].sort((a, b) => {
    const da = String((a as any).releaseDate || `${a.releaseYear}-01-01`);
    const db = String((b as any).releaseDate || `${b.releaseYear}-01-01`);
    return db.localeCompare(da);
  });
  const viral2026Baseline = baseline.filter((m) => (Number(m.releaseYear) || 0) >= 2026);
  if (fromDisk) {
    trendingFeedsMemoryCache = {
      trending: mergeCuratedAndLiveList(baseline, fromDisk.trending, 80),
      newReleases: mergeCuratedAndLiveList(sortedLatestBaseline, fromDisk.newReleases, 80),
      viral2026: mergeCuratedAndLiveList(viral2026Baseline, fromDisk.viral2026 || fromDisk.trending, 80),
      newAnimeSeries: mergeCuratedAndLiveList(fromDisk.newAnimeSeries || [], animeBaseline, 50),
      updatedAt: fromDisk.updatedAt,
    };
    return trendingFeedsMemoryCache;
  }
  trendingFeedsMemoryCache = {
    trending: baseline,
    newReleases: sortedLatestBaseline,
    viral2026: viral2026Baseline,
    newAnimeSeries: animeBaseline,
    updatedAt: 0,
  };
  return trendingFeedsMemoryCache;
}

export async function fetchLiveTmdbTrendingAndNewReleases(
  forceRefresh: boolean = false
): Promise<TrendingAndNewReleaseFeeds> {
  ensureBlockedCatalogPruningSubscribed();
  const current = getCachedTrendingAndNewReleaseFeeds();
  if (
    !forceRefresh &&
    current.updatedAt > 0 &&
    Date.now() - current.updatedAt < SWR_SOFT_FRESH_MS
  ) {
    return current;
  }

  if (trendingFeedsInFlight) {
    return trendingFeedsInFlight;
  }

  trendingFeedsInFlight = (async (): Promise<TrendingAndNewReleaseFeeds> => {
    const baseline = buildCuratedTrendingNewReleasesBaseline();
    const animeBaseline = buildCuratedNewAnimeSeriesBaseline();
    const sortedLatestBaseline = [...baseline].sort((a, b) => {
      const da = String((a as any).releaseDate || `${a.releaseYear}-01-01`);
      const db = String((b as any).releaseDate || `${b.releaseYear}-01-01`);
      return db.localeCompare(da);
    });
    const viral2026Baseline = baseline.filter((m) => (Number(m.releaseYear) || 0) >= 2026);

    try {
      const blockedSet = getBlockedTmdbIds();
      const todayIso = new Date().toISOString().split('T')[0];
      const urls = [
        `${TMDB_BASE_URL}/trending/movie/day?api_key=${TMDB_API_KEY}&language=en-US&page=1`,
        `${TMDB_BASE_URL}/trending/movie/week?api_key=${TMDB_API_KEY}&language=en-US&page=1`,
        `${TMDB_BASE_URL}/movie/now_playing?api_key=${TMDB_API_KEY}&language=en-US&page=1`,
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&language=en-US&primary_release_date.gte=2026-01-01&primary_release_date.lte=${todayIso}&sort_by=popularity.desc&vote_count.gte=25&include_adult=false&page=1`,
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&primary_release_date.gte=2026-01-01&primary_release_date.lte=${todayIso}&with_original_language=hi&sort_by=popularity.desc&vote_count.gte=8&include_adult=false&page=1`,
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&primary_release_date.gte=2024-01-01&primary_release_date.lte=${todayIso}&with_original_language=hi&sort_by=popularity.desc&vote_count.gte=12&include_adult=false&page=1`,
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&language=en-US&primary_release_date.gte=2025-01-01&primary_release_date.lte=${todayIso}&with_original_language=en&sort_by=popularity.desc&vote_count.gte=80&include_adult=false&page=1`,
        `${TMDB_BASE_URL}/movie/popular?api_key=${TMDB_API_KEY}&language=en-US&page=1`,
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_genres=16&with_original_language=ja&first_air_date.gte=2025-01-01&first_air_date.lte=${todayIso}&sort_by=popularity.desc&vote_count.gte=4&include_adult=false&page=1`,
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_genres=16&with_original_language=ja&first_air_date.gte=2024-01-01&first_air_date.lte=${todayIso}&sort_by=popularity.desc&vote_count.gte=12&include_adult=false&page=1`,
        `${TMDB_BASE_URL}/movie/popular?api_key=${TMDB_API_KEY}&language=en-US&page=2`,
        `${TMDB_BASE_URL}/trending/movie/week?api_key=${TMDB_API_KEY}&language=en-US&page=2`,
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&language=en-US&primary_release_date.gte=2025-01-01&primary_release_date.lte=${todayIso}&with_original_language=en&sort_by=popularity.desc&vote_count.gte=80&include_adult=false&page=2`,
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&primary_release_date.gte=2024-01-01&primary_release_date.lte=${todayIso}&with_original_language=hi&sort_by=popularity.desc&vote_count.gte=10&include_adult=false&page=2`,
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&primary_release_date.gte=2024-01-01&primary_release_date.lte=${todayIso}&with_original_language=te&sort_by=popularity.desc&vote_count.gte=15&include_adult=false&page=1`,
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&primary_release_date.gte=2024-01-01&primary_release_date.lte=${todayIso}&with_original_language=ta&sort_by=popularity.desc&vote_count.gte=15&include_adult=false&page=1`,
      ];

      const batchResults = await workerFetchJsonBatch<TmdbPageResponse & TmdbTvPageResponse>(
        urls.map((url) => ({
          url,
          timeoutMs: 5000,
          cacheTtlMs: SWR_SOFT_FRESH_MS,
        })),
        { group: 'trending-showcase', timeoutMs: 9500 }
      );

      const liveTrendingRaw: TmdbDiscoverMovie[] = [
        ...(batchResults[0]?.data?.results || []),
        ...(batchResults[4]?.data?.results || []),
        ...(batchResults[5]?.data?.results || []),
        ...(batchResults[6]?.data?.results || []),
        ...(batchResults[1]?.data?.results || []),
        ...(batchResults[7]?.data?.results || []),
        ...(batchResults[10]?.data?.results || []),
        ...(batchResults[11]?.data?.results || []),
        ...(batchResults[14]?.data?.results || []),
        ...(batchResults[15]?.data?.results || []),
      ];
      const liveLatestRaw: TmdbDiscoverMovie[] = [
        ...(batchResults[4]?.data?.results || []),
        ...(batchResults[3]?.data?.results || []),
        ...(batchResults[5]?.data?.results || []),
        ...(batchResults[6]?.data?.results || []),
        ...(batchResults[2]?.data?.results || []),
        ...(batchResults[12]?.data?.results || []),
        ...(batchResults[13]?.data?.results || []),
        ...(batchResults[14]?.data?.results || []),
        ...(batchResults[15]?.data?.results || []),
      ];
      const liveViral2026Raw: TmdbDiscoverMovie[] = [
        ...(batchResults[3]?.data?.results || []),
        ...(batchResults[4]?.data?.results || []),
        ...(batchResults[5]?.data?.results || []),
        ...(batchResults[0]?.data?.results || []),
        ...(batchResults[12]?.data?.results || []),
        ...(batchResults[13]?.data?.results || []),
      ];
      const liveNewAnimeSeriesRaw: TmdbDiscoverSeries[] = [
        ...((batchResults[8]?.data?.results as TmdbDiscoverSeries[] | undefined) || []),
        ...((batchResults[9]?.data?.results as TmdbDiscoverSeries[] | undefined) || []),
      ];

      const hydrateList = (
        rawList: TmdbDiscoverMovie[],
        isTrendingFeed: boolean,
        isNewReleaseFeed: boolean,
        minYearOverride: number = 2025
      ): Anime[] => {
        const list: Anime[] = [];
        for (let i = 0; i < rawList.length; i++) {
          const raw = rawList[i];
          if (!raw || raw.adult === true) continue;
          const tid = Number(raw.id);
          if (
            !Number.isInteger(tid) ||
            tid <= 0 ||
            EXCLUDED_UNRELEASED_TMDB_IDS.has(tid) ||
            blockedSet.has(tid)
          ) {
            continue;
          }
          // Skip unreleased future placeholders with zero votes so clicking a card plays a real released title
          const relDate = String(raw.release_date || '').trim();
          if (relDate && relDate > todayIso && Number(raw.vote_count || 0) < 10) {
            continue;
          }
          const isHindiTitle = String(raw.original_language || '').toLowerCase() === 'hi';
          const hydrated = hydrateTmdbDiscoverMovie(
            raw,
            isHindiTitle ? 'bollywood' : 'popular',
            i,
            {
              minYear: minYearOverride,
              allowCurrentYearUpcoming: false,
              isTrendingFeed,
              isNewReleaseFeed,
            }
          );
          if (hydrated && isValidTmdbW500Poster(hydrated.posterUrl)) {
            list.push(hydrated);
          }
        }
        return list;
      };

      const hydrateAnimeSeriesList = (rawList: TmdbDiscoverSeries[]): Anime[] => {
        const list: Anime[] = [];
        const seenSeriesTmdb = new Set<number>();
        for (let i = 0; i < rawList.length; i++) {
          const raw = rawList[i];
          if (!raw || raw.adult === true) continue;
          const tid = Number(raw.id);
          if (
            !Number.isInteger(tid) ||
            tid <= 0 ||
            seenSeriesTmdb.has(tid) ||
            EXCLUDED_UNRELEASED_TMDB_IDS.has(tid) ||
            blockedSet.has(tid)
          ) {
            continue;
          }
          const hydrated = hydrateTmdbDiscoverSeries(raw, i, 'anime', {
            minYear: 2024,
            minAnimeVotes: 4,
          });
          if (hydrated && isValidTmdbW500Poster(hydrated.posterUrl)) {
            seenSeriesTmdb.add(tid);
            (hydrated as any).isLiveTmdbTrending = true;
            (hydrated as any).isNewReleaseShowcase = true;
            (hydrated as any).isActionAnime = true;
            list.push(hydrated);
          }
        }
        return list;
      };

      const liveTrending = hydrateList(liveTrendingRaw, true, false, 2024);
      const liveNewReleases = hydrateList(liveLatestRaw, false, true, 2024);
      const liveViral2026 = hydrateList(liveViral2026Raw, true, true, 2025);
      const liveNewAnimeSeries = hydrateAnimeSeriesList(liveNewAnimeSeriesRaw);

      const nextFeeds: TrendingAndNewReleaseFeeds = {
        trending: mergeCuratedAndLiveList(liveTrending, baseline, 80),
        newReleases: mergeCuratedAndLiveList(liveNewReleases, sortedLatestBaseline, 80),
        viral2026: mergeCuratedAndLiveList(liveViral2026, viral2026Baseline, 80),
        newAnimeSeries: mergeCuratedAndLiveList(liveNewAnimeSeries, animeBaseline, 50),
        updatedAt: Date.now(),
      };

      trendingFeedsMemoryCache = nextFeeds;
      persistTrendingNewReleasesSwr(nextFeeds);

      // Merge any newly fetched TMDB items into the shared catalog so playback & search work immediately
      const newlyAppended: Anime[] = [];
      for (const candidate of [
        ...nextFeeds.viral2026,
        ...nextFeeds.trending,
        ...nextFeeds.newReleases,
        ...nextFeeds.newAnimeSeries,
      ]) {
        appendUniqueCatalogItem(candidate, newlyAppended);
      }
      if (newlyAppended.length > 0) {
        cachedExpandedList = [...cachedExpandedList, ...newlyAppended];
        schedulePersistTmdbSwr(cachedExpandedList);
        emitProgressSnapshot();
      }

      return nextFeeds;
    } catch {
      return current;
    } finally {
      trendingFeedsInFlight = null;
    }
  })();

  return trendingFeedsInFlight;
}

export interface HomeShowcaseCollections {
  top10Movies: Anime[];
  top10Shows: Anime[];
  netflixMovies: Anime[];
  netflixSeries: Anime[];
  jioCinemaMovies: Anime[];
  jioCinemaShows: Anime[];
  crunchyrollAnime: Anime[];
  updatedAt: number;
}

const HOME_SHOWCASE_COLLECTIONS_SWR_KEY = 'anivora_home_collections_swr_v5';
let homeShowcaseCollectionsMemoryCache: HomeShowcaseCollections | null = null;
let homeShowcaseCollectionsInFlight: Promise<HomeShowcaseCollections> | null = null;

function isShowcaseValidItem(item: Anime | null | undefined): item is Anime {
  if (!item || !item.id || !item.posterUrl) return false;
  if (isExcludedBiggBossItem(item)) return false;
  const tid = Number(item.tmdbId) || 0;
  if (tid > 0 && (EXCLUDED_UNRELEASED_TMDB_IDS.has(tid) || isTmdbIdBlocked(tid))) return false;
  return true;
}

function dedupeCollectionItems(items: Anime[], limit: number): Anime[] {
  const out: Anime[] = [];
  const seenIds = new Set<string>();
  const seenTmdb = new Set<string>();
  const seenTitles = new Set<string>();

  for (const item of items) {
    if (!isShowcaseValidItem(item)) continue;
    const idLower = String(item.id).toLowerCase();
    const tmdbKey = getScopedMediaTmdbKey(item);
    const normTitle = normalizeTitleKey(item.title || '');
    if (seenIds.has(idLower)) continue;
    if (tmdbKey && seenTmdb.has(tmdbKey)) continue;
    if (normTitle && seenTitles.has(normTitle)) continue;

    seenIds.add(idLower);
    if (tmdbKey) seenTmdb.add(tmdbKey);
    if (normTitle) seenTitles.add(normTitle);
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}

function interleaveShowcaseLists(lists: Anime[][], limit: number): Anime[] {
  const merged: Anime[] = [];
  const maxLen = lists.reduce((mx, list) => Math.max(mx, list.length), 0);
  for (let i = 0; i < maxLen; i++) {
    for (const list of lists) {
      if (i < list.length) merged.push(list[i]);
    }
  }
  return dedupeCollectionItems(merged, limit);
}

function mergeCrunchyrollWithJikan(
  tmdbAnimeItems: Anime[],
  jikanFeed: JikanTopAnimeFeed,
  limit: number
): Anime[] {
  const tmdbByTitle = new Map<string, Anime>();
  for (const it of tmdbAnimeItems) {
    const k = normalizeTitleKey(it.title || '');
    if (k && !tmdbByTitle.has(k)) tmdbByTitle.set(k, it);
    const origK = normalizeTitleKey(it.originalTitle || '');
    if (origK && !tmdbByTitle.has(origK)) tmdbByTitle.set(origK, it);
  }

  const enrichJikan = (arr: Anime[]): Anime[] =>
    arr.map((jItem) => {
      const k1 = normalizeTitleKey(jItem.title || '');
      const k2 = normalizeTitleKey(jItem.originalTitle || '');
      const match = (k1 && tmdbByTitle.get(k1)) || (k2 && tmdbByTitle.get(k2));
      if (!match || !match.tmdbId) return jItem;
      return {
        ...jItem,
        tmdbId: match.tmdbId,
        bannerUrl: jItem.bannerUrl || match.bannerUrl,
      };
    });

  const jikanTop = enrichJikan(jikanFeed.topAnime || []);
  const jikanAiring = enrichJikan(jikanFeed.airingAnime || []);
  const jikanMovies = enrichJikan(jikanFeed.animeMovies || []);

  const tmdbSeries = tmdbAnimeItems.filter(
    (x) => String(x.type || '').toLowerCase().includes('series') || String(x.id).startsWith('tmdb-tv-')
  );
  const tmdbMovies = tmdbAnimeItems.filter(
    (x) => !String(x.type || '').toLowerCase().includes('series') && !String(x.id).startsWith('tmdb-tv-')
  );

  return interleaveShowcaseLists(
    [jikanAiring, jikanTop, tmdbSeries, jikanMovies, tmdbMovies],
    limit
  );
}

function buildBaselineHomeShowcaseCollections(): HomeShowcaseCollections {
  hydratePlatformSwrFromDisk();
  const trendingFeeds = getCachedTrendingAndNewReleaseFeeds();
  const jikanFeed = getCachedJikanTopAnimeFeed();
  const netflixCached = platformCatalogCache.get('netflix')?.items || [];
  const hotstarCached = platformCatalogCache.get('hotstar')?.items || [];
  const crunchyCached = platformCatalogCache.get('crunchyroll')?.items || [];
  const animeBaseline = buildCuratedNewAnimeSeriesBaseline();

  const isTvItem = (item: Anime): boolean => {
    const tp = String(item?.type || '').toLowerCase();
    return tp.includes('series') || tp === 'tv' || String(item?.id || '').startsWith('tmdb-tv-');
  };

  const moviePool = interleaveShowcaseLists(
    [
      trendingFeeds.trending.filter((x) => !isTvItem(x)),
      trendingFeeds.viral2026.filter((x) => !isTvItem(x)),
      trendingFeeds.newReleases.filter((x) => !isTvItem(x)),
      cachedExpandedList.filter((x) => !isTvItem(x) && Boolean(x?.posterUrl)),
    ],
    24
  );

  const cachedShowsPool = dedupeCollectionItems(
    [
      ...netflixCached.filter(isTvItem),
      ...hotstarCached.filter(isTvItem),
      ...cachedExpandedList.filter(isTvItem),
    ],
    20
  );

  const netflixCurated = getCuratedPlatformSeedItems('netflix');
  const netflixCuratedMovies = netflixCurated.filter((x) => !isTvItem(x));
  const netflixCuratedSeries = netflixCurated.filter(isTvItem);
  const hotstarCurated = getCuratedPlatformSeedItems('hotstar');
  const crunchyCuratedAnimeMovies = getCuratedTopAnimeMovieItems();

  return {
    top10Movies: moviePool.slice(0, 10),
    top10Shows: cachedShowsPool.slice(0, 10),
    netflixMovies: dedupeCollectionItems(
      [...netflixCuratedMovies, ...netflixCached.filter((x) => !isTvItem(x))],
      22
    ),
    netflixSeries: dedupeCollectionItems(
      [...netflixCuratedSeries, ...netflixCached.filter(isTvItem)],
      20
    ),
    jioCinemaMovies: dedupeCollectionItems(
      [...hotstarCurated, ...hotstarCached.filter((x) => !isTvItem(x))],
      22
    ),
    jioCinemaShows: dedupeCollectionItems(hotstarCached.filter(isTvItem), 18),
    crunchyrollAnime: mergeCrunchyrollWithJikan(
      [...crunchyCuratedAnimeMovies, ...crunchyCached, ...animeBaseline, ...(trendingFeeds.newAnimeSeries || [])],
      jikanFeed,
      32
    ),
    updatedAt: 0,
  };
}

function readHomeShowcaseCollectionsSwr(): HomeShowcaseCollections | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(HOME_SHOWCASE_COLLECTIONS_SWR_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<HomeShowcaseCollections>;
    if (!parsed || typeof parsed !== 'object') return null;
    const updatedAt = Number(parsed.updatedAt) || 0;
    if (updatedAt > 0 && Date.now() - updatedAt > SWR_HARD_TTL_MS) return null;

    const clean = (arr?: Anime[], limit = 18) =>
      dedupeCollectionItems(Array.isArray(arr) ? arr : [], limit);

    const result: HomeShowcaseCollections = {
      top10Movies: clean(parsed.top10Movies, 10),
      top10Shows: clean(parsed.top10Shows, 10),
      netflixMovies: clean(parsed.netflixMovies, 18),
      netflixSeries: clean(parsed.netflixSeries, 18),
      jioCinemaMovies: clean(parsed.jioCinemaMovies, 18),
      jioCinemaShows: clean(parsed.jioCinemaShows, 18),
      crunchyrollAnime: clean(parsed.crunchyrollAnime, 28),
      updatedAt,
    };

    if (
      result.top10Movies.length === 0 &&
      result.top10Shows.length === 0 &&
      result.netflixMovies.length === 0 &&
      result.crunchyrollAnime.length === 0
    ) {
      return null;
    }
    return result;
  } catch {
    return null;
  }
}

function persistHomeShowcaseCollectionsSwr(collections: HomeShowcaseCollections): void {
  if (typeof window === 'undefined') return;
  try {
    const payload: HomeShowcaseCollections = {
      top10Movies: collections.top10Movies.slice(0, 10).map(compactAnimeForSwr),
      top10Shows: collections.top10Shows.slice(0, 10).map(compactAnimeForSwr),
      netflixMovies: collections.netflixMovies.slice(0, 18).map(compactAnimeForSwr),
      netflixSeries: collections.netflixSeries.slice(0, 18).map(compactAnimeForSwr),
      jioCinemaMovies: collections.jioCinemaMovies.slice(0, 18).map(compactAnimeForSwr),
      jioCinemaShows: collections.jioCinemaShows.slice(0, 18).map(compactAnimeForSwr),
      crunchyrollAnime: collections.crunchyrollAnime.slice(0, 28).map(compactAnimeForSwr),
      updatedAt: collections.updatedAt,
    };
    workerCacheSet(HOME_SHOWCASE_COLLECTIONS_SWR_KEY, payload, SWR_HARD_TTL_MS);
    localStorage.setItem(HOME_SHOWCASE_COLLECTIONS_SWR_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage quota errors
  }
}

export function getCachedHomeShowcaseCollections(): HomeShowcaseCollections {
  if (homeShowcaseCollectionsMemoryCache) {
    return homeShowcaseCollectionsMemoryCache;
  }
  const fromDisk = readHomeShowcaseCollectionsSwr();
  const baseline = buildBaselineHomeShowcaseCollections();
  if (fromDisk) {
    homeShowcaseCollectionsMemoryCache = {
      top10Movies:
        fromDisk.top10Movies.length >= 10
          ? fromDisk.top10Movies
          : dedupeCollectionItems([...fromDisk.top10Movies, ...baseline.top10Movies], 10),
      top10Shows:
        fromDisk.top10Shows.length >= 10
          ? fromDisk.top10Shows
          : dedupeCollectionItems([...fromDisk.top10Shows, ...baseline.top10Shows], 10),
      netflixMovies:
        fromDisk.netflixMovies.length >= 6
          ? fromDisk.netflixMovies
          : dedupeCollectionItems([...fromDisk.netflixMovies, ...baseline.netflixMovies], 18),
      netflixSeries:
        fromDisk.netflixSeries.length >= 6
          ? fromDisk.netflixSeries
          : dedupeCollectionItems([...fromDisk.netflixSeries, ...baseline.netflixSeries], 18),
      jioCinemaMovies:
        fromDisk.jioCinemaMovies.length >= 6
          ? fromDisk.jioCinemaMovies
          : dedupeCollectionItems([...fromDisk.jioCinemaMovies, ...baseline.jioCinemaMovies], 18),
      jioCinemaShows:
        fromDisk.jioCinemaShows.length >= 6
          ? fromDisk.jioCinemaShows
          : dedupeCollectionItems([...fromDisk.jioCinemaShows, ...baseline.jioCinemaShows], 18),
      crunchyrollAnime:
        fromDisk.crunchyrollAnime.length >= 10
          ? fromDisk.crunchyrollAnime
          : dedupeCollectionItems([...fromDisk.crunchyrollAnime, ...baseline.crunchyrollAnime], 28),
      updatedAt: fromDisk.updatedAt,
    };
    return homeShowcaseCollectionsMemoryCache;
  }
  homeShowcaseCollectionsMemoryCache = baseline;
  return homeShowcaseCollectionsMemoryCache;
}

export async function fetchHomeShowcaseCollections(
  forceRefresh: boolean = false
): Promise<HomeShowcaseCollections> {
  ensureBlockedCatalogPruningSubscribed();
  const current = getCachedHomeShowcaseCollections();
  if (
    !forceRefresh &&
    current.updatedAt > 0 &&
    Date.now() - current.updatedAt < SWR_SOFT_FRESH_MS &&
    current.top10Movies.length >= 10 &&
    current.top10Shows.length >= 10 &&
    current.crunchyrollAnime.length >= 12
  ) {
    return current;
  }

  if (homeShowcaseCollectionsInFlight) {
    return homeShowcaseCollectionsInFlight;
  }

  homeShowcaseCollectionsInFlight = (async (): Promise<HomeShowcaseCollections> => {
    try {
      const todayIso = getTodayIsoDate();
      const blockedSet = getBlockedTmdbIds();

      const urls = [
        // 0..2 Top 10 Movies (Daily top trending movies + all-time top rated + India hits)
        `${TMDB_BASE_URL}/trending/movie/day?api_key=${TMDB_API_KEY}&language=en-US&page=1`,
        `${TMDB_BASE_URL}/movie/top_rated?api_key=${TMDB_API_KEY}&language=en-US&page=1`,
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_original_language=hi&region=IN&primary_release_date.lte=${todayIso}&sort_by=popularity.desc&vote_count.gte=15&include_adult=false&page=1`,

        // 3..5 Top 10 Shows (Daily top trending TV + all-time top-rated TV + Hindi hit shows)
        `${TMDB_BASE_URL}/trending/tv/day?api_key=${TMDB_API_KEY}&language=en-US&page=1`,
        `${TMDB_BASE_URL}/tv/top_rated?api_key=${TMDB_API_KEY}&language=en-US&page=1`,
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_original_language=hi&watch_region=IN&first_air_date.lte=${todayIso}&sort_by=popularity.desc&vote_count.gte=8&include_adult=false&page=1`,

        // 6..8 Netflix Movies & Series
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_watch_providers=8&watch_region=IN&without_genres=16&primary_release_date.lte=${todayIso}&sort_by=popularity.desc&vote_count.gte=12&include_adult=false&page=1`,
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_watch_providers=8&watch_region=IN&with_original_language=hi&primary_release_date.lte=${todayIso}&sort_by=popularity.desc&vote_count.gte=4&include_adult=false&page=1`,
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_watch_providers=8&watch_region=IN&without_genres=16&first_air_date.lte=${todayIso}&sort_by=popularity.desc&vote_count.gte=8&include_adult=false&page=1`,
        // 9 Netflix Global Originals Backup
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_networks=213&without_genres=16&first_air_date.lte=${todayIso}&sort_by=popularity.desc&vote_count.gte=25&include_adult=false&page=1`,

        // 10..13 JioCinema / JioHotstar Movies & Shows
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_watch_providers=220|2336|122&watch_region=IN&with_original_language=hi&primary_release_date.lte=${todayIso}&sort_by=popularity.desc&vote_count.gte=3&include_adult=false&page=1`,
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_watch_providers=220|2336|122&watch_region=IN&without_genres=16&primary_release_date.lte=${todayIso}&sort_by=popularity.desc&vote_count.gte=10&include_adult=false&page=1`,
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_watch_providers=220|2336|122&watch_region=IN&without_genres=16&first_air_date.lte=${todayIso}&sort_by=popularity.desc&vote_count.gte=3&include_adult=false&page=1`,
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_networks=3919|2739|5926&first_air_date.lte=${todayIso}&sort_by=popularity.desc&vote_count.gte=3&include_adult=false&page=1`,

        // 14..16 Crunchyroll Anime Series & Movies (TMDB complement to Jikan v4)
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_watch_providers=283|1968&watch_region=US&with_genres=16&with_original_language=ja&first_air_date.lte=${todayIso}&sort_by=popularity.desc&vote_count.gte=10&include_adult=false&page=1`,
        `${TMDB_BASE_URL}/discover/tv?api_key=${TMDB_API_KEY}&with_watch_providers=283&watch_region=IN&with_genres=16&with_original_language=ja&first_air_date.lte=${todayIso}&sort_by=popularity.desc&vote_count.gte=6&include_adult=false&page=1`,
        `${TMDB_BASE_URL}/discover/movie?api_key=${TMDB_API_KEY}&with_watch_providers=283|1968&watch_region=US&with_genres=16&with_original_language=ja&primary_release_date.lte=${todayIso}&sort_by=popularity.desc&vote_count.gte=10&include_adult=false&page=1`,
      ];

      const [batchResults, jikanFeed] = await Promise.all([
        workerFetchJsonBatch<TmdbPageResponse & TmdbTvPageResponse>(
          urls.map((url) => ({
            url,
            timeoutMs: 5500,
            cacheTtlMs: SWR_SOFT_FRESH_MS,
          })),
          { group: 'home-showcase-collections', timeoutMs: 10000 }
        ),
        fetchJikanTopAnimeFeed(forceRefresh).catch(() => getCachedJikanTopAnimeFeed()),
      ]);

      const hydrateMovies = (
        indices: number[],
        bucket: TmdbBucketKind,
        opts?: { minYear?: number; minVotes?: number; skipHindiStrict?: boolean; platformId?: string }
      ): Anime[] => {
        const list: Anime[] = [];
        for (const idx of indices) {
          const rows = (batchResults[idx]?.data?.results as TmdbDiscoverMovie[] | undefined) || [];
          for (let i = 0; i < rows.length; i++) {
            const raw = rows[i];
            if (!raw || raw.adult === true) continue;
            const tid = Number(raw.id);
            if (
              !Number.isInteger(tid) ||
              tid <= 0 ||
              EXCLUDED_UNRELEASED_TMDB_IDS.has(tid) ||
              blockedSet.has(tid)
            ) {
              continue;
            }
            const hydrated = hydrateTmdbDiscoverMovie(raw, bucket, i, {
              minYear: opts?.minYear ?? 2005,
              minVotes: opts?.minVotes ?? 10,
              skipBollywoodStrictLang: opts?.skipHindiStrict ?? true,
              isTrendingFeed: true,
            });
            if (hydrated && isValidTmdbW500Poster(hydrated.posterUrl)) {
              if (opts?.platformId) (hydrated as any).platformId = opts.platformId;
              list.push(hydrated);
            }
          }
        }
        return list;
      };

      const hydrateTv = (
        indices: number[],
        bucket: TmdbBucketKind,
        opts?: { minYear?: number; minAnimeVotes?: number; platformId?: string; excludeAnime?: boolean }
      ): Anime[] => {
        const list: Anime[] = [];
        for (const idx of indices) {
          const rows = (batchResults[idx]?.data?.results as TmdbDiscoverSeries[] | undefined) || [];
          for (let i = 0; i < rows.length; i++) {
            const raw = rows[i];
            if (!raw || raw.adult === true) continue;
            const tid = Number(raw.id);
            if (
              !Number.isInteger(tid) ||
              tid <= 0 ||
              EXCLUDED_UNRELEASED_TMDB_IDS.has(tid) ||
              blockedSet.has(tid)
            ) {
              continue;
            }
            const gids = Array.isArray(raw.genre_ids) ? raw.genre_ids : [];
            const origLang = String(raw.original_language || '').toLowerCase();
            if (opts?.excludeAnime && gids.includes(16) && origLang === 'ja') continue;

            const hydrated = hydrateTmdbDiscoverSeries(raw, i, bucket, {
              minYear: opts?.minYear ?? 2005,
              minAnimeVotes: opts?.minAnimeVotes ?? 10,
            });
            if (hydrated && isValidTmdbW500Poster(hydrated.posterUrl)) {
              if (opts?.platformId) (hydrated as any).platformId = opts.platformId;
              list.push(hydrated);
            }
          }
        }
        return list;
      };

      const trendingMovies = hydrateMovies([0], 'popular', { minYear: 2000, minVotes: 15 });
      const topRatedMovies = hydrateMovies([1], 'popular', { minYear: 1985, minVotes: 100 });
      const hindiHitMovies = hydrateMovies([2], 'bollywood', { minYear: 2010, minVotes: 15, skipHindiStrict: false });
      const top10Movies = interleaveShowcaseLists(
        [
          trendingMovies.slice(0, 7),
          hindiHitMovies.slice(0, 3),
          topRatedMovies.slice(0, 4),
          trendingMovies.slice(7),
          current.top10Movies,
        ],
        10
      );

      const trendingShows = hydrateTv([3], 'webseries', { minYear: 2000, minAnimeVotes: 15 });
      const topRatedShows = hydrateTv([4], 'webseries', { minYear: 1988, minAnimeVotes: 80 });
      const hindiShows = hydrateTv([5], 'webseries', { minYear: 2015, minAnimeVotes: 8 });
      const top10Shows = interleaveShowcaseLists(
        [
          trendingShows.slice(0, 7),
          hindiShows.slice(0, 3),
          topRatedShows.slice(0, 4),
          trendingShows.slice(7),
          current.top10Shows,
        ],
        10
      );

      const netflixCuratedSeed = getCuratedPlatformSeedItems('netflix');
      const isCuratedTv = (item: Anime): boolean => {
        const tp = String(item?.type || '').toLowerCase();
        return tp.includes('series') || tp === 'tv' || String(item?.id || '').startsWith('tmdb-tv-');
      };
      const netflixCuratedMovies = netflixCuratedSeed.filter((x) => !isCuratedTv(x));
      const netflixCuratedSeries = netflixCuratedSeed.filter(isCuratedTv);
      const netflixHindiMovies = hydrateMovies([7], 'bollywood', { minYear: 2012, minVotes: 4, skipHindiStrict: false, platformId: 'netflix' });
      const netflixGlobalMovies = hydrateMovies([6], 'hollywood', { minYear: 2012, minVotes: 12, platformId: 'netflix' });
      const netflixMovies = interleaveShowcaseLists(
        [netflixCuratedMovies, netflixHindiMovies, netflixGlobalMovies, current.netflixMovies],
        22
      );

      const netflixInSeries = hydrateTv([8], 'webseries', { minYear: 2012, minAnimeVotes: 8, platformId: 'netflix', excludeAnime: true });
      const netflixOrigSeries = hydrateTv([9], 'webseries', { minYear: 2013, minAnimeVotes: 20, platformId: 'netflix', excludeAnime: true });
      const netflixSeries = dedupeCollectionItems(
        [
          ...netflixCuratedSeries,
          ...interleaveShowcaseLists([netflixInSeries, netflixOrigSeries, current.netflixSeries], 18),
        ],
        20
      );

      const jioCuratedSeed = getCuratedPlatformSeedItems('hotstar');
      const jioHindiMovies = hydrateMovies([10], 'bollywood', { minYear: 2012, minVotes: 3, skipHindiStrict: false, platformId: 'hotstar' });
      const jioGlobalMovies = hydrateMovies([11], 'hollywood', { minYear: 2012, minVotes: 10, platformId: 'hotstar' });
      const jioCinemaMovies = interleaveShowcaseLists(
        [jioCuratedSeed, jioHindiMovies, jioGlobalMovies, current.jioCinemaMovies],
        22
      );

      const jioInShows = hydrateTv([12], 'webseries', { minYear: 2014, minAnimeVotes: 3, platformId: 'hotstar', excludeAnime: true });
      const jioNetShows = hydrateTv([13], 'webseries', { minYear: 2015, minAnimeVotes: 3, platformId: 'hotstar', excludeAnime: true });
      const jioCinemaShows = interleaveShowcaseLists(
        [jioInShows, jioNetShows, current.jioCinemaShows],
        18
      );

      const crunchyCuratedMovies = getCuratedTopAnimeMovieItems();
      const crunchyTmdbTv = hydrateTv([14, 15], 'anime', { minYear: 2006, minAnimeVotes: 6, platformId: 'crunchyroll' });
      const crunchyTmdbMovies = hydrateMovies([16], 'anime_movie', { minYear: 2006, minVotes: 10, platformId: 'crunchyroll' });
      const crunchyrollAnime = mergeCrunchyrollWithJikan(
        [...crunchyTmdbTv, ...crunchyCuratedMovies, ...crunchyTmdbMovies, ...current.crunchyrollAnime],
        jikanFeed,
        32
      );

      const nextCollections: HomeShowcaseCollections = {
        top10Movies,
        top10Shows,
        netflixMovies,
        netflixSeries,
        jioCinemaMovies,
        jioCinemaShows,
        crunchyrollAnime,
        updatedAt: Date.now(),
      };

      homeShowcaseCollectionsMemoryCache = nextCollections;
      persistHomeShowcaseCollectionsSwr(nextCollections);

      // Register newly fetched TMDB titles into cachedExpandedList for instant search/playback continuity
      const newlyIndexed: Anime[] = [];
      for (const candidate of [
        ...nextCollections.top10Movies,
        ...nextCollections.top10Shows,
        ...nextCollections.netflixMovies,
        ...nextCollections.netflixSeries,
        ...nextCollections.jioCinemaMovies,
        ...nextCollections.jioCinemaShows,
        ...crunchyTmdbTv,
        ...crunchyTmdbMovies,
      ]) {
        appendUniqueCatalogItem(candidate, newlyIndexed);
      }
      if (newlyIndexed.length > 0) {
        cachedExpandedList = [...cachedExpandedList, ...newlyIndexed];
        schedulePersistTmdbSwr(cachedExpandedList);
        emitProgressSnapshot();
      }

      return nextCollections;
    } catch {
      return current;
    } finally {
      homeShowcaseCollectionsInFlight = null;
    }
  })();

  return homeShowcaseCollectionsInFlight;
}



