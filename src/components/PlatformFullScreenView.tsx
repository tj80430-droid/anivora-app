import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, startTransition } from 'react';
import { ArrowLeft, CheckCircle2, ChevronLeft, ChevronRight, Info, Play, RefreshCw, Search, Star, X } from 'lucide-react';
import { Anime, Episode } from '../types';
import { OTT_PLATFORMS, OttPlatform, PlatformIconArtwork } from './PlatformsChannelsSection';
import { PosterArtwork, prewarmPosterUrls } from './PosterArtwork';
import { SmoothSpinner } from './SmoothSpinner';
import { AdaptivePosterGridSkeleton } from './NetworkAdaptiveLoader';
import {
  PlatformBrandWordmark,
  PlatformVisualTheme,
  getPlatformVisualTheme,
} from './platformThemes';
import {
  fetchPlatformCatalog,
  getCachedExpandedMoviesCatalog,
  getCachedHomeShowcaseCollections,
  getCachedPlatformCatalog,
  getCuratedPlatformSeedItems,
  getCuratedTopAnimeMovieItems,
  getPlatformCatalogHasMore,
  loadExpandedMoviesCatalog,
  loadNextPlatformCatalogPage,
  subscribeExpandedCatalogUpdates,
  subscribePlatformCatalogUpdates,
} from '../services/expandedCatalogService';
import {
  isHindiAnimeSeriesItem,
  isNSFWOrInappropriateItem,
  isStrictAnimeItem,
} from '../services/firestoreService';
import { cleanDisplayTitle } from '../services/youtubeService';
import {
  AmbientPalette,
  extractPosterAmbientPalette,
  getImmediatePosterPalette,
} from '../utils/posterColorExtractor';
import { prewarmAnimeCardOnTouch } from '../utils/streamBufferEngine';
import {
  fetchShinChanCatalogFromTmdb,
  getCachedShinChanCatalog,
  isShinChanOrCartoonCuratedItem,
  prewarmTmdbCredits,
  ShinChanCatalogBundle,
} from '../services/tmdbService';
import {
  fetchJikanTopAnimeFeed,
  getCachedJikanTopAnimeFeed,
  type JikanTopAnimeFeed,
} from '../services/jikanService';
import {
  isExcludedBiggBossItem,
  useBlockedMovieIds,
  useBlockedMovieTmdbIds,
} from '../services/blockedMoviesService';
import { useNetworkStatus } from '../hooks/useNetworkStatus';

type PlatformTabFilter =
  | 'all'
  | 'trending'
  | 'movies'
  | 'series'
  | 'anime_movies'
  | 'anime'
  | 'action'
  | 'drama'
  | 'thriller'
  | 'comedy';

interface PlatformFullScreenViewProps {
  platformId: string;
  allCatalog: Anime[];
  userId?: string | null;
  onClose: () => void;
  onSelectAnime: (anime: Anime) => void;
  onPlayAnimeEpisode?: (anime: Anime, episode: Episode) => void;
}

function getNormalizedBaseTitleKey(title: string): string {
  return String(title || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function isSeriesMediaItem(item: Anime): boolean {
  const tp = String(item.type || '').toLowerCase().trim();
  const id = String(item.id || '').toLowerCase();
  const cat = String(item.category || '').toLowerCase();
  return (
    tp.includes('series') ||
    tp === 'tv' ||
    id.startsWith('tmdb-tv-') ||
    cat.includes('series') ||
    cat.includes('k-drama') ||
    cat.includes('kdrama') ||
    Number(item.totalEpisodes || 0) > 1
  );
}

function isAnimeMovieItem(item: Anime): boolean {
  const cat = String(item.category || '').toLowerCase();
  const bucket = String((item as any).catalogBucket || '').toLowerCase();
  const crowdCat = String((item as any).crowdCategory || '').toLowerCase();
  const type = String(item.type || '').toLowerCase().trim();
  const rawId = String(item.id || '').toLowerCase().trim();
  const lang = String(item.originalLanguage || '').toLowerCase();
  const genres = Array.isArray(item.genres) ? item.genres.map((g) => g.toLowerCase()) : [];
  const isExplicitTv =
    type === 'tv series' ||
    type === 'series' ||
    type === 'tv' ||
    rawId.startsWith('tmdb-tv-');
  if (isExplicitTv) return false;
  if (
    bucket === 'anime_movie' ||
    crowdCat === 'anime_movie' ||
    cat.includes('anime movie') ||
    rawId.startsWith('tmdb-anime-movie-')
  ) {
    return true;
  }
  const isAnimeSignal =
    cat.includes('anime') ||
    isStrictAnimeItem(item) ||
    isHindiAnimeSeriesItem(item) ||
    isShinChanOrCartoonCuratedItem(item) ||
    (lang === 'ja' && genres.includes('animation'));
  return isAnimeSignal && !isSeriesMediaItem(item);
}

function isAnimeMediaItem(item: Anime): boolean {
  if (isAnimeMovieItem(item)) return true;
  const cat = String(item.category || '').toLowerCase();
  const bucket = String((item as any).catalogBucket || '').toLowerCase();
  const lang = String(item.originalLanguage || '').toLowerCase();
  const genres = Array.isArray(item.genres) ? item.genres.map((g) => g.toLowerCase()) : [];
  return (
    bucket === 'anime' ||
    bucket === 'anime_movie' ||
    cat.includes('anime') ||
    isStrictAnimeItem(item) ||
    isHindiAnimeSeriesItem(item) ||
    isShinChanOrCartoonCuratedItem(item) ||
    (lang === 'ja' && genres.includes('animation'))
  );
}

function getItemDedupKey(item: Anime): string {
  const tid = Number(item.tmdbId) || 0;
  const isTv = isSeriesMediaItem(item);
  if (tid > 0) return `${isTv ? 'tv' : 'movie'}:${tid}`;
  const titleKey = getNormalizedBaseTitleKey(cleanDisplayTitle(item.title || item.originalTitle || item.id));
  return titleKey ? `${isTv ? 'tv' : 'movie'}:t:${titleKey}` : String(item.id || '');
}

function deduplicateItems(list: Anime[]): Anime[] {
  const seen = new Set<string>();
  const out: Anime[] = [];
  for (const item of list) {
    if (!item || !item.id || !item.posterUrl) continue;
    const key = getItemDedupKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function scoreCatalogAppeal(item: Anime): number {
  const rating = Number(item.rating) || 6.5;
  const year = Number(item.releaseYear) || 2020;
  const hasBackdrop = Boolean(item.bannerUrl && item.bannerUrl !== item.posterUrl);
  const recencyBonus = year >= 2024 ? 2.2 : year >= 2021 ? 1.4 : year >= 2018 ? 0.7 : 0;
  return rating * 2 + recencyBonus + (hasBackdrop ? 1.0 : 0);
}

function buildFallbackPlatformCatalog(platformId: string, pool: Anime[]): Anime[] {
  const cleanPool = pool
    .filter(
      (item) =>
        item &&
        item.id &&
        item.posterUrl &&
        !isNSFWOrInappropriateItem(item) &&
        !isExcludedBiggBossItem(item)
    )
    .sort((a, b) => scoreCatalogAppeal(b) - scoreCatalogAppeal(a));
  if (cleanPool.length === 0) return [];

  const isHindiOrSouth = (it: Anime) => {
    const lang = String(it.originalLanguage || '').toLowerCase();
    const cat = String(it.category || '').toLowerCase();
    return (
      lang === 'hi' ||
      lang === 'ta' ||
      lang === 'te' ||
      lang === 'ml' ||
      lang === 'kn' ||
      cat.includes('bollywood') ||
      cat.includes('hindi') ||
      cat.includes('south')
    );
  };

  if (platformId === 'crunchyroll') {
    const animeHits = cleanPool.filter(isAnimeMediaItem);
    const animBackup = cleanPool.filter((it) =>
      (it.genres || []).some((g) => /animation|fantasy|action|adventure/i.test(g))
    );
    return deduplicateItems([...animeHits, ...animBackup]).slice(0, 120);
  }
  if (platformId === 'korean') {
    const koreanHits = cleanPool.filter(
      (it) =>
        String(it.originalLanguage || '').toLowerCase() === 'ko' ||
        String((it as any)?.catalogBucket || '').toLowerCase() === 'korean' ||
        String(it.category || '').toLowerCase().includes('korean')
    );
    const asianDramaBackup = cleanPool.filter(
      (it) =>
        ['ja', 'zh', 'th'].includes(String(it.originalLanguage || '').toLowerCase()) ||
        (it.genres || []).some((g) => /romance|thriller|drama/i.test(g))
    );
    return deduplicateItems([...koreanHits, ...asianDramaBackup]).slice(0, 120);
  }

  const tagged = cleanPool.filter(
    (it) => String((it as any)?.platformId || '').toLowerCase() === platformId
  );

  let flavored: Anime[] = [];
  switch (platformId) {
    case 'netflix':
      flavored = [
        ...cleanPool.filter(
          (it) =>
            !isAnimeMediaItem(it) &&
            (isSeriesMediaItem(it) ||
              String(it.originalLanguage || '').toLowerCase() === 'en' ||
              (it.genres || []).some((g) => /thriller|crime|sci-fi|action|drama/i.test(g)))
        ),
        ...cleanPool.filter(isHindiOrSouth),
      ];
      break;
    case 'prime':
      flavored = [
        ...cleanPool.filter(
          (it) =>
            !isAnimeMediaItem(it) &&
            (isSeriesMediaItem(it) ||
              (it.genres || []).some((g) => /action|thriller|sci-fi|crime|adventure/i.test(g)))
        ),
        ...cleanPool.filter(isHindiOrSouth),
      ];
      break;
    case 'hotstar':
      flavored = [
        ...cleanPool.filter(isHindiOrSouth),
        ...cleanPool.filter((it) =>
          (it.genres || []).some((g) => /adventure|fantasy|action|family|animation|sci-fi/i.test(g))
        ),
      ];
      break;
    case 'sonyliv':
      flavored = [
        ...cleanPool.filter(
          (it) =>
            isHindiOrSouth(it) &&
            (isSeriesMediaItem(it) || (it.genres || []).some((g) => /thriller|crime|drama|mystery/i.test(g)))
        ),
        ...cleanPool.filter(isHindiOrSouth),
        ...cleanPool.filter((it) => (it.genres || []).some((g) => /thriller|crime|drama/i.test(g))),
      ];
      break;
    case 'zee5':
      flavored = [
        ...cleanPool.filter(isHindiOrSouth),
        ...cleanPool.filter((it) => (it.genres || []).some((g) => /action|drama|romance|comedy/i.test(g))),
        ...cleanPool,
      ];
      break;
    case 'spotify':
      flavored = [
        ...cleanPool.filter((it) =>
          (it.genres || []).some((g) => /music|musical|romance|comedy|drama|family/i.test(g))
        ),
        ...cleanPool.filter(isHindiOrSouth),
        ...cleanPool,
      ];
      break;
    default:
      flavored = cleanPool;
      break;
  }

  const offsetMap: Record<string, number> = {
    netflix: 0,
    prime: 6,
    hotstar: 3,
    sonyliv: 9,
    zee5: 12,
    spotify: 4,
  };
  const merged = deduplicateItems([...tagged, ...flavored, ...cleanPool]);
  const offset = offsetMap[platformId] ?? 0;
  if (merged.length > offset + 18) {
    return [...merged.slice(offset), ...merged.slice(0, offset)].slice(0, 120);
  }
  return merged.slice(0, 120);
}

const loadedPlatformImageCache = new Set<string>();

const ShimmerFadeImg: React.FC<{
  src: string;
  alt: string;
  eager?: boolean;
  className?: string;
}> = React.memo(({ src, alt, eager = false, className = '' }) => {
  const cleanSrc = String(src || '').trim();
  const initialCached = Boolean(cleanSrc && loadedPlatformImageCache.has(cleanSrc));
  const [loadedSrc, setLoadedSrc] = useState<string>(() => (initialCached ? cleanSrc : ''));
  const [failedSrc, setFailedSrc] = useState<string>('');
  const imgRef = useRef<HTMLImageElement | null>(null);
  const isLoaded = Boolean(cleanSrc && (loadedPlatformImageCache.has(cleanSrc) || loadedSrc === cleanSrc));
  const isFailed = Boolean(cleanSrc && failedSrc === cleanSrc);

  useEffect(() => {
    if (!cleanSrc) return;
    if (loadedPlatformImageCache.has(cleanSrc)) {
      setLoadedSrc(cleanSrc);
      return;
    }
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      loadedPlatformImageCache.add(cleanSrc);
      setLoadedSrc(cleanSrc);
    }
  }, [cleanSrc]);

  if (!cleanSrc || isFailed) return null;

  return (
    <>
      {!isLoaded && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-[0] ios-frosted-skeleton skeleton-shimmer"
        />
      )}
      <img
        ref={imgRef}
        src={cleanSrc}
        alt={alt}
        loading={eager ? 'eager' : 'lazy'}
        decoding="async"
        referrerPolicy="no-referrer"
        draggable={false}
        onLoad={() => {
          loadedPlatformImageCache.add(cleanSrc);
          setLoadedSrc(cleanSrc);
        }}
        onError={() => setFailedSrc(cleanSrc)}
        className={`${className} transform-gpu ${
          initialCached
            ? 'opacity-100'
            : isLoaded
              ? 'transition-opacity duration-150 ease-out opacity-100'
              : 'opacity-0'
        }`}
      />
    </>
  );
});
ShimmerFadeImg.displayName = 'ShimmerFadeImg';

/** Uniform full-bleed 2:3 vertical poster card tailored with platform radius, hover border & resume bar */
const PlatformPosterCard: React.FC<{
  item: Anime;
  theme: PlatformVisualTheme;
  priority?: boolean;
  railItem?: boolean;
  resumeProgressPct?: number;
  onSelect: (anime: Anime) => void;
}> = React.memo(({ item, theme, priority = false, railItem = false, resumeProgressPct = 0, onSelect }) => {
  const displayTitle = useMemo(
    () => cleanDisplayTitle(item.title || item.originalTitle || item.id),
    [item.title, item.originalTitle, item.id]
  );
  const rawMeta = item as any;
  const posterSrc = item.posterUrl || rawMeta.poster_url || rawMeta.poster || '';
  const origLang = String(item.originalLanguage || rawMeta.original_language || '')
    .trim()
    .toUpperCase();
  const isSeries = isSeriesMediaItem(item);
  const isAnime = isAnimeMediaItem(item);
  const audioList = Array.isArray(item.audioLanguages) ? item.audioLanguages.join(' ').toLowerCase() : '';
  const hasHindi =
    audioList.includes('hindi') ||
    origLang === 'HI' ||
    String(item.title || '').toLowerCase().includes('hindi') ||
    String(item.category || '').toLowerCase().includes('hindi') ||
    String(item.category || '').toLowerCase().includes('bollywood');
  const metaRight = hasHindi
    ? 'Hindi / EN'
    : origLang === 'JA'
      ? 'JP / Sub'
      : origLang === 'KO'
        ? 'KR / Sub'
        : isAnime
          ? 'Anime'
          : isSeries
            ? 'Series'
            : origLang && origLang !== 'EN'
              ? `${origLang} / EN`
              : 'Movie';
  const numericRating = Number(item.rating || 0);

  const handleSelect = useCallback(() => {
    onSelect(item);
    window.setTimeout(() => {
      prewarmAnimeCardOnTouch(item);
      prewarmTmdbCredits(displayTitle, !isSeriesMediaItem(item), item.tmdbId, { background: true });
    }, 0);
  }, [onSelect, item, displayTitle]);

  return (
    <div
      role="button"
      tabIndex={0}
      translate="no"
      aria-label={displayTitle}
      onClick={handleSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleSelect();
        }
      }}
      onContextMenu={(e) => e.preventDefault()}
      className={`notranslate cv-card ios-spring-press group relative z-0 cursor-pointer flex flex-col select-none touch-manipulation ${
        railItem ? 'w-[118px] sm:w-[144px] lg:w-[160px] shrink-0' : 'w-full'
      }`}
    >
      <div
        style={{ aspectRatio: '2 / 3' }}
        className={`anivora-ott-poster-shine pointer-events-none relative w-full aspect-[2/3] shrink-0 ${theme.cardRadiusClass} overflow-hidden bg-[#14151a] border border-white/[0.13] ${theme.cardBorderHoverClass} shadow-[0_10px_22px_-10px_rgba(0,0,0,0.82)] transition-colors duration-150`}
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
        {theme.id === 'netflix' && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1.5 left-1.5 z-10 text-[12px] font-black leading-none text-[#E50914] drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)]"
          >
            N
          </span>
        )}
        {numericRating > 0 && (
          <span
            aria-label={`Rated ${numericRating.toFixed(1)}`}
            className="pointer-events-none absolute top-1.5 right-1.5 z-10 inline-flex items-center gap-[3px] px-1.5 py-[3px] rounded-[6px] bg-black/78 border border-white/[0.12] text-[10px] sm:text-[10.5px] font-bold text-white leading-none tabular-nums shadow-[0_2px_8px_rgba(0,0,0,0.55)]"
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
              className={`h-full w-full ${theme.progressBarClass} rounded-r-full origin-left transition-transform duration-150`}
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
          <span className="truncate">{item.releaseYear || metaRight}</span>
          {item.releaseYear ? (
            <span className="shrink-0 font-medium text-neutral-400/90 truncate max-w-[58%]">
              {metaRight}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
});
PlatformPosterCard.displayName = 'PlatformPosterCard';

/** Signature 16:9 widescreen card used in Prime Video, JioHotstar Specials, and SonyLIV Originals rails */
const PlatformWideCard: React.FC<{
  item: Anime;
  theme: PlatformVisualTheme;
  priority?: boolean;
  resumeProgressPct?: number;
  onSelect: (anime: Anime) => void;
}> = React.memo(({ item, theme, priority = false, resumeProgressPct = 0, onSelect }) => {
  const displayTitle = useMemo(
    () => cleanDisplayTitle(item.title || item.originalTitle || item.id),
    [item.title, item.originalTitle, item.id]
  );
  const rawMeta = item as any;
  const landscapeSrc =
    item.bannerUrl ||
    rawMeta.backdropUrl ||
    rawMeta.backdrop_url ||
    item.posterUrl ||
    rawMeta.poster_url ||
    '';
  const numericRating = Number(item.rating || 0);
  const isSeries = isSeriesMediaItem(item);

  const handleSelect = useCallback(() => {
    onSelect(item);
    window.setTimeout(() => {
      prewarmAnimeCardOnTouch(item);
      prewarmTmdbCredits(displayTitle, !isSeriesMediaItem(item), item.tmdbId, { background: true });
    }, 0);
  }, [onSelect, item, displayTitle]);

  return (
    <div
      role="button"
      tabIndex={0}
      translate="no"
      aria-label={displayTitle}
      onClick={handleSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleSelect();
        }
      }}
      onContextMenu={(e) => e.preventDefault()}
      className="notranslate cv-card ios-spring-press group relative shrink-0 w-[236px] sm:w-[276px] lg:w-[308px] cursor-pointer flex flex-col select-none touch-manipulation"
    >
      <div
        style={{ aspectRatio: '16 / 9' }}
        className={`relative w-full aspect-video overflow-hidden ${theme.cardRadiusClass} bg-[#141720] border border-white/[0.12] ${theme.cardBorderHoverClass} shadow-[0_12px_24px_-12px_rgba(0,0,0,0.85)] transition-colors duration-150`}
      >
        {landscapeSrc ? (
          <ShimmerFadeImg
            src={landscapeSrc}
            alt={displayTitle}
            eager={priority}
            className="absolute inset-0 z-[1] w-full h-full object-cover object-center"
          />
        ) : (
          <PosterArtwork
            id={item.id}
            title={displayTitle}
            posterUrl={item.posterUrl || ''}
            posterPath={rawMeta.poster_path || rawMeta.posterPath}
            size="w342"
            loading={priority ? 'eager' : 'lazy'}
            decoding="async"
            priority={priority}
            className="absolute inset-0 w-full h-full"
            imgClassName="w-full h-full object-cover"
          />
        )}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/88 via-black/22 to-transparent"
        />

        {numericRating > 0 && (
          <span className="pointer-events-none absolute top-2 right-2 z-10 inline-flex items-center gap-[3px] px-1.5 py-[3px] rounded-[6px] bg-black/75 border border-white/[0.12] text-[10px] font-bold text-white leading-none tabular-nums">
            <Star className="w-2.5 h-2.5 fill-amber-400 text-amber-400 shrink-0" />
            <span>{numericRating.toFixed(1)}</span>
          </span>
        )}

        <div className="pointer-events-none absolute inset-x-0 bottom-0 p-2.5 flex items-end justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-[13px] font-bold text-white leading-tight truncate drop-shadow-[0_1px_4px_rgba(0,0,0,0.9)]">
              {displayTitle}
            </h3>
            <div className="mt-0.5 flex items-center gap-1.5 text-[10.5px] font-medium text-neutral-300 leading-none">
              {theme.id === 'prime' && (
                <span className="inline-flex items-center gap-1 text-[#00A8E1] font-semibold">
                  <CheckCircle2 className="w-3 h-3 shrink-0" />
                  <span>Prime</span>
                </span>
              )}
              {theme.id === 'prime' && <span aria-hidden="true">·</span>}
              <span>{item.releaseYear || (isSeries ? 'Series' : 'Movie')}</span>
              <span aria-hidden="true">·</span>
              <span>{isSeries ? 'Series' : 'Movie'}</span>
            </div>
          </div>
          <span
            aria-hidden="true"
            className="w-7 h-7 rounded-full bg-white/15 border border-white/25 flex items-center justify-center text-white shrink-0 group-hover:bg-white group-hover:text-black transition-colors"
          >
            <Play className="w-3.5 h-3.5 fill-current translate-x-[0.5px]" />
          </span>
        </div>

        {resumeProgressPct > 0 && (
          <div className="pointer-events-none absolute bottom-0 inset-x-0 z-10 h-[3px] bg-black/70 overflow-hidden">
            <div
              className={`h-full w-full ${theme.progressBarClass} origin-left`}
              style={{ transform: `scaleX(${Math.min(96, Math.max(8, resumeProgressPct)) / 100})` }}
            />
          </div>
        )}
      </div>
    </div>
  );
});
PlatformWideCard.displayName = 'PlatformWideCard';

/** Platform-styled Top 10 ranked poster card with crisp large rank numerals and zero side black gaps */
const PlatformRankedCard: React.FC<{
  item: Anime;
  rank: number;
  theme: PlatformVisualTheme;
  priority?: boolean;
  onSelect: (anime: Anime) => void;
}> = React.memo(({ item, rank, theme, priority = false, onSelect }) => {
  const displayTitle = useMemo(
    () => cleanDisplayTitle(item.title || item.originalTitle || item.id),
    [item.title, item.originalTitle, item.id]
  );
  const rawMeta = item as any;
  const posterSrc = item.posterUrl || rawMeta.poster_url || rawMeta.poster || '';
  const numericRating = Number(item.rating || 0);

  const handleSelect = useCallback(() => {
    onSelect(item);
    window.setTimeout(() => {
      prewarmAnimeCardOnTouch(item);
      prewarmTmdbCredits(displayTitle, !isSeriesMediaItem(item), item.tmdbId, { background: true });
    }, 0);
  }, [onSelect, item, displayTitle]);

  return (
    <div
      role="button"
      tabIndex={0}
      translate="no"
      aria-label={`Rank ${rank}: ${displayTitle}`}
      onClick={handleSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleSelect();
        }
      }}
      onContextMenu={(e) => e.preventDefault()}
      className="notranslate ios-spring-press group relative shrink-0 flex items-end pl-[24px] sm:pl-[30px] cursor-pointer select-none touch-manipulation"
    >
      <span
        aria-hidden="true"
        style={theme.rankNumberStyle}
        className="pointer-events-none absolute left-0 bottom-[16px] z-10 font-black italic tabular-nums leading-[0.82] tracking-[-0.08em] text-[56px] sm:text-[66px] select-none"
      >
        {rank}
      </span>
      <div className="w-[114px] sm:w-[136px] flex flex-col">
        <div
          style={{ aspectRatio: '2 / 3' }}
          className={`relative w-full aspect-[2/3] ${theme.cardRadiusClass} overflow-hidden bg-[#14151a] border border-white/[0.14] ${theme.cardBorderHoverClass} shadow-[0_12px_24px_-10px_rgba(0,0,0,0.85)] transition-colors duration-150`}
        >
          <PosterArtwork
            id={item.id}
            title={displayTitle}
            posterUrl={posterSrc}
            posterPath={rawMeta.poster_path || rawMeta.posterPath}
            bannerUrl={item.bannerUrl || rawMeta.backdropUrl || rawMeta.backdrop_url}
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
            <span className="pointer-events-none absolute top-1.5 right-1.5 z-10 inline-flex items-center gap-[3px] px-1.5 py-[3px] rounded-[6px] bg-black/78 border border-white/[0.12] text-[10px] font-bold text-white leading-none tabular-nums">
              <Star className="w-2.5 h-2.5 fill-amber-400 text-amber-400 shrink-0" />
              <span>{numericRating.toFixed(1)}</span>
            </span>
          )}
        </div>
        <h3 className="mt-1.5 text-[11.5px] sm:text-[12px] font-semibold text-white leading-[15px] h-[15px] truncate px-0.5">
          {displayTitle}
        </h3>
      </div>
    </div>
  );
});
PlatformRankedCard.displayName = 'PlatformRankedCard';

/** Platform-Authentic Horizontally Swipeable Hero Showcase implementing each OTT's signature visual layout */
const PlatformHeroShowcase: React.FC<{
  platform: OttPlatform;
  theme: PlatformVisualTheme;
  items: Anime[];
  onPlay: (item: Anime) => void;
  onSelectDetails: (item: Anime) => void;
  onActiveSlideChange?: (item: Anime) => void;
}> = React.memo(({ platform, theme, items, onPlay, onSelectDetails, onActiveSlideChange }) => {
  const [heroIndex, setHeroIndex] = useState(0);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const scrollRafRef = useRef<number | null>(null);

  const slides = useMemo(() => items.slice(0, 6), [items]);
  const slidesCount = slides.length;

  useEffect(() => {
    setHeroIndex(0);
    if (trackRef.current) {
      trackRef.current.scrollTo({ left: 0, behavior: 'auto' });
    }
  }, [platform.id]);

  useEffect(() => {
    const activeItem = slides[heroIndex] || slides[0];
    if (activeItem && onActiveSlideChange) {
      onActiveSlideChange(activeItem);
    }
  }, [heroIndex, slides, onActiveSlideChange]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, []);

  const scrollToSlide = useCallback(
    (targetIdx: number) => {
      if (slidesCount <= 0) return;
      const clamped = Math.max(0, Math.min(slidesCount - 1, targetIdx));
      setHeroIndex(clamped);
      const track = trackRef.current;
      if (!track) return;
      const slideWidth = track.clientWidth;
      if (slideWidth > 0) {
        track.scrollTo({ left: clamped * slideWidth, behavior: 'smooth' });
      }
    },
    [slidesCount]
  );

  const handleTrackScroll = useCallback(() => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const track = trackRef.current;
      if (!track) return;
      const width = track.clientWidth;
      if (width <= 0) return;
      const nextIdx = Math.max(0, Math.min(slidesCount - 1, Math.round(track.scrollLeft / width)));
      setHeroIndex((prev) => (prev === nextIdx ? prev : nextIdx));
    });
  }, [slidesCount]);

  if (slidesCount === 0) return null;

  const renderDesktopArrows = () =>
    slidesCount > 1 ? (
      <>
        <button
          type="button"
          aria-label="Previous featured title"
          onClick={() => scrollToSlide((heroIndex - 1 + slidesCount) % slidesCount)}
          className="hidden sm:flex items-center justify-center w-10 h-10 rounded-full bg-black/45 hover:bg-black/75 text-white backdrop-blur-md absolute left-3 top-1/2 -translate-y-1/2 z-20 cursor-pointer transition-opacity opacity-85 hover:opacity-100"
        >
          <ChevronLeft className="w-5 h-5" />
        </button>
        <button
          type="button"
          aria-label="Next featured title"
          onClick={() => scrollToSlide((heroIndex + 1) % slidesCount)}
          className="hidden sm:flex items-center justify-center w-10 h-10 rounded-full bg-black/45 hover:bg-black/75 text-white backdrop-blur-md absolute right-3 top-1/2 -translate-y-1/2 z-20 cursor-pointer transition-opacity opacity-85 hover:opacity-100"
        >
          <ChevronRight className="w-5 h-5" />
        </button>
      </>
    ) : null;

  const renderDots = (accentColor: string, hideOnDesktop = false) =>
    slidesCount > 1 ? (
      <div
        role="tablist"
        aria-label={`Featured titles on ${platform.name}`}
        className={`${hideOnDesktop ? 'md:hidden ' : ''}flex items-center justify-center gap-1.5 pt-2.5`}
      >
        {slides.map((s, idx) => {
          const isCurrent = idx === heroIndex;
          return (
            <button
              key={`dot-${s.id}`}
              type="button"
              role="tab"
              aria-selected={isCurrent}
              aria-label={`Show featured title ${idx + 1}`}
              onClick={() => scrollToSlide(idx)}
              className="py-1.5 px-0.5 flex items-center justify-center cursor-pointer touch-manipulation"
            >
              <span
                style={isCurrent ? { backgroundColor: accentColor } : undefined}
                className={`block h-[5px] rounded-full transition-all duration-200 ease-out ${
                  isCurrent ? 'w-6 opacity-100' : 'w-[6px] bg-white/30 hover:bg-white/55'
                }`}
              />
            </button>
          );
        })}
      </div>
    ) : null;

  // 1. NETFLIX: Iconic tall centered borderless swipeable poster showcase on mobile + cinema split with Up Next on desktop
  if (theme.heroVariant === 'netflix-poster') {
    return (
      <section aria-label={`Featured on ${platform.name}`} className="relative w-full">
        <div className="relative md:grid md:grid-cols-[minmax(0,1fr)_320px] lg:grid-cols-[minmax(0,1fr)_350px] md:items-stretch gap-5">
          <div
            className={`relative w-full overflow-hidden ${theme.heroRadiusClass} bg-[#111115] shadow-[0_24px_54px_-16px_rgba(0,0,0,0.92)]`}
          >
            <div
              ref={trackRef}
              onScroll={handleTrackScroll}
              className="flex w-full overflow-x-auto snap-x snap-mandatory no-scrollbar"
              style={{
                touchAction: 'pan-x pan-y',
                WebkitOverflowScrolling: 'touch',
                scrollSnapType: 'x mandatory',
                overscrollBehaviorX: 'contain',
              }}
            >
              {slides.map((slide, idx) => {
                const title = cleanDisplayTitle(slide.title || slide.originalTitle || slide.id);
                const backdrop =
                  slide.bannerUrl ||
                  (slide as any)?.backdropUrl ||
                  (slide as any)?.backdrop_url ||
                  slide.posterUrl ||
                  '';
                const poster = slide.posterUrl || backdrop;
                const isSeries = isSeriesMediaItem(slide);
                const genres = Array.isArray(slide.genres) ? slide.genres.slice(0, 3) : [];
                const rating = Number(slide.rating || 0);

                return (
                  <article
                    key={`nf-slide-${slide.id}`}
                    className="relative w-full shrink-0 snap-center snap-always aspect-[3/4] max-h-[500px] sm:aspect-[16/10] sm:max-h-[420px] md:aspect-auto md:min-h-[400px] overflow-hidden select-none"
                  >
                    <ShimmerFadeImg
                      src={poster}
                      alt={title}
                      eager={idx <= 1}
                      className="md:hidden absolute inset-0 z-[1] w-full h-full object-cover object-top select-none pointer-events-none"
                    />
                    <ShimmerFadeImg
                      src={backdrop || poster}
                      alt={title}
                      eager={idx <= 1}
                      className="hidden md:block absolute inset-0 z-[1] w-full h-full object-cover object-center select-none pointer-events-none"
                    />
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 z-[2]"
                      style={{
                        background:
                          'linear-gradient(180deg, rgba(10,10,12,0.08) 0%, rgba(10,10,12,0.22) 42%, rgba(10,10,12,0.86) 78%, rgba(10,10,12,0.98) 100%)',
                      }}
                    />

                    <div className="absolute inset-x-0 bottom-0 z-[3] p-4 sm:p-6 flex flex-col items-center md:items-start text-center md:text-left gap-2">
                      <div className="flex items-center gap-1.5 text-[11px] font-black tracking-[0.22em] text-neutral-200 uppercase">
                        <span className="text-[16px] leading-none text-[#E50914] font-black tracking-normal">N</span>
                        <span>{isSeries ? 'SERIES' : 'FILM'}</span>
                      </div>

                      <h2 className="text-[24px] sm:text-[32px] lg:text-[36px] font-black tracking-tight text-white leading-[1.06] line-clamp-2 max-w-xl [text-wrap:balance] drop-shadow-[0_2px_12px_rgba(0,0,0,0.8)]">
                        {title}
                      </h2>

                      <div className="flex flex-wrap items-center justify-center md:justify-start gap-x-2 gap-y-0.5 text-[12px] font-medium text-neutral-200/90">
                        {slide.releaseYear && <span className="tabular-nums">{slide.releaseYear}</span>}
                        {rating > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-[#46D369] font-bold tabular-nums">
                              {Math.min(99, Math.round(rating * 10 + 12))}% Match
                            </span>
                          </>
                        )}
                        {genres.map((g) => (
                          <React.Fragment key={g}>
                            <span aria-hidden="true">·</span>
                            <span>{g}</span>
                          </React.Fragment>
                        ))}
                      </div>

                      {slide.description && (
                        <p className="hidden md:block text-[13px] text-neutral-300 line-clamp-2 max-w-xl leading-relaxed">
                          {slide.description}
                        </p>
                      )}

                      <div className="grid grid-cols-2 md:flex md:items-center gap-2.5 w-full md:w-auto pt-2">
                        <button
                          type="button"
                          onClick={() => onPlay(slide)}
                          className={`ios-spring-press min-h-[44px] md:px-7 rounded-[8px] ${theme.primaryCtaClass} text-[14px] flex items-center justify-center gap-2 cursor-pointer touch-manipulation`}
                        >
                          <Play className="w-4 h-4 fill-current" />
                          <span>Play</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onSelectDetails(slide)}
                          className={`ios-spring-press min-h-[44px] md:px-6 rounded-[8px] ${theme.secondaryCtaClass} text-[14px] flex items-center justify-center gap-2 cursor-pointer touch-manipulation`}
                        >
                          <Info className="w-4 h-4" />
                          <span>More Info</span>
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
            {renderDesktopArrows()}
          </div>

          {/* Desktop side spotlight selector */}
          <div className="hidden md:flex flex-col justify-between rounded-[16px] bg-[#141418] p-3.5 gap-2">
            <div className="text-[12px] font-bold tracking-wide text-neutral-400 px-1">
              Up Next on Netflix
            </div>
            <div className="flex flex-col gap-2 flex-1 justify-center">
              {slides.slice(0, 4).map((slide, idx) => {
                const sTitle = cleanDisplayTitle(slide.title || slide.originalTitle || slide.id);
                const active = idx === heroIndex;
                return (
                  <button
                    key={slide.id}
                    type="button"
                    onClick={() => scrollToSlide(idx)}
                    className={`w-full text-left p-2 rounded-[10px] flex items-center gap-3 cursor-pointer transition-colors ${
                      active
                        ? 'bg-white/[0.12] ring-1 ring-[#E50914]/70'
                        : 'bg-white/[0.03] hover:bg-white/[0.08]'
                    }`}
                  >
                    <img
                      src={slide.posterUrl || slide.bannerUrl || ''}
                      alt={sTitle}
                      referrerPolicy="no-referrer"
                      className="w-11 h-14 rounded-[6px] object-cover shrink-0 bg-neutral-900"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px] font-bold text-white truncate">{sTitle}</p>
                      <p className="text-[11px] text-neutral-400 truncate mt-0.5 tabular-nums">
                        {slide.releaseYear || 'HD'} · {isSeriesMediaItem(slide) ? 'Series' : 'Film'}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
        {renderDots('#E50914', true)}
      </section>
    );
  }

  // 2. PRIME VIDEO: Signature midnight-azure swipeable cinema carousel with "Included with Prime" checkmark
  if (theme.heroVariant === 'prime-carousel') {
    return (
      <section aria-label={`Featured on ${platform.name}`} className="relative w-full">
        <div
          className={`relative w-full overflow-hidden ${theme.heroRadiusClass} bg-[#131E29] shadow-[0_22px_50px_-16px_rgba(0,0,0,0.88)]`}
        >
          <div
            ref={trackRef}
            onScroll={handleTrackScroll}
            className="flex w-full overflow-x-auto snap-x snap-mandatory no-scrollbar"
            style={{
              touchAction: 'pan-x pan-y',
              WebkitOverflowScrolling: 'touch',
              scrollSnapType: 'x mandatory',
              overscrollBehaviorX: 'contain',
            }}
          >
            {slides.map((slide, idx) => {
              const title = cleanDisplayTitle(slide.title || slide.originalTitle || slide.id);
              const backdrop =
                slide.bannerUrl ||
                (slide as any)?.backdropUrl ||
                (slide as any)?.backdrop_url ||
                slide.posterUrl ||
                '';
              const poster = slide.posterUrl || backdrop;
              const isSeries = isSeriesMediaItem(slide);
              const genres = Array.isArray(slide.genres) ? slide.genres.slice(0, 2) : [];
              const rating = Number(slide.rating || 0);

              return (
                <article
                  key={`prime-slide-${slide.id}`}
                  className="relative w-full shrink-0 snap-center snap-always aspect-[4/5] max-h-[460px] sm:aspect-[16/9] sm:max-h-[380px] lg:max-h-[430px] overflow-hidden select-none"
                >
                  <ShimmerFadeImg
                    src={poster}
                    alt={title}
                    eager={idx <= 1}
                    className="sm:hidden absolute inset-0 z-[1] w-full h-full object-cover object-top select-none pointer-events-none"
                  />
                  <ShimmerFadeImg
                    src={backdrop || poster}
                    alt={title}
                    eager={idx <= 1}
                    className="hidden sm:block absolute inset-0 z-[1] w-full h-full object-cover object-center select-none pointer-events-none"
                  />
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 z-[2]"
                    style={{
                      background:
                        'linear-gradient(90deg, rgba(15,23,30,0.90) 0%, rgba(15,23,30,0.45) 48%, rgba(15,23,30,0.08) 100%), linear-gradient(180deg, rgba(15,23,30,0.06) 0%, rgba(15,23,30,0.28) 48%, rgba(15,23,30,0.97) 100%)',
                    }}
                  />
                  <div className="absolute inset-x-0 bottom-0 z-[3] p-4 sm:p-6 lg:p-8 flex flex-col gap-2 max-w-2xl">
                    <div className="flex items-center gap-1.5 text-[12px] font-bold text-[#00A8E1]">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>Included with Prime</span>
                    </div>

                    <h2 className="text-[23px] sm:text-[31px] lg:text-[36px] font-black tracking-tight text-white leading-[1.08] line-clamp-2 [text-wrap:balance]">
                      {title}
                    </h2>

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] font-medium text-[#B9D2E6] tabular-nums">
                      {slide.releaseYear && <span>{slide.releaseYear}</span>}
                      {rating > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>IMDb {rating.toFixed(1)}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span>{isSeries ? 'TV Series' : 'Movie'}</span>
                      {genres[0] && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{genres[0]}</span>
                        </>
                      )}
                    </div>

                    {slide.description && (
                      <p className="hidden sm:block text-[13px] text-[#C8DAEA] line-clamp-2 leading-relaxed">
                        {slide.description}
                      </p>
                    )}

                    <div className="flex items-center gap-2.5 pt-1.5">
                      <button
                        type="button"
                        onClick={() => onPlay(slide)}
                        className={`ios-spring-press min-h-[44px] px-6 rounded-[10px] ${theme.primaryCtaClass} text-[13.5px] flex items-center gap-2 cursor-pointer touch-manipulation`}
                      >
                        <Play className="w-4 h-4 fill-current" />
                        <span>Watch Now</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelectDetails(slide)}
                        className={`ios-spring-press min-h-[44px] px-4 rounded-[10px] ${theme.secondaryCtaClass} text-[13.5px] flex items-center gap-1.5 cursor-pointer touch-manipulation`}
                      >
                        <Info className="w-4 h-4" />
                        <span>Details</span>
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
          {renderDesktopArrows()}
        </div>
        {renderDots('#00A8E1')}
      </section>
    );
  }

  // 3. JIOHOTSTAR / SONYLIV / ZEE5 / CRUNCHYROLL: Tailored borderless swipeable OTT spotlight showcases
  const isCenteredHero = theme.heroVariant === 'hotstar-spotlight';
  const isCrunchyroll = theme.heroVariant === 'crunchyroll-anime';

  return (
    <section aria-label={`Featured on ${platform.name}`} className="relative w-full">
      <div
        className={`relative w-full overflow-hidden ${theme.heroRadiusClass} bg-[#10121c] shadow-[0_22px_50px_-16px_rgba(0,0,0,0.9)]`}
      >
        <div
          ref={trackRef}
          onScroll={handleTrackScroll}
          className="flex w-full overflow-x-auto snap-x snap-mandatory no-scrollbar"
          style={{
            touchAction: 'pan-x pan-y',
            WebkitOverflowScrolling: 'touch',
            scrollSnapType: 'x mandatory',
            overscrollBehaviorX: 'contain',
          }}
        >
          {slides.map((slide, idx) => {
            const title = cleanDisplayTitle(slide.title || slide.originalTitle || slide.id);
            const backdrop =
              slide.bannerUrl ||
              (slide as any)?.backdropUrl ||
              (slide as any)?.backdrop_url ||
              slide.posterUrl ||
              '';
            const poster = slide.posterUrl || backdrop;
            const isSeries = isSeriesMediaItem(slide);
            const rating = Number(slide.rating || 0);
            const genres = Array.isArray(slide.genres) ? slide.genres.slice(0, 2) : [];

            return (
              <article
                key={`${platform.id}-slide-${slide.id}`}
                className="relative w-full shrink-0 snap-center snap-always aspect-[4/5] max-h-[480px] sm:aspect-[16/9] sm:max-h-[400px] overflow-hidden select-none"
              >
                <ShimmerFadeImg
                  src={poster}
                  alt={title}
                  eager={idx <= 1}
                  className="sm:hidden absolute inset-0 z-[1] w-full h-full object-cover object-top select-none pointer-events-none"
                />
                <ShimmerFadeImg
                  src={backdrop || poster}
                  alt={title}
                  eager={idx <= 1}
                  className="hidden sm:block absolute inset-0 z-[1] w-full h-full object-cover object-center select-none pointer-events-none"
                />
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 z-[2]"
                  style={{
                    background: isCenteredHero
                      ? 'linear-gradient(180deg, rgba(11,16,32,0.06) 0%, rgba(11,16,32,0.34) 48%, rgba(11,16,32,0.97) 100%)'
                      : `linear-gradient(180deg, rgba(9,9,13,0.08) 0%, rgba(9,9,13,0.36) 46%, ${theme.canvasBg} 100%)`,
                  }}
                />

                <div
                  className={`absolute inset-x-0 bottom-0 z-[3] p-4 sm:p-6 lg:p-8 flex flex-col gap-2 ${
                    isCenteredHero
                      ? 'items-center text-center max-w-2xl mx-auto'
                      : 'items-start text-left max-w-2xl'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-center sm:justify-start gap-x-2 gap-y-0.5 text-[12px] font-bold">
                    <span style={{ color: theme.accentHex }}>{theme.kickerLabel}</span>
                    {slide.releaseYear && (
                      <>
                        <span className="text-neutral-400" aria-hidden="true">·</span>
                        <span className="text-neutral-200 tabular-nums">{slide.releaseYear}</span>
                      </>
                    )}
                    {rating > 0 && (
                      <>
                        <span className="text-neutral-400" aria-hidden="true">·</span>
                        <span className="text-neutral-200 tabular-nums">{rating.toFixed(1)}</span>
                      </>
                    )}
                    <span className="text-neutral-400" aria-hidden="true">·</span>
                    <span className="text-neutral-200">{isSeries ? 'Series' : 'Movie'}</span>
                    {genres[0] && (
                      <>
                        <span className="text-neutral-400" aria-hidden="true">·</span>
                        <span className="text-neutral-300 font-medium">{genres[0]}</span>
                      </>
                    )}
                  </div>

                  <h2 className="text-[24px] sm:text-[31px] lg:text-[36px] font-black tracking-tight text-white leading-[1.06] line-clamp-2 [text-wrap:balance] drop-shadow-[0_2px_12px_rgba(0,0,0,0.85)]">
                    {title}
                  </h2>

                  {slide.description && (
                    <p className="text-[12px] sm:text-[13px] text-neutral-300 line-clamp-2 leading-snug">
                      {slide.description}
                    </p>
                  )}

                  <div
                    className={`flex items-center gap-2.5 pt-1.5 ${
                      isCenteredHero ? 'justify-center w-full sm:w-auto' : 'w-full sm:w-auto'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onPlay(slide)}
                      className={`ios-spring-press flex-1 sm:flex-none min-h-[44px] px-6 ${
                        isCrunchyroll ? 'rounded-[6px]' : 'rounded-[12px]'
                      } ${theme.primaryCtaClass} text-[13.5px] flex items-center justify-center gap-2 cursor-pointer touch-manipulation`}
                    >
                      <Play className="w-4 h-4 fill-current" />
                      <span>{isCrunchyroll ? 'Start Watching' : 'Watch Now'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onSelectDetails(slide)}
                      className={`ios-spring-press min-h-[44px] px-4 ${
                        isCrunchyroll ? 'rounded-[6px]' : 'rounded-[12px]'
                      } ${theme.secondaryCtaClass} text-[13.5px] flex items-center justify-center gap-1.5 cursor-pointer touch-manipulation`}
                    >
                      <Info className="w-4 h-4" />
                      <span>Details</span>
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
        {renderDesktopArrows()}
      </div>
      {renderDots(theme.accentHex)}
    </section>
  );
});
PlatformHeroShowcase.displayName = 'PlatformHeroShowcase';

export const PlatformFullScreenView: React.FC<PlatformFullScreenViewProps> = React.memo(
  ({
    platformId,
    allCatalog,
    userId,
    onClose,
    onSelectAnime,
    onPlayAnimeEpisode,
  }) => {
    const platform: OttPlatform = useMemo(
      () => OTT_PLATFORMS.find((p) => p.id === platformId) || OTT_PLATFORMS[0],
      [platformId]
    );
    const theme = useMemo(
      () => getPlatformVisualTheme(platform.id, platform.accentHex),
      [platform.id, platform.accentHex]
    );
    const blockedTmdbIds = useBlockedMovieTmdbIds();
    const blockedMovieIds = useBlockedMovieIds();
    const network = useNetworkStatus();

    const scrollContainerRef = useRef<HTMLDivElement>(null);
    const loadMoreSentinelRef = useRef<HTMLDivElement>(null);
    const isMountedRef = useRef(true);
    const isFetchingMoreRef = useRef(false);

    const [rawItems, setRawItems] = useState<Anime[]>(() => getCachedPlatformCatalog(platformId));
    const [sharedExpandedPool, setSharedExpandedPool] = useState<Anime[]>(() =>
      getCachedExpandedMoviesCatalog()
    );
    const [jikanFeed, setJikanFeed] = useState<JikanTopAnimeFeed>(() =>
      getCachedJikanTopAnimeFeed()
    );
    const [shinChanBundle, setShinChanBundle] = useState<ShinChanCatalogBundle>(() =>
      getCachedShinChanCatalog()
    );
    const [isInitialLoading, setIsInitialLoading] = useState<boolean>(
      () =>
        getCachedPlatformCatalog(platformId).length === 0 &&
        getCachedExpandedMoviesCatalog().length === 0 &&
        allCatalog.length === 0
    );
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [isLoadingMore, setIsLoadingMore] = useState(false);
    const [hasMore, setHasMore] = useState<boolean>(() => getPlatformCatalogHasMore(platformId));
    const [activeFilter, setActiveFilter] = useState<PlatformTabFilter>('all');
    const [searchQuery, setSearchQuery] = useState('');
    const [isSearchOpen, setIsSearchOpen] = useState(false);
    const [ambientPalette, setAmbientPalette] = useState<AmbientPalette | null>(null);
    const [visibleGridCount, setVisibleGridCount] = useState<number>(24);
    const [isClosing, setIsClosing] = useState(false);
    const [isContentHydrated, setIsContentHydrated] = useState<boolean>(false);
    const [watchProgressMap, setWatchProgressMap] = useState<Record<string, number>>({});
    const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const deferredFilter = useDeferredValue(activeFilter);
    const deferredSearchQuery = useDeferredValue(searchQuery);

    useEffect(() => {
      setVisibleGridCount(24);
    }, [platformId, deferredFilter, deferredSearchQuery]);

    useEffect(() => {
      // If cached catalog already exists for this channel, hydrate in a single frame for instant zero-lag switching
      const hasCached = getCachedPlatformCatalog(platformId).length > 0;
      if (hasCached) {
        setIsContentHydrated(true);
        return;
      }
      setIsContentHydrated(false);
      const raf1 = requestAnimationFrame(() => {
        startTransition(() => {
          setIsContentHydrated(true);
        });
      });
      return () => {
        cancelAnimationFrame(raf1);
      };
    }, [platformId]);

    const handleSmoothClose = useCallback(() => {
      if (isClosing) return;
      setIsClosing(true);
      closeTimerRef.current = setTimeout(() => {
        closeTimerRef.current = null;
        onClose();
      }, 150);
    }, [isClosing, onClose]);

    useEffect(() => {
      if (typeof window === 'undefined') return;
      let cancelled = false;
      const hydrateProgress = () => {
        if (cancelled) return;
        const out: Record<string, number> = {};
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
            for (const entry of arr) {
              if (!entry || !entry.animeId) continue;
              const prog = Number(entry.progress || 0);
              const dur = Number(entry.duration || 0);
              const pct =
                dur > 0
                  ? Math.min(96, Math.max(8, Math.round((prog / dur) * 100)))
                  : prog > 0 && prog <= 100
                    ? Math.round(prog)
                    : 24;
              if (!out[entry.animeId]) {
                out[entry.animeId] = pct;
              }
            }
          }
        } catch {
          // ignore storage parse errors
        }
        if (!cancelled) {
          startTransition(() => {
            setWatchProgressMap(out);
          });
        }
      };
      const rafId = requestAnimationFrame(hydrateProgress);
      return () => {
        cancelled = true;
        cancelAnimationFrame(rafId);
      };
    }, [userId]);

    useEffect(() => {
      isMountedRef.current = true;
      return () => {
        isMountedRef.current = false;
        if (closeTimerRef.current) {
          clearTimeout(closeTimerRef.current);
          closeTimerRef.current = null;
        }
      };
    }, []);

    // Lock body scroll while dedicated full-screen platform view is open
    useEffect(() => {
      if (typeof document === 'undefined') return;
      document.documentElement.dataset.anivoraPlatformOpen = 'true';
      window.dispatchEvent(new CustomEvent('anivora-player-visibility-change'));
      return () => {
        delete document.documentElement.dataset.anivoraPlatformOpen;
        window.dispatchEvent(new CustomEvent('anivora-player-visibility-change'));
      };
    }, []);

    // Hydrate + fetch live TMDB catalog (multi-wave so rails & grid populate richly)
    useEffect(() => {
      let active = true;
      setActiveFilter('all');
      setSearchQuery('');
      setIsSearchOpen(false);
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = 0;
      }

      const cached = getCachedPlatformCatalog(platformId);
      setRawItems(cached);
      setIsInitialLoading(cached.length === 0);
      setHasMore(getPlatformCatalogHasMore(platformId));

      if (cached.length > 0) {
        prewarmPosterUrls(
          cached.slice(0, 12).map((it) => it.posterUrl || (it as any)?.poster_path),
          'w342',
          { maxCount: 12, immediate: true }
        );
      }

      const unsub = subscribePlatformCatalogUpdates((pid, items) => {
        if (!active || pid !== platformId || items.length === 0) return;
        startTransition(() => {
          setRawItems(items);
          setIsInitialLoading(false);
          setHasMore(getPlatformCatalogHasMore(platformId));
        });
      });

      const unsubShared = subscribeExpandedCatalogUpdates((items) => {
        if (!active || items.length === 0) return;
        startTransition(() => {
          setSharedExpandedPool(items);
          setIsInitialLoading(false);
        });
      });
      void loadExpandedMoviesCatalog().then((items) => {
        if (!active || !Array.isArray(items) || items.length === 0) return;
        startTransition(() => {
          setSharedExpandedPool(items);
          setIsInitialLoading(false);
        });
      });

      void (async () => {
        try {
          const initialItems = await fetchPlatformCatalog(platformId);
          if (!active) return;
          if (initialItems.length > 0) {
            prewarmPosterUrls(
              initialItems.slice(0, 12).map((it) => it.posterUrl || (it as any)?.poster_path),
              'w342',
              { maxCount: 12, immediate: true }
            );
            startTransition(() => {
              setRawItems(initialItems);
              setIsInitialLoading(false);
              setHasMore(getPlatformCatalogHasMore(platformId));
            });
          } else {
            setIsInitialLoading(false);
          }

          let currentLen = initialItems.length;
          for (let wave = 0; wave < 3 && active; wave++) {
            if (currentLen >= 72 || !getPlatformCatalogHasMore(platformId)) break;
            const nextItems = await loadNextPlatformCatalogPage(platformId);
            if (!active) return;
            if (nextItems.length > currentLen) {
              currentLen = nextItems.length;
              startTransition(() => {
                setRawItems(nextItems);
                setHasMore(getPlatformCatalogHasMore(platformId));
              });
            } else {
              setHasMore(getPlatformCatalogHasMore(platformId));
              break;
            }
          }
        } catch {
          if (active) setIsInitialLoading(false);
        }
      })();

      return () => {
        active = false;
        unsub();
        unsubShared();
      };
    }, [platformId]);

    // Sanitized deduplicated catalog (always richly populated & consistent across all users)
    const platformItems = useMemo<Anime[]>(() => {
      if (!isContentHydrated) return [];
      const sanitize = (list: Anime[]): Anime[] =>
        list.filter((item) => {
          if (!item || !item.id || !item.posterUrl) return false;
          if (isNSFWOrInappropriateItem(item) || isExcludedBiggBossItem(item)) return false;
          const tid = Number(item.tmdbId) || 0;
          if (tid > 0 && blockedTmdbIds.has(tid)) return false;
          if (blockedMovieIds.has(item.id)) return false;
          return true;
        });

      const curatedPlatformSeeds = sanitize(getCuratedPlatformSeedItems(platformId));

      if (platformId === 'crunchyroll') {
        const showcaseCrunchy = getCachedHomeShowcaseCollections().crunchyrollAnime || [];
        const poolAnime = [...allCatalog, ...sharedExpandedPool].filter((it) =>
          isAnimeMediaItem(it) ||
          Boolean((it as any)?.isActionAnime) ||
          Boolean((it as any)?.isShinChanCollection)
        );
        // Only verified curated anime seeds (real TMDB posters). Old mixed pools removed from this box.
        // Verified seeds first, then the endless TMDB anime pages that load-more keeps adding (real posters only via sanitize)
        const mergedCrunchy = sanitize([
          ...curatedPlatformSeeds,
          ...getCuratedTopAnimeMovieItems(),
          ...getCachedPlatformCatalog(platformId),
        ]);
        const dedupedCrunchy = deduplicateItems(mergedCrunchy);
        if (dedupedCrunchy.length > 0) {
          return dedupedCrunchy;
        }
      }

      const liveClean = deduplicateItems(sanitize([...curatedPlatformSeeds, ...rawItems]));
      if (liveClean.length >= 48) {
        return liveClean;
      }

      const fallbackPool = [...allCatalog, ...sharedExpandedPool];
      const fallback = sanitize(buildFallbackPlatformCatalog(platformId, fallbackPool));
      return deduplicateItems([...liveClean, ...fallback]);
    }, [
      isContentHydrated,
      rawItems,
      allCatalog,
      sharedExpandedPool,
      platformId,
      blockedTmdbIds,
      blockedMovieIds,
      jikanFeed,
      shinChanBundle,
    ]);

    // Categorized buckets for rails & interactive category tabs
    const categorized = useMemo(() => {
      const movies: Anime[] = [];
      const series: Anime[] = [];
      const anime: Anime[] = [];
      const animeMovies: Anime[] = [];
      const action: Anime[] = [];
      const drama: Anime[] = [];
      const thriller: Anime[] = [];
      const comedy: Anime[] = [];

      for (const item of platformItems) {
        const isAnimeMov = isAnimeMovieItem(item);
        const isAnime = isAnimeMediaItem(item);
        const isSeries = isSeriesMediaItem(item);
        if (isAnimeMov) animeMovies.push(item);
        if (isAnime) anime.push(item);
        if (isSeries) {
          series.push(item);
        } else {
          movies.push(item);
        }
        const genres = Array.isArray(item.genres) ? item.genres.join(' ').toLowerCase() : '';
        if (/action|adventure|sci-fi|fantasy/.test(genres)) action.push(item);
        if (/drama|romance|family/.test(genres)) drama.push(item);
        if (/thriller|crime|mystery|horror/.test(genres)) thriller.push(item);
        if (/comedy/.test(genres)) comedy.push(item);
      }

      const trending = [...platformItems]
        .sort((a, b) => {
          const yDiff = (Number(b.releaseYear) || 0) - (Number(a.releaseYear) || 0);
          const rDiff = (Number(b.rating) || 0) - (Number(a.rating) || 0);
          return yDiff !== 0 && Math.abs(yDiff) >= 2 ? yDiff : rDiff;
        })
        .slice(0, 48);

      const curatedHeroItems = platformItems.filter(
        (it) => Boolean(it.bannerUrl) && Boolean((it as any).isPlatformCuratedHit) && Boolean(it.isFeatured)
      );
      const recentHeroItems = platformItems.filter(
        (it) => Boolean(it.bannerUrl) && (Number(it.releaseYear) || 0) >= 2024
      );
      const heroPool = [
        ...recentHeroItems.slice(0, 2),
        ...curatedHeroItems.slice(0, 2),
        ...recentHeroItems.slice(2),
        ...platformItems.filter((it) => Boolean(it.bannerUrl)),
        ...platformItems,
      ];
      const heroSlides = deduplicateItems(heroPool).slice(0, 6);

      return { trending, movies, series, anime, animeMovies, action, drama, thriller, comedy, heroSlides };
    }, [platformItems]);

    const [activeHeroSlide, setActiveHeroSlide] = useState<Anime | null>(null);
    useEffect(() => {
      setActiveHeroSlide(null);
    }, [platformId]);

    const spotlightItem = activeHeroSlide || categorized.heroSlides[0] || null;

    // Extract subtle ambient poster color from hero spotlight (skip expensive canvas decoding in Smooth Mode)
    useEffect(() => {
      if (!spotlightItem) return;
      let cancelled = false;
      const posterSrc = spotlightItem.posterUrl || spotlightItem.bannerUrl || '';
      const immediate = getImmediatePosterPalette(posterSrc, spotlightItem);
      setAmbientPalette(immediate);
      const isSmoothActive =
        typeof document !== 'undefined' && document.documentElement.dataset.perfMode === 'smooth';
      if (!isSmoothActive && posterSrc && immediate.source !== 'extracted') {
        void extractPosterAmbientPalette(posterSrc, spotlightItem).then((extracted) => {
          if (!cancelled && extracted) setAmbientPalette(extracted);
        });
      }
      return () => {
        cancelled = true;
      };
    }, [spotlightItem?.id, spotlightItem?.posterUrl, spotlightItem?.bannerUrl]);

    const filterTabs = useMemo(() => {
      const tabs: Array<{ id: PlatformTabFilter; label: string }> = [
        { id: 'all', label: platform.id === 'prime' ? 'Home' : 'All' },
        { id: 'trending', label: 'Trending' },
      ];
      if (categorized.series.length > 0) {
        tabs.push({
          id: 'series',
          label: platform.id === 'netflix' || platform.id === 'prime' ? 'TV Shows' : 'Web Series',
        });
      }
      if (categorized.movies.length > 0) tabs.push({ id: 'movies', label: 'Movies' });
      if (categorized.animeMovies.length > 0) tabs.push({ id: 'anime_movies', label: 'Anime Movies' });
      if (categorized.anime.length > 0) tabs.push({ id: 'anime', label: 'Anime' });
      if (categorized.action.length >= 3) tabs.push({ id: 'action', label: 'Action' });
      if (categorized.thriller.length >= 3) tabs.push({ id: 'thriller', label: 'Thriller' });
      if (categorized.drama.length >= 3) tabs.push({ id: 'drama', label: 'Drama' });
      if (categorized.comedy.length >= 3) tabs.push({ id: 'comedy', label: 'Comedy' });
      return tabs;
    }, [categorized, platform.id]);

    const activeGridItems = useMemo<Anime[]>(() => {
      let base: Anime[] = platformItems;
      switch (deferredFilter) {
        case 'trending':
          base = categorized.trending;
          break;
        case 'movies':
          base = categorized.movies;
          break;
        case 'series':
          base = categorized.series;
          break;
        case 'anime_movies':
          base = categorized.animeMovies;
          break;
        case 'anime':
          base = categorized.anime;
          break;
        case 'action':
          base = categorized.action;
          break;
        case 'drama':
          base = categorized.drama;
          break;
        case 'thriller':
          base = categorized.thriller;
          break;
        case 'comedy':
          base = categorized.comedy;
          break;
        case 'all':
        default:
          base = platformItems;
          break;
      }

      const q = deferredSearchQuery.trim().toLowerCase();
      if (!q) return base;
      return base.filter((item) => {
        const title = cleanDisplayTitle(item.title || item.originalTitle || '').toLowerCase();
        const genres = Array.isArray(item.genres) ? item.genres.join(' ').toLowerCase() : '';
        return title.includes(q) || genres.includes(q);
      });
    }, [platformItems, categorized, deferredFilter, deferredSearchQuery]);

    const handleRefresh = useCallback(() => {
      if (isRefreshing) return;
      setIsRefreshing(true);
      void fetchPlatformCatalog(platformId, true)
        .then((fresh) => {
          if (!isMountedRef.current) return;
          if (fresh.length > 0) {
            setRawItems(fresh);
          }
          setHasMore(getPlatformCatalogHasMore(platformId));
        })
        .finally(() => {
          if (isMountedRef.current) setIsRefreshing(false);
        });
    }, [platformId, isRefreshing]);

    const lastAutoLoadAtRef = useRef(0);
    const filterAutoExpandCountRef = useRef<Record<string, number>>({});

    const visibleGridItems = useMemo(
      () => activeGridItems.slice(0, visibleGridCount),
      [activeGridItems, visibleGridCount]
    );
    const gridChunks = useMemo(() => {
      const chunks: Anime[][] = [];
      for (let i = 0; i < visibleGridItems.length; i += 12) {
        chunks.push(visibleGridItems.slice(i, i + 12));
      }
      return chunks;
    }, [visibleGridItems]);
    const hasMoreLocalGridItems = visibleGridCount < activeGridItems.length;

    const handleLoadMore = useCallback(() => {
      if (visibleGridCount < activeGridItems.length) {
        setVisibleGridCount((c) => c + 24);
      }
      if (isFetchingMoreRef.current || !hasMore) return;
      isFetchingMoreRef.current = true;
      lastAutoLoadAtRef.current = Date.now();
      setIsLoadingMore(true);

      const safetyTimer = window.setTimeout(() => {
        isFetchingMoreRef.current = false;
        if (isMountedRef.current) setIsLoadingMore(false);
      }, 7500);

      void loadNextPlatformCatalogPage(platformId)
        .then((nextItems) => {
          if (!isMountedRef.current) return;
          if (nextItems.length > 0) {
            startTransition(() => {
              setRawItems(nextItems);
            });
          }
          setHasMore(getPlatformCatalogHasMore(platformId));
        })
        .catch(() => {
          // keep scroll responsive on transient network errors
        })
        .finally(() => {
          window.clearTimeout(safetyTimer);
          isFetchingMoreRef.current = false;
          if (isMountedRef.current) setIsLoadingMore(false);
        });
    }, [platformId, hasMore, visibleGridCount, activeGridItems.length]);

    // Auto-expand filtered category tabs when fewer than 24 matching titles are loaded
    useEffect(() => {
      if (isInitialLoading || !hasMore || isFetchingMoreRef.current) return;
      const scope = `${platformId}:${activeFilter}`;
      const tries = filterAutoExpandCountRef.current[scope] || 0;
      if (activeGridItems.length < 24 && tries < 2) {
        filterAutoExpandCountRef.current[scope] = tries + 1;
        const timer = window.setTimeout(() => {
          handleLoadMore();
        }, 220);
        return () => window.clearTimeout(timer);
      }
    }, [platformId, activeFilter, activeGridItems.length, isInitialLoading, hasMore, handleLoadMore]);

    // Infinite scroll inside the full-screen platform scroll container
    useEffect(() => {
      const sentinel = loadMoreSentinelRef.current;
      const rootEl = scrollContainerRef.current;
      if (!sentinel || !rootEl || (!hasMore && !hasMoreLocalGridItems)) return;

      let checkRafId: number | null = null;
      const checkAndLoadIfVisible = () => {
        checkRafId = window.requestAnimationFrame(() => {
          checkRafId = null;
          if (!sentinel.isConnected || !rootEl.isConnected) return;
          const sentinelRect = sentinel.getBoundingClientRect();
          const rootRect = rootEl.getBoundingClientRect();
          if (sentinelRect.top > rootRect.bottom + 520) return;

          if (hasMoreLocalGridItems) {
            setVisibleGridCount((c) => c + 24);
            return;
          }
          if (isFetchingMoreRef.current || Date.now() - lastAutoLoadAtRef.current < 450) return;
          handleLoadMore();
        });
      };

      const obs = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            handleLoadMore();
          }
        },
        { root: rootEl, rootMargin: '520px 0px', threshold: 0.01 }
      );
      obs.observe(sentinel);

      const postLoadTimer = !isLoadingMore ? window.setTimeout(checkAndLoadIfVisible, 180) : null;
      return () => {
        obs.disconnect();
        if (postLoadTimer !== null) window.clearTimeout(postLoadTimer);
        if (checkRafId !== null) window.cancelAnimationFrame(checkRafId);
      };
    }, [handleLoadMore, hasMore, hasMoreLocalGridItems, isLoadingMore, activeGridItems.length]);

    const handleQuickPlaySpotlight = useCallback(
      (item: Anime) => {
        if (!onPlayAnimeEpisode) {
          onSelectAnime(item);
          return;
        }
        const cleanTitle = cleanDisplayTitle(item.title || item.originalTitle || item.id);
        const isSeries = isSeriesMediaItem(item);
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
      },
      [onPlayAnimeEpisode, onSelectAnime, userId]
    );

    const isFilteringOrSearching = activeFilter !== 'all' || searchQuery.trim().length > 0;
    const top10Items = useMemo(() => categorized.trending.slice(0, 10), [categorized.trending]);

    return (
      <div
        translate="no"
        onContextMenu={(e) => {
          const tag = (e.target as HTMLElement | null)?.tagName;
          if (tag !== 'INPUT' && tag !== 'TEXTAREA') e.preventDefault();
        }}
        style={{ isolation: 'isolate', backgroundColor: theme.canvasBg }}
        className={`notranslate fixed inset-0 z-[99990] h-[100dvh] w-full text-white flex flex-col overflow-hidden select-none ${
          isClosing ? 'ios-modal-exit' : 'ios-modal-enter'
        }`}
      >
        {/* Signature Platform Atmospheric Backdrop Glow */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-0"
          style={{
            background: `${theme.topGlowGradient}${
              ambientPalette?.primary
                ? `, radial-gradient(ellipse 68% 34% at 80% 10%, ${ambientPalette.primary}18 0%, transparent 72%)`
                : ''
            }`,
          }}
        />

        {/* Platform-Native Edge-to-Edge Top Header Bar */}
        <header
          className={`relative z-30 shrink-0 w-full backdrop-blur-md pt-[env(safe-area-inset-top,0px)] ${theme.headerBarClass}`}
        >
          <div className="max-w-[1680px] mx-auto px-3 sm:px-5 lg:px-8 h-[56px] flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={handleSmoothClose}
                aria-label="Back to AniVora Home"
                className="ios-spring-press w-11 h-11 -ml-1.5 rounded-full hover:bg-white/[0.1] flex items-center justify-center text-white shrink-0 cursor-pointer touch-manipulation"
              >
                <ArrowLeft className="w-5 h-5" strokeWidth={2.25} />
              </button>

              <PlatformIconArtwork
                platform={platform}
                isSelected={false}
                hideCheck={true}
                sizeClass="w-8 h-8"
                radiusClass={platform.id === 'crunchyroll' ? 'rounded-[7px]' : 'rounded-[9px]'}
              />

              <div className="min-w-0 flex flex-col justify-center">
                <PlatformBrandWordmark platformId={platform.id} fallbackName={platform.name} />
                <p className="text-[10.5px] font-medium text-neutral-400 leading-tight truncate mt-0.5">
                  {theme.subtitleText}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setIsSearchOpen((v) => !v);
                  if (isSearchOpen) setSearchQuery('');
                }}
                aria-label={`Search ${platform.shortName}`}
                className="ios-spring-press w-11 h-11 rounded-full hover:bg-white/[0.1] flex items-center justify-center text-white cursor-pointer touch-manipulation"
              >
                {isSearchOpen ? <X className="w-5 h-5" /> : <Search className="w-5 h-5" />}
              </button>
              <button
                type="button"
                onClick={handleRefresh}
                aria-label={`Refresh ${platform.shortName} catalog`}
                className="ios-spring-press w-11 h-11 rounded-full hover:bg-white/[0.1] flex items-center justify-center text-white cursor-pointer touch-manipulation"
              >
                <RefreshCw className={`w-[18px] h-[18px] ${isRefreshing ? 'anivora-gpu-spinner' : ''}`} />
              </button>
            </div>
          </div>

          {/* Expandable inline platform search input */}
          {isSearchOpen && (
            <div className="max-w-[1680px] mx-auto px-3 sm:px-5 lg:px-8 pb-2.5">
              <div className="relative flex items-center rounded-xl bg-white/[0.08] px-3.5 h-11 border border-white/[0.14]">
                <Search className="w-4 h-4 text-neutral-400 shrink-0 mr-2.5" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={`Search movies, series & shows on ${platform.shortName}...`}
                  autoFocus
                  className="w-full bg-transparent text-[13.5px] text-white placeholder:text-neutral-400 focus:outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear search"
                    className="p-1.5 text-neutral-400 hover:text-white cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          )}
        </header>

        {/* Scrollable Full-Screen Platform Body */}
        <div
          ref={scrollContainerRef}
          style={{ WebkitOverflowScrolling: 'touch', contain: 'layout style' }}
          className="relative z-10 flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 sm:px-5 lg:px-8 pb-[calc(5.5rem+env(safe-area-inset-bottom,0px))] scroll-pb-[calc(4rem+env(safe-area-inset-bottom,0px))]"
        >
          <div className="max-w-[1680px] mx-auto space-y-5 sm:space-y-7 pt-2.5">
            {/* 1. Interactive Platform Category Tabs */}
            <nav
              aria-label={`${platform.shortName} Categories`}
              className="scroll-x-touch flex items-center gap-2 overflow-x-auto no-scrollbar py-0.5 pr-4"
              style={{ touchAction: 'pan-x pan-y', WebkitOverflowScrolling: 'touch' }}
            >
              {filterTabs.map((tab) => {
                const isActive = activeFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={(e) => {
                      const targetBtn = e.currentTarget;
                      startTransition(() => {
                        setActiveFilter(tab.id);
                        setVisibleGridCount(24);
                      });
                      requestAnimationFrame(() => {
                        targetBtn?.scrollIntoView?.({
                          behavior: 'smooth',
                          inline: 'center',
                          block: 'nearest',
                        });
                      });
                    }}
                    aria-pressed={isActive}
                    className={`ios-spring-press shrink-0 h-9 sm:h-[38px] px-4 ${theme.tabRadiusClass} border text-[13px] tracking-tight whitespace-nowrap flex items-center justify-center cursor-pointer touch-manipulation transition-[transform,opacity,background-color] duration-150 ${
                      isActive ? theme.activeTabClass : theme.inactiveTabClass
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </nav>

            {/* 2. Platform-Authentic Horizontally Swipeable Hero Showcase (Hidden while searching/filtering) */}
            {!isFilteringOrSearching && categorized.heroSlides.length > 0 && (
              <PlatformHeroShowcase
                platform={platform}
                theme={theme}
                items={categorized.heroSlides}
                onPlay={handleQuickPlaySpotlight}
                onSelectDetails={onSelectAnime}
                onActiveSlideChange={setActiveHeroSlide}
              />
            )}

            {/* 3. Loading Skeleton */}
            {(!isContentHydrated || isInitialLoading) && platformItems.length === 0 ? (
              <AdaptivePosterGridSkeleton
                count={12}
                columnsClass="grid grid-cols-3 sm:grid-cols-4 xl:grid-cols-6 gap-x-2.5 gap-y-4 sm:gap-x-3.5 sm:gap-y-5 lg:gap-x-4 lg:gap-y-5 w-full"
                tier={network.tier}
                onRetry={handleRefresh}
                slowHint={`Loading ${platform.name} catalog...`}
                offlineTitle="No internet connection"
                offlineDescription={`Reconnect to load ${platform.name} movies, web series, and shows.`}
              />
            ) : (
              <>
                {/* 4. Signature Platform Horizontal Rails on Main View */}
                {!isFilteringOrSearching && (
                  <div className="space-y-6 sm:space-y-7">
                    {/* A. Platform-Specific Widescreen 16:9 Featured Rail (Prime Video & SonyLIV) */}
                    {theme.useWideFeaturedRail && categorized.trending.length >= 3 && (
                      <section className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2 px-0.5">
                          <h2 className="text-[16px] sm:text-[18px] font-extrabold tracking-tight text-white truncate">
                            {theme.wideRailHeading}
                          </h2>
                          <button
                            type="button"
                            onClick={() => setActiveFilter('trending')}
                            className="inline-flex items-center gap-0.5 text-[12px] font-semibold text-neutral-300 hover:text-white cursor-pointer shrink-0 min-h-[32px]"
                          >
                            <span>See all</span>
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <div
                          className="flex items-stretch gap-3 overflow-x-auto no-scrollbar pb-1"
                          style={{
                            touchAction: 'pan-x pan-y',
                            WebkitOverflowScrolling: 'touch',
                            overscrollBehaviorX: 'contain',
                          }}
                        >
                          {categorized.trending.slice(0, 10).map((item, idx) => (
                            <PlatformWideCard
                              key={`plat-wide-feat-${item.id}`}
                              item={item}
                              theme={theme}
                              priority={idx < 3}
                              resumeProgressPct={watchProgressMap[item.id] || 0}
                              onSelect={onSelectAnime}
                            />
                          ))}
                        </div>
                      </section>
                    )}

                    {/* B. Signature Platform Top 10 Ranked Horizontal Rail */}
                    {top10Items.length >= 3 && (
                      <section className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2 px-0.5">
                          <h2 className="text-[16px] sm:text-[18px] font-extrabold tracking-tight text-white truncate">
                            {theme.top10Heading}
                          </h2>
                          <button
                            type="button"
                            onClick={() => setActiveFilter('trending')}
                            className="inline-flex items-center gap-0.5 text-[12px] font-semibold text-neutral-300 hover:text-white cursor-pointer shrink-0 min-h-[32px]"
                          >
                            <span>See all</span>
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <div
                          className="flex items-end gap-3 sm:gap-4 overflow-x-auto no-scrollbar pb-1"
                          style={{
                            touchAction: 'pan-x pan-y',
                            WebkitOverflowScrolling: 'touch',
                            overscrollBehaviorX: 'contain',
                          }}
                        >
                          {top10Items.map((item, idx) => (
                            <PlatformRankedCard
                              key={`plat-top10-${platform.id}-${item.id}`}
                              item={item}
                              rank={idx + 1}
                              theme={theme}
                              priority={idx < 4}
                              onSelect={onSelectAnime}
                            />
                          ))}
                        </div>
                      </section>
                    )}

                    {/* C. Series & Originals Rail (16:9 Wide on Prime/JioHotstar, 2:3 Posters on others) */}
                    {categorized.series.length >= 3 && (
                      <section className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2 px-0.5">
                          <h2 className="text-[16px] sm:text-[18px] font-extrabold tracking-tight text-white truncate">
                            {theme.seriesHeading}
                          </h2>
                          <button
                            type="button"
                            onClick={() => setActiveFilter('series')}
                            className="inline-flex items-center gap-0.5 text-[12px] font-semibold text-neutral-300 hover:text-white cursor-pointer shrink-0 min-h-[32px]"
                          >
                            <span>See all</span>
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <div
                          className="flex items-start gap-2.5 sm:gap-3.5 overflow-x-auto no-scrollbar pb-1"
                          style={{
                            touchAction: 'pan-x pan-y',
                            WebkitOverflowScrolling: 'touch',
                            overscrollBehaviorX: 'contain',
                          }}
                        >
                          {categorized.series.slice(0, 12).map((item, idx) =>
                            theme.useWideSeriesRail ? (
                              <PlatformWideCard
                                key={`plat-series-wide-${item.id}`}
                                item={item}
                                theme={theme}
                                priority={idx < 3}
                                resumeProgressPct={watchProgressMap[item.id] || 0}
                                onSelect={onSelectAnime}
                              />
                            ) : (
                              <PlatformPosterCard
                                key={`plat-series-${item.id}`}
                                item={item}
                                theme={theme}
                                priority={idx < 4}
                                railItem
                                resumeProgressPct={watchProgressMap[item.id] || 0}
                                onSelect={onSelectAnime}
                              />
                            )
                          )}
                        </div>
                      </section>
                    )}

                    {/* D. Popular Movies Rail */}
                    {categorized.movies.length >= 3 && (
                      <section className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2 px-0.5">
                          <h2 className="text-[16px] sm:text-[18px] font-extrabold tracking-tight text-white truncate">
                            {theme.moviesHeading}
                          </h2>
                          <button
                            type="button"
                            onClick={() => setActiveFilter('movies')}
                            className="inline-flex items-center gap-0.5 text-[12px] font-semibold text-neutral-300 hover:text-white cursor-pointer shrink-0 min-h-[32px]"
                          >
                            <span>See all</span>
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <div
                          className="flex items-start gap-2.5 sm:gap-3.5 overflow-x-auto no-scrollbar pb-1"
                          style={{
                            touchAction: 'pan-x pan-y',
                            WebkitOverflowScrolling: 'touch',
                            overscrollBehaviorX: 'contain',
                          }}
                        >
                          {categorized.movies.slice(0, 14).map((item) => (
                            <PlatformPosterCard
                              key={`plat-movies-${item.id}`}
                              item={item}
                              theme={theme}
                              railItem
                              resumeProgressPct={watchProgressMap[item.id] || 0}
                              onSelect={onSelectAnime}
                            />
                          ))}
                        </div>
                      </section>
                    )}

                    {/* E. Top Anime Movies Rail */}
                    {categorized.animeMovies.length >= 3 && (
                      <section className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2 px-0.5">
                          <h2 className="text-[16px] sm:text-[18px] font-extrabold tracking-tight text-white truncate">
                            Top Anime Movies
                          </h2>
                          <button
                            type="button"
                            onClick={() => setActiveFilter('anime_movies')}
                            className="inline-flex items-center gap-0.5 text-[12px] font-semibold text-neutral-300 hover:text-white cursor-pointer shrink-0 min-h-[32px]"
                          >
                            <span>See all</span>
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <div
                          className="flex items-start gap-2.5 sm:gap-3.5 overflow-x-auto no-scrollbar pb-1"
                          style={{
                            touchAction: 'pan-x pan-y',
                            WebkitOverflowScrolling: 'touch',
                            overscrollBehaviorX: 'contain',
                          }}
                        >
                          {categorized.animeMovies.slice(0, 16).map((item) => (
                            <PlatformPosterCard
                              key={`plat-anime-movie-${item.id}`}
                              item={item}
                              theme={theme}
                              railItem
                              resumeProgressPct={watchProgressMap[item.id] || 0}
                              onSelect={onSelectAnime}
                            />
                          ))}
                        </div>
                      </section>
                    )}

                    {/* F. Anime & Animation Rail */}
                    {categorized.anime.length >= 3 && (
                      <section className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2 px-0.5">
                          <h2 className="text-[16px] sm:text-[18px] font-extrabold tracking-tight text-white truncate">
                            {theme.animeHeading}
                          </h2>
                          <button
                            type="button"
                            onClick={() => setActiveFilter('anime')}
                            className="inline-flex items-center gap-0.5 text-[12px] font-semibold text-neutral-300 hover:text-white cursor-pointer shrink-0 min-h-[32px]"
                          >
                            <span>See all</span>
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <div
                          className="flex items-start gap-2.5 sm:gap-3.5 overflow-x-auto no-scrollbar pb-1"
                          style={{
                            touchAction: 'pan-x pan-y',
                            WebkitOverflowScrolling: 'touch',
                            overscrollBehaviorX: 'contain',
                          }}
                        >
                          {categorized.anime.slice(0, 14).map((item) => (
                            <PlatformPosterCard
                              key={`plat-anime-${item.id}`}
                              item={item}
                              theme={theme}
                              railItem
                              resumeProgressPct={watchProgressMap[item.id] || 0}
                              onSelect={onSelectAnime}
                            />
                          ))}
                        </div>
                      </section>
                    )}
                  </div>
                )}

                {/* 5. Complete Platform Catalog Grid */}
                <section className="space-y-3">
                  <div className="flex items-center justify-between gap-2 px-0.5">
                    <h2 className="text-[16px] sm:text-[18px] font-extrabold tracking-tight text-white truncate">
                      {searchQuery.trim()
                        ? `Results in ${platform.shortName}`
                        : activeFilter === 'all'
                          ? `Explore All on ${platform.shortName}`
                          : `${platform.shortName} · ${
                              filterTabs.find((t) => t.id === activeFilter)?.label || 'Catalog'
                            }`}
                    </h2>
                    <span className="text-[12px] font-medium text-neutral-400 tabular-nums shrink-0">
                      {activeGridItems.length} titles
                    </span>
                  </div>

                  {activeGridItems.length === 0 ? (
                    <div className="py-14 px-6 rounded-2xl bg-white/[0.04] border border-white/[0.08] flex flex-col items-center justify-center text-center gap-3">
                      <p className="text-sm font-bold text-white">No matching titles found</p>
                      <p className="text-xs text-neutral-400 max-w-xs">
                        Try clearing your search filter or refreshing the {platform.shortName} catalog.
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveFilter('all');
                          setSearchQuery('');
                        }}
                        className={`px-5 py-2.5 rounded-full text-xs cursor-pointer min-h-[40px] ${theme.activeTabClass}`}
                      >
                        Show All {platform.shortName}
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-4 sm:space-y-5 w-full">
                      {gridChunks.map((chunkItems, chunkIdx) => (
                        <div
                          key={`plat-grid-chunk-${platform.id}-${activeFilter}-${chunkIdx}`}
                          className="cv-grid-chunk grid grid-cols-3 sm:grid-cols-4 xl:grid-cols-6 gap-x-2.5 gap-y-4 sm:gap-x-3.5 sm:gap-y-5 lg:gap-x-4 lg:gap-y-5 items-start w-full"
                        >
                          {chunkItems.map((item, idx) => (
                            <PlatformPosterCard
                              key={`plat-grid-${platform.id}-${item.id}`}
                              item={item}
                              theme={theme}
                              priority={chunkIdx === 0 && idx < 6}
                              resumeProgressPct={watchProgressMap[item.id] || 0}
                              onSelect={onSelectAnime}
                            />
                          ))}
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* Infinite Scroll Sentinel + Load More Control */}
                <div ref={loadMoreSentinelRef} className="h-2 w-full" aria-hidden="true" />
              </>
            )}
          </div>
        </div>
      </div>
    );
  }
);
PlatformFullScreenView.displayName = 'PlatformFullScreenView';
export default PlatformFullScreenView;
