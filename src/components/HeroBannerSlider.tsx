import React, { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, startTransition } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Play, Plus, Check, Sparkles, X, Cast, Info, Star } from 'lucide-react';
import { Anime, BannerItem } from '../types';
import {
  getBanners,
  getImmediateLocalBanners,
  subscribeToBannersRealtime,
  isEmptyPosterOrSeedDoc,
  isYoutubeOnlyCatalogItem,
  isStrictAnimeItem,
  isHindiAnimeSeriesItem,
  hasPlayableDirectStream,
  isUnreleasedPlaceholderMovie,
} from '../services/firestoreService';
import { openCastToTvModal } from './CastToTvModal';
import { useCastSessionState } from '../services/castService';
import {
  getCachedExpandedMoviesCatalog,
  subscribeExpandedCatalogUpdates,
} from '../services/expandedCatalogService';
import {
  inferIsMovieForCredits,
  isShinChanOrCartoonCuratedItem,
  prewarmTmdbCredits,
  resolveSmartTmdbMetadata,
} from '../services/tmdbService';
import { cleanDisplayTitle, cleanMovieSynopsis } from '../services/youtubeService';
import { AniVoraEmblem } from './AniVoraEmblem';
import { OFFICIAL_TELEGRAM_LINK, useCmsSiteConfig } from '../services/cmsConfigService';
import { normalizeTelegramUrl, useTelegramBannerState } from '../services/homeBannersService';
import { openExternalTelegramLink } from '../hooks/useAppNotifications';
import { useI18n } from '../i18n/I18nContext';
import {
  AmbientPalette,
  ensureGlobalScrollTracker,
  getImmediatePosterPalette,
  getLastGlobalScrollAt,
  scheduleThrottledPosterPaletteExtraction,
} from '../utils/posterColorExtractor';
import { prewarmAnimeCardOnTouch } from '../utils/streamBufferEngine';
import {
  isInternetArchiveAutoPostItem,
  useBlockedMovieIds,
  useBlockedMovieTmdbIds,
} from '../services/blockedMoviesService';
import {
  isHeroSpotlightTmdbId,
  isTrendingNewReleaseTmdbId,
} from '../data/heroSpotlightMoviesCatalog';
import { isStandoutFeaturedTmdbId } from '../services/standoutFeaturedService';
import {
  HeroBannerTombstone,
  HERO_BANNERS_CACHE_KEY,
  isHeroBannerTombstoned,
  readHeroBannerTombstones,
  resolveHeroSlideImages,
  resolveUnifiedHeroCarousel,
  resolveValidHeroImageUrl,
} from '../services/heroCarouselService';

interface HeroBannerSliderProps {
  animeList: Anime[];
  watchlistIds: string[];
  onSelectAnime: (anime: Anime) => void;
  onQuickPlayAnime?: (anime: Anime) => void;
  onToggleWatchlist: (animeId: string) => void;
  onAmbientPaletteChange?: (palette: AmbientPalette) => void;
  isPaused?: boolean;
  showHeader?: boolean;
}

// resolveValidHeroImageUrl & resolveHeroSlideImages are shared from ../services/heroCarouselService

const EMPTY_VAULT_FALLBACKS: string[] = [];

const loadedHeroImageUrlCache = new Set<string>();
const failedHeroCooldownMap = new Map<string, { count: number; until: number }>();
const prewarmingHeroUrls = new Set<string>();

function isHeroImageTemporarilyBlocked(url: string): boolean {
  if (!url) return false;
  const entry = failedHeroCooldownMap.get(url);
  if (!entry) return false;
  if (entry.count < 2 || Date.now() > entry.until) {
    if (Date.now() > entry.until) {
      failedHeroCooldownMap.delete(url);
    }
    return false;
  }
  return true;
}

function rememberLoadedHeroImage(url: string): void {
  if (!url) return;
  failedHeroCooldownMap.delete(url);
  if (loadedHeroImageUrlCache.size > 500) {
    const first = loadedHeroImageUrlCache.values().next().value;
    if (first) loadedHeroImageUrlCache.delete(first);
  }
  loadedHeroImageUrlCache.add(url);
}

function rememberFailedHeroImage(url: string): void {
  if (!url) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  const existing = failedHeroCooldownMap.get(url);
  const nextCount = (existing?.count || 0) + 1;
  if (failedHeroCooldownMap.size > 300) {
    const first = failedHeroCooldownMap.keys().next().value;
    if (first) failedHeroCooldownMap.delete(first);
  }
  failedHeroCooldownMap.set(url, {
    count: nextCount,
    until: Date.now() + (nextCount >= 2 ? 45_000 : 8_000),
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    failedHeroCooldownMap.clear();
  });
}

function toFastHeroTmdbUrl(url: string, width: 'w500' | 'w342' | 'w780' = 'w500'): string {
  if (!url || !url.includes('image.tmdb.org/t/p/')) return url;
  return url.replace(/\/t\/p\/(?:w185|w300|w342|w500|w780|w1280|original)\//i, `/t/p/${width}/`);
}

function prewarmHeroImageUrls(urls: string[]): void {
  if (typeof window === 'undefined' || typeof Image === 'undefined') return;
  for (const raw of urls) {
    const url = toFastHeroTmdbUrl(raw, 'w500');
    if (
      !url ||
      loadedHeroImageUrlCache.has(url) ||
      isHeroImageTemporarilyBlocked(url) ||
      prewarmingHeroUrls.has(url)
    ) {
      continue;
    }
    prewarmingHeroUrls.add(url);
    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    img.decoding = 'async';
    const done = (ok: boolean) => {
      prewarmingHeroUrls.delete(url);
      if (ok) {
        rememberLoadedHeroImage(url);
      }
    };
    img.onload = () => {
      if (typeof img.decode === 'function') {
        img.decode().catch(() => {}).finally(() => done(true));
      } else {
        done(true);
      }
    };
    img.onerror = () => done(false);
    img.src = url;
  }
}

interface HeroSlideImageProps {
  banner: Anime;
  vaultFallbacks: string[];
  className?: string;
  eager?: boolean;
  isPrimaryHero?: boolean;
}

const HeroSlideImage: React.FC<HeroSlideImageProps> = React.memo(({
  banner,
  vaultFallbacks,
  className,
  eager = true,
  isPrimaryHero = false,
}) => {
  const candidates = useMemo(() => {
    const list: string[] = [];
    const seen = new Set<string>();
    const addUnique = (url: string) => {
      if (url && !seen.has(url) && !isHeroImageTemporarilyBlocked(url)) {
        seen.add(url);
        list.push(url);
      }
    };
    const pushUrl = (raw?: string | null) => {
      const valid = resolveValidHeroImageUrl(raw, banner.title, 'w780');
      if (!valid) return;
      if (valid.includes('image.tmdb.org/t/p/')) {
        // Mobile-first w500/w780 sizing (never original/w1280) for instant GPU upload & crisp 3D cards
        const preferWidth = typeof window !== 'undefined' && window.innerWidth >= 768 ? 'w780' : 'w500';
        addUnique(toFastHeroTmdbUrl(valid, preferWidth));
        addUnique(toFastHeroTmdbUrl(valid, preferWidth === 'w780' ? 'w500' : 'w780'));
        addUnique(toFastHeroTmdbUrl(valid, 'w342'));
      } else {
        addUnique(valid);
      }
      const driveMatch = valid.match(/googleusercontent\.com\/d\/([a-zA-Z0-9_-]{15,})/i);
      if (driveMatch && driveMatch[1]) {
        addUnique(`https://drive.google.com/thumbnail?id=${driveMatch[1]}&sz=w780`);
      }
      if (valid.includes('ytimg.com') && valid.includes('/maxresdefault.jpg')) {
        addUnique(valid.replace('/maxresdefault.jpg', '/hqdefault.jpg'));
      }
    };

    const anyBanner = banner as any;
    pushUrl(anyBanner.poster);
    pushUrl(banner.posterUrl);
    pushUrl(banner.poster_url);
    pushUrl(banner.poster_path);
    pushUrl(anyBanner.backdrop);
    pushUrl(anyBanner.backdropUrl);
    pushUrl(anyBanner.backdrop_path);
    pushUrl(banner.bannerUrl);
    pushUrl(anyBanner.thumbnail);

    for (const fallback of vaultFallbacks) {
      addUnique(fallback);
    }

    return list;
  }, [banner, vaultFallbacks]);

  const [recoveredHeroUrls, setRecoveredHeroUrls] = useState<string[]>([]);
  const recoveryRequestedRef = useRef<string>('');

  const allCandidates = useMemo(() => {
    if (recoveredHeroUrls.length === 0) return candidates;
    const merged = [...candidates];
    for (const url of recoveredHeroUrls) {
      if (url && !merged.includes(url) && !isHeroImageTemporarilyBlocked(url)) {
        merged.push(url);
      }
    }
    return merged;
  }, [candidates, recoveredHeroUrls]);

  const [fallbackIdx, setFallbackIdx] = useState(0);
  const [hasFailedAll, setHasFailedAll] = useState(false);
  const lastBannerIdRef = useRef<string>(banner.id);
  const lastGoodSrcRef = useRef<string>('');
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    if (lastBannerIdRef.current !== banner.id) {
      lastBannerIdRef.current = banner.id;
      lastGoodSrcRef.current = '';
      recoveryRequestedRef.current = '';
      setRecoveredHeroUrls([]);
      setFallbackIdx(0);
      setHasFailedAll(false);
      return;
    }
    if (lastGoodSrcRef.current) {
      const preservedIdx = allCandidates.indexOf(lastGoodSrcRef.current);
      if (preservedIdx >= 0) {
        setFallbackIdx(preservedIdx);
        setHasFailedAll(false);
        return;
      }
    }
    setFallbackIdx(0);
    setHasFailedAll(false);
  }, [banner.id, allCandidates]);

  const rawSrc = allCandidates[fallbackIdx] || allCandidates[0] || '';
  const activeSrc = rawSrc && rawSrc.trim() ? rawSrc.trim() : '';

  const isCached = Boolean(activeSrc && loadedHeroImageUrlCache.has(activeSrc));
  const [isLoaded, setIsLoaded] = useState<boolean>(isCached);
  const prevSrcRef = useRef<string>(activeSrc);

  const triggerHeroSmartRecovery = useCallback(() => {
    const reqKey = `${banner.id}|${banner.title}`;
    if (recoveryRequestedRef.current === reqKey || !banner.title) return;
    recoveryRequestedRef.current = reqKey;
    void resolveSmartTmdbMetadata(
      {
        id: banner.id,
        title: banner.title,
        tmdbId: banner.tmdbId,
        type: banner.type,
      },
      { forceFreshLookup: true }
    ).then((meta) => {
      if (lastBannerIdRef.current !== banner.id || !meta) return;
      const freshUrls = [meta.posterUrl, meta.bannerUrl]
        .map((raw) => resolveValidHeroImageUrl(raw, banner.title, 'w780'))
        .filter(Boolean)
        .map((url) => toFastHeroTmdbUrl(url, 'w500'));
      if (freshUrls.length > 0) {
        setRecoveredHeroUrls(freshUrls);
        setHasFailedAll(false);
      }
    });
  }, [banner.id, banner.title, banner.tmdbId, banner.type]);

  useLayoutEffect(() => {
    if (!activeSrc) {
      setIsLoaded(false);
      prevSrcRef.current = '';
      return;
    }
    if (loadedHeroImageUrlCache.has(activeSrc)) {
      setIsLoaded(true);
      prevSrcRef.current = activeSrc;
      return;
    }
    const el = imgRef.current;
    if (el && el.complete) {
      if (el.naturalWidth > 0) {
        rememberLoadedHeroImage(activeSrc);
        lastGoodSrcRef.current = activeSrc;
        setIsLoaded(true);
        prevSrcRef.current = activeSrc;
        return;
      }
      rememberFailedHeroImage(activeSrc);
      if (fallbackIdx + 1 < allCandidates.length) {
        setIsLoaded(false);
        setFallbackIdx(fallbackIdx + 1);
      } else {
        setHasFailedAll(true);
        triggerHeroSmartRecovery();
      }
      return;
    }
    if (prevSrcRef.current !== activeSrc) {
      prevSrcRef.current = activeSrc;
      setIsLoaded(false);
    }
  }, [activeSrc, fallbackIdx, allCandidates.length, triggerHeroSmartRecovery]);

  useEffect(() => {
    if (allCandidates.length === 0 && banner.title) {
      triggerHeroSmartRecovery();
    }
  }, [allCandidates.length, banner.title, triggerHeroSmartRecovery]);

  const handleHeroLoad = useCallback(() => {
    if (activeSrc) {
      rememberLoadedHeroImage(activeSrc);
      lastGoodSrcRef.current = activeSrc;
    }
    setIsLoaded(true);
    setHasFailedAll(false);
  }, [activeSrc]);

  const handleHeroError = useCallback(
    (isStallTimeout = false) => {
      if (activeSrc && !isStallTimeout) {
        rememberFailedHeroImage(activeSrc);
      }
      if (fallbackIdx + 1 < allCandidates.length) {
        setIsLoaded(false);
        setFallbackIdx(fallbackIdx + 1);
        return;
      }
      if (isStallTimeout) {
        triggerHeroSmartRecovery();
        return;
      }
      setIsLoaded(false);
      setHasFailedAll(true);
      triggerHeroSmartRecovery();
    },
    [activeSrc, fallbackIdx, allCandidates.length, triggerHeroSmartRecovery]
  );

  const handleImgErrorEvent = useCallback(() => {
    handleHeroError(false);
  }, [handleHeroError]);

  // Bounded 2.8s stall recovery: steps to lighter fallback if stalled, never prematurely hangs
  useEffect(() => {
    if (!eager || !activeSrc || isCached || isLoaded || hasFailedAll) return;
    const timer = window.setTimeout(() => {
      const el = imgRef.current;
      if (el && el.complete && el.naturalWidth > 0) {
        handleHeroLoad();
      } else {
        handleHeroError(true);
      }
    }, 2800);
    return () => window.clearTimeout(timer);
  }, [eager, activeSrc, isCached, isLoaded, hasFailedAll, handleHeroLoad, handleHeroError]);

  // Auto-recover if network reconnects after a transient failure
  useEffect(() => {
    if (!hasFailedAll) return;
    const onOnline = () => {
      setHasFailedAll(false);
      setFallbackIdx(0);
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [hasFailedAll]);

  const isVisible = isCached || isLoaded;

  return (
    <div className="pointer-events-none select-none relative w-full h-full overflow-hidden bg-gradient-to-br from-[#1f1016] via-[#13131a] to-[#0a0a0d]">
      {!hasFailedAll && !isVisible && (
        <div
          aria-hidden="true"
          className="absolute inset-0 z-[0] ios-frosted-skeleton skeleton-shimmer pointer-events-none"
        />
      )}

      {activeSrc && !hasFailedAll && (
        <img
          ref={imgRef}
          src={activeSrc}
          alt={banner.title}
          loading={eager ? 'eager' : 'lazy'}
          decoding="async"
          fetchPriority={isPrimaryHero ? 'high' : eager ? 'auto' : 'low'}
          referrerPolicy="no-referrer"
          draggable={false}
          onLoad={handleHeroLoad}
          onError={handleImgErrorEvent}
          className={`${className || 'w-full h-full object-cover object-top select-none'} ${isPrimaryHero && isVisible ? 'animate-anivora-ken-burns' : ''} pointer-events-none relative z-[1] transform-gpu ${
            isCached
              ? 'opacity-100'
              : isLoaded
                ? 'transition-[opacity,transform] duration-200 ease-out opacity-100 scale-100'
                : 'opacity-0 scale-[1.012]'
          }`}
        />
      )}

      {(hasFailedAll || !activeSrc) && (
        <div
          aria-hidden="true"
          className="absolute inset-0 z-[3] flex flex-col items-center justify-center px-5 text-center bg-gradient-to-br from-[#26121b] via-[#151520] to-[#0b0b10] pointer-events-none"
        >
          <span className="text-sm font-extrabold text-white/80 line-clamp-2 leading-snug mb-12">
            {cleanDisplayTitle(banner.title)}
          </span>
        </div>
      )}
    </div>
  );
});
HeroSlideImage.displayName = 'HeroSlideImage';

interface HeroStickyHeaderProps {
  isVisible?: boolean;
  isPaused?: boolean;
}

// Pinned AniVora glass header rendered outside scroll containers directly into document.body via portal
// Zero React re-renders during scroll: toggles data-compact directly via DOM ref without scaling backdrop-filter
const HeroStickyHeader: React.FC<HeroStickyHeaderProps> = React.memo(({ isVisible, isPaused = false }) => {
  const cmsConfig = useCmsSiteConfig();
  const castSession = useCastSessionState();
  const { banner: telegramBanner } = useTelegramBannerState();
  const resolvedHeaderTelegramUrl = normalizeTelegramUrl(
    telegramBanner.linkUrl,
    OFFICIAL_TELEGRAM_LINK
  );
  const showHeaderTelegramIcon =
    telegramBanner.enabled === true && Boolean(resolvedHeaderTelegramUrl);
  const appTitle = cmsConfig.branding.appTitle || 'AniVora';
  const isDefaultAniVora = appTitle.trim().toLowerCase() === 'anivora';
  const headerWrapperRef = useRef<HTMLDivElement | null>(null);
  const hasExplicitVisibility = typeof isVisible === 'boolean';
  const shouldShowHeader = hasExplicitVisibility ? isVisible : !isPaused;

  const readPlayerFlagOpen = useCallback(() => {
    if (typeof document === 'undefined') return false;
    const ds = document.documentElement.dataset;
    if (hasExplicitVisibility) {
      return ds.anivoraPlayerOpen === 'true' || ds.anivoraLivePlayerOpen === 'true';
    }
    return (
      ds.anivoraPlayerOpen === 'true' ||
      ds.anivoraLivePlayerOpen === 'true' ||
      ds.anivoraDetailsOpen === 'true' ||
      ds.anivoraPlatformOpen === 'true'
    );
  }, [hasExplicitVisibility]);

  const [isPlayerFlaggedOpen, setIsPlayerFlaggedOpen] = useState<boolean>(() => readPlayerFlagOpen());

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const syncPlayerFlag = () => {
      setIsPlayerFlaggedOpen(readPlayerFlagOpen());
    };
    syncPlayerFlag();
    window.addEventListener('anivora-player-visibility-change', syncPlayerFlag);
    return () => {
      window.removeEventListener('anivora-player-visibility-change', syncPlayerFlag);
    };
  }, [readPlayerFlagOpen, shouldShowHeader]);

  const isRendered = shouldShowHeader && !isPlayerFlaggedOpen && typeof document !== 'undefined';

  useEffect(() => {
    if (!isRendered || typeof window === 'undefined') return;
    let rafId: number | null = null;
    let lastCompact: boolean | null = null;

    const handleScroll = () => {
      rafId = null;
      const currentScrollY = Math.max(0, window.scrollY || window.pageYOffset || 0);
      const nextCompact = currentScrollY >= 40;
      if (nextCompact !== lastCompact) {
        lastCompact = nextCompact;
        if (headerWrapperRef.current) {
          headerWrapperRef.current.dataset.compact = nextCompact ? 'true' : 'false';
        }
      }
    };

    const onScroll = () => {
      if (rafId === null) {
        rafId = window.requestAnimationFrame(handleScroll);
      }
    };

    handleScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [isRendered]);

  if (!isRendered) {
    return null;
  }

  const headerNode = (
    <div
      ref={headerWrapperRef}
      id="anivora-fixed-header-wrapper"
      data-compact="false"
      className="fixed left-0 right-0 w-full max-w-[100vw] pointer-events-none flex justify-center pl-[max(0.625rem,env(safe-area-inset-left,0px))] pr-[max(0.625rem,env(safe-area-inset-right,0px))] sm:px-3"
      style={{
        position: 'fixed',
        top: 'max(4px, env(safe-area-inset-top, 0px))',
        left: 0,
        right: 0,
        width: '100%',
        maxWidth: '100vw',
        zIndex: 60,
        opacity: 1,
        visibility: 'visible',
      }}
    >
      <header
        className="pointer-events-auto w-full max-w-[680px] md:max-w-[760px] mx-auto rounded-[26px] border border-white/[0.28] relative overflow-hidden select-none anivora-slim-top-glass"
      >
        {/* Subtle top specular crystal glass highlight */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-5 top-0 h-[1px] bg-gradient-to-r from-transparent via-white/60 to-transparent"
        />
        {/* Delicate upper glass sheen */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[46%] bg-gradient-to-b from-white/[0.10] to-transparent"
        />

        <div className="w-full h-[50px] sm:h-[52px] pl-3.5 pr-2 sm:pl-4 sm:pr-2.5 flex items-center justify-between">
          <div className="relative z-10 flex items-center gap-2.5 select-none">
            <span className="inline-flex items-center justify-center scale-[0.96] origin-left drop-shadow-[0_1px_3px_rgba(0,0,0,0.45)]">
              <AniVoraEmblem size="xs" />
            </span>

            <span className="font-black tracking-tight font-sans leading-none text-[17.5px] sm:text-[18.5px] drop-shadow-[0_1px_4px_rgba(0,0,0,0.72)]">
              {isDefaultAniVora ? (
                <>
                  <span className="text-white">Ani</span>
                  <span className="bg-gradient-to-r from-[#FF2D25] via-[#FF3B30] to-[#D70015] bg-clip-text text-transparent">
                    Vora
                  </span>
                </>
              ) : (
                <span className="text-white">{appTitle}</span>
              )}
            </span>
          </div>

          <div className="relative z-20 flex items-center gap-1 pointer-events-auto shrink-0">
            {showHeaderTelegramIcon && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  openExternalTelegramLink(resolvedHeaderTelegramUrl);
                }}
                className="relative z-20 pointer-events-auto min-w-[38px] min-h-[40px] flex items-center justify-center cursor-pointer touch-manipulation group"
                title={telegramBanner.ctaLabel || 'Join Official Telegram'}
                aria-label={telegramBanner.ctaLabel || 'Open Official Telegram Channel'}
              >
                <span className="w-[32px] h-[32px] rounded-full iphone-glass-icon flex items-center justify-center text-sky-300 group-active:scale-90 transition-transform duration-100">
                  <svg
                    className="w-[15px] h-[15px] -ml-[1px] pointer-events-none drop-shadow-[0_1px_3px_rgba(0,0,0,0.55)]"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                    aria-hidden="true"
                  >
                    <path d="M21.94 4.66a1.15 1.15 0 0 0-1.18-.2L2.93 11.42a1.1 1.1 0 0 0 .06 2.07l4.38 1.43 1.69 5.23a1 1 0 0 0 1.66.4l2.44-2.37 4.46 3.27a1.15 1.15 0 0 0 1.8-.69l2.9-14.87a1.15 1.15 0 0 0-.38-1.23Zm-3.7 3.21-8.57 7.6-.34 3.09-1.18-3.66 10.09-7.03Z" />
                  </svg>
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                openCastToTvModal();
              }}
              className="relative z-20 pointer-events-auto min-w-[38px] min-h-[40px] flex items-center justify-center cursor-pointer touch-manipulation group"
              title={castSession.isConnected ? `Casting to ${castSession.deviceName}` : 'Cast / Connect to TV'}
              aria-label={castSession.isConnected ? `Casting to ${castSession.deviceName}` : 'Cast or Connect to TV'}
            >
              <span
                className={`w-[32px] h-[32px] rounded-full iphone-glass-icon flex items-center justify-center group-active:scale-90 transition-transform duration-100 ${
                  castSession.isConnected
                    ? 'text-sky-300 ring-1 ring-sky-400/60 shadow-[0_0_14px_rgba(56,189,248,0.45)]'
                    : 'text-white'
                }`}
              >
                <Cast
                  className={`w-[15.5px] h-[15.5px] drop-shadow-[0_1px_3px_rgba(0,0,0,0.58)] pointer-events-none ${
                    castSession.isConnected ? 'text-sky-300' : 'text-white'
                  }`}
                  strokeWidth={2.05}
                />
              </span>
            </button>
          </div>
        </div>
      </header>
    </div>
  );

  return createPortal(headerNode, document.body);
});
HeroStickyHeader.displayName = 'HeroStickyHeader';

type Hero3DSlot = 'center' | 'left' | 'right' | 'far-left' | 'far-right';

interface HeroSlideCardProps {
  banner: Anime;
  index: number;
  slot: Hero3DSlot;
  shouldLoadImage: boolean;
  isActive: boolean;
  isWatchlisted: boolean;
  vaultFallbacks: string[];
  onFocusSlide: (index: number) => void;
  onSelectAnime: (anime: Anime) => void;
  onQuickPlayAnime?: (anime: Anime) => void;
  onToggleWatchlist: (animeId: string) => void;
}

const HeroSlideCard: React.FC<HeroSlideCardProps> = React.memo(({
  banner,
  index,
  slot,
  shouldLoadImage,
  isActive,
  isWatchlisted,
  vaultFallbacks,
  onFocusSlide,
  onSelectAnime,
  onToggleWatchlist,
}) => {
  const { t } = useI18n();
  const displayTitle = useMemo(() => cleanDisplayTitle(banner.title), [banner.title]);
  const synopsis = useMemo(
    () => cleanMovieSynopsis(banner.description, banner.title),
    [banner.description, banner.title]
  );

  const isSideVisible = slot === 'left' || slot === 'right';
  const frameClass = isActive ? 'hero-3d-center-frame' : 'hero-3d-side-frame';

  return (
    <div
      aria-hidden={!isActive && !isSideVisible}
      onPointerDown={
        isActive
          ? () => {
              prewarmAnimeCardOnTouch(banner, { prebufferMedia: true });
            }
          : undefined
      }
      onClick={
        isSideVisible
          ? (e) => {
              e.stopPropagation();
              onFocusSlide(index);
            }
          : isActive
            ? (e) => {
                e.stopPropagation();
                onSelectAnime(banner);
              }
            : undefined
      }
      className={`hero-3d-card-slot hero-3d-slot-${slot} ${frameClass} w-[84%] max-w-[344px] sm:w-[420px] md:w-[468px] h-[406px] sm:h-[448px] rounded-[27px] p-[2.5px] select-none ${
        isSideVisible || isActive ? 'cursor-pointer touch-manipulation' : ''
      }`}
    >
      <div className={`relative w-full h-full rounded-[24.5px] overflow-hidden bg-[#101015] ${isActive ? 'anivora-ott-hero-shine' : ''}`}>
        <HeroSlideImage
          banner={banner}
          vaultFallbacks={vaultFallbacks}
          eager={shouldLoadImage}
          isPrimaryHero={isActive}
        />

        {/* Smooth 4-edge cinematic vignette, rich bottom fade & top specular rim */}
        <div
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none rounded-[24.5px] z-[2]"
          style={{
            background: isActive
              ? 'linear-gradient(180deg, rgba(0,0,0,0.18) 0%, rgba(0,0,0,0) 25%, rgba(0,0,0,0.48) 60%, rgba(0,0,0,0.92) 100%)'
              : slot === 'left'
                ? 'linear-gradient(90deg, rgba(6,7,11,0.48) 0%, rgba(6,7,11,0.14) 55%, rgba(6,7,11,0.40) 100%)'
                : 'linear-gradient(270deg, rgba(6,7,11,0.48) 0%, rgba(6,7,11,0.14) 55%, rgba(6,7,11,0.40) 100%)',
            boxShadow: 'inset 0 0 28px rgba(0,0,0,0.4)',
          }}
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-[24.5px] ring-1 ring-inset ring-white/20 z-[3]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-16 z-[3]"
          style={{
            background:
              'linear-gradient(180deg, rgba(255, 255, 255, 0.14) 0%, rgba(255, 255, 255, 0) 100%)',
          }}
        />

        {/* Crisp Active Center Card Overlay (CSS data-dragging/data-settling pauses live blur during 3D motion with zero extra React re-renders) */}
        <div
          className={`absolute bottom-2.5 left-2.5 right-2.5 sm:bottom-3 sm:left-3 sm:right-3 z-20 ${
            isActive ? 'hero-card-glass opacity-100 pointer-events-auto' : 'hero-card-glass-motion opacity-0 pointer-events-none'
          } rounded-[18px] p-3 sm:p-3.5 space-y-2 transition-opacity duration-200 ease-out`}
        >
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="px-2 py-0.5 bg-[#E50914]/90 border border-white/20 text-white text-[9.5px] font-bold rounded-full tracking-wide">
              {t('home.featuredRank', { rank: index + 1 })}
            </span>
            <span className="text-yellow-300 text-[10.5px] font-bold hero-card-pill px-2 py-0.5 rounded-full inline-flex items-center gap-1">
              <Star className="w-2.5 h-2.5 fill-yellow-300 text-yellow-300 shrink-0" strokeWidth={1.85} />
              <span>{banner.rating || '4.8'}</span>
            </span>
            <span className="text-white/90 text-[10.5px] font-medium hero-card-pill px-2 py-0.5 rounded-full">
              {banner.releaseYear || '2026'}
            </span>
            <span className="text-cyan-300 text-[9.5px] font-extrabold hero-card-pill px-2 py-0.5 rounded-full tracking-wider">
              HI • EN
            </span>
          </div>

          <div>
            <h2 className="text-[18.5px] sm:text-[22px] font-black text-white tracking-tight line-clamp-2 leading-tight mb-0.5">
              {displayTitle}
            </h2>
            <p className="text-white/85 text-[11px] sm:text-[11.5px] line-clamp-2 leading-snug">
              {synopsis}
            </p>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 pt-0.5">
            <button
              type="button"
              tabIndex={isActive ? 0 : -1}
              data-tv-priority={isActive ? 'true' : undefined}
              onPointerDown={(e) => {
                if (e.pointerType === 'mouse') {
                  prewarmAnimeCardOnTouch(banner, { prebufferMedia: true });
                }
              }}
              onClick={(e) => {
                e.stopPropagation();
                onSelectAnime(banner);
              }}
              className="flex-1 min-w-0 h-9 sm:h-10 prism-glass-capsule text-white pl-1.5 pr-2 sm:pr-3.5 rounded-full text-[11px] sm:text-[12px] font-bold flex items-center justify-center gap-1 sm:gap-2 cursor-pointer touch-manipulation"
            >
              <span className="prism-ring-badge w-6 h-6 sm:w-7 sm:h-7 shrink-0">
                <Play className="w-3 h-3 sm:w-3.5 sm:h-3.5 fill-white text-white ml-0.5" strokeWidth={1.85} />
              </span>
              <span className="truncate">{t('common.watchNow')}</span>
            </button>

            <button
              type="button"
              tabIndex={isActive ? 0 : -1}
              onPointerDown={(e) => {
                if (e.pointerType === 'mouse') {
                  prewarmAnimeCardOnTouch(banner, { prebufferMedia: true });
                }
              }}
              onClick={(e) => {
                e.stopPropagation();
                onSelectAnime(banner);
              }}
              className="h-9 sm:h-10 px-2 sm:px-3 iphone-glass-btn text-white rounded-full text-[10.5px] sm:text-[11.5px] font-bold flex items-center justify-center gap-1 sm:gap-1.5 cursor-pointer shrink-0 whitespace-nowrap touch-manipulation"
              title="More Info"
            >
              <Info className="w-3.5 h-3.5 text-cyan-300 shrink-0" strokeWidth={1.9} />
              <span>Info</span>
            </button>

            <button
              type="button"
              tabIndex={isActive ? 0 : -1}
              onClick={(e) => {
                e.stopPropagation();
                onToggleWatchlist(banner.id);
              }}
              className="h-9 sm:h-10 px-2 sm:px-3 iphone-glass-btn text-white rounded-full text-[10.5px] sm:text-[11.5px] font-bold flex items-center justify-center gap-1 sm:gap-1.5 cursor-pointer shrink-0 whitespace-nowrap touch-manipulation"
              title={isWatchlisted ? t('home.added') : t('home.addToList')}
            >
              {isWatchlisted ? (
                <>
                  <Check className="w-3.5 h-3.5 text-[#E50914] shrink-0" strokeWidth={2.15} />
                  <span>{t('home.added')}</span>
                </>
              ) : (
                <>
                  <Plus className="w-3.5 h-3.5 shrink-0" strokeWidth={1.9} />
                  <span>{t('home.addToList')}</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}, (prev, next) => (
  prev.banner.id === next.banner.id &&
  prev.banner.posterUrl === next.banner.posterUrl &&
  prev.banner.bannerUrl === next.banner.bannerUrl &&
  prev.banner.title === next.banner.title &&
  prev.index === next.index &&
  prev.slot === next.slot &&
  prev.shouldLoadImage === next.shouldLoadImage &&
  prev.isActive === next.isActive &&
  prev.isWatchlisted === next.isWatchlisted &&
  prev.onFocusSlide === next.onFocusSlide &&
  prev.onSelectAnime === next.onSelectAnime &&
  prev.onQuickPlayAnime === next.onQuickPlayAnime &&
  prev.onToggleWatchlist === next.onToggleWatchlist
));
HeroSlideCard.displayName = 'HeroSlideCard';

const HeroDotIndicators: React.FC<{
  count: number;
  currentIndex: number;
  onSelect: (index: number) => void;
}> = React.memo(({ count, currentIndex, onSelect }) => {
  if (count <= 1) return null;
  return (
    <div className="relative z-20 mt-1 flex justify-center w-full max-w-full px-1">
      <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full hero-card-pill max-w-full overflow-x-auto no-scrollbar">
        {Array.from({ length: count }).map((_, idx) => {
          const isCurrent = currentIndex === idx;
          return (
            <button
              key={idx}
              type="button"
              onClick={() => onSelect(idx)}
              aria-label={`Go to banner ${idx + 1}`}
              className="relative h-2 w-2 flex items-center justify-center cursor-pointer touch-manipulation"
            >
              <span
                aria-hidden="true"
                className={`block h-1.5 w-1.5 rounded-full transition-[transform,opacity] duration-200 ease-out ${
                  isCurrent
                    ? 'bg-[#E50914] opacity-100 scale-x-[2.2] scale-y-100'
                    : 'bg-white opacity-45 hover:opacity-80 scale-100'
                }`}
              />
            </button>
          );
        })}
      </div>
    </div>
  );
});
HeroDotIndicators.displayName = 'HeroDotIndicators';

function isHeroAnimeExcluded(item: any): boolean {
  if (!item) return false;
  return (
    isStrictAnimeItem(item) ||
    isHindiAnimeSeriesItem(item) ||
    isShinChanOrCartoonCuratedItem(item)
  );
}

function loadCachedHeroBanners(): Anime[] {
  if (typeof window === 'undefined') return [];
  try {
    sessionStorage.removeItem('anivora_hero_banners_cache_v1');
    sessionStorage.removeItem('anivora_hero_banners_cache_v2');
    sessionStorage.removeItem('anivora_hero_banners_cache_v3');
    sessionStorage.removeItem('anivora_hero_banners_cache_v9');
    const raw = sessionStorage.getItem(HERO_BANNERS_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const tombstones = readHeroBannerTombstones();
    return parsed.filter(
      (item) =>
        item &&
        item.id &&
        (item.bannerUrl || item.posterUrl) &&
        !isHeroAnimeExcluded(item) &&
        !isHeroBannerTombstoned(item, tombstones) &&
        (Boolean((item as any).isStandoutFeaturedTitle) ||
          isStandoutFeaturedTmdbId(item.tmdbId) ||
          Boolean((item as any).isHeroSpotlightMovie) ||
          isHeroSpotlightTmdbId(item.tmdbId) ||
          Boolean((item as any).isTrendingNewRelease) ||
          isTrendingNewReleaseTmdbId(item.tmdbId) ||
          (Number(item.releaseYear) || 0) >= 2023)
    );
  } catch {
    return [];
  }
}

function persistCachedHeroBanners(items: Anime[]): void {
  if (typeof window === 'undefined' || items.length === 0) return;
  try {
    const compact = items.slice(0, 18).map((item) => ({
      id: item.id,
      tmdbId: item.tmdbId,
      imdbId: item.imdbId,
      title: item.title,
      description: item.description,
      posterUrl: item.posterUrl,
      bannerUrl: item.bannerUrl,
      poster_path: item.poster_path,
      rating: item.rating,
      releaseYear: item.releaseYear,
      genres: item.genres,
      category: item.category,
      originalLanguage: item.originalLanguage,
      totalSeasons: item.totalSeasons,
      totalEpisodes: item.totalEpisodes,
      type: item.type,
      videoUrl: item.videoUrl,
      streamType: item.streamType,
      duration: item.duration,
      durationSeconds: item.durationSeconds,
      isFeatured: true,
      published: true,
      ...(Boolean((item as any).isStandoutFeaturedTitle) ? { isStandoutFeaturedTitle: true } : {}),
      ...(Boolean((item as any).isHeroSpotlightMovie) ? { isHeroSpotlightMovie: true } : {}),
      ...(Boolean((item as any).isTrendingNewRelease) ? { isTrendingNewRelease: true } : {}),
    }));
    sessionStorage.setItem(HERO_BANNERS_CACHE_KEY, JSON.stringify(compact));
  } catch {
    // ignore storage errors
  }
}

const HeroBannerSlider: React.FC<HeroBannerSliderProps> = ({
  animeList,
  watchlistIds,
  onSelectAnime,
  onQuickPlayAnime,
  onToggleWatchlist,
  onAmbientPaletteChange,
  isPaused = false,
  showHeader,
}) => {
  const [customBanners, setCustomBanners] = useState<BannerItem[]>(() => getImmediateLocalBanners());
  const [bannerTombstones, setBannerTombstones] = useState<HeroBannerTombstone[]>(() =>
    readHeroBannerTombstones()
  );
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isHeroInView, setIsHeroInView] = useState(true);
  const heroWrapperRef = useRef<HTMLDivElement>(null);
  const slideTrackRef = useRef<HTMLDivElement>(null);
  const dragRafRef = useRef<number | null>(null);
  const pendingDragPxRef = useRef(0);
  const lastValidBannersRef = useRef<Anime[]>(loadCachedHeroBanners());
  const isInteractingRef = useRef(false);
  const lastAppliedPaletteBannerIdRef = useRef<string>('');
  const slideSettleTimerRef = useRef<number | null>(null);
  const touchEndTimerRef = useRef<number | null>(null);
  const touchGestureRef = useRef<{
    x: number;
    y: number;
    time: number;
    lockedAxis: 'x' | 'y' | null;
  } | null>(null);

  const watchlistSet = useMemo(() => new Set(watchlistIds), [watchlistIds]);
  const blockedMovieIds = useBlockedMovieIds();
  const blockedTmdbIds = useBlockedMovieTmdbIds();

  useEffect(() => {
    const el = heroWrapperRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver(
      (entries) => {
        setIsHeroInView(Boolean(entries[0]?.isIntersecting));
      },
      { threshold: 0.05 }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const [expandedItems, setExpandedItems] = useState<Anime[]>(() =>
    getCachedExpandedMoviesCatalog()
  );

  useEffect(() => {
    const unsubscribeExpanded = subscribeExpandedCatalogUpdates((items) => {
      startTransition(() => {
        setExpandedItems(items);
      });
    });
    return () => unsubscribeExpanded();
  }, []);

  // Subscribe live to hero banners in Firestore (`hero_banners` + `banners`) + deletion tombstones
  useEffect(() => {
    const clearCachedSlides = () => {
      try {
        sessionStorage.removeItem(HERO_BANNERS_CACHE_KEY);
      } catch {
        // ignore storage errors
      }
    };
    const unsubscribe = subscribeToBannersRealtime((list) => {
      const latestTombstones = readHeroBannerTombstones();
      setBannerTombstones(latestTombstones);
      lastValidBannersRef.current = lastValidBannersRef.current.filter(
        (item) => !isHeroBannerTombstoned(item, latestTombstones)
      );
      if (Array.isArray(list)) {
        clearCachedSlides();
        setCustomBanners(list);
      }
    });
    const onTombstonesUpdated = (ev: Event) => {
      clearCachedSlides();
      const detail = (ev as CustomEvent<{ tombstones?: HeroBannerTombstone[] }>).detail;
      const nextTombstones = Array.isArray(detail?.tombstones)
        ? detail.tombstones
        : readHeroBannerTombstones();
      setBannerTombstones(nextTombstones);
      lastValidBannersRef.current = lastValidBannersRef.current.filter(
        (item) => !isHeroBannerTombstoned(item, nextTombstones)
      );
    };
    const onAdminBannersUpdated = (ev: Event) => {
      clearCachedSlides();
      const latestTombstones = readHeroBannerTombstones();
      setBannerTombstones(latestTombstones);
      lastValidBannersRef.current = lastValidBannersRef.current.filter(
        (item) => !isHeroBannerTombstoned(item, latestTombstones)
      );
      const detail = (ev as CustomEvent<{ banners?: BannerItem[] }>).detail;
      if (Array.isArray(detail?.banners)) {
        setCustomBanners(detail.banners);
        setCurrentIndex(0);
      } else {
        void getBanners(true).then((fresh) => {
          if (Array.isArray(fresh)) {
            setCustomBanners(fresh);
            setCurrentIndex(0);
          }
        });
      }
    };
    window.addEventListener('anivora-banners-updated', onAdminBannersUpdated);
    window.addEventListener('anivora-banner-tombstones-updated', onTombstonesUpdated);
    return () => {
      unsubscribe();
      window.removeEventListener('anivora-banners-updated', onAdminBannersUpdated);
      window.removeEventListener('anivora-banner-tombstones-updated', onTombstonesUpdated);
    };
  }, []);

  const vaultFallbacks = EMPTY_VAULT_FALLBACKS;

  const banners: Anime[] = useMemo(() => {
    const { activeSlides } = resolveUnifiedHeroCarousel({
      customBanners,
      animeList,
      expandedItems,
      tombstones: bannerTombstones,
      blockedMovieIds,
      blockedTmdbIds,
      filters: {
        hasPlayableDirectStream,
        isUnreleasedPlaceholderMovie,
        isYoutubeOnlyCatalogItem,
        isEmptyPosterOrSeedDoc,
        isStrictAnimeItem,
      },
    });

    const cleanActiveSlides = activeSlides.filter((item) => !isHeroAnimeExcluded(item));
    if (cleanActiveSlides.length > 0) {
      lastValidBannersRef.current = cleanActiveSlides;
      return cleanActiveSlides;
    }

    const currentYear = new Date().getFullYear();
    const heroCandidatePool = animeList.length > 0 ? animeList : expandedItems.slice(0, 80);
    const fallbackSource = heroCandidatePool
      .filter(
        (a) =>
          !isHeroAnimeExcluded(a) &&
          !isInternetArchiveAutoPostItem(a) &&
          !isHeroBannerTombstoned(a, bannerTombstones) &&
          !isEmptyPosterOrSeedDoc(a?.id, a as any) &&
          !isYoutubeOnlyCatalogItem(a) &&
          !isUnreleasedPlaceholderMovie(a) &&
          (Number(a.releaseYear) || 0) >= 2023 &&
          (Number(a.releaseYear) || 0) <= currentYear
      )
      .map((item) => {
        const { bannerUrl, posterUrl } = resolveHeroSlideImages(item);
        return {
          ...item,
          bannerUrl,
          posterUrl,
        };
      })
      .filter((item) => Boolean(item.bannerUrl || item.posterUrl))
      .slice(0, 6);

    if (fallbackSource.length > 0) {
      lastValidBannersRef.current = fallbackSource;
      return fallbackSource;
    }

    return lastValidBannersRef.current.filter(
      (item) =>
        !isHeroAnimeExcluded(item) &&
        !isInternetArchiveAutoPostItem(item) &&
        !isHeroBannerTombstoned(item, bannerTombstones) &&
        !isUnreleasedPlaceholderMovie(item)
    );
  }, [animeList, expandedItems, customBanners, bannerTombstones, blockedMovieIds, blockedTmdbIds]);

  useEffect(() => {
    if (banners.length === 0) {
      try {
        sessionStorage.removeItem(HERO_BANNERS_CACHE_KEY);
      } catch {
        // ignore storage errors
      }
      return;
    }
    const persist = () => persistCachedHeroBanners(banners);
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === 'function') {
      const id = win.requestIdleCallback(persist, { timeout: 1200 });
      return () => win.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(persist, 250);
    return () => window.clearTimeout(timer);
  }, [banners]);

  const currentIndexRef = useRef(0);
  const lastSwipeGestureAtRef = useRef(0);
  useEffect(() => {
    currentIndexRef.current = currentIndex;
  }, [currentIndex]);

  const handleOpenHeroMovieDetails = useCallback(
    (bannerItem: Anime) => {
      if (Date.now() - lastSwipeGestureAtRef.current < 340) {
        return;
      }
      prewarmAnimeCardOnTouch(bannerItem, { prebufferMedia: true });
      onSelectAnime(bannerItem);
    },
    [onSelectAnime]
  );

  const scrollToSlide = useCallback((idx: number) => {
    if (banners.length === 0) return;
    const clamped = ((idx % banners.length) + banners.length) % banners.length;
    if (clamped === currentIndexRef.current) return;
    currentIndexRef.current = clamped;
    if (slideTrackRef.current) {
      slideTrackRef.current.dataset.settling = 'true';
    }
    if (slideSettleTimerRef.current !== null) {
      window.clearTimeout(slideSettleTimerRef.current);
    }
    slideSettleTimerRef.current = window.setTimeout(() => {
      slideSettleTimerRef.current = null;
      if (slideTrackRef.current) {
        delete slideTrackRef.current.dataset.settling;
      }
    }, 380);
    setCurrentIndex(clamped);
  }, [banners.length]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    ensureGlobalScrollTracker();
    const handleVisibilityOrBlur = () => {
      isInteractingRef.current = false;
      touchGestureRef.current = null;
      if (slideTrackRef.current) {
        delete slideTrackRef.current.dataset.dragging;
        delete slideTrackRef.current.dataset.settling;
        slideTrackRef.current.style.setProperty('--hero-drag-x', '0px');
        slideTrackRef.current.style.setProperty('--hero-drag-tilt', '0deg');
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityOrBlur);
    window.addEventListener('blur', handleVisibilityOrBlur);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityOrBlur);
      window.removeEventListener('blur', handleVisibilityOrBlur);
      if (touchEndTimerRef.current !== null) {
        window.clearTimeout(touchEndTimerRef.current);
      }
      if (slideSettleTimerRef.current !== null) {
        window.clearTimeout(slideSettleTimerRef.current);
      }
      if (dragRafRef.current !== null) {
        window.cancelAnimationFrame(dragRafRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (currentIndex >= banners.length && banners.length > 0) {
      scrollToSlide(0);
    }
  }, [banners.length, currentIndex, scrollToSlide]);

  useEffect(() => {
    if (banners.length <= 1 || isPaused || !isHeroInView) return;
    const interval = setInterval(() => {
      if (typeof document === 'undefined') return;
      const ds = document.documentElement.dataset;
      const scrollCooldownMs = ds.perfMode === 'smooth' ? 1800 : 900;
      if (
        document.hidden ||
        isInteractingRef.current ||
        ds.scrolling === 'true' ||
        Date.now() - getLastGlobalScrollAt() < scrollCooldownMs ||
        ds.anivoraPlayerOpen === 'true' ||
        ds.anivoraLivePlayerOpen === 'true' ||
        ds.anivoraDetailsOpen === 'true'
      ) {
        return;
      }
      const next = (currentIndexRef.current + 1) % banners.length;
      scrollToSlide(next);
    }, 4500);
    return () => clearInterval(interval);
  }, [banners.length, scrollToSlide, isPaused, isHeroInView]);

  const activeBanner = banners[currentIndex] || banners[0] || null;
  const activeBannerId = activeBanner?.id || '';
  const activeBannerImage = activeBanner?.posterUrl || activeBanner?.bannerUrl || '';

  const applyAmbientPalette = useCallback(
    (nextPalette: AmbientPalette) => {
      onAmbientPaletteChange?.(nextPalette);
    },
    [onAmbientPaletteChange]
  );

  // Extract dominant colors from the active hero poster strictly AFTER slide settles & when not scrolling
  const activeBannerRef = useRef<Anime | null>(activeBanner);
  activeBannerRef.current = activeBanner;

  useEffect(() => {
    const bannerObj = activeBannerRef.current;
    if (!bannerObj || !activeBannerId || isPaused || !isHeroInView) return;
    if (lastAppliedPaletteBannerIdRef.current === activeBannerId) return;
    lastAppliedPaletteBannerIdRef.current = activeBannerId;

    const immediate = getImmediatePosterPalette(activeBannerImage, bannerObj);
    applyAmbientPalette(immediate);

    if (immediate.source === 'extracted' || !activeBannerImage) {
      return;
    }

    return scheduleThrottledPosterPaletteExtraction(
      activeBannerImage,
      bannerObj,
      (extracted) => {
        if (lastAppliedPaletteBannerIdRef.current === activeBannerId) {
          applyAmbientPalette(extracted);
        }
      },
      300
    );
  }, [activeBannerId, activeBannerImage, applyAmbientPalette, isPaused, isHeroInView]);

  const handleManualSelectSlide = useCallback(
    (idx: number) => {
      isInteractingRef.current = true;
      scrollToSlide(idx);
      if (touchEndTimerRef.current !== null) {
        window.clearTimeout(touchEndTimerRef.current);
      }
      touchEndTimerRef.current = window.setTimeout(() => {
        isInteractingRef.current = false;
      }, 2400);
    },
    [scrollToSlide]
  );

  const handleTouchStart = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) return;
    isInteractingRef.current = true;
    if (touchEndTimerRef.current !== null) {
      window.clearTimeout(touchEndTimerRef.current);
    }
    const t = e.touches[0];
    touchGestureRef.current = {
      x: t.clientX,
      y: t.clientY,
      time: Date.now(),
      lockedAxis: null,
    };
  }, []);

  const handleTouchMove = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    const start = touchGestureRef.current;
    if (!start || e.touches.length !== 1 || banners.length <= 1) return;
    const t = e.touches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;

    if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
      lastSwipeGestureAtRef.current = Date.now();
    }

    if (start.lockedAxis === null) {
      if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) {
        start.lockedAxis = 'y';
        return;
      }
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.15) {
        start.lockedAxis = 'x';
        if (slideTrackRef.current) {
          slideTrackRef.current.dataset.dragging = 'true';
        }
      }
    }

    if (start.lockedAxis === 'x') {
      pendingDragPxRef.current = Math.max(-130, Math.min(130, dx));
      if (dragRafRef.current === null) {
        dragRafRef.current = window.requestAnimationFrame(() => {
          dragRafRef.current = null;
          const stage = slideTrackRef.current;
          if (stage) {
            const dragPx = pendingDragPxRef.current;
            const dragTilt = -(dragPx / 130) * 11;
            stage.style.setProperty('--hero-drag-x', `${dragPx}px`);
            stage.style.setProperty('--hero-drag-tilt', `${dragTilt.toFixed(2)}deg`);
          }
        });
      }
    }
  }, [banners.length]);

  const finishTouchGesture = useCallback((e?: React.TouchEvent<HTMLDivElement>) => {
    const start = touchGestureRef.current;
    touchGestureRef.current = null;
    if (dragRafRef.current !== null) {
      window.cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
    pendingDragPxRef.current = 0;

    let nextSlideIndex = currentIndexRef.current;
    let didChangeSlide = false;
    if (start && start.lockedAxis === 'x' && banners.length > 1) {
      lastSwipeGestureAtRef.current = Date.now();
      const endX = e?.changedTouches?.[0]?.clientX ?? start.x;
      const dx = endX - start.x;
      const elapsed = Date.now() - start.time;
      if (dx < -40 || (dx < -20 && elapsed < 260)) {
        nextSlideIndex = ((currentIndexRef.current + 1) % banners.length + banners.length) % banners.length;
        didChangeSlide = true;
      } else if (dx > 40 || (dx > 20 && elapsed < 260)) {
        nextSlideIndex = ((currentIndexRef.current - 1) % banners.length + banners.length) % banners.length;
        didChangeSlide = true;
      }
    }

    if (slideTrackRef.current) {
      delete slideTrackRef.current.dataset.dragging;
      slideTrackRef.current.style.setProperty('--hero-drag-x', '0px');
      slideTrackRef.current.style.setProperty('--hero-drag-tilt', '0deg');
    }
    if (didChangeSlide) {
      scrollToSlide(nextSlideIndex);
    }

    if (touchEndTimerRef.current !== null) {
      window.clearTimeout(touchEndTimerRef.current);
    }
    touchEndTimerRef.current = window.setTimeout(() => {
      isInteractingRef.current = false;
    }, 2200);
  }, [banners.length, scrollToSlide]);

  const visible3DEntries = useMemo(() => {
    const total = banners.length;
    if (total === 0) return [];
    const list: Array<{ banner: Anime; index: number; slot: Hero3DSlot; rel: number }> = [];

    for (let index = 0; index < total; index += 1) {
      let rel = index - currentIndex;
      if (total > 2) {
        if (rel > total / 2) rel -= total;
        if (rel < -total / 2) rel += total;
      } else if (total === 2 && rel === -1) {
        rel = 1;
      }
      if (Math.abs(rel) > 2) continue;

      const slot: Hero3DSlot =
        rel === 0
          ? 'center'
          : rel === -1
            ? 'left'
            : rel === 1
              ? 'right'
              : rel < -1
                ? 'far-left'
                : 'far-right';
      list.push({ banner: banners[index], index, slot, rel });
    }
    return list;
  }, [banners, currentIndex]);

  // Pre-decode active + immediate left/right neighbors first; defer further slides & TMDB credits until idle
  useEffect(() => {
    const total = banners.length;
    if (total === 0) return;
    const collectUrls = (offsets: number[]) => {
      const urls: string[] = [];
      for (const offset of offsets) {
        if (Math.abs(offset) >= total && offset !== 0) continue;
        const idx = ((currentIndex + offset) % total + total) % total;
        const b = banners[idx];
        const url = b?.posterUrl || b?.bannerUrl || '';
        if (url) urls.push(url);
      }
      return urls;
    };

    prewarmHeroImageUrls(collectUrls([0]));

    const neighborPrewarmTimer = window.setTimeout(() => {
      if (typeof document !== 'undefined' && document.documentElement.dataset.scrolling === 'true') {
        return;
      }
      prewarmHeroImageUrls(collectUrls([1, -1]));
    }, 280);

    const deferredPrewarmTimer = window.setTimeout(() => {
      if (typeof document !== 'undefined' && document.documentElement.dataset.scrolling === 'true') {
        return;
      }
      prewarmHeroImageUrls(collectUrls([2, -2]));
    }, 950);

    const active = banners[currentIndex];
    if (!active || isPaused) {
      return () => {
        window.clearTimeout(neighborPrewarmTimer);
        window.clearTimeout(deferredPrewarmTimer);
      };
    }

    const creditsTimer = window.setTimeout(() => {
      if (
        isInteractingRef.current ||
        (typeof document !== 'undefined' && document.documentElement.dataset.scrolling === 'true')
      ) {
        return;
      }
      prewarmTmdbCredits(
        cleanDisplayTitle(active.title || active.id),
        inferIsMovieForCredits(active),
        active.tmdbId,
        { background: true }
      );
    }, 900);

    return () => {
      window.clearTimeout(neighborPrewarmTimer);
      window.clearTimeout(deferredPrewarmTimer);
      window.clearTimeout(creditsTimer);
    };
  }, [banners, currentIndex, isPaused]);

  return (
    <>
      <HeroStickyHeader isVisible={showHeader} isPaused={isPaused} />

      <div ref={heroWrapperRef} className="relative mt-0 w-full max-w-full group pt-0 pb-0">
        {/* 3-Card 3D Depth Stage (Zero layout jump, smooth GPU transform & opacity transitions, zero Z-clipping) */}
        <div
          ref={slideTrackRef}
          className="hero-3d-stage relative z-10 isolate -mx-3 w-[calc(100%+1.5rem)] sm:mx-0 sm:w-full h-[408px] sm:h-[450px] overflow-x-clip overflow-y-visible touch-pan-y select-none"
          onMouseEnter={() => {
            isInteractingRef.current = true;
          }}
          onMouseLeave={() => {
            isInteractingRef.current = false;
          }}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={finishTouchGesture}
          onTouchCancel={() => finishTouchGesture()}
        >
          {banners.length === 0 ? (
            <>
              <div
                aria-hidden="true"
                className="hero-3d-card-slot hero-3d-slot-left hero-3d-side-frame w-[84%] max-w-[344px] sm:w-[420px] md:w-[468px] h-[406px] sm:h-[448px] rounded-[27px] p-[2.5px]"
              >
                <div className="w-full h-full rounded-[24.5px] bg-gradient-to-br from-[#1f1016] via-[#121218] to-[#0a0a0d] opacity-75" />
              </div>
              <div className="hero-3d-card-slot hero-3d-slot-center hero-3d-center-frame w-[84%] max-w-[344px] sm:w-[420px] md:w-[468px] h-[406px] sm:h-[448px] rounded-[27px] p-[2.5px]">
                <div className="relative w-full h-full rounded-[24.5px] overflow-hidden ios-frosted-skeleton skeleton-shimmer flex flex-col justify-end p-3 sm:p-3.5">
                  <div
                    aria-hidden="true"
                    className="absolute inset-0 pointer-events-none"
                    style={{
                      background:
                        'linear-gradient(180deg, rgba(0,0,0,0.18) 0%, rgba(0,0,0,0) 35%, rgba(0,0,0,0.72) 100%)',
                    }}
                  />
                  <div className="relative z-10 flex-1 flex items-center justify-center opacity-50">
                    <AniVoraEmblem size="md" />
                  </div>
                  <div className="relative z-20 hero-card-glass rounded-[18px] p-3 sm:p-3.5 space-y-2">
                    <div className="flex items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 bg-[#E50914]/90 border border-white/20 text-white text-[9.5px] font-bold rounded-full tracking-wide">
                        <Sparkles className="w-2.5 h-2.5" />
                        <span>Featured</span>
                      </span>
                      <span className="h-4 w-12 rounded-full skeleton-shimmer" />
                      <span className="h-4 w-10 rounded-full skeleton-shimmer" />
                    </div>
                    <div className="space-y-1.5">
                      <div className="h-5 w-2/3 rounded-full skeleton-shimmer" />
                      <div className="h-3 w-full rounded-full skeleton-shimmer" />
                      <div className="h-3 w-4/5 rounded-full skeleton-shimmer" />
                    </div>
                    <div className="flex items-center gap-2 pt-0.5">
                      <div className="flex-1 h-9 rounded-full bg-[#E50914]/40 skeleton-shimmer" />
                      <div className="h-9 w-20 rounded-full skeleton-shimmer" />
                    </div>
                  </div>
                </div>
              </div>
              <div
                aria-hidden="true"
                className="hero-3d-card-slot hero-3d-slot-right hero-3d-side-frame w-[84%] max-w-[344px] sm:w-[420px] md:w-[468px] h-[406px] sm:h-[448px] rounded-[27px] p-[2.5px]"
              >
                <div className="w-full h-full rounded-[24.5px] bg-gradient-to-br from-[#1f1016] via-[#121218] to-[#0a0a0d] opacity-75" />
              </div>
            </>
          ) : (
            visible3DEntries.map(({ banner, index, slot }) => (
              <HeroSlideCard
                key={banner.id}
                banner={banner}
                index={index}
                slot={slot}
                shouldLoadImage={true}
                isActive={slot === 'center'}
                isWatchlisted={watchlistSet.has(banner.id)}
                vaultFallbacks={vaultFallbacks}
                onFocusSlide={handleManualSelectSlide}
                onSelectAnime={handleOpenHeroMovieDetails}
                onQuickPlayAnime={onQuickPlayAnime}
                onToggleWatchlist={onToggleWatchlist}
              />
            ))
          )}

          {banners.length > 1 && (
            <>
              <button
                type="button"
                onClick={() => handleManualSelectSlide(currentIndex - 1)}
                aria-label="Previous banner"
                className="hidden sm:flex absolute left-3 top-1/2 -translate-y-1/2 z-40 w-10 h-10 rounded-full hero-card-pill items-center justify-center text-white hover:bg-white/20 transition-opacity duration-150 opacity-0 group-hover:opacity-100 cursor-pointer touch-manipulation"
              >
                <ChevronLeft className="w-[18px] h-[18px]" strokeWidth={1.9} />
              </button>
              <button
                type="button"
                onClick={() => handleManualSelectSlide(currentIndex + 1)}
                aria-label="Next banner"
                className="hidden sm:flex absolute right-3 top-1/2 -translate-y-1/2 z-40 w-10 h-10 rounded-full hero-card-pill items-center justify-center text-white hover:bg-white/20 transition-opacity duration-150 opacity-0 group-hover:opacity-100 cursor-pointer touch-manipulation"
              >
                <ChevronRight className="w-[18px] h-[18px]" strokeWidth={1.9} />
              </button>
            </>
          )}
        </div>

        {/* Clean Frosted Progress / Dot Indicator Anchored Below 3D Stage (pure GPU transform/opacity) */}
        <HeroDotIndicators
          count={banners.length}
          currentIndex={currentIndex}
          onSelect={handleManualSelectSlide}
        />
      </div>
    </>
  );
};

function areHeroSliderPropsEqual(
  prev: HeroBannerSliderProps,
  next: HeroBannerSliderProps
): boolean {
  if (
    prev.isPaused !== next.isPaused ||
    prev.showHeader !== next.showHeader ||
    prev.onSelectAnime !== next.onSelectAnime ||
    prev.onQuickPlayAnime !== next.onQuickPlayAnime ||
    prev.onToggleWatchlist !== next.onToggleWatchlist ||
    prev.onAmbientPaletteChange !== next.onAmbientPaletteChange
  ) {
    return false;
  }

  if (prev.watchlistIds !== next.watchlistIds) {
    if (prev.watchlistIds.length !== next.watchlistIds.length) return false;
    for (let i = 0; i < prev.watchlistIds.length; i++) {
      if (prev.watchlistIds[i] !== next.watchlistIds[i]) return false;
    }
  }

  if (prev.animeList !== next.animeList) {
    if ((prev.animeList.length === 0) !== (next.animeList.length === 0)) return false;
    const checkCount = Math.min(20, Math.max(prev.animeList.length, next.animeList.length));
    for (let i = 0; i < checkCount; i++) {
      const a = prev.animeList[i];
      const b = next.animeList[i];
      if (!a || !b) return false;
      if (
        a.id !== b.id ||
        a.bannerUrl !== b.bannerUrl ||
        a.posterUrl !== b.posterUrl ||
        a.videoUrl !== b.videoUrl
      ) {
        return false;
      }
    }
  }

  return true;
}

export default React.memo(HeroBannerSlider, areHeroSliderPropsEqual);
