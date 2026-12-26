import { Anime, BannerItem } from '../types';
import {
  HERO_BANNER_ORDER_MAP,
  isHeroSpotlightTmdbId,
  isTrendingNewReleaseTmdbId,
} from '../data/heroSpotlightMoviesCatalog';
import {
  STANDOUT_HERO_ORDER_MAP,
  getImmediateStandoutFeaturedCatalog,
  isStandoutFeaturedTmdbId,
} from './standoutFeaturedService';
import { TOP_ANIME_MOVIE_HERO_TMDB_IDS } from '../data/platformTopMoviesAndAnimeCatalog';
import { isMalformedJsonFragmentTitle } from '../utils/bulkImportParser';
import { normalizeCloudImageUrl } from './googleDriveAssetService';
import { isBrokenOrGenericPoster, isShinChanOrCartoonCuratedItem } from './tmdbService';
import { isInternetArchiveAutoPostItem } from './blockedMoviesService';

export const HERO_TOMBSTONE_DOC_PREFIX = '__hero_tombstone_';
export const LOCAL_HERO_TOMBSTONES_KEY = 'anivora_hero_banner_tombstones_v2';
export const HERO_BANNERS_CACHE_KEY = 'anivora_hero_banners_cache_v10';

export interface HeroBannerTombstone {
  id: string;
  targetIds: string[];
  animeIds: string[];
  tmdbIds: number[];
  normalizedTitles: string[];
  deletedAt: number;
}

export interface UnifiedHeroBannerRecord extends BannerItem {
  _docId?: string;
  tmdbId?: number;
  posterUrl?: string;
  category?: string;
  type?: 'TV Series' | 'Movie' | 'OVA' | 'Special';
  rating?: number;
  releaseYear?: number;
  sourceKind: 'custom' | 'default';
}

export interface UnifiedHeroSlideEntry {
  slideAnime: Anime;
  bannerRecord: UnifiedHeroBannerRecord;
  sourceKind: 'custom' | 'default';
}

export interface HeroCarouselFilterCallbacks {
  hasPlayableDirectStream: (item: any) => boolean;
  isUnreleasedPlaceholderMovie: (item: any) => boolean;
  isYoutubeOnlyCatalogItem: (item: any) => boolean;
  isEmptyPosterOrSeedDoc: (docId?: string, data?: Record<string, any> | null) => boolean;
  isStrictAnimeItem: (item: any) => boolean;
}

const LEGACY_BROKEN_IMAGE_MAP: Record<string, string> = {
  'https://image.tmdb.org/t/p/w1280/vL5LR6WdxWPjCFRFRbv33vjRjVO.jpg': '',
  'https://image.tmdb.org/t/p/w500/39wmItE2ABvSI9DByE2UZyWv9XD.jpg': '',
  'https://image.tmdb.org/t/p/w1280/dIWwSc1XToW2hYfq6tODf9WrRIU.jpg': '',
  'https://image.tmdb.org/t/p/w500/q719jXXEzOoYaps6babgKnONLqX.jpg': '',
  'https://image.tmdb.org/t/p/w500/eWWaw1wK4vDqE8q80uXnC71N7e4.jpg': '',
  'https://image.tmdb.org/t/p/w500/cMD9YW11oyAYhKHiGIWFUdG2Ofj.jpg': '',
  'https://image.tmdb.org/t/p/w500/49n5s0ImszYzBPb8JPIfbXD49n5.jpg': '',
};

export function normalizeHeroTitleKey(title?: string | null): string {
  if (!title || typeof title !== 'string') return '';
  return title
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

function normalizeStringArray(values: unknown[]): string[] {
  const out = new Set<string>();
  for (const v of values) {
    const clean = String(v || '').trim();
    if (clean) out.add(clean);
  }
  return Array.from(out);
}

function normalizeTmdbArray(values: unknown[]): number[] {
  const out = new Set<number>();
  for (const v of values) {
    const n = Number(v);
    if (Number.isInteger(n) && n > 0) out.add(n);
  }
  return Array.from(out);
}

export function isHeroTombstoneDocId(docId?: string | null): boolean {
  return String(docId || '').trim().startsWith(HERO_TOMBSTONE_DOC_PREFIX);
}

export function buildHeroTombstoneDocId(target: {
  id?: string;
  _docId?: string;
  animeId?: string;
  tmdbId?: number;
  title?: string;
}): string {
  const tmdbNum = Number(target.tmdbId) || 0;
  const normTitle = normalizeHeroTitleKey(target.title);
  const rawBase =
    (tmdbNum > 0 ? `tmdb_${tmdbNum}` : '') ||
    String(target.animeId || target.id || target._docId || '').trim() ||
    normTitle ||
    String(Date.now());
  const safeSuffix = rawBase
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120);
  return `${HERO_TOMBSTONE_DOC_PREFIX}${safeSuffix || Date.now()}`;
}

export function createHeroTombstoneFromTarget(target: {
  id?: string;
  _docId?: string;
  animeId?: string;
  tmdbId?: number;
  title?: string;
}): HeroBannerTombstone {
  const docId = buildHeroTombstoneDocId(target);
  const normTitle = normalizeHeroTitleKey(target.title);
  return {
    id: docId,
    targetIds: normalizeStringArray([target.id, target._docId]),
    animeIds: normalizeStringArray([target.animeId]),
    tmdbIds: normalizeTmdbArray([target.tmdbId]),
    normalizedTitles: normalizeStringArray([normTitle]),
    deletedAt: Date.now(),
  };
}

export function parseHeroTombstoneDoc(docId: string, raw: any): HeroBannerTombstone | null {
  if (!raw || typeof raw !== 'object') return null;
  const isTombstone =
    raw.isTombstone === true || raw.deleted === true || isHeroTombstoneDocId(docId);
  if (!isTombstone) return null;

  const normTitle = normalizeHeroTitleKey(raw.normalizedTitle || raw.targetTitle || raw.title);
  const tomb: HeroBannerTombstone = {
    id: String(docId || raw.id || buildHeroTombstoneDocId(raw)).trim(),
    targetIds: normalizeStringArray([
      ...(Array.isArray(raw.targetIds) ? raw.targetIds : []),
      raw.targetBannerId,
      raw.targetDocId,
      !isHeroTombstoneDocId(raw.id) ? raw.id : '',
    ]),
    animeIds: normalizeStringArray([
      ...(Array.isArray(raw.animeIds) ? raw.animeIds : []),
      raw.targetAnimeId,
      raw.animeId,
    ]),
    tmdbIds: normalizeTmdbArray([
      ...(Array.isArray(raw.tmdbIds) ? raw.tmdbIds : []),
      raw.targetTmdbId,
      raw.tmdbId,
    ]),
    normalizedTitles: normalizeStringArray([
      ...(Array.isArray(raw.normalizedTitles) ? raw.normalizedTitles : []),
      normTitle,
    ]),
    deletedAt: Number(raw.deletedAt || raw.updatedAt) || Date.now(),
  };

  if (
    tomb.targetIds.length === 0 &&
    tomb.animeIds.length === 0 &&
    tomb.tmdbIds.length === 0 &&
    tomb.normalizedTitles.length === 0
  ) {
    return null;
  }
  return tomb;
}

export function readHeroBannerTombstones(): HeroBannerTombstone[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(LOCAL_HERO_TOMBSTONES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((entry) => parseHeroTombstoneDoc(String(entry?.id || ''), { ...entry, isTombstone: true }))
      .filter((x): x is HeroBannerTombstone => Boolean(x));
  } catch {
    return [];
  }
}

export function writeHeroBannerTombstones(list: HeroBannerTombstone[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(LOCAL_HERO_TOMBSTONES_KEY, JSON.stringify(list));
  } catch {
    // ignore storage quota errors
  }
}

function mergeTombstonePair(a: HeroBannerTombstone, b: HeroBannerTombstone): HeroBannerTombstone {
  return {
    id: a.id || b.id,
    targetIds: normalizeStringArray([...a.targetIds, ...b.targetIds]),
    animeIds: normalizeStringArray([...a.animeIds, ...b.animeIds]),
    tmdbIds: normalizeTmdbArray([...a.tmdbIds, ...b.tmdbIds]),
    normalizedTitles: normalizeStringArray([...a.normalizedTitles, ...b.normalizedTitles]),
    deletedAt: Math.max(a.deletedAt || 0, b.deletedAt || 0),
  };
}

export function upsertHeroBannerTombstones(incoming: HeroBannerTombstone[]): HeroBannerTombstone[] {
  const map = new Map<string, HeroBannerTombstone>();
  for (const existing of readHeroBannerTombstones()) {
    map.set(existing.id, existing);
  }
  for (const item of incoming) {
    if (!item?.id) continue;
    const prev = map.get(item.id);
    map.set(item.id, prev ? mergeTombstonePair(prev, item) : item);
  }
  const merged = Array.from(map.values());
  writeHeroBannerTombstones(merged);
  return merged;
}

export function removeTombstonesMatchingBanner(target: {
  id?: string;
  _docId?: string;
  animeId?: string;
  tmdbId?: number;
  title?: string;
}): HeroBannerTombstone[] {
  const id = String(target.id || '').trim();
  const docId = String(target._docId || '').trim();
  const animeId = String(target.animeId || '').trim();
  const tmdbId = Number(target.tmdbId) || 0;
  const normTitle = normalizeHeroTitleKey(target.title);

  const next = readHeroBannerTombstones().filter((t) => {
    const idMatch = (id && t.targetIds.includes(id)) || (docId && t.targetIds.includes(docId));
    const animeMatch = animeId && t.animeIds.includes(animeId);
    const tmdbMatch = tmdbId > 0 && t.tmdbIds.includes(tmdbId);
    const titleMatch = normTitle && t.normalizedTitles.includes(normTitle);
    return !(idMatch || animeMatch || tmdbMatch || titleMatch);
  });
  writeHeroBannerTombstones(next);
  return next;
}

export function clearHeroBannerTombstones(): void {
  writeHeroBannerTombstones([]);
}

export function isHeroBannerTombstoned(
  item: any,
  tombstones?: HeroBannerTombstone[],
  legacyDeletedIds?: Set<string>
): boolean {
  if (!item) return true;
  const list = tombstones ?? readHeroBannerTombstones();
  const itemId = String(item.id || '').trim();
  const itemDocId = String(item._docId || '').trim();
  const itemAnimeId = String(item.animeId || '').trim();
  const itemTmdbId = Number(item.tmdbId) || 0;
  const normTitle = normalizeHeroTitleKey(item.title || item.originalTitle || item.name);

  if (legacyDeletedIds && legacyDeletedIds.size > 0) {
    if (itemId && legacyDeletedIds.has(itemId)) return true;
    if (itemDocId && legacyDeletedIds.has(itemDocId)) return true;
    if (itemAnimeId && legacyDeletedIds.has(itemAnimeId)) return true;
  }

  for (const t of list) {
    if (itemId && (t.targetIds.includes(itemId) || t.animeIds.includes(itemId))) return true;
    if (itemDocId && t.targetIds.includes(itemDocId)) return true;
    if (itemAnimeId && (t.animeIds.includes(itemAnimeId) || t.targetIds.includes(itemAnimeId))) return true;
    if (itemTmdbId > 0 && t.tmdbIds.includes(itemTmdbId)) return true;
    if (normTitle && t.normalizedTitles.includes(normTitle)) return true;
  }
  return false;
}

export function resolveValidHeroImageUrl(
  url?: string | null,
  title?: string,
  tmdbSize: 'w1280' | 'w780' = 'w1280'
): string {
  if (!url || typeof url !== 'string') return '';
  let trimmed = url.trim();
  if (!trimmed || trimmed === 'null' || trimmed === 'undefined' || trimmed === 'N/A') return '';
  if (trimmed.startsWith('/src/') || trimmed.startsWith('/assets/')) {
    return '';
  }
  if (trimmed.startsWith('/')) {
    trimmed = `https://image.tmdb.org/t/p/${tmdbSize}${trimmed}`;
  } else if (trimmed.startsWith('http://')) {
    trimmed = trimmed.replace(/^http:\/\//i, 'https://');
  }
  const mapped =
    LEGACY_BROKEN_IMAGE_MAP[trimmed] !== undefined ? LEGACY_BROKEN_IMAGE_MAP[trimmed] : trimmed;
  if (!mapped || !/^https?:\/\//i.test(mapped) || isBrokenOrGenericPoster(mapped, title)) return '';
  const downscaled =
    tmdbSize === 'w780' && mapped.includes('image.tmdb.org/t/p/')
      ? mapped.replace(/\/t\/p\/(?:w1280|original)\//i, '/t/p/w780/')
      : mapped;
  return normalizeCloudImageUrl(downscaled, tmdbSize === 'w1280' ? 1280 : 780);
}

export function resolveHeroSlideImages(item: any, overrideImageUrl?: string): {
  bannerUrl: string;
  posterUrl: string;
} {
  const title = item?.title || '';
  const bannerCandidates = [
    overrideImageUrl,
    item?.backdrop,
    item?.backdropUrl,
    item?.backdrop_path,
    item?.bannerUrl,
  ];
  const posterCandidates = [
    item?.poster,
    item?.posterUrl,
    item?.poster_url,
    item?.poster_path,
    item?.thumbnail,
  ];

  let bannerUrl = '';
  for (const raw of bannerCandidates) {
    const resolved = resolveValidHeroImageUrl(raw, title, 'w780');
    if (resolved) {
      bannerUrl = resolved;
      break;
    }
  }

  let posterUrl = '';
  for (const raw of posterCandidates) {
    const resolved = resolveValidHeroImageUrl(raw, title, 'w780');
    if (resolved) {
      posterUrl = resolved;
      break;
    }
  }

  if (!bannerUrl && posterUrl) bannerUrl = posterUrl;
  if (!posterUrl && bannerUrl) posterUrl = bannerUrl;
  return { bannerUrl, posterUrl };
}

export function buildUnifiedDefaultBannerId(item: Pick<Anime, 'id' | 'tmdbId'>): string {
  const tid = Number(item.tmdbId) || 0;
  if (tid > 0) return `hero-tmdb-${tid}`;
  return `hero-auto-${String(item.id || '').replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

export function resolveUnifiedHeroCarousel(params: {
  customBanners: BannerItem[];
  animeList: Anime[];
  expandedItems: Anime[];
  tombstones?: HeroBannerTombstone[];
  legacyDeletedIds?: Set<string>;
  blockedMovieIds: ReadonlySet<string>;
  blockedTmdbIds: ReadonlySet<number>;
  filters: HeroCarouselFilterCallbacks;
}): {
  allEntries: UnifiedHeroSlideEntry[];
  activeSlides: Anime[];
} {
  const {
    customBanners,
    animeList,
    expandedItems,
    tombstones = readHeroBannerTombstones(),
    legacyDeletedIds,
    blockedMovieIds,
    blockedTmdbIds,
    filters,
  } = params;

  const standoutItems = getImmediateStandoutFeaturedCatalog();
  const lookupById = new Map<string, Anime>();
  const lookupByTmdb = new Map<number, Anime>();
  for (const a of standoutItems) {
    if (a?.id && !lookupById.has(a.id)) lookupById.set(a.id, a);
    const tid = Number(a?.tmdbId) || 0;
    if (tid > 0 && !lookupByTmdb.has(tid)) lookupByTmdb.set(tid, a);
  }
  for (const a of animeList) {
    if (a?.id && !lookupById.has(a.id)) lookupById.set(a.id, a);
    const tid = Number(a?.tmdbId) || 0;
    if (tid > 0 && !lookupByTmdb.has(tid)) lookupByTmdb.set(tid, a);
  }
  for (const a of expandedItems) {
    if (a?.id && !lookupById.has(a.id)) lookupById.set(a.id, a);
    const tid = Number(a?.tmdbId) || 0;
    if (tid > 0 && !lookupByTmdb.has(tid)) lookupByTmdb.set(tid, a);
  }

  const isBlockedHeroItem = (entry: any): boolean => {
    if (!entry) return true;
    if (isInternetArchiveAutoPostItem(entry)) return true;
    const normId = String(entry.id || '').trim().toLowerCase();
    if (normId && blockedMovieIds.has(normId)) return true;
    const tid = Number(entry.tmdbId);
    if (Number.isInteger(tid) && tid > 0 && blockedTmdbIds.has(tid)) return true;
    return false;
  };

  const isExcludedLegacyShow = (entry: any): boolean => {
    if (isBlockedHeroItem(entry)) return true;
    if (isMalformedJsonFragmentTitle(entry?.title || entry?.name || entry?.id)) return true;
    if (filters.isUnreleasedPlaceholderMovie(entry)) return true;
    const tid = Number(entry?.tmdbId) || 0;
    if (tid === 15065 || tid === 130754 || Boolean(entry?.isBiggBossShow)) return true;
    const combined = `${entry?.id || ''} ${entry?.title || ''} ${entry?.originalTitle || ''} ${entry?.name || ''} ${entry?.category || ''} ${entry?.badge || ''} ${entry?.subtitle || ''} ${entry?.tagline || ''} ${entry?.bannerUrl || ''} ${entry?.posterUrl || ''}`.toLowerCase();
    return (
      combined.includes('bigg boss') ||
      combined.includes('bigg-boss') ||
      combined.includes('biggboss') ||
      combined.includes('bigg_boss')
    );
  };

  const isAnimeExcludedFromHomeHero = (entry: any): boolean =>
    Boolean(entry) && (filters.isStrictAnimeItem(entry) || isShinChanOrCartoonCuratedItem(entry));

  const isDeletedOrExcluded = (entry: any): boolean =>
    isExcludedLegacyShow(entry) ||
    isHeroBannerTombstoned(entry, tombstones, legacyDeletedIds);

  const allEntries: UnifiedHeroSlideEntry[] = [];
  const seenResolvedIds = new Set<string>();
  const seenTmdbIds = new Set<number>();
  const seenNormTitles = new Set<string>();

  const registerSeen = (entry: { id?: string; animeId?: string; tmdbId?: number; title?: string }) => {
    if (entry.id) seenResolvedIds.add(entry.id);
    if (entry.animeId) seenResolvedIds.add(entry.animeId);
    const tid = Number(entry.tmdbId) || 0;
    if (tid > 0) seenTmdbIds.add(tid);
    const norm = normalizeHeroTitleKey(entry.title);
    if (norm) seenNormTitles.add(norm);
  };

  const alreadyIncluded = (entry: { id?: string; animeId?: string; tmdbId?: number; title?: string }): boolean => {
    if (entry.id && seenResolvedIds.has(entry.id)) return true;
    if (entry.animeId && seenResolvedIds.has(entry.animeId)) return true;
    const tid = Number(entry.tmdbId) || 0;
    if (tid > 0 && seenTmdbIds.has(tid)) return true;
    const norm = normalizeHeroTitleKey(entry.title);
    if (norm && seenNormTitles.has(norm)) return true;
    return false;
  };

  // 1. Admin-curated / persisted Hero Banners (including inactive ones so Admin can re-enable them)
  const orderedCustom = [...customBanners].sort(
    (a, b) => (Number(a.order) || 1) - (Number(b.order) || 1)
  );
  let activeCustomCount = 0;
  for (const b of orderedCustom) {
    if (!b || (b as any).deleted === true || (b as any).isTombstone === true) continue;
    if (isDeletedOrExcluded(b)) continue;

    const extra = b as any;
    const bannerTmdbId = Number(extra.tmdbId) || 0;
    const linked =
      (b.animeId ? lookupById.get(b.animeId) : undefined) ||
      (bannerTmdbId > 0 ? lookupByTmdb.get(bannerTmdbId) : undefined);

    if (isAnimeExcludedFromHomeHero(linked) || isAnimeExcludedFromHomeHero(b)) continue;

    const resolvedId = linked?.id || b.animeId || b.id;
    const resolvedTmdbId = linked?.tmdbId || (bannerTmdbId > 0 ? bannerTmdbId : undefined);
    const resolvedTitle = b.title || linked?.title || 'Featured Release';

    if (
      alreadyIncluded({
        id: resolvedId,
        animeId: b.animeId,
        tmdbId: resolvedTmdbId,
        title: resolvedTitle,
      })
    ) {
      continue;
    }

    const { bannerUrl, posterUrl } = resolveHeroSlideImages(
      {
        ...(linked || {}),
        posterUrl: extra.posterUrl || linked?.posterUrl || b.imageUrl,
        bannerUrl: b.imageUrl || linked?.bannerUrl,
        title: resolvedTitle,
      },
      b.imageUrl
    );
    if (!bannerUrl && !posterUrl) continue;

    const resolvedType: Anime['type'] =
      linked?.type ||
      (extra.type === 'Movie' || extra.type === 'TV Series' ? extra.type : 'Movie');

    const slideAnime: Anime = {
      ...(linked || {}),
      id: resolvedId,
      tmdbId: resolvedTmdbId,
      title: resolvedTitle,
      description: b.description || linked?.description || 'Featured highlight curated by AniVora.',
      posterUrl: posterUrl || bannerUrl,
      bannerUrl: bannerUrl || posterUrl,
      poster_path: linked?.poster_path,
      rating: Number(extra.rating) || linked?.rating || 8.4,
      releaseYear: Number(extra.year || extra.releaseYear) || linked?.releaseYear || 2026,
      genres: linked?.genres || (Array.isArray(extra.genres) ? extra.genres : ['Featured']),
      category: linked?.category || extra.category || 'Featured',
      originalLanguage: linked?.originalLanguage || extra.originalLanguage,
      totalSeasons: linked?.totalSeasons || 1,
      totalEpisodes: linked?.totalEpisodes || (resolvedType === 'Movie' ? 1 : 12),
      type: resolvedType,
      videoUrl: linked?.videoUrl || '',
      servers: linked?.servers,
      streamType: linked?.streamType,
      duration: linked?.duration,
      durationSeconds: linked?.durationSeconds,
      isFeatured: true,
      published: true,
    };

    registerSeen({
      id: resolvedId,
      animeId: b.animeId,
      tmdbId: resolvedTmdbId,
      title: resolvedTitle,
    });

    if (b.active !== false && activeCustomCount < 20) {
      activeCustomCount += 1;
    }

    allEntries.push({
      sourceKind: 'custom',
      slideAnime,
      bannerRecord: {
        ...b,
        id: b.id,
        animeId: b.animeId || resolvedId,
        title: resolvedTitle,
        description: slideAnime.description,
        imageUrl: bannerUrl || posterUrl,
        posterUrl: posterUrl || bannerUrl,
        tmdbId: resolvedTmdbId,
        category: slideAnime.category,
        type: resolvedType,
        rating: slideAnime.rating,
        releaseYear: slideAnime.releaseYear,
        active: b.active !== false,
        order: Number(b.order) || allEntries.length + 1,
        sourceKind: 'custom',
      },
    });
  }

  // Track active slide count separately from deactivated custom banners
  let currentActiveCount = allEntries.filter((e) => e.bannerRecord.active !== false).length;
  const pushDefaultSlide = (item: Anime) => {
    const { bannerUrl, posterUrl } = resolveHeroSlideImages(item);
    if (!bannerUrl && !posterUrl) return;
    const defaultId = buildUnifiedDefaultBannerId(item);
    const slideAnime: Anime = {
      ...item,
      bannerUrl: bannerUrl || posterUrl,
      posterUrl: posterUrl || bannerUrl,
      isFeatured: true,
    };
    registerSeen({
      id: item.id,
      animeId: item.id,
      tmdbId: item.tmdbId,
      title: item.title,
    });
    currentActiveCount += 1;
    allEntries.push({
      sourceKind: 'default',
      slideAnime,
      bannerRecord: {
        id: defaultId,
        animeId: item.id,
        title: item.title,
        description: item.description,
        imageUrl: bannerUrl || posterUrl,
        posterUrl: posterUrl || bannerUrl,
        tmdbId: item.tmdbId,
        category: item.category,
        type: item.type || 'Movie',
        rating: item.rating,
        releaseYear: item.releaseYear,
        active: true,
        order: allEntries.length + 1,
        sourceKind: 'default',
      },
    });
  };

  // 1.5. Flagship Standout Featured & Hero Spotlight titles (deduplicated & respecting tombstones)
  const spotlightBannerCandidates: Array<{ item: Anime; order: number }> = [];
  const seenSpotlightTmdb = new Set<number>();
  const spotlightSourcePool = [...standoutItems, ...expandedItems, ...animeList];
  for (const item of spotlightSourcePool) {
    if (!item?.id) continue;
    const tid = Number(item.tmdbId) || 0;
    const standoutOrder = STANDOUT_HERO_ORDER_MAP.get(tid);
    const spotlightOrder = HERO_BANNER_ORDER_MAP.get(tid);
    const bannerOrder =
      standoutOrder !== undefined && spotlightOrder !== undefined
        ? Math.min(standoutOrder * 2 - 1, spotlightOrder * 2)
        : standoutOrder !== undefined
          ? standoutOrder * 2 - 1
          : spotlightOrder !== undefined
            ? spotlightOrder * 2
            : undefined;
    if (bannerOrder === undefined || seenSpotlightTmdb.has(tid)) continue;
    if (
      isDeletedOrExcluded(item) ||
      isAnimeExcludedFromHomeHero(item) ||
      filters.isEmptyPosterOrSeedDoc(item?.id, item as any) ||
      filters.isYoutubeOnlyCatalogItem(item)
    ) {
      continue;
    }
    if (alreadyIncluded({ id: item.id, tmdbId: tid, title: item.title })) continue;
    const { bannerUrl, posterUrl } = resolveHeroSlideImages(item);
    if (!bannerUrl && !posterUrl) continue;
    seenSpotlightTmdb.add(tid);
    spotlightBannerCandidates.push({
      item: { ...item, bannerUrl, posterUrl, isFeatured: true },
      order: bannerOrder,
    });
  }
  spotlightBannerCandidates.sort((a, b) => a.order - b.order);
  for (const entry of spotlightBannerCandidates) {
    pushDefaultSlide(entry.item);
  }

  const targetActiveSlides = Math.max(
    18,
    Math.min(24, Math.max(activeCustomCount, Math.min(22, currentActiveCount)))
  );

  // 2. Top verified blockbusters & Standout Featured titles
  const currentYear = new Date().getFullYear();
  const recentExpandedPool = expandedItems
    .filter((it) => {
      if (
        Boolean((it as any)?.isStandoutFeaturedTitle) ||
        isStandoutFeaturedTmdbId(it?.tmdbId) ||
        Boolean((it as any)?.isHeroSpotlightMovie) ||
        isHeroSpotlightTmdbId(it?.tmdbId) ||
        Boolean((it as any)?.isTrendingNewRelease) ||
        isTrendingNewReleaseTmdbId(it?.tmdbId) ||
        TOP_ANIME_MOVIE_HERO_TMDB_IDS.has(Number(it?.tmdbId) || 0)
      ) {
        return true;
      }
      const y = Number(it?.releaseYear) || 0;
      return y >= 2023 && y <= currentYear;
    })
    .sort((a, b) => (Number(b.releaseYear) || 0) - (Number(a.releaseYear) || 0));

  const heroCandidatePool =
    animeList.length > 0
      ? [...standoutItems, ...animeList, ...recentExpandedPool.slice(0, 80)]
      : [...standoutItems, ...recentExpandedPool.slice(0, 100)];

  const seenCandidateIds = new Set<string>();
  const heroBlockbusterKeywords = [
    'naruto',
    'dhurandhar',
    'chhaava',
    'avatar: fire and ash',
    'pushpa 2',
    'fantastic 4',
    'thunderbolts',
    'superman',
    'mission: impossible',
    'f1',
    'jurassic world rebirth',
    'deadpool',
    'saiyaara',
    'war 2',
    'kalki',
    'ballerina',
    'final destination bloodlines',
    'kill',
    'devara',
    'coolie',
    'maharaja',
    'lucky baskhar',
    'jawan',
    'animal',
    'stree 2',
    'mufasa',
    'moana 2',
    'solo leveling',
    'squid game',
    'bhool bhulaiyaa 3',
    'singham again',
    'dragon',
  ];

  const blockbusterCandidates: Array<{
    item: Anime;
    score: number;
    bucket: 'hollywood' | 'bollywood' | 'other';
  }> = [];

  for (const item of heroCandidatePool) {
    if (!item?.id || seenCandidateIds.has(item.id)) continue;
    seenCandidateIds.add(item.id);
    if (
      isDeletedOrExcluded(item) ||
      isAnimeExcludedFromHomeHero(item) ||
      filters.isEmptyPosterOrSeedDoc(item?.id, item as any) ||
      filters.isYoutubeOnlyCatalogItem(item)
    ) {
      continue;
    }
    const tid = Number(item.tmdbId) || 0;
    if (alreadyIncluded({ id: item.id, tmdbId: tid, title: item.title })) continue;

    const isSpotlight =
      Boolean((item as any)?.isStandoutFeaturedTitle) ||
      isStandoutFeaturedTmdbId(tid) ||
      Boolean((item as any)?.isHeroSpotlightMovie) ||
      isHeroSpotlightTmdbId(tid) ||
      Boolean((item as any)?.isTrendingNewRelease) ||
      isTrendingNewReleaseTmdbId(tid) ||
      TOP_ANIME_MOVIE_HERO_TMDB_IDS.has(tid);
    const year = Number(item.releaseYear) || 0;
    if (!isSpotlight && (year <= 0 || year < 2024 || year > currentYear)) continue;

    const { bannerUrl, posterUrl } = resolveHeroSlideImages(item);
    if (!bannerUrl && !posterUrl) continue;

    const hasDirect = filters.hasPlayableDirectStream(item);
    const rating = Number(item.rating) || 6.5;
    const hasDistinctHdBackdrop = Boolean(bannerUrl && posterUrl && bannerUrl !== posterUrl);
    const titleLower = String(item.title || item.originalTitle || '').toLowerCase();
    const isHeroBlockbuster = heroBlockbusterKeywords.some((kw) => titleLower.includes(kw));
    const recencyBonus = year >= 2026 ? 180 : year >= 2025 ? 145 : 100;
    const popBoost = Math.min(45, (Number((item as any)?.tmdbPopularity) || 0) * 0.25);
    const score =
      (hasDirect ? 160 : 0) +
      (isHeroBlockbuster ? 150 : 0) +
      (item.isFeatured ? 25 : 0) +
      (hasDistinctHdBackdrop ? 25 : 0) +
      recencyBonus +
      popBoost +
      rating * 8;

    const cat = String(item.category || '').toLowerCase();
    const lang = String(item.originalLanguage || '').toLowerCase();
    const bucket: 'hollywood' | 'bollywood' | 'other' =
      cat.includes('bollywood') || lang === 'hi'
        ? 'bollywood'
        : cat.includes('hollywood') || lang === 'en'
          ? 'hollywood'
          : 'other';

    blockbusterCandidates.push({
      item: { ...item, bannerUrl, posterUrl, isFeatured: true },
      score,
      bucket,
    });
  }

  blockbusterCandidates.sort((a, b) => b.score - a.score);
  const hollywoodPool = blockbusterCandidates.filter((c) => c.bucket === 'hollywood');
  const bollywoodPool = blockbusterCandidates.filter((c) => c.bucket === 'bollywood');
  const otherPool = blockbusterCandidates.filter((c) => c.bucket === 'other');

  let hi = 0;
  let bi = 0;
  let oi = 0;
  while (currentActiveCount < targetActiveSlides) {
    let addedAny = false;
    if (hi < hollywoodPool.length && currentActiveCount < targetActiveSlides) {
      const candidate = hollywoodPool[hi++].item;
      if (!alreadyIncluded({ id: candidate.id, tmdbId: candidate.tmdbId, title: candidate.title })) {
        pushDefaultSlide(candidate);
        addedAny = true;
      }
    }
    if (bi < bollywoodPool.length && currentActiveCount < targetActiveSlides) {
      const candidate = bollywoodPool[bi++].item;
      if (!alreadyIncluded({ id: candidate.id, tmdbId: candidate.tmdbId, title: candidate.title })) {
        pushDefaultSlide(candidate);
        addedAny = true;
      }
    }
    if (oi < otherPool.length && currentActiveCount < targetActiveSlides && currentActiveCount % 3 === 2) {
      const candidate = otherPool[oi++].item;
      if (!alreadyIncluded({ id: candidate.id, tmdbId: candidate.tmdbId, title: candidate.title })) {
        pushDefaultSlide(candidate);
        addedAny = true;
      }
    }
    if (!addedAny) break;
  }

  if (currentActiveCount < 4) {
    const secondary2023Pool = heroCandidatePool
      .filter(
        (a) =>
          !filters.isStrictAnimeItem(a) &&
          !isDeletedOrExcluded(a) &&
          !filters.isEmptyPosterOrSeedDoc(a?.id, a as any) &&
          !filters.isYoutubeOnlyCatalogItem(a) &&
          !alreadyIncluded({ id: a.id, tmdbId: a.tmdbId, title: a.title }) &&
          (Number(a.releaseYear) || 0) >= 2023 &&
          (Number(a.releaseYear) || 0) <= currentYear
      )
      .map((item) => {
        const { bannerUrl, posterUrl } = resolveHeroSlideImages(item);
        return { ...item, bannerUrl, posterUrl, isFeatured: true };
      })
      .filter((item) => Boolean(item.bannerUrl || item.posterUrl));

    for (const extra of secondary2023Pool) {
      if (currentActiveCount >= targetActiveSlides) break;
      pushDefaultSlide(extra);
    }
  }

  // Cap active default additions so activeSlides matches targetActiveSlides
  const activeSlides: Anime[] = [];
  const visibleEntries: UnifiedHeroSlideEntry[] = [];
  for (const entry of allEntries) {
    if (entry.bannerRecord.active === false) {
      visibleEntries.push(entry);
      continue;
    }
    if (activeSlides.length < targetActiveSlides) {
      activeSlides.push(entry.slideAnime);
      visibleEntries.push(entry);
    }
  }

  return {
    allEntries: visibleEntries,
    activeSlides,
  };
}
