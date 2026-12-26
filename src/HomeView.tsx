import React, { useState, useMemo, useEffect, useRef, useCallback, useDeferredValue, startTransition } from 'react';
import {
  Play,
  Film,
  RefreshCw,
  Flame,
  Tv,
  Sparkles,
  Clock,
  Globe,
  ChevronRight,
  Radio,
  TrendingUp,
  Star,
} from 'lucide-react';
import { Anime, Episode, LiveChannel } from '../types';
import { TabType } from './BottomNav';
import { savePlaybackPreferences } from '../services/playbackPreferences';
import HeroBannerSlider from './HeroBannerSlider';
import { PosterArtwork, prewarmPosterUrls } from './PosterArtwork';
import { AdaptivePosterGridSkeleton } from './NetworkAdaptiveLoader';
import { PlatformsChannelsSection, OTT_PLATFORMS } from './PlatformsChannelsSection';
import { useWindowedList } from '../hooks/useWindowedList';
import { getNetworkSnapshot, reportNetworkSample, useNetworkStatus } from '../hooks/useNetworkStatus';
import {
  deduplicateAnimeList,
  cleanDisplayTitle,
} from '../services/youtubeService';
import {
  fetchShinChanCatalogFromTmdb,
  getCachedShinChanCatalog,
  inferIsMovieForCredits,
  isShinChanOrCartoonCuratedItem,
  prefetchTmdbCreditsBatch,
  prewarmTmdbCredits,
  ShinChanCatalogBundle,
} from '../services/tmdbService';
import {
  getImmediateLocalAdminItems,
  readDeletedIds,
  sortLiveItemsNewestFirst,
  isStrictAnimeItem,
  isHindiAnimeSeriesItem,
  isEmptyPosterOrSeedDoc,
  isFakeDemoStreamUrl,
  isLegacyInjectedFallbackVideo,
  isBlockedScraperUrl,
  isContaminatedSharedStreamUrl,
  isYoutubeOnlyCatalogItem,
  isYoutubeUrl,
  hasPlayableDirectStream,
  isNSFWOrInappropriateItem,
  isUnreleasedPlaceholderMovie,
  VERIFIED_CURATED_LIVE_CHANNELS,
} from '../services/firestoreService';
import { isBiggBossCatalogShow } from '../data/biggBossCatalog';
import { isExcludedBiggBossItem } from '../services/blockedMoviesService';
import {
  HERO_SPOTLIGHT_RANK_MAP,
  TRENDING_NEW_RELEASE_RANK_MAP,
  isHeroSpotlightTmdbId,
  isTrendingNewReleaseTmdbId,
  isViral2026MovieTmdbId,
} from '../data/heroSpotlightMoviesCatalog';
import {
  fetchStandoutFeaturedFromTmdb,
  getImmediateStandoutFeaturedCatalog,
  isStandoutFeaturedTmdbId,
} from '../services/standoutFeaturedService';
import {
  cancelWorkerGroup,
  isDataWorkerActive,
  workerSyncCatalogIndex,
} from '../services/workerBridge';
import { isMalformedJsonFragmentTitle } from '../utils/bulkImportParser';
import { useI18n } from '../i18n/I18nContext';
import {
  AmbientPalette,
  buildSmartFallbackPalette,
  ensureGlobalScrollTracker,
  getImmediatePosterPalette,
  getLastGlobalScrollAt,
} from '../utils/posterColorExtractor';
import { prewarmAnimeCardOnTouch } from '../utils/streamBufferEngine';
import { usePerformanceMode } from '../utils/performanceMode';
import {
  isInternetArchiveAutoPostItem,
  passesPreDisplayValidationGate,
  useBlockedMovieIds,
  useBlockedMovieTmdbIds,
} from '../services/blockedMoviesService';
import {
  fetchLiveTmdbTrendingAndNewReleases,
  fetchHomeShowcaseCollections,
  fetchPlatformCatalog,
  getAllCachedPlatformCatalogs,
  getCachedExpandedMoviesCatalog,
  getCachedHomeShowcaseCollections,
  getCachedPlatformCatalog,
  getCachedTrendingAndNewReleaseFeeds,
  getCuratedTopAnimeMovieItems,
  getHasMoreDynamicCatalogPages,
  getPlatformCatalogHasMore,
  loadExpandedMoviesCatalog,
  loadNextExpandedCatalogPage,
  loadNextPlatformCatalogPage,
  prewarmAllPlatformCatalogs,
  refreshAllPlatformCatalogs,
  subscribeExpandedCatalogUpdates,
  subscribePlatformCatalogUpdates,
  type HomeShowcaseCollections,
  type TrendingAndNewReleaseFeeds,
} from '../services/expandedCatalogService';
import {
  fetchJikanTopAnimeFeed,
  getCachedJikanTopAnimeFeed,
  type JikanTopAnimeFeed,
} from '../services/jikanService';

interface HomeViewProps {
  animeList: Anime[];
  onSelectAnime: (anime: Anime) => void;
  onPlayAnimeEpisode?: (anime: Anime, episode: Episode) => void;
  onNavigateTab?: (tab: TabType) => void;
  onOpenPlatform?: (platformId: string) => void;
  watchlistIds: string[];
  onToggleWatchlist: (animeId: string) => void;
  userId?: string | null;
  isSliderPaused?: boolean;
  showTopHeader?: boolean;
}

const HOME_FEED_CACHE_KEY = 'anivora_home_feed_cache_v21';
const HOME_LEGACY_PURGE_FLAG = 'anivora_home_legacy_purged_v21';

if (typeof window !== 'undefined') {
  try {
    if (localStorage.getItem(HOME_LEGACY_PURGE_FLAG) !== '1') {
      const purgeLegacy = () => {
        try {
          const keys = [
            'anivora_daily_auto_movies_v2',
            'anivora_daily_auto_movies_v1',
            'anivora_home_feed_cache_v20',
            'anivora_home_feed_cache_v19',
            'anivora_home_feed_cache_v18',
            'anivora_home_feed_cache_v17',
            'anivora_home_feed_cache_v16',
            'anivora_home_feed_cache_v15',
            'anivora_home_feed_cache_v14',
            'anivora_home_feed_cache_v13',
            'anivora_home_feed_cache_v12',
            'anivora_home_feed_cache_v11',
            'anivora_home_feed_cache_v10',
            'anivora_home_feed_cache_v9',
            'anivora_home_feed_cache_v8',
            'anivora_home_feed_cache_v7',
            'anivora_home_feed_cache_v6',
            'anivora_home_feed_cache_v5',
            'anivora_home_feed_cache_v4',
            'anivora_home_feed_cache_v3',
            'anivora_home_feed_cache_v2',
            'anivora_home_feed_cache_v1',
          ];
          for (const k of keys) localStorage.removeItem(k);
          localStorage.setItem(HOME_LEGACY_PURGE_FLAG, '1');
        } catch {
          // ignore
        }
      };
      const win = window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      };
      if (typeof win.requestIdleCallback === 'function') {
        win.requestIdleCallback(purgeLegacy, { timeout: 2000 });
      } else {
        window.setTimeout(purgeLegacy, 800);
      }
    }
  } catch {
    // ignore
  }
}

function isHomeExcludedAnimeItem(item: any): boolean {
  if (!item) return false;
  if (
    isStrictAnimeItem(item) ||
    isHindiAnimeSeriesItem(item) ||
    isShinChanOrCartoonCuratedItem(item)
  ) {
    return true;
  }
  const cat = String(item.category || '').toLowerCase();
  const bucket = String(item.catalogBucket || '').toLowerCase();
  const crowdCat = String(item.crowdCategory || '').toLowerCase();
  const plat = String(item.platformId || '').toLowerCase();
  const lang = String(item.originalLanguage || '').toLowerCase();
  const genres = Array.isArray(item.genres)
    ? item.genres.map((g: any) => String(g || '').toLowerCase())
    : [];
  if (
    plat === 'crunchyroll' ||
    bucket === 'anime' ||
    bucket === 'anime_movie' ||
    crowdCat === 'anime_movie' ||
    crowdCat === 'action_anime' ||
    cat.includes('anime') ||
    Boolean(item.isActionAnime) ||
    Boolean(item.isShinChanCollection) ||
    Boolean(item.isJikanFeedItem)
  ) {
    return true;
  }
  if (lang === 'ja' && genres.some((g: string) => g.includes('anim'))) {
    return true;
  }
  return false;
}

function isAllowedAdminItem(
  item: any,
  blockedSet?: ReadonlySet<number>,
  blockedIdSet?: ReadonlySet<string>
): boolean {
  if (!item || !item.id) return false;
  if (isExcludedBiggBossItem(item) || isBiggBossCatalogShow(item)) return false;
  if (isHomeExcludedAnimeItem(item)) return false;
  if ((item as any).isAdminUnverifiedQueue) return false;
  const idStr = String(item.id).trim();
  if (!idStr || idStr.startsWith('yt-') || item.source === 'youtube-official') return false;
  if (isUnreleasedPlaceholderMovie(item)) return false;
  if (isMalformedJsonFragmentTitle(item.title || item.originalTitle || idStr)) return false;
  if (isEmptyPosterOrSeedDoc(idStr, item)) return false;
  if (isYoutubeOnlyCatalogItem(item)) return false;
  if (
    isFakeDemoStreamUrl(item.videoUrl) ||
    isLegacyInjectedFallbackVideo(item.videoUrl) ||
    isBlockedScraperUrl(item.videoUrl)
  ) {
    return false;
  }
  if (isInternetArchiveAutoPostItem(item)) return false;
  // Pre-Display Validation Gate: curated modern direct MP4s + valid numeric tmdbId movies (not blocked)
  return passesPreDisplayValidationGate(item, hasPlayableDirectStream(item), blockedSet, blockedIdSet);
}

function loadCachedHomeFeed(): Anime[] {
  if (typeof window === 'undefined') return [];
  try {
    const deletedIds = readDeletedIds();
    const raw = localStorage.getItem(HOME_FEED_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const sanitized = parsed
          .filter((item) => isAllowedAdminItem(item) && !deletedIds.has(String(item.id)))
          .map((item) => {
            const cleanServers = Array.isArray(item.servers)
              ? item.servers.filter(
                  (s: any) => s?.url && !isContaminatedSharedStreamUrl(s.url) && !isFakeDemoStreamUrl(s.url)
                )
              : undefined;
            const badVideo = isContaminatedSharedStreamUrl(item.videoUrl);
            if (!badVideo && cleanServers?.length === item.servers?.length) return item;
            return {
              ...item,
              videoUrl: badVideo ? '' : item.videoUrl,
              ...(Array.isArray(item.servers) ? { servers: cleanServers } : {}),
            };
          });
        return deduplicateAnimeList(sanitized);
      }
    }
  } catch {
    // ignore storage errors
  }
  return [];
}

let scheduledFeedCacheTimer: number | null = null;

function scheduleSaveCachedHomeFeed(items: Anime[]): void {
  if (typeof window === 'undefined' || !Array.isArray(items) || items.length === 0) return;
  if (scheduledFeedCacheTimer !== null) {
    window.clearTimeout(scheduledFeedCacheTimer);
  }
  const persist = () => {
    scheduledFeedCacheTimer = null;
    try {
      const filtered = deduplicateAnimeList(
        items.filter((it) => !(it as any)?.isPreCleanedSeed && isAllowedAdminItem(it))
      ).slice(0, 120);
      localStorage.setItem(HOME_FEED_CACHE_KEY, JSON.stringify(filtered));
    } catch {
      // ignore quota errors
    }
  };
  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  };
  if (typeof win.requestIdleCallback === 'function') {
    win.requestIdleCallback(persist, { timeout: 1500 });
  } else {
    scheduledFeedCacheTimer = window.setTimeout(persist, 450);
  }
}

// Latest-release catalog helpers (strictly 2024-2026 movies and current trending series/anime)

const UNRELEASED_FUTURE_HOME_BLOCKLIST = [
  'mortal kombat ii',
  '28 years later: the bone temple',
  'bone temple',
];

function isUnreleasedOrBlockedHomeTitle(item: Anime): boolean {
  const titleLower = String(item?.title || item?.originalTitle || '').toLowerCase().trim();
  if (!titleLower) return true;
  if (UNRELEASED_FUTURE_HOME_BLOCKLIST.some((blocked) => titleLower.includes(blocked))) {
    return true;
  }
  const releaseYear = Number(item?.releaseYear) || 0;
  if (releaseYear > new Date().getFullYear()) {
    return true;
  }
  return false;
}

function isGenuineIndianHindiEntry(item: Anime): boolean {
  if (!item || isUnreleasedOrBlockedHomeTitle(item)) return false;
  const poster = String(item.posterUrl || (item as any)?.poster_path || '').trim();
  if (!poster) return false;
  if (Boolean((item as any)?.isPanIndiaHindi)) return true;
  const lang = String(item.originalLanguage || '').toLowerCase().trim();
  const cat = String(item.category || '').toLowerCase().trim();
  if (cat.includes('hollywood') || lang === 'en' || lang === 'ja' || lang === 'zh' || lang === 'ko') {
    return false;
  }
  return lang === 'hi';
}

const normalizedBaseTitleCache = new Map<string, string>();

function getNormalizedBaseTitleKey(rawTitle: string): string {
  const norm = rawTitle.toLowerCase().trim();
  const cached = normalizedBaseTitleCache.get(norm);
  if (cached !== undefined) return cached;
  const computed = norm
    .replace(/•.*$/, '')
    .replace(/\s*\([^)]*\)/g, '')
    .replace(/\s+hindi$/i, '')
    .replace(/[^a-z0-9\u0900-\u097f\u3040-\u30ff\u4e00-\u9faf]+/g, ' ')
    .trim();
  if (normalizedBaseTitleCache.size > 6000) {
    normalizedBaseTitleCache.clear();
  }
  normalizedBaseTitleCache.set(norm, computed);
  return computed;
}

function isGenuineUserAdminPost(item: any): boolean {
  const idStr = String(item?.id || '').trim();
  const year = Number(item?.releaseYear) || 0;
  return Boolean(
    item?.isAdminPost &&
      !idStr.startsWith('tmdb-') &&
      !idStr.startsWith('movie_') &&
      !idStr.startsWith('seed_') &&
      !item?.isPreCleanedSeed &&
      !item?.isExpandedCatalog &&
      year >= 2025
  );
}

function isOutdatedGeneralCatalogItem(
  item: Anime,
  options?: { isAnime?: boolean; isKorean?: boolean; isPlatformCatalog?: boolean }
): boolean {
  if (!item || isGenuineUserAdminPost(item)) return false;
  if (
    Boolean((item as any)?.isStandoutFeaturedTitle) ||
    isStandoutFeaturedTmdbId(item.tmdbId) ||
    Boolean((item as any)?.isHeroSpotlightMovie) ||
    isHeroSpotlightTmdbId(item.tmdbId) ||
    Boolean((item as any)?.isTrendingNewRelease) ||
    isTrendingNewReleaseTmdbId(item.tmdbId) ||
    Boolean((item as any)?.isPlatformCuratedHit) ||
    Boolean((item as any)?.isJikanFeedItem) ||
    isShinChanOrCartoonCuratedItem(item)
  ) {
    return false;
  }
  const year = Number(item.releaseYear) || 0;
  const currentYear = new Date().getFullYear();
  if (year <= 0 || year > currentYear) return true;
  const idStr = String(item.id || '').trim();
  if (idStr.startsWith('movie_') || idStr.startsWith('seed_')) {
    return year < 2025;
  }
  if (options?.isAnime && options?.isPlatformCatalog) {
    return year < 2010;
  }
  if (
    options?.isKorean ||
    options?.isPlatformCatalog ||
    Boolean((item as any)?.platformId) ||
    String((item as any)?.catalogBucket || '').toLowerCase() === 'korean' ||
    String(item.originalLanguage || '').toLowerCase() === 'ko'
  ) {
    return year < 2016;
  }
  if (options?.isAnime) {
    return year < 2020;
  }
  const typeLower = String(item.type || '').toLowerCase();
  const isTv =
    typeLower.includes('series') ||
    typeLower === 'tv' ||
    String(item.id || '').toLowerCase().startsWith('tmdb-tv-');
  return isTv ? year < 2023 : year < 2024;
}

function getCrowdRankValue(item: Anime): number {
  const rank = Number((item as any)?.crowdRank);
  return Number.isFinite(rank) && rank > 0 ? rank : 99999;
}

function getFreshnessSortScore(item: Anime): number {
  const year = Number(item?.releaseYear) || 2024;
  const recencyTier =
    year >= 2026
      ? 950
      : year >= 2025
        ? 820
        : year >= 2024
          ? 380
          : 150;
  const rawRank = getCrowdRankValue(item);
  const crowdBonus =
    rawRank < 99999 ? Math.max(0, 180 - Math.min(179, rawRank) * 0.8) + 120 : 0;
  const directBonus = hasPlayableDirectStream(item) ? 45 : 0;
  const freshReleaseBonus = year >= 2025 ? 90 : 0;
  const pop = Math.min(48, (Number((item as any)?.tmdbPopularity) || 0) * 0.25);
  const rating = (Number(item?.rating) || 6.5) * 6;
  const yearFine = Math.max(0, year - 2020) * 14;
  return recencyTier + crowdBonus + directBonus + freshReleaseBonus + pop + rating + yearFine;
}

function sortByScoreDesc(items: Anime[], scoreFn: (item: Anime) => number): Anime[] {
  if (items.length <= 1) return items.slice();
  return items
    .map((item) => ({ item, score: scoreFn(item) }))
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.item);
}

function cleanTitleForDedup(title?: string): string {
  if (!title) return '';
  return String(title)
    .toLowerCase()
    .replace(/\s*\(\d{4}\)/g, '')
    .replace(/season\s*\d+/gi, '')
    .replace(/part\s*\d+/gi, '')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

function getItemDedupKeys(item: Anime): string[] {
  if (!item) return [];
  const keys: string[] = [];
  if (item.id) keys.push(`id:${String(item.id).trim().toLowerCase()}`);
  const tid = Number(item.tmdbId) || 0;
  if (tid > 0) keys.push(`tmdb:${tid}`);
  const title = cleanTitleForDedup(item.title || item.id);
  if (title) {
    keys.push(`title:${title}`);
    if (title.startsWith('demonslayer')) keys.push('title:demonslayer');
    if (title.startsWith('jujutsukaisen')) keys.push('title:jujutsukaisen');
    if (title.startsWith('sololeveling')) keys.push('title:sololeveling');
    if (title.startsWith('ironman')) keys.push('title:ironman');
    if (title.startsWith('shangchi')) keys.push('title:shangchi');
    if (title.startsWith('avengersendgame')) keys.push('title:avengersendgame');
    if (title.startsWith('avengersinfinitywar')) keys.push('title:avengersinfinitywar');
    if (title.startsWith('attackontitan') || title.startsWith('shingekinokyojin')) {
      keys.push('title:attackontitan');
    }
  }
  return keys;
}

function isItemDuplicate(item: Anime, seenKeys: Set<string>): boolean {
  if (!item) return true;
  const keys = getItemDedupKeys(item);
  return keys.some((k) => seenKeys.has(k));
}

function registerItemKeys(item: Anime, seenKeys: Set<string>): void {
  if (!item) return;
  const keys = getItemDedupKeys(item);
  for (const k of keys) seenKeys.add(k);
}

function getMediaDedupKey(item: Anime): string {
  if (!item) return '';
  const tid = Number(item?.tmdbId) || 0;
  const cleanTitle = cleanTitleForDedup(item?.title || item?.id);
  const typeLower = String(item?.type || '').toLowerCase();
  const idLower = String(item?.id || '').toLowerCase();
  const isTv =
    typeLower.includes('series') ||
    typeLower === 'tv' ||
    idLower.startsWith('tmdb-tv-') ||
    Number(item?.totalEpisodes || 0) > 1;
  const mediaType = isTv ? 'tv' : 'movie';

  if (cleanTitle) {
    if (cleanTitle.startsWith('demonslayer')) return `${mediaType}:title:demonslayer`;
    if (cleanTitle.startsWith('jujutsukaisen')) return `${mediaType}:title:jujutsukaisen`;
    if (cleanTitle.startsWith('sololeveling')) return `${mediaType}:title:sololeveling`;
    if (cleanTitle.startsWith('ironman')) return `${mediaType}:title:ironman`;
    if (cleanTitle.startsWith('shangchi')) return `${mediaType}:title:shangchi`;
    if (cleanTitle.startsWith('avengersendgame')) return `${mediaType}:title:avengersendgame`;
    if (cleanTitle.startsWith('avengersinfinitywar')) return `${mediaType}:title:avengersinfinitywar`;
    if (cleanTitle.startsWith('attackontitan') || cleanTitle.startsWith('shingekinokyojin')) {
      return `${mediaType}:title:attackontitan`;
    }
    return `${mediaType}:title:${cleanTitle}`;
  }
  if (tid > 0) {
    return `${mediaType}:tmdb:${tid}`;
  }
  return `id:${String(item?.id || '').trim().toLowerCase()}`;
}

function interleaveUniqueLists(lists: Anime[][], excludeKeys?: Set<string>): Anime[] {
  const result: Anime[] = [];
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>(excludeKeys ? Array.from(excludeKeys) : []);
  const cursors = lists.map(() => 0);
  let remaining = lists.reduce((sum, list) => sum + list.length, 0);

  while (remaining > 0) {
    let addedInPass = false;
    for (let li = 0; li < lists.length; li++) {
      const list = lists[li];
      while (cursors[li] < list.length) {
        const candidate = list[cursors[li]];
        cursors[li] += 1;
        remaining -= 1;
        if (!candidate || !candidate.id) continue;
        const key = getMediaDedupKey(candidate);
        if (seenIds.has(candidate.id) || seenKeys.has(key)) continue;
        seenIds.add(candidate.id);
        seenKeys.add(key);
        result.push(candidate);
        addedInPass = true;
        break;
      }
    }
    if (!addedInPass) break;
  }

  return result;
}

export type HomeCategoryFilter =
  | 'all'
  | 'hi'
  | 'en'
  | 'movies'
  | 'series'
  | 'anime'
  | 'livetv'
  | 'korean'
  | 'hindi';

const HOME_CATEGORY_PILLS: Array<{
  id: HomeCategoryFilter;
  label: string;
}> = [
  { id: 'all', label: 'All' },
  { id: 'movies', label: 'Movies' },
  { id: 'series', label: 'Series' },
  { id: 'anime', label: 'Anime' },
  { id: 'hi', label: 'Bollywood' },
  { id: 'en', label: 'Hollywood' },
  { id: 'korean', label: 'K-Drama' },
  { id: 'livetv', label: 'Live TV' },
];

function isCardHindiAvailable(item: Anime): boolean {
  if (!item) return false;
  if (isGenuineIndianHindiEntry(item) || isHindiAnimeSeriesItem(item) || isStrictAnimeItem(item)) {
    return true;
  }
  const raw = item as any;
  if (raw.isTopCuratedHindi || raw.isPanIndiaHindi || raw.hindiDubAvailable) return true;
  const lang = String(item.originalLanguage || '').toLowerCase().trim();
  const audio = String(raw.audioLanguage || raw.language || '').toLowerCase().trim();
  const cat = String(item.category || '').toLowerCase().trim();
  const bucket = String(raw.catalogBucket || '').toLowerCase().trim();
  return (
    lang === 'hi' ||
    lang === 'ko' ||
    audio.includes('hindi') ||
    cat.includes('hindi') ||
    cat.includes('bollywood') ||
    cat.includes('korean') ||
    cat.includes('anime') ||
    bucket === 'korean' ||
    bucket === 'anime' ||
    bucket === 'anime_movie'
  );
}

function loadWatchHistoryProgressMap(userId?: string | null): Record<string, number> {
  const map: Record<string, number> = {};
  if (typeof window === 'undefined') return map;

  const recordPct = (rawId: unknown, rawTitle: unknown, pct: number) => {
    const clamped = Math.min(96, Math.max(8, Math.round(pct)));
    const idStr = String(rawId || '').trim();
    if (idStr) {
      if (!map[idStr]) map[idStr] = clamped;
      const baseId = idStr.replace(/-full$|-s\d+e\d+$/i, '');
      if (baseId && !map[baseId]) map[baseId] = clamped;
    }
    const titleStr = String(rawTitle || '').trim();
    if (titleStr) {
      const cleanTitlePart = titleStr.split('—')[0]?.trim() || titleStr;
      const titleKey = getNormalizedBaseTitleKey(cleanTitlePart);
      if (titleKey && !map[`title:${titleKey}`]) {
        map[`title:${titleKey}`] = clamped;
      }
    }
  };

  try {
    const historyKeys = [
      userId ? `anivora_history_${userId}` : '',
      'anivora_history_guest_local',
    ].filter(Boolean);
    for (const hKey of historyKeys) {
      const rawHist = localStorage.getItem(hKey);
      if (!rawHist) continue;
      const parsedHist = JSON.parse(rawHist);
      if (!Array.isArray(parsedHist)) continue;
      for (const rec of parsedHist) {
        if (!rec) continue;
        const prog = Number(rec.progress) || 0;
        const dur = Number(rec.duration) || 0;
        const pct = dur > 0 ? (prog / dur) * 100 : prog > 0 ? 18 : 0;
        if (pct > 0) {
          recordPct(rec.animeId || rec.episodeId, rec.title, pct);
        }
      }
    }
  } catch {
    // ignore storage errors
  }

  try {
    const rawAnalytics = localStorage.getItem('anivora_analytics_watch_time');
    if (rawAnalytics) {
      const parsedAnalytics = JSON.parse(rawAnalytics);
      if (Array.isArray(parsedAnalytics)) {
        for (const rec of parsedAnalytics) {
          if (!rec) continue;
          if (userId && rec.userId && rec.userId !== userId && rec.userId !== 'guest_local') continue;
          const pct =
            Number(rec.completionPercentage) > 0
              ? Number(rec.completionPercentage)
              : Number(rec.totalDuration) > 0
                ? (Number(rec.watchedSeconds) / Number(rec.totalDuration)) * 100
                : Number(rec.watchedSeconds) > 0
                  ? 18
                  : 0;
          if (pct > 0) {
            recordPct(rec.mediaId, rec.mediaTitle, pct);
          }
        }
      }
    }
  } catch {
    // ignore storage errors
  }

  return map;
}

export const HomeView: React.FC<HomeViewProps> = React.memo(({
  animeList,
  onSelectAnime,
  onPlayAnimeEpisode,
  onNavigateTab,
  onOpenPlatform,
  watchlistIds,
  onToggleWatchlist,
  userId,
  isSliderPaused = false,
  showTopHeader,
}) => {
  const { t } = useI18n();
  const [selectedPlatformId, setSelectedPlatformId] = useState<string>('all');
  const [platformMediaFilter, setPlatformMediaFilter] = useState<'all' | 'movies' | 'anime'>('all');
  const [selectedCategory, setSelectedCategory] = useState<HomeCategoryFilter>('all');
  const deferredPlatformId = useDeferredValue(selectedPlatformId);
  const deferredCategory = useDeferredValue(selectedCategory);
  const [platformCatalogMap, setPlatformCatalogMap] = useState<Record<string, Anime[]>>(() =>
    getAllCachedPlatformCatalogs()
  );
  const [loadingPlatformId, setLoadingPlatformId] = useState<string | null>(null);
  const [platformFailedMap, setPlatformFailedMap] = useState<Record<string, boolean>>({});
  const [watchHistoryEpoch, setWatchHistoryEpoch] = useState<number>(0);
  const [watchProgressMap, setWatchProgressMap] = useState<Record<string, number>>({});
  const [shinChanCatalog, setShinChanCatalog] = useState<ShinChanCatalogBundle>(() =>
    getCachedShinChanCatalog()
  );

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      if (!active) return;
      void fetchShinChanCatalogFromTmdb().then((fresh) => {
        if (active && fresh && fresh.allShinChan.length > 0) {
          startTransition(() => {
            setShinChanCatalog(fresh);
          });
        }
      });
    }, 2200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, []);
  const selectedPlatformRef = useRef<string>('all');
  selectedPlatformRef.current = selectedPlatformId;
  const selectedCategoryRef = useRef<HomeCategoryFilter>('all');
  selectedCategoryRef.current = selectedCategory;
  const categoryPillsRowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const refreshWatchProgress = () => {
      setWatchHistoryEpoch((n) => n + 1);
    };
    const handlePlayerVisibility = (e: Event) => {
      const detail = (e as CustomEvent<{ open?: boolean; wasPlaying?: boolean }>)?.detail;
      if (detail && detail.open === false && detail.wasPlaying) {
        setWatchHistoryEpoch((n) => n + 1);
      }
    };
    const handleStorage = (e: StorageEvent) => {
      if (!e.key || e.key.includes('watch') || e.key.includes('history')) {
        setWatchHistoryEpoch((n) => n + 1);
      }
    };
    window.addEventListener('anivora-watch-history-updated', refreshWatchProgress);
    window.addEventListener('anivora-player-visibility-change', handlePlayerVisibility);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener('anivora-watch-history-updated', refreshWatchProgress);
      window.removeEventListener('anivora-player-visibility-change', handlePlayerVisibility);
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const rafId = requestAnimationFrame(() => {
      if (cancelled) return;
      const nextMap = loadWatchHistoryProgressMap(userId);
      startTransition(() => {
        setWatchProgressMap(nextMap);
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  }, [userId, watchHistoryEpoch]);

  useEffect(() => {
    const handleHomeScrollTop = () => {
      if (categoryPillsRowRef.current && categoryPillsRowRef.current.scrollLeft > 0) {
        categoryPillsRowRef.current.scrollTo({ left: 0, behavior: 'smooth' });
      }
      const curScrollY =
        typeof window !== 'undefined' ? window.scrollY || document.documentElement.scrollTop || 0 : 0;
      if (curScrollY <= 40) {
        setSelectedCategory('all');
        setSelectedPlatformId('all');
        setLoadingPlatformId(null);
      }
    };
    window.addEventListener('anivora-home-scroll-top', handleHomeScrollTop);
    return () => window.removeEventListener('anivora-home-scroll-top', handleHomeScrollTop);
  }, []);

  const platformGraceTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (platformGraceTimerRef.current !== null) {
        window.clearTimeout(platformGraceTimerRef.current);
      }
    };
  }, []);

  const handleSelectPlatform = useCallback((platId: string) => {
    if (platformGraceTimerRef.current !== null) {
      window.clearTimeout(platformGraceTimerRef.current);
      platformGraceTimerRef.current = null;
    }
    setSelectedPlatformId(platId);
    setPlatformMediaFilter('all');
    if (platId === 'korean') {
      setSelectedCategory('korean');
    } else if (platId !== 'all') {
      setSelectedCategory('all');
    } else if (selectedCategoryRef.current === 'korean') {
      setSelectedCategory('all');
    }
    if (platId === 'all') {
      setLoadingPlatformId(null);
      return;
    }
    const cached = getCachedPlatformCatalog(platId);
    if (cached.length > 0) {
      setPlatformCatalogMap((prev) => (prev[platId] === cached ? prev : { ...prev, [platId]: cached }));
      setPlatformFailedMap((prev) => (prev[platId] ? { ...prev, [platId]: false } : prev));
      setLoadingPlatformId(null);
      prewarmPosterUrls(
        cached.slice(0, 12).map((item) => item.posterUrl || (item as any)?.poster_path),
        'w342',
        { maxCount: 12, immediate: true }
      );
      // Silent background SWR refresh without blocking or flashing skeletons
      void fetchPlatformCatalog(platId).then((fresh) => {
        if (isMountedRef.current && fresh.length > 0 && fresh !== cached) {
          startTransition(() => {
            setPlatformCatalogMap((prev) => ({ ...prev, [platId]: fresh }));
          });
        }
      });
      return;
    }

    setPlatformFailedMap((prev) => (prev[platId] ? { ...prev, [platId]: false } : prev));
    setLoadingPlatformId(platId);

    // Network-adaptive grace timer: fast networks settle quickly, slow networks get a wider window before retry
    const graceMs = getNetworkSnapshot().tier === 'slow' ? 5400 : 2400;
    const platStartedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    platformGraceTimerRef.current = window.setTimeout(() => {
      if (!isMountedRef.current || selectedPlatformRef.current !== platId) return;
      setPlatformFailedMap((prev) => (prev[platId] ? prev : { ...prev, [platId]: true }));
      setLoadingPlatformId((cur) => (cur === platId ? null : cur));
    }, graceMs);

    void fetchPlatformCatalog(platId)
      .then((items) => {
        const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - platStartedAt;
        reportNetworkSample(elapsed, items.length > 0);
        if (!isMountedRef.current) return;
        if (platformGraceTimerRef.current !== null && selectedPlatformRef.current === platId) {
          window.clearTimeout(platformGraceTimerRef.current);
          platformGraceTimerRef.current = null;
        }
        if (items.length > 0) {
          prewarmPosterUrls(
            items.slice(0, 12).map((item) => item.posterUrl || (item as any)?.poster_path),
            'w342',
            { maxCount: 12, immediate: true }
          );
          startTransition(() => {
            setPlatformCatalogMap((prev) => ({ ...prev, [platId]: items }));
            setPlatformFailedMap((prev) => (prev[platId] ? { ...prev, [platId]: false } : prev));
          });
        } else {
          setPlatformFailedMap((prev) => ({ ...prev, [platId]: true }));
        }
      })
      .catch(() => {
        const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - platStartedAt;
        reportNetworkSample(elapsed, false);
        if (!isMountedRef.current) return;
        setPlatformFailedMap((prev) => ({ ...prev, [platId]: true }));
      })
      .finally(() => {
        if (isMountedRef.current) {
          setLoadingPlatformId((cur) => (cur === platId ? null : cur));
        }
      });
  }, []);

  const handleOpenPlatformHub = useCallback(
    (platId: string) => {
      if (platId && platId !== 'all' && onOpenPlatform) {
        onOpenPlatform(platId);
        return;
      }
      handleSelectPlatform(platId);
    },
    [onOpenPlatform, handleSelectPlatform]
  );

  const handleSelectCategory = useCallback(
    (catId: HomeCategoryFilter) => {
      if (catId === 'livetv') {
        onNavigateTab?.('hub');
        return;
      }
      if (catId === 'anime') {
        handleOpenPlatformHub('crunchyroll');
        return;
      }
      if (catId === 'hi' || catId === 'hindi') {
        queueMicrotask(() => savePlaybackPreferences({ audio: 'hi' }));
      } else if (catId === 'en') {
        queueMicrotask(() => savePlaybackPreferences({ audio: 'en' }));
      }
      if (catId === 'all') {
        setSelectedCategory('all');
        setSelectedPlatformId('all');
        setLoadingPlatformId(null);
        return;
      }
      if (catId === 'korean') {
        if (selectedCategoryRef.current === 'korean') {
          setSelectedCategory('all');
          setSelectedPlatformId('all');
          setLoadingPlatformId(null);
        } else {
          setSelectedCategory('korean');
          handleSelectPlatform('korean');
        }
        return;
      }
      if (selectedPlatformRef.current === 'korean') {
        setSelectedPlatformId('all');
        setLoadingPlatformId(null);
      }
      setSelectedCategory((prev) => (prev === catId ? 'all' : catId));
    },
    [handleOpenPlatformHub, handleSelectPlatform, onNavigateTab]
  );

  const handleQuickPlayAnime = useCallback(
    (item: Anime) => {
      if (!item) return;
      if (onPlayAnimeEpisode) {
        const cleanTitle = cleanDisplayTitle(item.title || item.originalTitle || item.id);
        const isSeries =
          String(item.type || '').toLowerCase().includes('series') ||
          String(item.type || '').toLowerCase() === 'tv' ||
          Number(item.totalEpisodes || 1) > 1;
        let savedSeason = 1;
        let savedEp = 1;
        try {
          const histKeys = [
            userId ? `anivora_history_${userId}` : '',
            'anivora_history_guest_local',
          ].filter(Boolean);
          for (const hKey of histKeys) {
            const raw = localStorage.getItem(hKey);
            if (!raw) continue;
            const arr = JSON.parse(raw);
            if (!Array.isArray(arr)) continue;
            const found = arr.find(
              (r: any) =>
                r &&
                (r.animeId === item.id ||
                  String(r.episodeId || '').startsWith(item.id) ||
                  getNormalizedBaseTitleKey(String(r.title || '').split('—')[0] || '') ===
                    getNormalizedBaseTitleKey(cleanTitle))
            );
            if (found) {
              const sMatch = String(found.episodeId || found.title || '').match(/s(\d+)\s*[_:-]?\s*e(\d+)/i);
              if (sMatch) {
                savedSeason = Math.max(1, Number(sMatch[1]) || 1);
                savedEp = Math.max(1, Number(sMatch[2]) || 1);
              }
              break;
            }
          }
        } catch {
          // ignore
        }
        const explicitTmdb = Number(item.tmdbId) || 0;
        const idTmdbMatch = String(item.id || '').match(
          /^tmdb-(?:movie-|tv-|spotlight-|crowd-|auto-|featured-|anime-movie-|srk-|ep-)?(\d+)(?:$|\D)/i
        );
        const resolvedTmdbId =
          explicitTmdb > 0
            ? explicitTmdb
            : idTmdbMatch && Number(idTmdbMatch[1]) > 0
              ? Number(idTmdbMatch[1])
              : undefined;
        onPlayAnimeEpisode(item, {
          id: isSeries ? `${item.id}-s${savedSeason}e${savedEp}` : `${item.id}-play`,
          animeId: item.id,
          seasonNumber: savedSeason,
          episodeNumber: savedEp,
          title: isSeries ? `S${savedSeason}:E${savedEp} • ${cleanTitle}` : cleanTitle,
          duration: item.duration || (isSeries ? '24m' : 'Full Movie'),
          thumbnailUrl: item.bannerUrl || item.posterUrl || '',
          videoUrl: item.videoUrl || '',
          servers: item.servers,
          subtitleUrl: item.subtitleUrl,
          streamType: item.streamType || 'mp4',
          published: true,
          resolvedTmdbId,
          resolvedMediaType: isSeries ? 'tv' : 'movie',
        } as any);
        return;
      }
      onSelectAnime(item);
    },
    [onPlayAnimeEpisode, onSelectAnime, userId]
  );

  const handleLaunchLiveTvChannel = useCallback(
    (channel?: LiveChannel) => {
      if (channel && typeof window !== 'undefined') {
        try {
          sessionStorage.setItem('anivora_pending_live_channel', JSON.stringify(channel));
          window.dispatchEvent(new CustomEvent('anivora-open-live-channel', { detail: channel }));
        } catch {
          // ignore
        }
      }
      if (onNavigateTab) {
        onNavigateTab('hub');
      }
    },
    [onNavigateTab]
  );
  const blockedTmdbIds = useBlockedMovieTmdbIds();
  const blockedMovieIds = useBlockedMovieIds();
  const infiniteCatalogSentinelRef = useRef<HTMLDivElement>(null);
  const initialCachedHomeFeedRef = useRef<Anime[] | null>(null);
  if (initialCachedHomeFeedRef.current === null) {
    initialCachedHomeFeedRef.current = loadCachedHomeFeed();
  }
  const [standoutFeaturedItems, setStandoutFeaturedItems] = useState<Anime[]>(() =>
    getImmediateStandoutFeaturedCatalog()
  );
  const [expandedCatalogItems, setExpandedCatalogItems] = useState<Anime[]>(() =>
    getCachedExpandedMoviesCatalog()
  );
  const [liveTrendingFeeds, setLiveTrendingFeeds] = useState<TrendingAndNewReleaseFeeds>(() =>
    getCachedTrendingAndNewReleaseFeeds()
  );
  const [showcaseCollections, setShowcaseCollections] = useState<HomeShowcaseCollections>(() =>
    getCachedHomeShowcaseCollections()
  );
  const [jikanAnimeFeed, setJikanAnimeFeed] = useState<JikanTopAnimeFeed>(() =>
    getCachedJikanTopAnimeFeed()
  );
  const [isLoadingMoreCatalog, setIsLoadingMoreCatalog] = useState(false);
  const [isCatalogBootstrapping, setIsCatalogBootstrapping] = useState(
    () =>
      (initialCachedHomeFeedRef.current?.length || 0) === 0 &&
      getCachedExpandedMoviesCatalog().length === 0 &&
      animeList.length === 0
  );

  // Direct subscription to expandedCatalogService + live TMDB/Jikan showcase collections
  useEffect(() => {
    let active = true;
    const unsubscribe = subscribeExpandedCatalogUpdates((items) => {
      if (active) {
        startTransition(() => {
          setExpandedCatalogItems((prev) => {
            if (
              prev.length === items.length &&
              prev[0]?.id === items[0]?.id &&
              prev[prev.length - 1]?.id === items[items.length - 1]?.id
            ) {
              return prev;
            }
            return items;
          });
          if (items.length > 0) setIsCatalogBootstrapping(false);
        });
      }
    });

    void fetchLiveTmdbTrendingAndNewReleases().then((freshFeeds) => {
      if (!active) return;
      startTransition(() => {
        setLiveTrendingFeeds(freshFeeds);
      });
      const showcasePosters = [
        ...freshFeeds.trending,
        ...(freshFeeds.viral2026 || []),
        ...(freshFeeds.newAnimeSeries || []),
        ...freshFeeds.newReleases,
      ]
        .slice(0, 21)
        .map((m) => m.posterUrl || (m as any)?.poster_path);
      if (showcasePosters.length > 0) {
        prewarmPosterUrls(showcasePosters, 'w342', { maxCount: 21, immediate: false });
      }
    });

    // Live-hydrate high-resolution TMDB posters, backdrops & ratings for the 25 Standout Featured titles
    void fetchStandoutFeaturedFromTmdb().then((hydratedStandout) => {
      if (!active || hydratedStandout.length === 0) return;
      startTransition(() => {
        setStandoutFeaturedItems(hydratedStandout);
      });
      const standoutPosters = hydratedStandout
        .slice(0, 10)
        .map((m) => m.posterUrl || (m as any)?.poster_path);
      if (standoutPosters.length > 0) {
        prewarmPosterUrls(standoutPosters, 'w342', { maxCount: 10, immediate: true });
      }
    });

    void fetchHomeShowcaseCollections().then((collections) => {
      if (!active) return;
      startTransition(() => {
        setShowcaseCollections(collections);
      });
      const topPosters = [...collections.top10Movies, ...collections.top10Shows]
        .slice(0, 20)
        .map((m) => m.posterUrl || (m as any)?.poster_path);
      if (topPosters.length > 0) {
        prewarmPosterUrls(topPosters, 'w342', { maxCount: 20, immediate: true });
      }
    });

    const jikanTimer = window.setTimeout(() => {
      if (!active) return;
      void fetchJikanTopAnimeFeed().then((jFeed) => {
        if (!active) return;
        startTransition(() => {
          setJikanAnimeFeed(jFeed);
        });
      });
    }, 1900);

    void loadExpandedMoviesCatalog()
      .then((items) => {
        if (active && items.length > 0) {
          startTransition(() => {
            setExpandedCatalogItems((prev) =>
              prev.length === items.length && prev[0]?.id === items[0]?.id ? prev : items
            );
          });
        }
      })
      .finally(() => {
        if (active) {
          window.setTimeout(() => {
            if (active) setIsCatalogBootstrapping(false);
          }, 700);
        }
      });
    // Subscribe to live TMDB platform catalog updates so every OTT/hub box populates and stays fresh automatically
    const unsubscribePlatforms = subscribePlatformCatalogUpdates((pid, items) => {
      if (!active || !pid || items.length === 0) return;
      startTransition(() => {
        setPlatformCatalogMap((prev) => {
          const existing = prev[pid];
          if (
            existing &&
            existing.length === items.length &&
            existing[0]?.id === items[0]?.id &&
            existing[existing.length - 1]?.id === items[items.length - 1]?.id
          ) {
            return prev;
          }
          return { ...prev, [pid]: items };
        });
        setPlatformFailedMap((prev) => (prev[pid] ? { ...prev, [pid]: false } : prev));
        setLoadingPlatformId((cur) => (cur === pid ? null : cur));
      });
    });

    // Promptly auto-populate all platform boxes (Hotstar, SonyLIV, ZEE5, Crunchyroll, Korean, Netflix, Prime) from TMDB during idle
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    const prewarmTimer = window.setTimeout(() => {
      if (!active) return;
      if (typeof win.requestIdleCallback === 'function') {
        win.requestIdleCallback(() => {
          if (active) prewarmAllPlatformCatalogs();
        }, { timeout: 1800 });
      } else {
        prewarmAllPlatformCatalogs();
      }
    }, 2500);

    // Automated background refresh for fresh TMDB movies, Jikan anime, Top 10 rankings, and OTT catalogs
    let lastAutoFeedRefreshAt = Date.now();
    const runBackgroundFeedAutoRefresh = () => {
      if (!active) return;
      if (
        typeof document !== 'undefined' &&
        (document.hidden || document.documentElement.dataset.anivoraPlayerOpen === 'true')
      ) {
        return;
      }
      lastAutoFeedRefreshAt = Date.now();
      void fetchLiveTmdbTrendingAndNewReleases(true).then((freshFeeds) => {
        if (!active) return;
        startTransition(() => {
          setLiveTrendingFeeds(freshFeeds);
        });
      });
      void fetchHomeShowcaseCollections(true).then((freshCollections) => {
        if (!active) return;
        startTransition(() => {
          setShowcaseCollections(freshCollections);
        });
      });
      void fetchJikanTopAnimeFeed(true).then((freshJikan) => {
        if (!active) return;
        startTransition(() => {
          setJikanAnimeFeed(freshJikan);
        });
      });
      void loadNextExpandedCatalogPage('anime', 1);
      void refreshAllPlatformCatalogs(true);
    };

    const autoRefreshInterval = window.setInterval(runBackgroundFeedAutoRefresh, 8 * 60 * 1000);

    const handleVisibilityAutoRefresh = () => {
      if (!active || typeof document === 'undefined' || document.hidden) return;
      if (Date.now() - lastAutoFeedRefreshAt >= 5 * 60 * 1000) {
        runBackgroundFeedAutoRefresh();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityAutoRefresh);
    }

    return () => {
      active = false;
      window.clearTimeout(jikanTimer);
      window.clearTimeout(prewarmTimer);
      window.clearInterval(autoRefreshInterval);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityAutoRefresh);
      }
      unsubscribe();
      unsubscribePlatforms();
    };
  }, []);

  // Instant zero-lag hydration from local admin storage (updated live via catalog events; no redundant re-parse per animeList update)
  const [localAdminItems, setLocalAdminItems] = useState<Anime[]>(() => deduplicateAnimeList(getImmediateLocalAdminItems()));

  // Realtime instant event handler when an admin adds/edits/deletes a title or flushes DB in Admin Panel
  useEffect(() => {
    const handleCatalogUpsert = (e: Event) => {
      const item = (e as CustomEvent<Anime>).detail;
      if (!item || !item.id || !isAllowedAdminItem(item)) return;
      setLocalAdminItems((prev) => deduplicateAnimeList([item, ...prev.filter((a) => a && a.id !== item.id)]));
    };
    const handleCatalogDeleted = (e: Event) => {
      const detail = (e as CustomEvent<{ id?: string; title?: string }>).detail;
      const delId = String(detail?.id || '').trim();
      const delTitle = String(detail?.title || '').trim().toLowerCase();
      if (!delId && !delTitle) return;
      setLocalAdminItems((prev) =>
        prev.filter((a) => {
          if (!a) return false;
          if (delId && a.id === delId) return false;
          if (delTitle && String(a.title || '').trim().toLowerCase() === delTitle) return false;
          return true;
        })
      );
      const syncDeletedCache = () => {
        try {
          const raw = localStorage.getItem(HOME_FEED_CACHE_KEY);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
              const next = parsed.filter((a: any) => {
                if (!a) return false;
                if (delId && a.id === delId) return false;
                if (delTitle && String(a.title || '').trim().toLowerCase() === delTitle) return false;
                return true;
              });
              localStorage.setItem(HOME_FEED_CACHE_KEY, JSON.stringify(next));
            }
          }
        } catch {
          // ignore
        }
      };
      const win = window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      };
      if (typeof win.requestIdleCallback === 'function') {
        win.requestIdleCallback(syncDeletedCache, { timeout: 1200 });
      } else {
        window.setTimeout(syncDeletedCache, 180);
      }
    };
    const handleCatalogFlushed = () => {
      setLocalAdminItems([]);
      try {
        localStorage.removeItem(HOME_FEED_CACHE_KEY);
      } catch {
        // ignore
      }
    };
    window.addEventListener('anivora-catalog-upsert', handleCatalogUpsert);
    window.addEventListener('anivora-catalog-deleted', handleCatalogDeleted);
    window.addEventListener('anivora-catalog-flushed', handleCatalogFlushed);
    return () => {
      window.removeEventListener('anivora-catalog-upsert', handleCatalogUpsert);
      window.removeEventListener('anivora-catalog-deleted', handleCatalogDeleted);
      window.removeEventListener('anivora-catalog-flushed', handleCatalogFlushed);
    };
  }, []);

  const visibleStandoutFeaturedItems = useMemo(() => {
    const deletedIds = readDeletedIds();
    return standoutFeaturedItems.filter((item) => {
      if (!item || !item.id || deletedIds.has(item.id)) return false;
      if (isHomeExcludedAnimeItem(item)) return false;
      if (blockedMovieIds.has(item.id.toLowerCase())) return false;
      const tid = Number(item.tmdbId) || 0;
      if (tid > 0 && blockedTmdbIds.has(tid)) return false;
      return true;
    });
  }, [standoutFeaturedItems, blockedTmdbIds, blockedMovieIds]);

  const filteredStandoutFeaturedShelfItems = useMemo(() => {
    if (deferredPlatformId !== 'all') return [];
    if (deferredCategory === 'all') return visibleStandoutFeaturedItems;
    if (deferredCategory === 'movies') {
      return visibleStandoutFeaturedItems.filter((item) => item.type === 'Movie');
    }
    if (deferredCategory === 'series') {
      return visibleStandoutFeaturedItems.filter((item) => item.type === 'TV Series');
    }
    if (deferredCategory === 'en') {
      return visibleStandoutFeaturedItems.filter(
        (item) => String(item.originalLanguage || '').toLowerCase() === 'en'
      );
    }
    if (deferredCategory === 'korean') {
      return visibleStandoutFeaturedItems.filter(
        (item) => String(item.originalLanguage || '').toLowerCase() === 'ko'
      );
    }
    return [];
  }, [visibleStandoutFeaturedItems, deferredPlatformId, deferredCategory]);

  // Pure Admin & Firestore catalog: 100% of newest Admin published items first
  const feedItems = useMemo(() => {
    const deletedIds = readDeletedIds();
    if (
      localAdminItems.length === 0 &&
      animeList.length === 0 &&
      expandedCatalogItems.length === 0 &&
      (initialCachedHomeFeedRef.current?.length || 0) === 0
    ) {
      return [];
    }

    const combined = [
      ...localAdminItems,
      ...visibleStandoutFeaturedItems,
      ...animeList,
      ...expandedCatalogItems,
      ...(initialCachedHomeFeedRef.current || []),
    ];

    const byIdMap = new Map<string, Anime>();
    const tmdbKeyToId = new Map<string, string>();
    const hasPlayableUrl = (a: Anime) =>
      Boolean(
        (a.videoUrl && !isFakeDemoStreamUrl(a.videoUrl) && !isYoutubeUrl(a.videoUrl)) ||
          (Array.isArray(a.servers) && a.servers.some((s) => s?.url && !isFakeDemoStreamUrl(s.url)))
      );

    for (let i = 0; i < combined.length; i++) {
      const a = combined[i];
      if (!a || !a.id || deletedIds.has(a.id) || isHomeExcludedAnimeItem(a) || isNSFWOrInappropriateItem(a)) continue;

      const existing = byIdMap.get(a.id);
      const isCleanStandoutOrSpotlight =
        Boolean((a as any)?.isStandoutFeaturedTitle) ||
        isStandoutFeaturedTmdbId(a.tmdbId) ||
        Boolean((a as any)?.isHeroSpotlightMovie);
      if (
        existing &&
        !isCleanStandoutOrSpotlight &&
        (existing.posterUrl || !a.posterUrl) &&
        (hasPlayableUrl(existing) || !hasPlayableUrl(a))
      ) {
        continue;
      }

      if (!isAllowedAdminItem(a, blockedTmdbIds, blockedMovieIds)) continue;
      const rawTitle = String(a.title || a.originalTitle || a.id).trim();
      if (!rawTitle) continue;

      const baseTitleKey = getNormalizedBaseTitleKey(rawTitle);
      if (baseTitleKey && deletedIds.has(`title:${baseTitleKey}`)) continue;

      const tid = Number(a.tmdbId) || 0;
      const isTvEntry =
        String(a.type || '').toLowerCase().includes('series') ||
        String(a.type || '').toLowerCase() === 'tv' ||
        String(a.id || '').toLowerCase().startsWith('tmdb-tv-');
      const tmdbKey = tid > 0 ? `${isTvEntry ? 'tv' : 'movie'}:${tid}` : '';
      if (!existing) {
        // Strict deduplication by media-scoped tmdbId so zero duplicate posters appear on Home without TV/Movie collisions
        const existingIdForTmdb = tmdbKey ? tmdbKeyToId.get(tmdbKey) : undefined;
        if (existingIdForTmdb) {
          // Prefer clean TMDB Standout / Hero Spotlight metadata over any older legacy seed sharing the same tmdbId
          const prevItem = byIdMap.get(existingIdForTmdb);
          if (
            isCleanStandoutOrSpotlight &&
            !(
              Boolean((prevItem as any)?.isStandoutFeaturedTitle) ||
              Boolean((prevItem as any)?.isHeroSpotlightMovie)
            )
          ) {
            byIdMap.delete(existingIdForTmdb);
            tmdbKeyToId.set(tmdbKey, a.id);
            byIdMap.set(a.id, a);
          }
          continue;
        }
        if (tmdbKey) tmdbKeyToId.set(tmdbKey, a.id);
        byIdMap.set(a.id, a);
      } else {
        const prevIsCleanStandout =
          Boolean((existing as any)?.isStandoutFeaturedTitle) ||
          isStandoutFeaturedTmdbId(existing.tmdbId);
        if (prevIsCleanStandout && !isCleanStandoutOrSpotlight) {
          continue;
        }
        const incStream = hasPlayableUrl(a);
        const exStream = hasPlayableUrl(existing);
        if (isCleanStandoutOrSpotlight || (incStream && !exStream) || (!existing.posterUrl && a.posterUrl)) {
          byIdMap.set(a.id, {
            ...existing,
            ...a,
            posterUrl: a.posterUrl || existing.posterUrl,
            bannerUrl: a.bannerUrl || existing.bannerUrl,
            videoUrl: isCleanStandoutOrSpotlight ? '' : incStream ? a.videoUrl : existing.videoUrl,
            servers: isCleanStandoutOrSpotlight
              ? undefined
              : a.servers && a.servers.length > 0
                ? a.servers
                : existing.servers,
          });
        }
      }
    }

    const sorted = sortLiveItemsNewestFirst(Array.from(byIdMap.values()));
    return deduplicateAnimeList(sorted);
  }, [
    animeList,
    localAdminItems,
    visibleStandoutFeaturedItems,
    expandedCatalogItems,
    blockedTmdbIds,
    blockedMovieIds,
  ]);

  // Pre-Display Validated Modern Catalog: AniVora's original curated modern movies & blockbusters first,
  // followed by all verified catalog titles and auto-expanded TMDB titles
  const primaryFeedItems = useMemo(() => {
    const verified = feedItems.filter((item) => {
      if (isInternetArchiveAutoPostItem(item)) return false;
      if (isYoutubeOnlyCatalogItem(item)) return false;
      if (isNSFWOrInappropriateItem(item)) return false;
      if (isOutdatedGeneralCatalogItem(item)) return false;
      return passesPreDisplayValidationGate(item, hasPlayableDirectStream(item), blockedTmdbIds, blockedMovieIds);
    });

    const blockbusterKeywords = [
      'pushpa 2',
      'stree 2',
      'kalki',
      'chhaava',
      'dhurandhar',
      'deadpool',
      'venom',
      'thunderbolts',
      'mufasa',
      'dune',
      'moana 2',
      'devara',
      'lucky baskhar',
      'singham again',
      'bhool bhulaiyaa 3',
      'squid game',
      'solo leveling',
      'demon slayer',
      'jujutsu kaisen',
      'mirzapur',
      'panchayat',
    ];

    const directCrowdFavorites: Anime[] = [];
    const directBlockbusters: Anime[] = [];
    const directCuratedHindi: Anime[] = [];
    const directFeaturedPlayable: Anime[] = [];
    const directFirestoreVerified: Anime[] = [];
    const directCatalogVerified: Anime[] = [];
    const embedCrowdFavorites: Anime[] = [];
    const embedRoutedBlockbusters: Anime[] = [];
    const embedRoutedTmdb: Anime[] = [];

    for (const item of verified) {
      const isDirectPlayable = hasPlayableDirectStream(item);
      const isCrowdFav = Boolean((item as any)?.isCrowdFavorite);
      const titleLower = String(item.title || item.originalTitle || '').toLowerCase();
      const isBlockbuster =
        Boolean((item as any)?.isCuratedBlockbuster) ||
        blockbusterKeywords.some((kw) => titleLower.includes(kw));

      if (isDirectPlayable) {
        if (isCrowdFav) {
          directCrowdFavorites.push(item);
        } else if (isBlockbuster) {
          directBlockbusters.push(item);
        } else if ((item as any)?.isTopCuratedHindi) {
          directCuratedHindi.push(item);
        } else if ((item as any)?.isTopFeaturedCatalog) {
          directFeaturedPlayable.push(item);
        } else if (!(item as any)?.isExpandedCatalog) {
          directFirestoreVerified.push(item);
        } else {
          directCatalogVerified.push(item);
        }
      } else if (isCrowdFav) {
        embedCrowdFavorites.push(item);
      } else if (isBlockbuster) {
        embedRoutedBlockbusters.push(item);
      } else {
        embedRoutedTmdb.push(item);
      }
    }

    const sortedDirectCrowdFavorites = sortByScoreDesc(directCrowdFavorites, (m) => getFreshnessSortScore(m));
    const sortedEmbedCrowdFavorites = sortByScoreDesc(embedCrowdFavorites, (m) => getFreshnessSortScore(m));
    const sortedDirectBlockbusters = sortByScoreDesc(directBlockbusters, (m) => getFreshnessSortScore(m));
    const sortedDirectCuratedHindi = sortByScoreDesc(directCuratedHindi, (m) => getFreshnessSortScore(m));
    const sortedDirectFeaturedPlayable = sortByScoreDesc(directFeaturedPlayable, (m) => getFreshnessSortScore(m));
    const sortedDirectFirestoreVerified = sortByScoreDesc(directFirestoreVerified, (m) => getFreshnessSortScore(m));
    const sortedDirectCatalog = sortByScoreDesc(directCatalogVerified, (m) => getFreshnessSortScore(m));
    const sortedEmbedBlockbusters = sortByScoreDesc(embedRoutedBlockbusters, (m) => getFreshnessSortScore(m));
    const sortedEmbedRoutedTmdb = sortByScoreDesc(embedRoutedTmdb, (m) => getFreshnessSortScore(m));

    const combinedBuckets = [
      ...sortedDirectCrowdFavorites,
      ...sortedEmbedCrowdFavorites,
      ...sortedDirectBlockbusters,
      ...sortedDirectCuratedHindi,
      ...sortedDirectFeaturedPlayable,
      ...sortedDirectFirestoreVerified,
      ...sortedDirectCatalog,
      ...sortedEmbedBlockbusters,
      ...sortedEmbedRoutedTmdb,
    ];

    const ultraFresh2025Plus = combinedBuckets.filter((m) => (Number(m?.releaseYear) || 0) >= 2025);
    const recent2024 = combinedBuckets.filter((m) => (Number(m?.releaseYear) || 0) < 2025);

    return [...ultraFresh2025Plus, ...recent2024];
  }, [feedItems, blockedTmdbIds, blockedMovieIds]);

  // Massive Anime collection: ALL Hindi-dubbed & global Anime Series + Anime Movies (TMDB + Jikan v4)
  const { animeSeriesCatalogItems, animeMoviesCatalogItems } = useMemo(() => {
    const deletedIds = readDeletedIds();
    const combined = [
      ...getCuratedTopAnimeMovieItems(),
      ...(liveTrendingFeeds.newAnimeSeries || []),
      ...(jikanAnimeFeed.airingAnime || []),
      ...(jikanAnimeFeed.topAnime || []),
      ...(jikanAnimeFeed.animeMovies || []),
      ...localAdminItems,
      ...animeList,
      ...expandedCatalogItems,
    ];
    const seriesById = new Map<string, Anime>();
    const moviesById = new Map<string, Anime>();
    const seenSeriesTmdb = new Set<number>();
    const seenMoviesTmdb = new Set<number>();

    const isAnimeCandidate = (item: Anime): boolean => {
      const cat = String(item.category || '').toLowerCase();
      const bucket = String((item as any).catalogBucket || '').toLowerCase();
      const lang = String(item.originalLanguage || '').toLowerCase();
      const genres = Array.isArray(item.genres) ? item.genres.map((g) => g.toLowerCase()) : [];
      return (
        bucket === 'anime' ||
        bucket === 'anime_movie' ||
        cat.includes('anime') ||
        isHindiAnimeSeriesItem(item) ||
        isStrictAnimeItem(item) ||
        (lang === 'ja' && genres.includes('animation'))
      );
    };

    const isAnimeMovie = (item: Anime): boolean => {
      const cat = String(item.category || '').toLowerCase();
      const bucket = String((item as any).catalogBucket || '').toLowerCase();
      const crowdCat = String((item as any).crowdCategory || '').toLowerCase();
      const type = String(item.type || '').toLowerCase().trim();
      const mediaType = String((item as any).mediaType || (item as any).media_type || '').toLowerCase().trim();
      const rawId = String(item.id || '').toLowerCase().trim();
      const titleLower = String(item.title || item.originalTitle || '').toLowerCase();
      const isExplicitTv =
        type === 'tv series' ||
        type === 'series' ||
        type === 'tv' ||
        rawId.startsWith('tmdb-tv-');

      if (bucket === 'anime_movie' || crowdCat === 'anime_movie' || cat.includes('anime movie')) {
        return true;
      }
      if (type === 'movie' || type === 'film' || type === 'feature film' || mediaType === 'movie') {
        return true;
      }
      if (
        !isExplicitTv &&
        (rawId.startsWith('tmdb-movie-') ||
          rawId.startsWith('tmdb-anime-movie-') ||
          rawId.startsWith('tmdb-spotlight-') ||
          rawId.startsWith('tmdb-featured-') ||
          rawId.startsWith('tmdb-crowd-'))
      ) {
        return true;
      }
      if (
        !isExplicitTv &&
        Number(item.totalSeasons || 0) <= 1 &&
        Number(item.totalEpisodes || 0) <= 1 &&
        /\b(?:the\s+movie|film\s*:|infinity\s+castle|mugen\s+train|reze\s+arc|reawakening|jujutsu\s+kaisen\s+0|one\s+piece\s+film|code\s*:\s*white|dumpster\s+battle|episode\s+nagi)\b/i.test(
          titleLower
        )
      ) {
        return true;
      }
      return false;
    };

    for (const item of combined) {
      if (!item || !item.id || deletedIds.has(item.id) || isNSFWOrInappropriateItem(item)) continue;
      if ((item as any).isAdminUnverifiedQueue) continue;
      if (
        isBiggBossCatalogShow(item) ||
        isExcludedBiggBossItem(item) ||
        isUnreleasedPlaceholderMovie(item) ||
        isUnreleasedOrBlockedHomeTitle(item) ||
        isInternetArchiveAutoPostItem(item)
      ) {
        continue;
      }
      if (isFakeDemoStreamUrl(item.videoUrl) || isLegacyInjectedFallbackVideo(item.videoUrl) || isBlockedScraperUrl(item.videoUrl)) continue;
      if (!passesPreDisplayValidationGate(item, hasPlayableDirectStream(item), blockedTmdbIds, blockedMovieIds)) continue;
      if (!isAnimeCandidate(item)) continue;

      const animeMovieFlag = isAnimeMovie(item);
      if (isOutdatedGeneralCatalogItem(item, { isAnime: true })) continue;

      const tid = Number(item.tmdbId) || 0;
      if (animeMovieFlag) {
        if (tid > 0 && seenMoviesTmdb.has(tid)) continue;
        if (!moviesById.has(item.id)) {
          if (tid > 0) seenMoviesTmdb.add(tid);
          moviesById.set(item.id, item);
        }
      } else {
        if (tid > 0 && seenSeriesTmdb.has(tid)) continue;
        if (!seriesById.has(item.id)) {
          if (tid > 0) seenSeriesTmdb.add(tid);
          seriesById.set(item.id, item);
        }
      }
    }

    const scoreAnimeItem = (item: Anime): number =>
      getFreshnessSortScore(item) +
      (Boolean((item as any)?.isActionAnime) ? 80 : 0) +
      (Boolean((item as any)?.isShinChanCollection) ? 65 : 0) +
      (Boolean((item as any)?.isLiveTmdbTrending) ? 55 : 0) +
      (item.isFeatured ? 40 : 0) +
      (isHindiAnimeSeriesItem(item) ? 35 : 0);

    for (const scItem of [...shinChanCatalog.allShinChan, ...shinChanCatalog.cartoonAnimeFeed]) {
      if (!scItem || !scItem.id) continue;
      const tid = Number(scItem.tmdbId) || 0;
      const isScMovie = isAnimeMovie(scItem);
      if (isScMovie) {
        if (tid > 0 && seenMoviesTmdb.has(tid)) continue;
        if (!moviesById.has(scItem.id)) {
          if (tid > 0) seenMoviesTmdb.add(tid);
          moviesById.set(scItem.id, scItem);
        }
      } else {
        if (tid > 0 && seenSeriesTmdb.has(tid)) continue;
        if (!seriesById.has(scItem.id)) {
          if (tid > 0) seenSeriesTmdb.add(tid);
          seriesById.set(scItem.id, scItem);
        }
      }
    }

    return {
      animeSeriesCatalogItems: sortByScoreDesc(Array.from(seriesById.values()), scoreAnimeItem),
      animeMoviesCatalogItems: sortByScoreDesc(Array.from(moviesById.values()), scoreAnimeItem),
    };
  }, [
    liveTrendingFeeds.newAnimeSeries,
    jikanAnimeFeed,
    localAdminItems,
    animeList,
    expandedCatalogItems,
    blockedTmdbIds,
    blockedMovieIds,
    shinChanCatalog,
  ]);

  // Persist clean merged Home feed asynchronously without wiping cache on transient states
  useEffect(() => {
    if (feedItems.length > 0) {
      scheduleSaveCachedHomeFeed(feedItems);
    }
  }, [feedItems]);

  // Pre-index primary Home catalog in the off-main-thread Web Worker during idle time
  useEffect(() => {
    if (!isDataWorkerActive() || primaryFeedItems.length === 0) return;
    let cancelled = false;
    const versionKey = `home:${primaryFeedItems.length}:${primaryFeedItems[0]?.id || ''}:${primaryFeedItems[primaryFeedItems.length - 1]?.id || ''}`;
    const runSync = () => {
      if (cancelled) return;
      void workerSyncCatalogIndex(primaryFeedItems, versionKey);
    };
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === 'function') {
      const idleId = win.requestIdleCallback(runSync, { timeout: 1200 });
      return () => {
        cancelled = true;
        win.cancelIdleCallback?.(idleId);
      };
    }
    const timer = window.setTimeout(runSync, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [primaryFeedItems]);

  // Clean worker cancellation on unmount so background catalog requests never pile up
  useEffect(() => {
    return () => {
      cancelWorkerGroup('home-pagination');
      cancelWorkerGroup('platform');
      cancelWorkerGroup('trending-showcase');
      cancelWorkerGroup('home-showcase-collections');
    };
  }, []);

  const isSeriesItemHelper = useCallback((item: Anime) => {
    const cat = String(item.category || '').toLowerCase().trim();
    const type = String(item.type || '').toLowerCase().trim();
    return (
      type === 'tv series' ||
      type === 'series' ||
      type === 'tv' ||
      cat.includes('web series') ||
      cat.includes('tv series') ||
      cat.includes('shows') ||
      Boolean(item.totalEpisodes && item.totalEpisodes > 1 && type !== 'movie')
    );
  }, []);

  // Curated Mixed Latest Home Showcase (Hero Spotlight + Trending/New-Release Showcase + Bollywood, Hollywood & Web Series — Anime lives inside Crunchyroll)
  const homeShowcaseRows = useMemo(() => {
    const heroSpotlightMovies = primaryFeedItems
      .filter(
        (item) =>
          !isHomeExcludedAnimeItem(item) &&
          !isSeriesItemHelper(item) &&
          (Boolean((item as any)?.isHeroSpotlightMovie) || isHeroSpotlightTmdbId(item.tmdbId))
      )
      .sort((a, b) => {
        const rankA =
          Number((a as any)?.heroSpotlightRank) ||
          HERO_SPOTLIGHT_RANK_MAP.get(Number(a.tmdbId) || 0) ||
          999;
        const rankB =
          Number((b as any)?.heroSpotlightRank) ||
          HERO_SPOTLIGHT_RANK_MAP.get(Number(b.tmdbId) || 0) ||
          999;
        return rankA - rankB;
      });

    const sanitizeShowcaseCandidate = (item: Anime): boolean => {
      if (!item || !item.id || !item.posterUrl) return false;
      if (isHomeExcludedAnimeItem(item) || isNSFWOrInappropriateItem(item) || isExcludedBiggBossItem(item)) return false;
      if (isUnreleasedOrBlockedHomeTitle(item) || isUnreleasedPlaceholderMovie(item)) return false;
      const tid = Number(item.tmdbId) || 0;
      if (tid > 0 && blockedTmdbIds.has(tid)) return false;
      if (blockedMovieIds.has(item.id)) return false;
      return true;
    };

    const primaryByMediaKey = new Map<string, Anime>();
    for (const item of primaryFeedItems) {
      const tid = Number(item?.tmdbId) || 0;
      if (tid <= 0) continue;
      const mediaKey = getMediaDedupKey(item);
      if (mediaKey && !primaryByMediaKey.has(mediaKey)) {
        primaryByMediaKey.set(mediaKey, item);
      }
    }

    const enrichFromPrimary = (list: Anime[]): Anime[] =>
      list
        .filter(sanitizeShowcaseCandidate)
        .map((item) => {
          const tid = Number(item.tmdbId) || 0;
          const mediaKey = tid > 0 ? getMediaDedupKey(item) : '';
          const match = mediaKey ? primaryByMediaKey.get(mediaKey) : undefined;
          if (!match) return item;
          // Guard against accidental cross-title or cross-year overwrite
          const itemTitleKey = getNormalizedBaseTitleKey(item.title || item.originalTitle || '');
          const matchTitleKey = getNormalizedBaseTitleKey(match.title || match.originalTitle || '');
          const titlesCompatible =
            !itemTitleKey ||
            !matchTitleKey ||
            itemTitleKey === matchTitleKey ||
            itemTitleKey.includes(matchTitleKey) ||
            matchTitleKey.includes(itemTitleKey);
          const itemYear = Number(item.releaseYear) || 0;
          const matchYear = Number(match.releaseYear) || 0;
          const yearsCompatible =
            itemYear <= 0 || matchYear <= 0 || Math.abs(itemYear - matchYear) <= 1;
          if (!titlesCompatible || !yearsCompatible) return item;
          return {
            ...match,
            ...item,
            id: item.id,
            tmdbId: item.tmdbId,
            title: item.title,
            type: item.type,
            posterUrl: item.posterUrl || match.posterUrl,
            bannerUrl: item.bannerUrl || match.bannerUrl,
            videoUrl: item.videoUrl || match.videoUrl || '',
            servers:
              Array.isArray(item.servers) && item.servers.length > 0 ? item.servers : match.servers,
          };
        });

    const featuredTrendingItems = primaryFeedItems
      .filter(
        (item) =>
          !isHomeExcludedAnimeItem(item) &&
          !isSeriesItemHelper(item) &&
          (Boolean((item as any)?.isTrendingNewRelease) || isTrendingNewReleaseTmdbId(item.tmdbId))
      )
      .sort((a, b) => {
        const rankA =
          Number((a as any)?.trendingNewReleaseRank) ||
          TRENDING_NEW_RELEASE_RANK_MAP.get(Number(a.tmdbId) || 0) ||
          999;
        const rankB =
          Number((b as any)?.trendingNewReleaseRank) ||
          TRENDING_NEW_RELEASE_RANK_MAP.get(Number(b.tmdbId) || 0) ||
          999;
        return rankA - rankB;
      });

    const trendingNowMovies = interleaveUniqueLists([
      enrichFromPrimary(liveTrendingFeeds.trending),
      featuredTrendingItems,
    ]).slice(0, 60);

    const featuredViral2026Items = primaryFeedItems
      .filter(
        (item) =>
          !isHomeExcludedAnimeItem(item) &&
          !isSeriesItemHelper(item) &&
          (Number(item.releaseYear) >= 2026 || isViral2026MovieTmdbId(item.tmdbId))
      )
      .sort((a, b) => {
        const rankA = TRENDING_NEW_RELEASE_RANK_MAP.get(Number(a.tmdbId) || 0) || 999;
        const rankB = TRENDING_NEW_RELEASE_RANK_MAP.get(Number(b.tmdbId) || 0) || 999;
        if (rankA !== rankB) return rankA - rankB;
        return (Number(b.rating) || 0) - (Number(a.rating) || 0);
      });

    const viral2026Movies = interleaveUniqueLists([
      enrichFromPrimary(liveTrendingFeeds.viral2026 || []),
      featuredViral2026Items,
    ]).slice(0, 60);

    const newReleasesSortedCurated = [...featuredTrendingItems].sort((a, b) => {
      const da = String((a as any)?.releaseDate || `${a.releaseYear}-01-01`);
      const db = String((b as any)?.releaseDate || `${b.releaseYear}-01-01`);
      if (db !== da) return db.localeCompare(da);
      return (
        (TRENDING_NEW_RELEASE_RANK_MAP.get(Number(a.tmdbId) || 0) || 999) -
        (TRENDING_NEW_RELEASE_RANK_MAP.get(Number(b.tmdbId) || 0) || 999)
      );
    });

    const newReleasesMovies = interleaveUniqueLists([
      enrichFromPrimary(liveTrendingFeeds.newReleases),
      newReleasesSortedCurated,
    ]).slice(0, 60);

    const liveCombinedMovies = interleaveUniqueLists([
      enrichFromPrimary(liveTrendingFeeds.viral2026 || []),
      enrichFromPrimary(liveTrendingFeeds.newReleases || []),
      enrichFromPrimary(liveTrendingFeeds.trending || []),
    ]);

    const bollywoodHits = sortByScoreDesc(
      interleaveUniqueLists([
        liveCombinedMovies.filter(
          (item) => !isHomeExcludedAnimeItem(item) && !isSeriesItemHelper(item) && isGenuineIndianHindiEntry(item)
        ),
        primaryFeedItems.filter(
          (item) => !isHomeExcludedAnimeItem(item) && !isSeriesItemHelper(item) && isGenuineIndianHindiEntry(item)
        ),
      ]),
      (m) => getFreshnessSortScore(m)
    );

    const isHollywoodMovieCandidate = (item: Anime): boolean => {
      if (isHomeExcludedAnimeItem(item) || isSeriesItemHelper(item) || isUnreleasedOrBlockedHomeTitle(item)) return false;
      const cat = String(item.category || '').toLowerCase().trim();
      const lang = String(item.originalLanguage || '').toLowerCase().trim();
      const bucket = String((item as any)?.catalogBucket || '').toLowerCase().trim();
      return (
        (cat.includes('hollywood') || lang === 'en' || bucket === 'hollywood' || bucket === 'superhero') &&
        !cat.includes('chinese') &&
        !cat.includes('japanese')
      );
    };

    const hollywoodHits = sortByScoreDesc(
      interleaveUniqueLists([
        liveCombinedMovies.filter(isHollywoodMovieCandidate),
        primaryFeedItems.filter(isHollywoodMovieCandidate),
      ]),
      (m) => getFreshnessSortScore(m)
    );

    const freshBollywood2025Plus = bollywoodHits.filter((m) => (Number(m.releaseYear) || 0) >= 2025);
    const freshHollywood2025Plus = hollywoodHits.filter((m) => (Number(m.releaseYear) || 0) >= 2025);

    const newBollywoodAndHollywood = interleaveUniqueLists([
      freshBollywood2025Plus.length > 0 ? freshBollywood2025Plus : bollywoodHits,
      freshHollywood2025Plus.length > 0 ? freshHollywood2025Plus : hollywoodHits,
    ]);

    const hindiSeriesHits = sortByScoreDesc(
      primaryFeedItems.filter((item) => {
        if (isHomeExcludedAnimeItem(item) || !isSeriesItemHelper(item) || isUnreleasedOrBlockedHomeTitle(item)) {
          return false;
        }
        const lang = String(item.originalLanguage || '').toLowerCase().trim();
        const cat = String(item.category || '').toLowerCase().trim();
        if (cat.includes('hollywood') || lang === 'en' || lang === 'ja' || lang === 'ko' || lang === 'zh') {
          return false;
        }
        return lang === 'hi';
      }),
      (m) => getFreshnessSortScore(m)
    );

    const mixedHeroItems = interleaveUniqueLists([
      heroSpotlightMovies,
      visibleStandoutFeaturedItems,
      trendingNowMovies.slice(0, 10),
      newBollywoodAndHollywood.slice(0, 10),
      viral2026Movies.slice(0, 8),
    ]);

    const priorityLead = interleaveUniqueLists([
      heroSpotlightMovies.slice(0, 12),
      visibleStandoutFeaturedItems.slice(0, 10),
      trendingNowMovies.slice(0, 9),
      newBollywoodAndHollywood.slice(0, 9),
      viral2026Movies.slice(0, 9),
      newReleasesMovies.slice(0, 6),
    ]);
    const priorityLeadKeys = new Set(priorityLead.map((item) => getMediaDedupKey(item)));
    const restMixedFeed = interleaveUniqueLists(
      [
        visibleStandoutFeaturedItems,
        newBollywoodAndHollywood,
        bollywoodHits,
        hollywoodHits,
        hindiSeriesHits,
        primaryFeedItems,
      ],
      priorityLeadKeys
    );
    const allMixedFeed = [...priorityLead, ...restMixedFeed];

    return {
      heroSpotlightMovies,
      trendingNowMovies,
      viral2026Movies,
      newReleasesMovies,
      bollywoodHits,
      hollywoodHits,
      newBollywoodAndHollywood,
      trendingAnimeMix: [] as Anime[],
      shinChanMix: [] as Anime[],
      hindiSeriesHits,
      mixedHeroItems: mixedHeroItems.length > 0 ? mixedHeroItems : primaryFeedItems,
      allMixedFeed,
    };
  }, [
    primaryFeedItems,
    visibleStandoutFeaturedItems,
    isSeriesItemHelper,
    liveTrendingFeeds,
    blockedTmdbIds,
    blockedMovieIds,
  ]);

  // Auto top-up active platform box via TMDB pagination if initial page has fewer than 54 items
  useEffect(() => {
    if (selectedPlatformId === 'all') return;
    if (loadingPlatformId === selectedPlatformId) return;
    const currentCount = (platformCatalogMap[selectedPlatformId] || []).length;
    if (currentCount > 0 && currentCount < 54 && getPlatformCatalogHasMore(selectedPlatformId)) {
      void loadNextPlatformCatalogPage(selectedPlatformId);
    }
  }, [selectedPlatformId, loadingPlatformId, platformCatalogMap]);

  // Active platform slice only: prevents background prewarming of other platforms from re-running filteredFeedItems when on 'all'
  const activePlatformCatalogItems =
    deferredPlatformId !== 'all'
      ? platformCatalogMap[deferredPlatformId]
      : deferredCategory === 'korean'
        ? platformCatalogMap['korean']
        : undefined;

  const filteredFeedItems = useMemo(() => {
    const allLatestFeed = homeShowcaseRows.allMixedFeed;

    const isAnimeEntry = (item: Anime): boolean => {
      const cat = String(item.category || '').toLowerCase();
      const bucket = String((item as any).catalogBucket || '').toLowerCase();
      const lang = String(item.originalLanguage || '').toLowerCase();
      const genres = Array.isArray(item.genres) ? item.genres.map((g) => g.toLowerCase()) : [];
      return (
        bucket === 'anime' ||
        bucket === 'anime_movie' ||
        cat.includes('anime') ||
        isHindiAnimeSeriesItem(item) ||
        isStrictAnimeItem(item) ||
        (lang === 'ja' && genres.includes('animation'))
      );
    };

    const isAnimeMovieEntry = (item: Anime): boolean => {
      const cat = String(item.category || '').toLowerCase();
      const bucket = String((item as any).catalogBucket || '').toLowerCase();
      const crowdCat = String((item as any).crowdCategory || '').toLowerCase();
      const type = String(item.type || '').toLowerCase().trim();
      const mediaType = String((item as any).mediaType || (item as any).media_type || '').toLowerCase().trim();
      const rawId = String(item.id || '').toLowerCase().trim();
      const titleLower = String(item.title || item.originalTitle || '').toLowerCase();
      const isExplicitTv =
        type === 'tv series' ||
        type === 'series' ||
        type === 'tv' ||
        rawId.startsWith('tmdb-tv-');

      if (bucket === 'anime_movie' || crowdCat === 'anime_movie' || cat.includes('anime movie')) {
        return true;
      }
      if (type === 'movie' || type === 'film' || type === 'feature film' || mediaType === 'movie') {
        return true;
      }
      if (
        !isExplicitTv &&
        (rawId.startsWith('tmdb-movie-') ||
          rawId.startsWith('tmdb-anime-movie-') ||
          rawId.startsWith('tmdb-spotlight-') ||
          rawId.startsWith('tmdb-featured-') ||
          rawId.startsWith('tmdb-crowd-'))
      ) {
        return true;
      }
      if (
        !isExplicitTv &&
        Number(item.totalSeasons || 0) <= 1 &&
        Number(item.totalEpisodes || 0) <= 1 &&
        /\b(?:the\s+movie|film\s*:|infinity\s+castle|mugen\s+train|reze\s+arc|reawakening|jujutsu\s+kaisen\s+0|one\s+piece\s+film|code\s*:\s*white|dumpster\s+battle|episode\s+nagi)\b/i.test(
          titleLower
        )
      ) {
        return true;
      }
      return false;
    };

    const isAnimeSeriesOnlyEntry = (item: Anime): boolean =>
      isAnimeEntry(item) && !isAnimeMovieEntry(item);

    const isHindiEntry = (item: Anime): boolean => {
      if (isGenuineIndianHindiEntry(item) || isHindiAnimeSeriesItem(item)) return true;
      const raw = item as any;
      if (raw.isTopCuratedHindi || raw.isPanIndiaHindi || raw.hindiDubAvailable) return true;
      const lang = String(item.originalLanguage || '').toLowerCase().trim();
      const audio = String(raw.audioLanguage || raw.language || '').toLowerCase().trim();
      const cat = String(item.category || '').toLowerCase().trim();
      return lang === 'hi' || audio.includes('hindi') || cat.includes('hindi') || cat.includes('bollywood');
    };

    const buildPlatformBaseItems = (): Anime[] => {
      if (deferredPlatformId === 'all') {
        return allLatestFeed;
      }

      const deletedIds = readDeletedIds();
      const livePlatformItems =
        activePlatformCatalogItems || getCachedPlatformCatalog(deferredPlatformId);

      if (livePlatformItems.length > 0) {
        const sanitizedLive = livePlatformItems.filter((item) => {
          if (!item || !item.id) return false;
          if (deletedIds.has(item.id)) return false;
          if (isNSFWOrInappropriateItem(item) || isExcludedBiggBossItem(item)) return false;
          if (isUnreleasedOrBlockedHomeTitle(item)) return false;
          if (
            isOutdatedGeneralCatalogItem(item, {
              isAnime: deferredPlatformId === 'crunchyroll',
              isKorean: deferredPlatformId === 'korean',
              isPlatformCatalog: true,
            })
          ) {
            return false;
          }
          const tid = Number(item.tmdbId) || 0;
          if (tid > 0 && blockedTmdbIds.has(tid)) return false;
          if (blockedMovieIds.has(item.id)) return false;
          return true;
        });

        if (sanitizedLive.length > 0) {
          return deduplicateAnimeList(sanitizedLive);
        }
      }

      // Wait briefly while live platform TMDB fetch runs before activating curated catalog fallback
      if (!platformFailedMap[deferredPlatformId]) {
        return [];
      }

      // Curated platform-matched fallback from verified catalog so OTT tabs NEVER falsely show 0 titles
      if (deferredPlatformId === 'korean') {
        const directKorean = allLatestFeed.filter(
          (item) =>
            String(item.originalLanguage || '').toLowerCase() === 'ko' ||
            String((item as any)?.catalogBucket || '').toLowerCase() === 'korean' ||
            String(item.category || '').toLowerCase().includes('korean')
        );
        if (directKorean.length > 0) return deduplicateAnimeList(directKorean);
      }

      if (deferredPlatformId === 'crunchyroll') {
        const animePool = animeSeriesCatalogItems.filter(
          (item) =>
            !isAnimeMovieEntry(item) &&
            (isStrictAnimeItem(item) || String(item.category || '').toLowerCase().includes('anime'))
        );
        if (animePool.length > 0) return deduplicateAnimeList(animePool);
      }

      const explicitlyTagged = allLatestFeed.filter(
        (item) => String((item as any)?.platformId || '').toLowerCase() === deferredPlatformId
      );
      if (explicitlyTagged.length >= 12) {
        return deduplicateAnimeList(explicitlyTagged);
      }

      // Deterministic platform-flavored slices from verified TMDB catalog (distinct per platform)
      const verifiedPool = allLatestFeed.filter((item) => !isStrictAnimeItem(item) && Boolean(item.posterUrl));
      const isHindiOrSouth = (it: Anime) => {
        const lang = String(it.originalLanguage || '').toLowerCase();
        const cat = String(it.category || '').toLowerCase();
        return lang === 'hi' || lang === 'ta' || lang === 'te' || lang === 'ml' || lang === 'kn' || cat.includes('bollywood') || cat.includes('south');
      };
      const isSeries = (it: Anime) => {
        const tp = String(it.type || '').toLowerCase();
        return tp.includes('series') || tp === 'tv' || String(it.id || '').toLowerCase().startsWith('tmdb-tv-');
      };

      let platformSlice: Anime[] = [];
      switch (deferredPlatformId) {
        case 'netflix':
          platformSlice = [
            ...verifiedPool.filter((it) => isSeries(it) || String(it.originalLanguage || '').toLowerCase() === 'en'),
            ...verifiedPool.filter(isHindiOrSouth),
          ];
          break;
        case 'prime':
          platformSlice = [
            ...verifiedPool.filter((it) => isSeries(it) || (it.genres || []).some((g) => /action|thriller|sci-fi|crime/i.test(g))),
            ...verifiedPool.filter(isHindiOrSouth),
          ];
          break;
        case 'hotstar':
          platformSlice = [
            ...verifiedPool.filter(isHindiOrSouth),
            ...verifiedPool.filter((it) => (it.genres || []).some((g) => /adventure|fantasy|action|family/i.test(g))),
          ];
          break;
        case 'sonyliv':
          platformSlice = [
            ...verifiedPool.filter((it) => isHindiOrSouth(it) && (isSeries(it) || (it.genres || []).some((g) => /thriller|crime|drama/i.test(g)))),
            ...verifiedPool.filter(isHindiOrSouth),
          ];
          break;
        case 'zee5':
          platformSlice = [
            ...verifiedPool.filter((it) => isHindiOrSouth(it)),
            ...verifiedPool.filter((it) => !isHindiOrSouth(it)),
          ];
          break;
        default:
          platformSlice = verifiedPool;
          break;
      }

      // Offset slice deterministically per platform so each OTT box showcases distinct featured titles even offline
      const platformOffsetMap: Record<string, number> = {
        netflix: 0,
        prime: 8,
        hotstar: 4,
        sonyliv: 12,
        zee5: 16,
        korean: 6,
      };
      const offset = platformOffsetMap[deferredPlatformId] ?? 0;
      const deduped = deduplicateAnimeList([...explicitlyTagged, ...platformSlice]);
      if (deduped.length > offset + 12) {
        return [...deduped.slice(offset), ...deduped.slice(0, offset)].slice(0, 96);
      }
      return deduped.slice(0, 96);
    };

    const applyPlatformMediaFilter = (items: Anime[]): Anime[] => {
      if (deferredPlatformId === 'all' || platformMediaFilter === 'all') return items;
      if (platformMediaFilter === 'anime') {
        const animeOnly = items.filter(isAnimeSeriesOnlyEntry);
        return animeOnly.length > 0 ? animeOnly : items;
      }
      const moviesOnly = items.filter((it) => !isSeriesItemHelper(it));
      return moviesOnly.length > 0 ? moviesOnly : items;
    };

    const platformBase = applyPlatformMediaFilter(buildPlatformBaseItems());
    if (deferredCategory === 'all') {
      return platformBase;
    }

    if (deferredCategory === 'korean') {
      const koreanItems =
        activePlatformCatalogItems || getCachedPlatformCatalog('korean');
      if (koreanItems.length > 0) {
        return deduplicateAnimeList(koreanItems);
      }
      return platformBase;
    }

    if (deferredCategory === 'anime') {
      if (deferredPlatformId !== 'all') {
        return platformBase.filter(isAnimeSeriesOnlyEntry);
      }
      return interleaveUniqueLists([
        animeSeriesCatalogItems,
        platformBase.filter(isAnimeSeriesOnlyEntry),
      ]);
    }

    if (deferredCategory === 'movies') {
      if (deferredPlatformId === 'all') {
        const leadMovies = interleaveUniqueLists([
          homeShowcaseRows.viral2026Movies,
          homeShowcaseRows.trendingNowMovies,
          homeShowcaseRows.heroSpotlightMovies,
        ]);
        const leadKeys = new Set(leadMovies.map((item) => getMediaDedupKey(item)));
        return [
          ...leadMovies,
          ...interleaveUniqueLists(
            [
              homeShowcaseRows.newReleasesMovies,
              homeShowcaseRows.bollywoodHits,
              homeShowcaseRows.hollywoodHits,
              platformBase.filter((item) => !isSeriesItemHelper(item) && !isHomeExcludedAnimeItem(item)),
            ],
            leadKeys
          ),
        ];
      }
      // Strictly stay inside the selected platform's own movies
      return platformBase.filter((item) => !isSeriesItemHelper(item));
    }

    if (deferredCategory === 'series') {
      if (deferredPlatformId === 'all') {
        return interleaveUniqueLists([
          homeShowcaseRows.hindiSeriesHits,
          allLatestFeed.filter((item) => isSeriesItemHelper(item) && !isHomeExcludedAnimeItem(item)),
        ]);
      }
      // Strictly stay inside the selected platform's own series
      return platformBase.filter((item) => isSeriesItemHelper(item));
    }

    if (deferredCategory === 'hindi' || deferredCategory === 'hi') {
      if (deferredPlatformId === 'all') {
        return interleaveUniqueLists([
          homeShowcaseRows.bollywoodHits,
          homeShowcaseRows.hindiSeriesHits,
          platformBase.filter((item) => isHindiEntry(item) && !isHomeExcludedAnimeItem(item)),
        ]);
      }
      return platformBase.filter(isHindiEntry);
    }

    if (deferredCategory === 'en') {
      const isEnglishOrDualEntry = (item: Anime): boolean => {
        if (deferredPlatformId === 'all' && isHomeExcludedAnimeItem(item)) return false;
        const lang = String(item.originalLanguage || '').toLowerCase().trim();
        const cat = String(item.category || '').toLowerCase().trim();
        const bucket = String((item as any)?.catalogBucket || '').toLowerCase().trim();
        return (
          lang === 'en' ||
          cat.includes('hollywood') ||
          bucket === 'hollywood' ||
          bucket === 'superhero' ||
          (deferredPlatformId === 'crunchyroll' && isAnimeEntry(item))
        );
      };
      if (deferredPlatformId !== 'all') {
        return platformBase.filter(isEnglishOrDualEntry);
      }
      const englishPool = interleaveUniqueLists([
        homeShowcaseRows.hollywoodHits,
        platformBase.filter(isEnglishOrDualEntry),
      ]);
      return englishPool.length > 0 ? englishPool : platformBase;
    }

    return platformBase;
  }, [
    deferredPlatformId,
    deferredCategory,
    activePlatformCatalogItems,
    loadingPlatformId,
    platformFailedMap,
    blockedTmdbIds,
    blockedMovieIds,
    animeSeriesCatalogItems,
    animeMoviesCatalogItems,
    homeShowcaseRows,
    isSeriesItemHelper,
    platformMediaFilter,
  ]);

  const homeWindowPageSize =
    typeof window !== 'undefined' && window.innerWidth < 768 ? 96 : 120;

  const {
    visibleItems: visibleFeedItems,
    hasMore: hasMoreFeedItems,
    loadMore: loadMoreFeedItems,
    sentinelRef: feedSentinelRef,
  } = useWindowedList(
    filteredFeedItems,
    homeWindowPageSize,
    `${deferredPlatformId}:${deferredCategory}:${platformMediaFilter}`
  );

  const isLoadingMoreRef = useRef(false);
  const isMountedRef = useRef(true);
  const lastLoadTriggeredAtRef = useRef(0);
  const hasMoreFeedItemsRef = useRef(hasMoreFeedItems);
  const loadMoreFeedItemsRef = useRef(loadMoreFeedItems);
  hasMoreFeedItemsRef.current = hasMoreFeedItems;
  loadMoreFeedItemsRef.current = loadMoreFeedItems;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const triggerNextExpandedPage = useCallback(async () => {
    const activePlat = selectedPlatformRef.current;
    if (activePlat !== 'all') {
      if (!getPlatformCatalogHasMore(activePlat)) return;
      if (isLoadingMoreRef.current) return;
      const now = Date.now();
      if (now - lastLoadTriggeredAtRef.current < 350) return;

      isLoadingMoreRef.current = true;
      lastLoadTriggeredAtRef.current = now;
      if (isMountedRef.current) {
        setIsLoadingMoreCatalog(true);
      }

      const safetyResetTimer = window.setTimeout(() => {
        isLoadingMoreRef.current = false;
        if (isMountedRef.current) {
          setIsLoadingMoreCatalog(false);
        }
      }, 7500);

      try {
        const prevLen = getCachedPlatformCatalog(activePlat).length;
        const updated = await loadNextPlatformCatalogPage(activePlat);
        if (isMountedRef.current) {
          startTransition(() => {
            setPlatformCatalogMap((prev) => ({ ...prev, [activePlat]: updated }));
          });
          if (updated.length > prevLen) {
            loadMoreFeedItemsRef.current();
          }
        }
      } catch {
        // fail silently without breaking infinite scroll
      } finally {
        window.clearTimeout(safetyResetTimer);
        isLoadingMoreRef.current = false;
        if (isMountedRef.current) {
          setIsLoadingMoreCatalog(false);
        }
      }
      return;
    }

    if (!getHasMoreDynamicCatalogPages()) return;
    if (isLoadingMoreRef.current) return;
    const now = Date.now();
    if (now - lastLoadTriggeredAtRef.current < 300) return;

    isLoadingMoreRef.current = true;
    lastLoadTriggeredAtRef.current = now;
    if (isMountedRef.current) {
      setIsLoadingMoreCatalog(true);
    }

    const safetyResetTimer = window.setTimeout(() => {
      isLoadingMoreRef.current = false;
      if (isMountedRef.current) {
        setIsLoadingMoreCatalog(false);
      }
    }, 7500);

    try {
      const activeCat = selectedCategoryRef.current;
      if (activeCat === 'korean') {
        const prevLen = getCachedPlatformCatalog('korean').length;
        const updated = await loadNextPlatformCatalogPage('korean');
        if (isMountedRef.current) {
          startTransition(() => {
            setPlatformCatalogMap((prev) => ({ ...prev, korean: updated }));
          });
          if (updated.length > prevLen) {
            loadMoreFeedItemsRef.current();
          }
        }
      } else {
        const hint =
          activeCat === 'anime'
            ? 'anime'
            : activeCat === 'series'
              ? 'series'
              : activeCat === 'hindi' || activeCat === 'hi'
                ? 'all_hindi'
                : activeCat === 'en'
                  ? 'hollywood'
                  : activeCat === 'movies'
                    ? 'movies'
                    : 'latest_all';
        const addedCount = await loadNextExpandedCatalogPage(hint, 2);
        if (addedCount > 0 && isMountedRef.current) {
          loadMoreFeedItemsRef.current();
        }
      }
    } catch {
      // fail silently without breaking infinite scroll
    } finally {
      window.clearTimeout(safetyResetTimer);
      isLoadingMoreRef.current = false;
      if (isMountedRef.current) {
        setIsLoadingMoreCatalog(false);
      }
    }
  }, []);

  const triggerNextExpandedPageRef = useRef(triggerNextExpandedPage);
  triggerNextExpandedPageRef.current = triggerNextExpandedPage;

  // When switching platforms or running low on buffer, keep initial tap frame free and prefetch gently if needed
  useEffect(() => {
    lastLoadTriggeredAtRef.current = 0;
    if (selectedPlatformId !== 'all') {
      if (loadingPlatformId === selectedPlatformId) return;
      if (!getPlatformCatalogHasMore(selectedPlatformId)) return;
      if (
        filteredFeedItems.length > 0 &&
        (filteredFeedItems.length < 54 || filteredFeedItems.length - visibleFeedItems.length <= 24)
      ) {
        const timer = window.setTimeout(() => {
          void triggerNextExpandedPageRef.current();
        }, 320);
        return () => window.clearTimeout(timer);
      }
      return;
    }
    if (!getHasMoreDynamicCatalogPages()) return;
    const delayMs = filteredFeedItems.length < 24 ? 200 : 380;
    if (
      filteredFeedItems.length < 60 ||
      filteredFeedItems.length - visibleFeedItems.length <= 36
    ) {
      const timer = window.setTimeout(() => {
        void triggerNextExpandedPageRef.current();
      }, delayMs);
      return () => window.clearTimeout(timer);
    }
  }, [filteredFeedItems.length, visibleFeedItems.length, selectedPlatformId, selectedCategory, loadingPlatformId]);

  // Early-prefetch bottom scroll trigger: 1400px IntersectionObserver (zero per-frame scroll reflows)
  useEffect(() => {
    const sentinel = infiniteCatalogSentinelRef.current;
    if (!sentinel) return;

    const handleNearBottom = () => {
      if (hasMoreFeedItemsRef.current) {
        loadMoreFeedItemsRef.current();
      }
      void triggerNextExpandedPageRef.current();
    };

    if (typeof IntersectionObserver !== 'undefined') {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries[0]?.isIntersecting) {
            handleNearBottom();
          }
        },
        { rootMargin: '850px 0px' }
      );
      observer.observe(sentinel);
      return () => {
        observer.disconnect();
      };
    }

    let throttleTimer: number | null = null;
    const handleScrollFallback = () => {
      if (throttleTimer !== null) return;
      throttleTimer = window.setTimeout(() => {
        throttleTimer = null;
        const scrollTop = window.scrollY || document.documentElement.scrollTop || 0;
        const viewportH = window.innerHeight || 0;
        const docH = document.documentElement.scrollHeight || 0;
        if (docH > 0 && scrollTop + viewportH >= docH - 850) {
          handleNearBottom();
        }
      }, 200);
    };

    window.addEventListener('scroll', handleScrollFallback, { passive: true });
    return () => {
      window.removeEventListener('scroll', handleScrollFallback);
      if (throttleTimer !== null) window.clearTimeout(throttleTimer);
    };
  }, [selectedPlatformId, filteredFeedItems.length > 0]);

  // Prewarm top above-the-fold posters + next upcoming scroll window at w342 so scrolling feels instant
  useEffect(() => {
    if (filteredFeedItems.length === 0) return;
    const mapPoster = (item: Anime) => {
      const raw = item as any;
      return item.posterUrl || raw.poster_url || raw.poster || raw.poster_path || raw.posterPath || item.bannerUrl;
    };
    prewarmPosterUrls(filteredFeedItems.slice(0, 12).map(mapPoster), 'w342', {
      maxCount: 12,
      immediate: true,
    });
    const visibleCountNow = visibleFeedItems.length;
    const upcomingSlice = filteredFeedItems.slice(visibleCountNow, visibleCountNow + 18);
    if (upcomingSlice.length > 0) {
      prewarmPosterUrls(upcomingSlice.map(mapPoster), 'w342', {
        maxCount: 15,
        immediate: false,
      });
    }
  }, [selectedPlatformId, selectedCategory, visibleFeedItems.length, filteredFeedItems.length > 0]);

  const network = useNetworkStatus();

  useEffect(() => {
    ensureGlobalScrollTracker();
  }, []);

  // Quietly prefetch cast/character credits for Trending, New Releases & visible feed cards
  // so opening any movie renders cast & characters instantaneously without a loading delay.
  useEffect(() => {
    if (!network.isOnline || isSliderPaused) return;
    const candidates: Anime[] = [
      ...homeShowcaseRows.trendingNowMovies.slice(0, 10),
      ...homeShowcaseRows.newReleasesMovies.slice(0, 8),
      ...filteredFeedItems.slice(0, 14),
    ];
    if (candidates.length === 0) return;

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const delayMs = network.tier === 'slow' ? 2400 : 1600;
    let idleHandle: number | null = null;
    let deferTimer: number | null = null;
    const runPrefetch = () => {
      if (controller?.signal.aborted) return;
      if (
        typeof document !== 'undefined' &&
        (document.hidden || document.documentElement.dataset.anivoraPlayerOpen === 'true')
      ) {
        return;
      }
      // If user scrolled within the last 600ms, defer cleanly until scroll settles
      if (Date.now() - getLastGlobalScrollAt() < 600) {
        deferTimer = window.setTimeout(runPrefetch, 700);
        return;
      }
      void prefetchTmdbCreditsBatch(
        candidates.map((item) => ({
          id: item.id,
          title: cleanDisplayTitle(item.title || item.id),
          originalTitle: item.originalTitle,
          type: item.type,
          category: item.category,
          tmdbId: item.tmdbId,
          youtubePlaylistId: item.youtubePlaylistId,
          totalSeasons: item.totalSeasons,
          totalEpisodes: item.totalEpisodes,
        })),
        {
          maxCount: network.tier === 'slow' ? 8 : 16,
          concurrency: network.tier === 'slow' ? 1 : 2,
          signal: controller?.signal,
        }
      );
    };
    const timer = window.setTimeout(() => {
      if (controller?.signal.aborted) return;
      const win = window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        cancelIdleCallback?: (id: number) => void;
      };
      if (typeof win.requestIdleCallback === 'function') {
        idleHandle = win.requestIdleCallback(runPrefetch, { timeout: 1800 });
      } else {
        runPrefetch();
      }
    }, delayMs);

    return () => {
      window.clearTimeout(timer);
      if (deferTimer !== null) window.clearTimeout(deferTimer);
      if (idleHandle !== null) {
        const win = window as Window & { cancelIdleCallback?: (id: number) => void };
        win.cancelIdleCallback?.(idleHandle);
      }
      try {
        controller?.abort();
      } catch {
        // ignore abort cleanup error
      }
    };
  }, [
    isSliderPaused,
    network.isOnline,
    network.tier,
    homeShowcaseRows.trendingNowMovies,
    homeShowcaseRows.newReleasesMovies,
    filteredFeedItems,
  ]);

  const handleManualRefresh = useCallback(() => {
    setLocalAdminItems(deduplicateAnimeList(getImmediateLocalAdminItems()));
  }, []);

  const handleRetryActiveFeed = useCallback(() => {
    if (selectedPlatformId !== 'all') {
      handleSelectPlatform(selectedPlatformId);
    } else {
      handleManualRefresh();
      void triggerNextExpandedPage();
    }
  }, [selectedPlatformId, handleSelectPlatform, handleManualRefresh, triggerNextExpandedPage]);

  // Automatically resume loading active platform or empty catalog cleanly when connectivity returns
  const lastOnlineEpochRef = useRef(network.onlineEpoch);
  useEffect(() => {
    if (network.onlineEpoch === lastOnlineEpochRef.current) return;
    lastOnlineEpochRef.current = network.onlineEpoch;
    if (selectedPlatformId !== 'all' && (platformFailedMap[selectedPlatformId] || filteredFeedItems.length === 0)) {
      handleSelectPlatform(selectedPlatformId);
    } else if (filteredFeedItems.length === 0) {
      handleManualRefresh();
      void triggerNextExpandedPage();
    }
  }, [
    network.onlineEpoch,
    selectedPlatformId,
    platformFailedMap,
    filteredFeedItems.length,
    handleSelectPlatform,
    handleManualRefresh,
    triggerNextExpandedPage,
  ]);

  const activePlatObj = useMemo(
    () => (selectedPlatformId === 'all' ? null : OTT_PLATFORMS.find((p) => p.id === selectedPlatformId) || null),
    [selectedPlatformId]
  );

  // 1. Strictly Deduplicated Top 10 Movies (always populated right near the top of Home; non-anime)
  const dedupedTop10Movies = useMemo(() => {
    const seen = new Set<string>();
    const list: Anime[] = [];
    const candidatePools: Anime[] = [
      ...homeShowcaseRows.heroSpotlightMovies,
      ...showcaseCollections.top10Movies,
      ...homeShowcaseRows.trendingNowMovies,
      ...homeShowcaseRows.newBollywoodAndHollywood,
      ...homeShowcaseRows.viral2026Movies,
      ...homeShowcaseRows.newReleasesMovies,
      ...primaryFeedItems.filter((item) => !isHomeExcludedAnimeItem(item) && !isSeriesItemHelper(item)),
    ];
    for (const m of candidatePools) {
      if (!m || !m.id || !m.posterUrl || isHomeExcludedAnimeItem(m) || isItemDuplicate(m, seen)) continue;
      registerItemKeys(m, seen);
      list.push(m);
      if (list.length >= 10) break;
    }
    return list;
  }, [
    showcaseCollections.top10Movies,
    homeShowcaseRows.trendingNowMovies,
    homeShowcaseRows.viral2026Movies,
    homeShowcaseRows.heroSpotlightMovies,
    homeShowcaseRows.newBollywoodAndHollywood,
    homeShowcaseRows.newReleasesMovies,
    primaryFeedItems,
    isSeriesItemHelper,
  ]);

  // 2. Strictly Deduplicated Top 10 Shows (never duplicates any title from Top 10 Movies; non-anime)
  const dedupedTop10Shows = useMemo(() => {
    const seen = new Set<string>();
    for (const m of dedupedTop10Movies) registerItemKeys(m, seen);
    const list: Anime[] = [];
    const candidatePools: Anime[] = [
      ...showcaseCollections.top10Shows,
      ...homeShowcaseRows.hindiSeriesHits,
      ...primaryFeedItems.filter((item) => !isHomeExcludedAnimeItem(item) && isSeriesItemHelper(item)),
    ];
    for (const s of candidatePools) {
      if (!s || !s.id || !s.posterUrl || isHomeExcludedAnimeItem(s) || isItemDuplicate(s, seen)) continue;
      registerItemKeys(s, seen);
      list.push(s);
      if (list.length >= 10) break;
    }
    return list;
  }, [
    showcaseCollections.top10Shows,
    dedupedTop10Movies,
    homeShowcaseRows.hindiSeriesHits,
    primaryFeedItems,
    isSeriesItemHelper,
  ]);

  // 3. Exclude keys from Top 10 rails so lower sections never show the same movie/show twice
  const top10ExcludeKeys = useMemo(() => {
    const set = new Set<string>();
    if (deferredPlatformId === 'all') {
      if (deferredCategory === 'all' || deferredCategory === 'movies') {
        for (const m of dedupedTop10Movies) registerItemKeys(m, set);
      }
      if (deferredCategory === 'all' || deferredCategory === 'series') {
        for (const s of dedupedTop10Shows) registerItemKeys(s, set);
      }
    }
    return set;
  }, [dedupedTop10Movies, dedupedTop10Shows, deferredPlatformId, deferredCategory]);

  // 4. Curated OTT Collections (only Netflix & JioCinema non-anime on Home; Crunchyroll anime lives inside Crunchyroll box)
  const curatedOttData = useMemo(() => {
    if (deferredPlatformId !== 'all' || deferredCategory !== 'all') {
      return {
        netflixItems: [] as Anime[],
        jioItems: [] as Anime[],
        crunchyItems: [] as Anime[],
        seenAfterOtt: top10ExcludeKeys,
      };
    }
    const seen = new Set<string>(top10ExcludeKeys);
    const takeFreshRow = (source: Anime[], fallbackPool: Anime[]): Anime[] => {
      const res: Anime[] = [];
      const tryPush = (item: Anime | undefined) => {
        if (!item || !item.id || !item.posterUrl) return false;
        if (isHomeExcludedAnimeItem(item)) return false;
        if (isItemDuplicate(item, seen)) return false;
        registerItemKeys(item, seen);
        res.push(item);
        return res.length >= 3;
      };
      for (const item of source) {
        if (tryPush(item)) break;
      }
      if (res.length < 3) {
        for (const item of fallbackPool) {
          if (tryPush(item)) break;
        }
      }
      return res.length === 3 ? res : [];
    };

    const nonAnimeFallbackPool = homeShowcaseRows.allMixedFeed;
    const netflixSource = interleaveUniqueLists([
      showcaseCollections.netflixMovies,
      showcaseCollections.netflixSeries,
    ]);
    const netflixItems = takeFreshRow(netflixSource, nonAnimeFallbackPool);

    const jioSource = interleaveUniqueLists([
      showcaseCollections.jioCinemaMovies,
      showcaseCollections.jioCinemaShows,
    ]);
    const jioItems = takeFreshRow(jioSource, nonAnimeFallbackPool);

    const crunchyItems: Anime[] = [];

    return { netflixItems, jioItems, crunchyItems, seenAfterOtt: seen };
  }, [
    top10ExcludeKeys,
    showcaseCollections,
    homeShowcaseRows.allMixedFeed,
    deferredPlatformId,
    deferredCategory,
  ]);

  // 5. Standout Featured Shelf Items (strictly deduplicated from Top 10 and Curated OTT, always full 3-column row)
  const dedupedStandoutItems = useMemo(() => {
    const seen = new Set<string>(curatedOttData.seenAfterOtt);
    const res: Anime[] = [];
    const tryPush = (item: Anime | undefined) => {
      if (!item || !item.id || !item.posterUrl) return false;
      if (isHomeExcludedAnimeItem(item)) return false;
      if (isItemDuplicate(item, seen)) return false;
      registerItemKeys(item, seen);
      res.push(item);
      return res.length >= 3;
    };
    for (const item of filteredStandoutFeaturedShelfItems) {
      if (tryPush(item)) break;
    }
    if (res.length < 3) {
      for (const item of homeShowcaseRows.allMixedFeed) {
        if (tryPush(item)) break;
      }
    }
    return res.length === 3 ? res : [];
  }, [
    curatedOttData.seenAfterOtt,
    filteredStandoutFeaturedShelfItems,
    homeShowcaseRows.allMixedFeed,
  ]);

  // 6. Cumulative seen keys for all lower grid sections
  const allShelvesExcludeKeys = useMemo(() => {
    const set = new Set<string>(curatedOttData.seenAfterOtt);
    for (const item of dedupedStandoutItems) {
      registerItemKeys(item, set);
    }
    return set;
  }, [curatedOttData.seenAfterOtt, dedupedStandoutItems]);

  // Structured OTT 3-Column Poster Grid Sections with crisp single-line headings
  const homeGridSections = useMemo(() => {
    const CHUNK_SIZE = 12;
    const splitIntoChunks = (list: Anime[]): Anime[][] => {
      const chunks: Anime[][] = [];
      for (let i = 0; i < list.length; i += CHUNK_SIZE) {
        chunks.push(list.slice(i, i + CHUNK_SIZE));
      }
      return chunks;
    };
    const trimBalancedRows = (list: Anime[], keepPartialWhenOnly: boolean): Anime[] => {
      if (list.length >= 3 && list.length % 3 !== 0) {
        if (keepPartialWhenOnly && list.length < 6) return list;
        return list.slice(0, list.length - (list.length % 3));
      }
      return list;
    };

    if (deferredPlatformId !== 'all') {
      const platName = activePlatObj?.name || 'Catalog';
      const platTag =
        deferredPlatformId === 'crunchyroll'
          ? 'Trending Anime'
          : deferredPlatformId === 'korean'
            ? 'Trending Korean Movies & Drama'
            : deferredPlatformId === 'hotstar' || deferredPlatformId === 'sonyliv' || deferredPlatformId === 'zee5'
              ? 'New Bollywood & Hollywood'
              : 'Trending Movies & Series';
      const balancedVisible = visibleFeedItems;
      return [
        {
          id: `platform-${deferredPlatformId}`,
          title: `${platName} · ${platTag}`,
          accentColor: activePlatObj?.brandColor || '#e50914',
          chunks: splitIntoChunks(balancedVisible),
        },
      ];
    }

    if (deferredCategory !== 'all') {
      const catMeta: Record<string, { title: string; accent: string }> = {
        movies: { title: 'Trending Movies · 2025 & 2026', accent: '#F59E0B' },
        hi: { title: 'New Bollywood & Hindi Releases', accent: '#EC4899' },
        hindi: { title: 'New Bollywood & Hindi Releases', accent: '#EC4899' },
        en: { title: 'Hollywood Blockbusters & Hits', accent: '#3B82F6' },
        anime: { title: 'Trending Anime · Series & Movies', accent: '#F47521' },
        series: { title: 'Trending Web Series & Originals', accent: '#8B5CF6' },
        korean: { title: 'K-Drama · Korean Movies & Series', accent: '#E11D48' },
      };
      const meta = catMeta[deferredCategory] || { title: 'Trending Movies', accent: '#E50914' };
      const balancedVisible = visibleFeedItems;
      return [
        {
          id: `category-${deferredCategory}`,
          title: meta.title,
          accentColor: meta.accent,
          chunks: splitIntoChunks(balancedVisible),
        },
      ];
    }

    const usedKeys = new Set<string>(allShelvesExcludeKeys);
    const takeFreshSection = (candidates: Anime[], maxCount: number): Anime[] => {
      const tempKeys = new Set<string>(usedKeys);
      const taken: Anime[] = [];
      for (const item of candidates) {
        if (!item || !item.id || !item.posterUrl) continue;
        if (isHomeExcludedAnimeItem(item)) continue;
        if (isItemDuplicate(item, tempKeys)) continue;
        registerItemKeys(item, tempKeys);
        taken.push(item);
        if (taken.length >= maxCount) break;
      }
      if (taken.length < 3) {
        return [];
      }
      const trimmed =
        taken.length % 3 !== 0 ? taken.slice(0, taken.length - (taken.length % 3)) : taken;
      for (const item of trimmed) {
        registerItemKeys(item, usedKeys);
      }
      return trimmed;
    };

    const sections: Array<{
      id: string;
      title: string;
      accentColor: string;
      chunks: Anime[][];
    }> = [];

    const trendingMoviesItems = takeFreshSection(
      interleaveUniqueLists([
        homeShowcaseRows.heroSpotlightMovies,
        homeShowcaseRows.trendingNowMovies,
        homeShowcaseRows.newBollywoodAndHollywood,
        homeShowcaseRows.viral2026Movies,
      ]),
      12
    );
    if (trendingMoviesItems.length > 0) {
      sections.push({
        id: 'sec-trending-movies',
        title: 'Trending Movies',
        accentColor: '#e50914',
        chunks: [trendingMoviesItems],
      });
    }

    const newBollyHollyItems = takeFreshSection(
      interleaveUniqueLists([
        homeShowcaseRows.newBollywoodAndHollywood,
        homeShowcaseRows.bollywoodHits,
        homeShowcaseRows.hollywoodHits,
      ]),
      12
    );
    if (newBollyHollyItems.length > 0) {
      sections.push({
        id: 'sec-new-bollywood-hollywood',
        title: 'New Bollywood & Hollywood',
        accentColor: '#f59e0b',
        chunks: [newBollyHollyItems],
      });
    }

    const newReleasesItems = takeFreshSection(
      interleaveUniqueLists([
        homeShowcaseRows.newReleasesMovies,
        homeShowcaseRows.viral2026Movies,
        homeShowcaseRows.newBollywoodAndHollywood,
      ]),
      12
    );
    if (newReleasesItems.length > 0) {
      sections.push({
        id: 'sec-new-releases',
        title: 'New Releases',
        accentColor: '#10b981',
        chunks: [newReleasesItems],
      });
    }

    const bollywoodItems = takeFreshSection(homeShowcaseRows.bollywoodHits, 12);
    if (bollywoodItems.length > 0) {
      sections.push({
        id: 'sec-bollywood-hits',
        title: 'Bollywood Blockbusters',
        accentColor: '#ec4899',
        chunks: [bollywoodItems],
      });
    }

    const hollywoodItems = takeFreshSection(homeShowcaseRows.hollywoodHits, 12);
    if (hollywoodItems.length > 0) {
      sections.push({
        id: 'sec-hollywood-hits',
        title: 'Hollywood Hits',
        accentColor: '#3b82f6',
        chunks: [hollywoodItems],
      });
    }

    const remainingFeed = visibleFeedItems.filter((item) => {
      if (!item || !item.id || isHomeExcludedAnimeItem(item)) return false;
      const key = getMediaDedupKey(item);
      if (usedKeys.has(key)) return false;
      usedKeys.add(key);
      return true;
    });

    const balancedRemaining =
      remainingFeed.length >= 3 && remainingFeed.length % 3 !== 0
        ? remainingFeed.slice(0, remainingFeed.length - (remainingFeed.length % 3))
        : remainingFeed;

    if (balancedRemaining.length > 0) {
      sections.push({
        id: 'sec-popular-movies-series',
        title: sections.length === 0 ? 'Trending Movies' : 'Popular Movies & Series',
        accentColor: '#e50914',
        chunks: splitIntoChunks(balancedRemaining),
      });
    }

    return sections;
  }, [
    deferredPlatformId,
    deferredCategory,
    activePlatObj,
    visibleFeedItems,
    hasMoreFeedItems,
    homeShowcaseRows,
    allShelvesExcludeKeys,
  ]);

  const visibleHomeGridSections = homeGridSections;

  return (
    <div
      translate="no"
      onContextMenu={(e) => e.preventDefault()}
      className="notranslate select-none relative isolate overflow-x-clip w-full max-w-[min(100vw,1680px)] min-h-[100dvh] pb-[calc(6.5rem+env(safe-area-inset-bottom,0px))] scroll-pb-[calc(5.2rem+env(safe-area-inset-bottom,0px))] mx-auto px-3 sm:px-5 lg:px-8 space-y-2.5 sm:space-y-3.5 pt-[56px] sm:pt-[60px]"
    >
      {/* 1. Hero Spotlight Carousel */}
      <div className="relative z-10 !mt-0">
        <HeroBannerSlider
          animeList={homeShowcaseRows.mixedHeroItems}
          watchlistIds={watchlistIds}
          onSelectAnime={onSelectAnime}
          onQuickPlayAnime={handleQuickPlayAnime}
          onToggleWatchlist={onToggleWatchlist}
          isPaused={isSliderPaused}
          showHeader={showTopHeader ?? !isSliderPaused}
        />
      </div>

      {/* 2. Top Essential OTT Platforms */}
      <PlatformsChannelsSection
        selectedPlatformId={selectedPlatformId}
        onSelectPlatform={handleOpenPlatformHub}
      />

      {/* 2B. Sleek Horizontal Category Filter Pills */}
      <nav
        ref={categoryPillsRowRef}
        aria-label="Category Filters"
        className="relative z-10 scroll-x-touch flex items-center gap-2 sm:gap-2.5 overflow-x-auto no-scrollbar py-0.5 -mx-3 px-3 sm:mx-0 sm:px-0.5"
        style={{
          WebkitOverflowScrolling: 'touch',
          touchAction: 'pan-x pan-y',
          contain: 'content',
          transform: 'translate3d(0, 0, 0)',
        }}
      >
        {HOME_CATEGORY_PILLS.map((cat) => {
          const isActive =
            cat.id === 'all'
              ? selectedCategory === 'all' && selectedPlatformId === 'all'
              : cat.id === 'korean'
                ? selectedCategory === 'korean' || selectedPlatformId === 'korean'
                : selectedCategory === cat.id;

          return (
            <button
              key={`home-cat-pill-${cat.id}`}
              type="button"
              onClick={(e) => {
                const targetBtn = e.currentTarget;
                handleSelectCategory(cat.id);
                requestAnimationFrame(() => {
                  targetBtn?.scrollIntoView?.({
                    behavior: 'smooth',
                    inline: 'center',
                    block: 'nearest',
                  });
                });
              }}
              aria-pressed={isActive}
              className={`ios-spring-press shrink-0 h-9 sm:h-[38px] px-4 sm:px-[18px] rounded-full border text-[13px] sm:text-[13.5px] tracking-tight whitespace-nowrap flex items-center justify-center cursor-pointer select-none touch-manipulation transition-[transform,opacity,background-color,border-color] duration-150 ${
                isActive
                  ? 'bg-white text-[#0A0A0E] font-bold border-white shadow-[0_6px_18px_-4px_rgba(255,255,255,0.42)]'
                  : 'bg-white/[0.10] text-neutral-200 font-semibold border-white/[0.15] hover:bg-white/[0.15] hover:border-white/25 hover:text-white'
              }`}
            >
              {cat.label}
            </button>
          );
        })}
      </nav>

      {/* 3. OTT Section Headings & 3-Column Vertical Poster Grids */}
      <div className="relative z-10 space-y-3 sm:space-y-4">
        {filteredFeedItems.length === 0 ? (
          isCatalogBootstrapping || isLoadingMoreCatalog || loadingPlatformId === selectedPlatformId || network.tier === 'offline' ? (
            <AdaptivePosterGridSkeleton
              count={12}
              columnsClass="grid grid-cols-3 gap-x-2.5 gap-y-4 sm:gap-x-3.5 sm:gap-y-5 items-stretch w-full"
              tier={network.tier}
              onRetry={handleRetryActiveFeed}
              slowHint={
                activePlatObj
                  ? `Slow connection · Loading ${activePlatObj.name} titles...`
                  : 'Slow connection · Loading catalog...'
              }
              offlineTitle="No internet connection"
              offlineDescription="Reconnect to load the latest movies, series, and platform catalogs."
            />
          ) : (
            <div className="anivora-adaptive-reveal py-16 px-6 rounded-2xl bg-[#141416] border border-white/[0.07] flex flex-col items-center justify-center text-center space-y-3">
              <Film className="w-8 h-8 text-neutral-500 mb-1" />
              <p className="text-sm font-bold text-white">
                {selectedPlatformId === 'all' ? 'Loading Catalog' : t('home.noTitlesTitle')}
              </p>
              <p className="text-xs text-neutral-400 max-w-xs">
                {selectedPlatformId === 'all'
                  ? 'Tap Refresh to load latest Bollywood, Hollywood, and Anime titles.'
                  : t('home.noTitlesDesc')}
              </p>
              <div className="flex items-center gap-2 mt-2">
                {selectedPlatformId !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setSelectedPlatformId('all')}
                    className="px-4 py-2 rounded-xl iphone-glass-btn text-white text-xs font-bold cursor-pointer min-h-[44px]"
                  >
                    All
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleRetryActiveFeed}
                  className="px-4 py-2 rounded-xl iphone-glass-btn-red text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer min-h-[44px]"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>{t('home.refreshCatalog')}</span>
                </button>
              </div>
            </div>
          )
        ) : (
          <>
            {/* Top 10 Numbered Showcase Rails */}
            {/* Expanded OTT & Anime Curated Collections (Netflix, JioCinema, Crunchyroll via TMDB + Jikan v4) */}
            {deferredPlatformId === 'all' && deferredCategory === 'all' && (
              <CuratedOttCollectionsShowcase
                netflixItems={curatedOttData.netflixItems}
                jioItems={curatedOttData.jioItems}
                crunchyItems={curatedOttData.crunchyItems}
                onSelectAnime={onSelectAnime}
              />
            )}

            {/* Lower Standout Featured Shelf */}
            {dedupedStandoutItems.length > 0 && (
              <StandoutFeaturedShelf
                items={dedupedStandoutItems}
                onSelectAnime={onSelectAnime}
              />
            )}

            {/* Organized Section Headers & Structured Catalog Grid (progressively mounted for 60fps Android scroll) */}
            <div className="space-y-6 sm:space-y-7 w-full pt-1">
              {visibleHomeGridSections.map((sec) => (
                <div key={sec.id} className="space-y-2.5 w-full cv-row">
                  <div className="flex items-center justify-between px-0.5">
                    <h2
                      className="text-[15px] sm:text-[17px] font-extrabold tracking-tight text-white flex items-center gap-2"
                      style={{
                        fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", system-ui, sans-serif',
                      }}
                    >
                      <span className="w-1.5 h-4 rounded-full bg-[#E50914] inline-block shadow-[0_0_10px_rgba(229,9,20,0.6)]" />
                      <span>{sec.title}</span>
                    </h2>
                  </div>
                  <div className="space-y-3.5 w-full">
                    {sec.chunks.map((chunkItems, chunkIdx) => (
                      <FeedPosterGridChunk
                        key={`${sec.id}-chunk-${chunkIdx}`}
                        items={chunkItems}
                        chunkIdx={chunkIdx}
                        watchProgressMap={watchProgressMap}
                        onSelectAnime={onSelectAnime}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
            <div ref={feedSentinelRef} className="h-1 w-full" aria-hidden="true" />
            <div
              ref={infiniteCatalogSentinelRef}
              className="py-6 w-full flex flex-col items-center justify-center gap-3"
            >
            </div>
          </>
        )}
      </div>

    </div>
  );
});

HomeView.displayName = 'HomeView';

const CleanFeedPosterCard: React.FC<{
  item: Anime;
  priority?: boolean;
  eager?: boolean;
  resumeProgressPct?: number;
  onSelect: (anime: Anime) => void;
  onAmbientPaletteChange?: (palette: AmbientPalette) => void;
}> = React.memo(({ item, priority = false, eager = false, resumeProgressPct = 0, onSelect, onAmbientPaletteChange }) => {
  const displayTitle = useMemo(
    () => cleanDisplayTitle(item.title || item.id),
    [item.title, item.id]
  );
  const isHindiAvailable = useMemo(() => isCardHindiAvailable(item), [item]);
  const rawMeta = item as any;
  const posterSrc = item.posterUrl || rawMeta.poster_url || rawMeta.poster || '';
  const origLang = String(item.originalLanguage || rawMeta.original_language || '')
    .trim()
    .toUpperCase();
  const isSeriesItem =
    String(item.type || '').toLowerCase().includes('series') ||
    String(item.type || '').toLowerCase() === 'tv' ||
    String(item.id || '').toLowerCase().startsWith('tmdb-tv-') ||
    Number(item.totalEpisodes || 0) > 1;
  const isAnimeItem =
    String(item.type || '').toLowerCase() === 'anime' ||
    String(item.category || '').toLowerCase().includes('anime') ||
    String((item as any).catalogBucket || '').toLowerCase().includes('anime');
  const langLabel = isHindiAvailable
    ? 'Hindi / EN'
    : origLang === 'JA'
      ? 'JP / Sub'
      : origLang === 'KO'
        ? 'KR / Sub'
        : isAnimeItem
          ? 'Anime'
          : isSeriesItem
            ? 'Series'
            : origLang && origLang !== 'EN'
              ? `${origLang} / EN`
              : 'Movie';
  const numericRating = Number(item.rating || 0);

  const handleSelect = useCallback(() => {
    onSelect(item);
    if (onAmbientPaletteChange && posterSrc) {
      onAmbientPaletteChange(getImmediatePosterPalette(posterSrc, item));
    }
    window.setTimeout(() => {
      prewarmAnimeCardOnTouch(item);
      prewarmTmdbCredits(displayTitle, inferIsMovieForCredits(item), item.tmdbId, { background: true });
    }, 60);
  }, [onSelect, item, displayTitle, onAmbientPaletteChange, posterSrc]);
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        handleSelect();
      }
    },
    [handleSelect]
  );

  const handlePointerDown = useCallback(() => {
    prewarmTmdbCredits(displayTitle, inferIsMovieForCredits(item), item.tmdbId, { background: true });
    prewarmAnimeCardOnTouch(item);
  }, [item, displayTitle]);

  return (
    <div
      role="button"
      tabIndex={0}
      translate="no"
      aria-label={displayTitle}
      onPointerDown={handlePointerDown}
      onClick={handleSelect}
      onKeyDown={handleKeyDown}
      onContextMenu={(e) => e.preventDefault()}
      className="notranslate cv-card ios-spring-press group relative z-0 cursor-pointer flex flex-col h-full w-full select-none touch-manipulation"
    >
      <div
        style={{ aspectRatio: '2 / 3' }}
        className="anivora-ott-poster-shine pointer-events-none relative w-full aspect-[2/3] shrink-0 rounded-[14px] overflow-hidden bg-[#14151a] border border-white/[0.13] group-hover:border-white/32 shadow-[0_10px_22px_-10px_rgba(0,0,0,0.8)]"
      >
        <PosterArtwork
          id={item.id}
          title={displayTitle}
          posterUrl={item.posterUrl || rawMeta.poster_url || rawMeta.poster}
          posterPath={rawMeta.poster_path || rawMeta.posterPath}
          bannerUrl={item.bannerUrl || rawMeta.backdropUrl || rawMeta.backdrop_url || rawMeta.backdrop_path}
          size="w342"
          loading={priority || eager ? 'eager' : 'lazy'}
          decoding="async"
          priority={priority}
          releaseYear={item.releaseYear}
          mediaType={item.type}
          className="absolute inset-0 w-full h-full"
          imgClassName="w-full h-full object-cover"
        />

        {numericRating > 0 && (
          <span
            aria-label={`Rated ${numericRating.toFixed(1)}`}
            className="pointer-events-none absolute top-1.5 right-1.5 z-10 inline-flex items-center gap-[3px] px-1.5 py-[3px] rounded-[7px] bg-black/78 border border-white/[0.12] text-[10px] sm:text-[10.5px] font-bold text-white leading-none tabular-nums shadow-[0_2px_8px_rgba(0,0,0,0.55)]"
          >
            <Star className="w-2.5 h-2.5 fill-amber-400 text-amber-400 shrink-0" strokeWidth={2} />
            <span>{numericRating.toFixed(1)}</span>
          </span>
        )}

        {resumeProgressPct > 0 && (
          <div
            aria-label={`Watched ${resumeProgressPct}%`}
            className="pointer-events-none absolute bottom-0 inset-x-0 z-10 h-[3px] bg-black/75 overflow-hidden"
          >
            <div
              className="h-full w-full bg-[#E50914] rounded-r-full origin-left transition-transform duration-150"
              style={{ transform: `scaleX(${Math.min(96, Math.max(8, resumeProgressPct)) / 100})` }}
            />
          </div>
        )}
      </div>

      <div className="pointer-events-none mt-1.5 px-0.5 flex flex-col gap-[2px] shrink-0">
        <h3 className="text-[12px] sm:text-[12.5px] font-semibold text-white leading-[16px] h-[16px] truncate tracking-[-0.015em]">
          {displayTitle}
        </h3>
        <div className="flex items-center justify-between gap-1.5 text-[10.5px] sm:text-[11px] font-medium text-neutral-400 tabular-nums leading-[14px] h-[14px]">
          <span className="truncate">
            {item.releaseYear ? item.releaseYear : langLabel}
          </span>
          {item.releaseYear ? (
            <span className="shrink-0 font-medium text-neutral-400/90 truncate max-w-[58%]">
              {langLabel}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}, (prev, next) => (
  prev.item.id === next.item.id &&
  prev.item.posterUrl === next.item.posterUrl &&
  (prev.item as any).poster_url === (next.item as any).poster_url &&
  (prev.item as any).poster === (next.item as any).poster &&
  (prev.item as any).poster_path === (next.item as any).poster_path &&
  prev.item.bannerUrl === next.item.bannerUrl &&
  prev.item.title === next.item.title &&
  prev.item.releaseYear === next.item.releaseYear &&
  prev.item.rating === next.item.rating &&
  prev.item.originalLanguage === next.item.originalLanguage &&
  prev.priority === next.priority &&
  prev.eager === next.eager &&
  prev.resumeProgressPct === next.resumeProgressPct &&
  prev.onSelect === next.onSelect
));
CleanFeedPosterCard.displayName = 'CleanFeedPosterCard';

const ShowcaseRailPosterCard: React.FC<{
  item: Anime;
  priority?: boolean;
  onSelect: (anime: Anime) => void;
  onAmbientPaletteChange?: (palette: AmbientPalette) => void;
}> = React.memo(({ item, priority = false, onSelect, onAmbientPaletteChange }) => {
  const displayTitle = useMemo(
    () => cleanDisplayTitle(item.title || item.id),
    [item.title, item.id]
  );
  const isHindiAvailable = useMemo(() => isCardHindiAvailable(item), [item]);
  const rawMeta = item as any;
  const posterSrc = item.posterUrl || rawMeta.poster_url || rawMeta.poster || '';
  const origLang = String(item.originalLanguage || rawMeta.original_language || '')
    .trim()
    .toUpperCase();
  const isSeriesItem =
    String(item.type || '').toLowerCase().includes('series') ||
    String(item.type || '').toLowerCase() === 'tv' ||
    String(item.id || '').toLowerCase().startsWith('tmdb-tv-') ||
    Number(item.totalEpisodes || 0) > 1;
  const isAnimeItem =
    String(item.type || '').toLowerCase() === 'anime' ||
    String(item.category || '').toLowerCase().includes('anime') ||
    String((item as any).catalogBucket || '').toLowerCase().includes('anime');
  const langLabel = isHindiAvailable
    ? 'Hindi / EN'
    : origLang === 'JA'
      ? 'JP / Sub'
      : origLang === 'KO'
        ? 'KR / Sub'
        : isAnimeItem
          ? 'Anime'
          : isSeriesItem
            ? 'Series'
            : origLang && origLang !== 'EN'
              ? `${origLang} / EN`
              : 'Movie';
  const numericRating = Number(item.rating || 0);

  const handleSelect = useCallback(() => {
    if (onAmbientPaletteChange && posterSrc) {
      onAmbientPaletteChange(getImmediatePosterPalette(posterSrc, item));
    }
    onSelect(item);
    window.setTimeout(() => {
      prewarmAnimeCardOnTouch(item);
      prewarmTmdbCredits(displayTitle, inferIsMovieForCredits(item), item.tmdbId, { background: true });
    }, 60);
  }, [onSelect, item, displayTitle, onAmbientPaletteChange, posterSrc]);

  const handlePointerDown = useCallback(() => {
    prewarmAnimeCardOnTouch(item);
    prewarmTmdbCredits(displayTitle, inferIsMovieForCredits(item), item.tmdbId, { background: true });
  }, [item, displayTitle]);

  const handleMouseEnter = useCallback(() => {
    prewarmTmdbCredits(displayTitle, inferIsMovieForCredits(item), item.tmdbId, { background: true });
  }, [item, displayTitle]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        handleSelect();
      }
    },
    [handleSelect]
  );

  return (
    <div
      role="button"
      tabIndex={0}
      translate="no"
      aria-label={displayTitle}
      onMouseEnter={handleMouseEnter}
      onPointerDown={handlePointerDown}
      onClick={handleSelect}
      onKeyDown={handleKeyDown}
      onContextMenu={(e) => e.preventDefault()}
      style={{ contain: 'layout style paint' }}
      className="notranslate ios-spring-press group relative h-full w-full min-w-0 cursor-pointer flex flex-col select-none touch-manipulation"
    >
      <div
        style={{ aspectRatio: '2 / 3' }}
        className="anivora-ott-poster-shine pointer-events-none relative w-full aspect-[2/3] shrink-0 rounded-[14px] overflow-hidden bg-[#14151a] border border-white/[0.13] group-hover:border-white/32 shadow-[0_10px_22px_-10px_rgba(0,0,0,0.8)]"
      >
        <PosterArtwork
          id={item.id}
          title={displayTitle}
          posterUrl={posterSrc}
          posterPath={rawMeta.poster_path || rawMeta.posterPath}
          bannerUrl={item.bannerUrl || rawMeta.backdropUrl || rawMeta.backdrop_url || rawMeta.backdrop_path}
          size="w342"
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          priority={priority}
          releaseYear={item.releaseYear}
          mediaType={item.type}
          className="absolute inset-0 w-full h-full"
          imgClassName="w-full h-full object-cover"
        />

        {numericRating > 0 && (
          <span
            aria-label={`Rated ${numericRating.toFixed(1)}`}
            className="pointer-events-none absolute top-1.5 right-1.5 z-10 inline-flex items-center gap-[3px] px-1.5 py-[3px] rounded-[7px] bg-black/78 border border-white/[0.12] text-[10px] sm:text-[10.5px] font-bold text-white leading-none tabular-nums shadow-[0_2px_8px_rgba(0,0,0,0.55)]"
          >
            <Star className="w-2.5 h-2.5 fill-amber-400 text-amber-400 shrink-0" strokeWidth={2} />
            <span>{numericRating.toFixed(1)}</span>
          </span>
        )}
      </div>

      <div className="pointer-events-none mt-1.5 px-0.5 flex flex-col gap-[2px] shrink-0">
        <h3 className="text-[11.5px] sm:text-[12.5px] font-semibold text-white leading-[16px] h-[16px] truncate tracking-[-0.015em]">
          {displayTitle}
        </h3>
        <div className="flex items-center justify-between gap-1.5 text-[10px] sm:text-[10.5px] font-medium text-neutral-400 tabular-nums leading-[14px] h-[14px]">
          <span className="truncate">
            {item.releaseYear ? item.releaseYear : langLabel}
          </span>
          {item.releaseYear ? (
            <span className="shrink-0 font-medium text-neutral-400/90 truncate max-w-[58%]">
              {langLabel}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}, (prev, next) => (
  prev.item.id === next.item.id &&
  prev.item.posterUrl === next.item.posterUrl &&
  prev.item.bannerUrl === next.item.bannerUrl &&
  prev.item.title === next.item.title &&
  prev.item.releaseYear === next.item.releaseYear &&
  prev.item.rating === next.item.rating &&
  prev.item.originalLanguage === next.item.originalLanguage &&
  prev.priority === next.priority &&
  prev.onSelect === next.onSelect
));
ShowcaseRailPosterCard.displayName = 'ShowcaseRailPosterCard';

const StandoutFeaturedShelf: React.FC<{
  items: Anime[];
  onSelectAnime: (anime: Anime) => void;
  onAmbientPaletteChange?: (palette: AmbientPalette) => void;
}> = React.memo(({ items, onSelectAnime, onAmbientPaletteChange }) => {
  const visibleItems = useMemo(() => items.slice(0, 3), [items]);
  if (visibleItems.length === 0) return null;
  return (
    <section
      aria-label="Featured Collection"
      className="relative z-10 cv-row"
    >
      <div className="grid grid-cols-3 gap-2.5 sm:gap-3.5 items-stretch w-full">
        {visibleItems.map((item, idx) => (
          <ShowcaseRailPosterCard
            key={`standout-featured-rail-${item.id}`}
            item={item}
            priority={idx < 3}
            onSelect={onSelectAnime}
            onAmbientPaletteChange={onAmbientPaletteChange}
          />
        ))}
      </div>
    </section>
  );
});
StandoutFeaturedShelf.displayName = 'StandoutFeaturedShelf';

const TrendingAndNewReleasesShowcase: React.FC<{
  trendingItems: Anime[];
  viral2026Items: Anime[];
  newReleaseItems: Anime[];
  onSelectAnime: (anime: Anime) => void;
  onAmbientPaletteChange?: (palette: AmbientPalette) => void;
}> = React.memo(({ trendingItems, viral2026Items, newReleaseItems, onSelectAnime, onAmbientPaletteChange }) => {
  const visibleTrending = useMemo(() => trendingItems.slice(0, 3), [trendingItems]);
  const visibleViral = useMemo(() => viral2026Items.slice(0, 3), [viral2026Items]);
  const visibleNewReleases = useMemo(() => newReleaseItems.slice(0, 3), [newReleaseItems]);

  return (
    <div className="relative z-10 space-y-5 sm:space-y-6 cv-row">
      {visibleTrending.length > 0 && (
        <section aria-label="Trending Now" className="space-y-2.5 cv-row">
          <div className="flex items-center justify-between px-0.5">
            <div className="flex items-center gap-2">
              <Flame className="w-4 h-4 text-[#E50914] shrink-0" />
              <h2 className="text-sm sm:text-base font-extrabold tracking-tight text-white">
                Trending Now
              </h2>
            </div>
            <span className="text-[11px] font-semibold text-neutral-400">
              Top Picks
            </span>
          </div>
          <div className="grid grid-cols-3 gap-2.5 sm:gap-3.5 items-stretch w-full">
            {visibleTrending.map((item, idx) => (
              <ShowcaseRailPosterCard
                key={`trending-rail-${item.id}`}
                item={item}
                priority={idx < 3}
                onSelect={onSelectAnime}
                onAmbientPaletteChange={onAmbientPaletteChange}
              />
            ))}
          </div>
        </section>
      )}

      {visibleViral.length > 0 && (
        <section aria-label="Viral 2026 Movies" className="space-y-2.5 cv-row">
          <div className="flex items-center justify-between px-0.5">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-emerald-400 shrink-0" />
              <h2 className="text-sm sm:text-base font-extrabold tracking-tight text-white">
                Viral 2026 Movies
              </h2>
            </div>
            <span className="text-[11px] font-semibold text-neutral-400">
              Hits
            </span>
          </div>
          <div className="grid grid-cols-3 gap-2.5 sm:gap-3.5 items-stretch w-full">
            {visibleViral.map((item, idx) => (
              <ShowcaseRailPosterCard
                key={`viral-2026-rail-${item.id}`}
                item={item}
                priority={idx < 3}
                onSelect={onSelectAnime}
                onAmbientPaletteChange={onAmbientPaletteChange}
              />
            ))}
          </div>
        </section>
      )}

      {visibleNewReleases.length > 0 && (
        <section aria-label="New Releases" className="space-y-2.5">
          <div className="flex items-center justify-between px-0.5">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
              <h2 className="text-sm sm:text-base font-extrabold tracking-tight text-white">
                New Releases
              </h2>
            </div>
            <span className="text-[11px] font-semibold text-neutral-400">
              2026 Releases
            </span>
          </div>
          <div className="grid grid-cols-3 gap-2.5 sm:gap-3.5 items-stretch w-full">
            {visibleNewReleases.map((item, idx) => (
              <ShowcaseRailPosterCard
                key={`new-release-rail-${item.id}`}
                item={item}
                priority={idx < 3}
                onSelect={onSelectAnime}
                onAmbientPaletteChange={onAmbientPaletteChange}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
});
TrendingAndNewReleasesShowcase.displayName = 'TrendingAndNewReleasesShowcase';

type ShinChanRailFilter = 'all' | 'series' | 'new_movies' | 'classic';

const SHINCHAN_FILTER_TABS: ReadonlyArray<{ id: ShinChanRailFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'series', label: 'Episodes & Specials' },
  { id: 'new_movies', label: 'New Movies' },
  { id: 'classic', label: 'Classic' },
];

const ShinChanAndCartoonsShowcase: React.FC<{
  bundle: ShinChanCatalogBundle;
  onSelectAnime: (anime: Anime) => void;
  onAmbientPaletteChange?: (palette: AmbientPalette) => void;
}> = React.memo(({ bundle, onSelectAnime, onAmbientPaletteChange }) => {
  const [activeFilter, setActiveFilter] = useState<ShinChanRailFilter>('all');

  const visibleShinChanItems = useMemo(() => {
    let list: Anime[];
    switch (activeFilter) {
      case 'series':
        list = bundle.seriesAndSpecials;
        break;
      case 'new_movies':
        list = bundle.newMovies;
        break;
      case 'classic':
        list = bundle.classicMovies;
        break;
      default:
        list = bundle.allShinChan;
        break;
    }
    return list.slice(0, 3);
  }, [activeFilter, bundle]);

  const visibleCartoons = useMemo(
    () => bundle.cartoonAnimeFeed.slice(0, 3),
    [bundle.cartoonAnimeFeed]
  );

  return (
    <div className="relative z-10 space-y-5 sm:space-y-6 cv-row">
      <section aria-label="Shin-chan Zone" className="space-y-2.5 cv-row">
        <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="w-4 h-4 text-[#E50914] shrink-0" />
            <h2 className="text-sm sm:text-base font-extrabold tracking-tight text-white truncate">
              Shin-chan · New &amp; Classic
            </h2>
          </div>
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar max-w-full">
            {SHINCHAN_FILTER_TABS.map((tab) => {
              const isActive = activeFilter === tab.id;
              return (
                <button
                  key={`shinchan-tab-${tab.id}`}
                  type="button"
                  onClick={() => setActiveFilter(tab.id)}
                  className={`px-2.5 py-1 rounded-full text-[10.5px] font-bold transition-colors duration-150 cursor-pointer shrink-0 touch-manipulation ${
                    isActive
                      ? 'iphone-glass-btn-red text-white'
                      : 'bg-white/[0.07] hover:bg-white/[0.14] border border-white/10 text-neutral-300'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2.5 sm:gap-3.5 items-stretch w-full">
          {visibleShinChanItems.map((item, idx) => (
            <ShowcaseRailPosterCard
              key={`shinchan-rail-${activeFilter}-${item.id}`}
              item={item}
              priority={idx < 3}
              onSelect={onSelectAnime}
              onAmbientPaletteChange={onAmbientPaletteChange}
            />
          ))}
        </div>
      </section>

      {visibleCartoons.length > 0 && (
        <section aria-label="Cartoon and Anime Zone" className="space-y-2.5">
          <div className="flex items-center justify-between px-0.5">
            <div className="flex items-center gap-2">
              <Tv className="w-4 h-4 text-sky-400 shrink-0" />
              <h2 className="text-sm sm:text-base font-extrabold tracking-tight text-white">
                Cartoon &amp; Anime Zone
              </h2>
            </div>
            <span className="text-[11px] font-semibold text-neutral-400">
              Top Shows
            </span>
          </div>
          <div className="grid grid-cols-3 gap-2.5 sm:gap-3.5 items-stretch w-full">
            {visibleCartoons.map((item, idx) => (
              <ShowcaseRailPosterCard
                key={`cartoon-zone-rail-${item.id}`}
                item={item}
                priority={idx < 3}
                onSelect={onSelectAnime}
                onAmbientPaletteChange={onAmbientPaletteChange}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
});
ShinChanAndCartoonsShowcase.displayName = 'ShinChanAndCartoonsShowcase';

const AutoPopulatedPlatformShelves: React.FC<{
  shelves: Array<{ platform: (typeof OTT_PLATFORMS)[number]; items: Anime[] }>;
  onSelectPlatform: (platformId: string) => void;
  onSelectAnime: (anime: Anime) => void;
  onAmbientPaletteChange?: (palette: AmbientPalette) => void;
}> = React.memo(({ shelves, onSelectPlatform, onSelectAnime, onAmbientPaletteChange }) => {
  return (
    <div className="relative z-10 space-y-5 sm:space-y-6 cv-row">
      {shelves.map(({ platform, items }) => {
        const subtitle =
          platform.id === 'crunchyroll'
            ? 'Anime & Movies'
            : platform.id === 'korean'
              ? 'Movies & Drama'
              : 'Movies & Anime';
        const visiblePlatformItems = items.slice(0, 3);
        if (visiblePlatformItems.length === 0) return null;
        return (
          <section
            key={`auto-platform-shelf-${platform.id}`}
            aria-label={`${platform.name} ${subtitle}`}
            className="space-y-2.5 cv-row"
          >
            <div className="flex items-center justify-between gap-2 px-0.5">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: platform.accentHex }}
                />
                <h2 className="text-sm sm:text-base font-extrabold tracking-tight text-white truncate">
                  {platform.shortName} · {subtitle}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => onSelectPlatform(platform.id)}
                className="flex items-center gap-0.5 text-[11px] font-bold text-neutral-300 hover:text-white shrink-0 cursor-pointer touch-manipulation"
              >
                <span>See All</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2.5 sm:gap-3.5 items-stretch w-full">
              {visiblePlatformItems.map((item, idx) => (
                <ShowcaseRailPosterCard
                  key={`plat-shelf-${platform.id}-${item.id}`}
                  item={item}
                  priority={idx < 3}
                  onSelect={onSelectAnime}
                  onAmbientPaletteChange={onAmbientPaletteChange}
                />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
});
AutoPopulatedPlatformShelves.displayName = 'AutoPopulatedPlatformShelves';

const FeedPosterGridChunk: React.FC<{
  items: Anime[];
  chunkIdx: number;
  watchProgressMap: Record<string, number>;
  onSelectAnime: (anime: Anime) => void;
  onAmbientPaletteChange?: (palette: AmbientPalette) => void;
}> = React.memo(({ items, chunkIdx, watchProgressMap, onSelectAnime, onAmbientPaletteChange }) => {
  const baseIndex = chunkIdx * 12;
  return (
    <div
      className={`grid grid-cols-3 gap-x-2.5 gap-y-4 sm:gap-x-3.5 sm:gap-y-5 items-stretch w-full ${
        chunkIdx >= 1 ? 'cv-grid-chunk' : ''
      }`}
    >
      {items.map((item, localIdx) => {
        const globalIdx = baseIndex + localIdx;
        let resumePct = 0;
        if (Object.keys(watchProgressMap).length > 0) {
          resumePct = watchProgressMap[item.id] || 0;
          if (!resumePct) {
            const baseTitleKey = getNormalizedBaseTitleKey(
              String(item.title || item.originalTitle || item.id || '')
            );
            if (baseTitleKey) {
              resumePct = watchProgressMap[`title:${baseTitleKey}`] || 0;
            }
          }
        }
        return (
          <CleanFeedPosterCard
            key={`home-feed-${item.id}`}
            item={item}
            priority={globalIdx < 6}
            eager={globalIdx < 24}
            resumeProgressPct={resumePct}
            onSelect={onSelectAnime}
            onAmbientPaletteChange={onAmbientPaletteChange}
          />
        );
      })}
    </div>
  );
}, (prev, next) => {
  if (
    prev.chunkIdx !== next.chunkIdx ||
    prev.watchProgressMap !== next.watchProgressMap ||
    prev.onSelectAnime !== next.onSelectAnime ||
    prev.onAmbientPaletteChange !== next.onAmbientPaletteChange ||
    prev.items.length !== next.items.length
  ) {
    return false;
  }
  for (let i = 0; i < prev.items.length; i++) {
    if (
      prev.items[i].id !== next.items[i].id ||
      prev.items[i].posterUrl !== next.items[i].posterUrl ||
      prev.items[i].title !== next.items[i].title ||
      prev.items[i].releaseYear !== next.items[i].releaseYear ||
      prev.items[i].rating !== next.items[i].rating ||
      prev.items[i].originalLanguage !== next.items[i].originalLanguage
    ) {
      return false;
    }
  }
  return true;
});
FeedPosterGridChunk.displayName = 'FeedPosterGridChunk';

const Top10NumberedCard: React.FC<{
  item: Anime;
  rank: number;
  onSelectAnime: (anime: Anime) => void;
  onAmbientPaletteChange?: (palette: AmbientPalette) => void;
}> = React.memo(({ item, rank, onSelectAnime, onAmbientPaletteChange }) => {
  const displayTitle = useMemo(() => cleanDisplayTitle(item.title || item.id), [item.title, item.id]);
  const rawMeta = item as any;
  const posterSrc = item.posterUrl || rawMeta.poster_url || rawMeta.poster || '';
  const numericRating = Number(item.rating || 0);

  const handleClick = useCallback(() => {
    onSelectAnime(item);
    if (onAmbientPaletteChange && posterSrc) {
      onAmbientPaletteChange(getImmediatePosterPalette(posterSrc, item));
    }
    window.setTimeout(() => {
      prewarmAnimeCardOnTouch(item);
      prewarmTmdbCredits(displayTitle, inferIsMovieForCredits(item), item.tmdbId, {
        background: true,
      });
    }, 60);
  }, [onSelectAnime, item, displayTitle, onAmbientPaletteChange, posterSrc]);

  return (
    <button
      type="button"
      translate="no"
      aria-label={`Rank ${rank}: ${displayTitle}`}
      onClick={handleClick}
      onContextMenu={(e) => e.preventDefault()}
      className={`notranslate ios-spring-press group relative isolate shrink-0 flex items-end text-left cursor-pointer select-none focus:outline-none ${
        rank >= 10
          ? 'pl-[42px] sm:pl-[52px] md:pl-[62px]'
          : 'pl-[28px] sm:pl-[36px] md:pl-[44px]'
      }`}
      style={{
        scrollSnapAlign: 'start',
        touchAction: 'pan-x pan-y',
        contain: 'layout style',
      }}
    >
      {/* Classic Netflix-Style Outlined Rank Numeral Seated Behind Poster Card (z-0) */}
      <span
        aria-hidden="true"
        className={`pointer-events-none select-none absolute z-0 bottom-[-2px] sm:bottom-[-3px] left-0 font-black tabular-nums leading-[0.78] ${
          rank >= 10
            ? 'tracking-[-0.10em] text-[64px] sm:text-[78px] md:text-[92px]'
            : 'tracking-[-0.06em] text-[74px] sm:text-[92px] md:text-[108px]'
        }`}
        style={{
          fontFamily:
            '-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", system-ui, sans-serif',
          color: '#07080C',
          WebkitTextStroke: '2.5px rgba(255, 255, 255, 0.88)',
          paintOrder: 'stroke fill',
          textShadow: '0 6px 18px rgba(0, 0, 0, 0.92)',
        }}
      >
        {rank}
      </span>

      {/* Uniform Full-Bleed Vertical Poster Sitting Cleanly Above Numeral (z-[1]) */}
      <div
        style={{
          aspectRatio: '2 / 3',
          contain: 'layout paint style',
        }}
        className="relative z-[1] w-[124px] sm:w-[154px] md:w-[180px] lg:w-[202px] aspect-[2/3] shrink-0 rounded-[15px] sm:rounded-[16px] overflow-hidden bg-[#14151a] border border-white/[0.15] group-hover:border-white/38 shadow-[-6px_12px_26px_-6px_rgba(0,0,0,0.92)] transition-[border-color] duration-150"
      >
        <PosterArtwork
          id={item.id}
          title={displayTitle}
          posterUrl={posterSrc}
          posterPath={rawMeta.poster_path || rawMeta.posterPath}
          bannerUrl={
            item.bannerUrl ||
            rawMeta.backdropUrl ||
            rawMeta.backdrop_url ||
            rawMeta.backdrop_path
          }
          size="w342"
          loading={rank <= 3 ? 'eager' : 'lazy'}
          decoding="async"
          priority={rank <= 3}
          releaseYear={item.releaseYear}
          mediaType={item.type}
          className="absolute inset-0 w-full h-full"
          imgClassName="w-full h-full object-cover"
        />

        {/* Subtle Top Specular Glass Edge Highlight */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-8 z-[2] bg-gradient-to-b from-white/[0.16] via-white/[0.03] to-transparent"
        />

        {/* Inner Glass Ring for Native iOS Card Cohesion */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-[3] rounded-[15px] sm:rounded-[16px] ring-1 ring-inset ring-white/[0.12]"
        />

        {/* Sleek Top-Right Star Rating Pill Cohesive with Grid Cards Below */}
        {numericRating > 0 && (
          <span
            aria-label={`Rated ${numericRating.toFixed(1)}`}
            className="pointer-events-none absolute top-1.5 right-1.5 z-10 inline-flex items-center gap-[3px] px-1.5 py-[3px] rounded-[8px] bg-[#0b0c10]/82 border border-white/[0.16] text-[10px] sm:text-[10.5px] font-bold text-white leading-none tabular-nums shadow-[0_3px_10px_rgba(0,0,0,0.62)]"
            style={{
              fontFamily:
                '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", system-ui, sans-serif',
            }}
          >
            <Star className="w-2.5 h-2.5 fill-amber-400 text-amber-400 shrink-0" strokeWidth={2} />
            <span>{numericRating.toFixed(1)}</span>
          </span>
        )}
      </div>
    </button>
  );
});
Top10NumberedCard.displayName = 'Top10NumberedCard';

const Top10NumberedRail: React.FC<{
  title: string;
  items: Anime[];
  onSelectAnime: (anime: Anime) => void;
  onAmbientPaletteChange?: (palette: AmbientPalette) => void;
}> = React.memo(({ title, items, onSelectAnime, onAmbientPaletteChange }) => {
  const rankedItems = useMemo(() => items.slice(0, 10), [items]);
  if (rankedItems.length === 0) return null;

  return (
    <section
      aria-label={title}
      className="relative z-10 space-y-2 pt-0.5"
      style={{ contain: 'layout style' }}
    >
      <div className="flex items-center justify-between px-0.5">
        <h2
          className="text-[16px] sm:text-[18px] font-extrabold tracking-[-0.02em] text-white flex items-center gap-2 leading-tight"
          style={{
            fontFamily:
              '-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", system-ui, sans-serif',
          }}
        >
          <span>{title}</span>
        </h2>
      </div>

      {/* Butter-Smooth Horizontal Rail — Zero Vertical Scroll Hitch or Repaint Stutter */}
      <div
        className="flex items-stretch gap-2.5 sm:gap-3.5 overflow-x-auto overflow-y-hidden no-scrollbar scroll-x-touch pt-0.5 pb-2 -mx-3 px-3 sm:mx-0 sm:px-0.5"
        style={{
          WebkitOverflowScrolling: 'touch',
          scrollbarWidth: 'none',
          msOverflowStyle: 'none',
          touchAction: 'pan-x pan-y',
          overscrollBehaviorX: 'contain',
          overscrollBehaviorY: 'auto',
          scrollSnapType: 'x proximity',
          contain: 'content',
          transform: 'translate3d(0, 0, 0)',
        }}
      >
        {rankedItems.map((item, idx) => (
          <Top10NumberedCard
            key={`top10-${title}-${item.id}`}
            item={item}
            rank={idx + 1}
            onSelectAnime={onSelectAnime}
            onAmbientPaletteChange={onAmbientPaletteChange}
          />
        ))}
      </div>
    </section>
  );
});
Top10NumberedRail.displayName = 'Top10NumberedRail';

const CuratedOttCollectionsShowcase: React.FC<{
  netflixItems: Anime[];
  jioItems: Anime[];
  crunchyItems: Anime[];
  onSelectAnime: (anime: Anime) => void;
  onAmbientPaletteChange?: (palette: AmbientPalette) => void;
}> = React.memo(({ netflixItems, jioItems, crunchyItems, onSelectAnime, onAmbientPaletteChange }) => {
  return (
    <div className="relative z-10 space-y-3.5 sm:space-y-4 cv-row">
      {netflixItems.length > 0 && (
        <section aria-label="Netflix Movies and Series" className="cv-row">
          <div className="grid grid-cols-3 gap-2.5 sm:gap-3.5 items-stretch w-full">
            {netflixItems.map((item, idx) => (
              <ShowcaseRailPosterCard
                key={`nf-collection-${item.id}`}
                item={item}
                priority={idx < 3}
                onSelect={onSelectAnime}
                onAmbientPaletteChange={onAmbientPaletteChange}
              />
            ))}
          </div>
        </section>
      )}

      {jioItems.length > 0 && (
        <section aria-label="JioCinema Movies and Shows" className="cv-row">
          <div className="grid grid-cols-3 gap-2.5 sm:gap-3.5 items-stretch w-full">
            {jioItems.map((item, idx) => (
              <ShowcaseRailPosterCard
                key={`jio-collection-${item.id}`}
                item={item}
                priority={idx < 3}
                onSelect={onSelectAnime}
                onAmbientPaletteChange={onAmbientPaletteChange}
              />
            ))}
          </div>
        </section>
      )}

      {crunchyItems.length > 0 && (
        <section aria-label="Crunchyroll Anime" className="cv-row">
          <div className="grid grid-cols-3 gap-2.5 sm:gap-3.5 items-stretch w-full">
            {crunchyItems.map((item, idx) => (
              <ShowcaseRailPosterCard
                key={`cr-collection-${item.id}`}
                item={item}
                priority={idx < 3}
                onSelect={onSelectAnime}
                onAmbientPaletteChange={onAmbientPaletteChange}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
});
CuratedOttCollectionsShowcase.displayName = 'CuratedOttCollectionsShowcase';

