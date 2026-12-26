import React, { useCallback, useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  MoreVertical,
  X,
  Play,
  Plus,
  Check,
  Star,
  Heart,
  Video,
  Share2,
  Download,
  Layers,
  Cast,
  Eye,
  Pause,
} from 'lucide-react';
import { Anime, Episode } from '../types';
import { auth } from '../firebase';
import { AniVoraTrailerPlayer } from './AniVoraTrailerPlayer';
import { openCastToTvModal } from './CastToTvModal';
import { AdPromoSlot } from './AdPromoSlot';
import { useCastSessionState } from '../services/castService';
import {
  getEpisodesForAnime,
  sanitizeVideoStream,
  hasPlayableDirectStream,
  fetchMovieVideoUrlFromFirestore,
  isFakeDemoStreamUrl,
  isLegacyInjectedFallbackVideo,
  isBlockedScraperUrl,
  isContaminatedSharedStreamUrl,
  isStrictAnimeItem,
  isYoutubeUrl,
  isYoutubeOnlyCatalogItem,
  validateVideoUrl,
  isUnreleasedPlaceholderMovie,
} from '../services/firestoreService';
import {
  buildBiggBossSeasonEpisodes,
  isBiggBossCatalogShow,
  isBiggBossItem,
} from '../data/biggBossCatalog';
import { isExcludedBiggBossItem } from '../services/blockedMoviesService';
import { cancelWorkerGroup } from '../services/workerBridge';
import {
  fetchTmdbCredits,
  fetchTmdbTvSeasonEpisodes,
  getCachedTmdbCredits,
  inferIsMovieForCredits,
  prewarmTmdbCredits,
  resolveInstantTmdbIdSync,
  resolveTmdbIdForAnime,
  TmdbCreditsResult,
} from '../services/tmdbService';
import {
  fetchYoutubePlaylistEpisodes,
  cleanDisplayTitle,
  cleanMovieSynopsis,
  extractCreditsFromRawDescription,
  extractEpisodeMetaFromTitle,
  sortEpisodesAscending,
} from '../services/youtubeService';
import {
  fetchWikipediaMovieEnrichment,
  getCachedWikipediaPersonPhoto,
  resolveWikipediaCastProfiles,
  WikiCastProfile,
  WikiMovieEnrichment,
} from '../services/wikipediaService';
import {
  fetchJikanAnimeDetails,
  type JikanAnimeDetails,
} from '../services/jikanService';
import { enrichContentMetadata } from '../services/contentDiscoveryService';
import { isInternetArchiveAutoPostItem } from '../services/blockedMoviesService';
import {
  PosterArtwork,
  isPosterUrlCached,
  prewarmAvatarUrls,
  prewarmPosterUrls,
  rememberExternalLoadedArtworkUrl,
} from './PosterArtwork';
import { useI18n } from '../i18n/I18nContext';
import {
  getCachedArchiveOrgStreamUrl,
  getCachedResolvedRenderStreamUrl,
  isRenderStreamUrl,
  parseArchiveOrgVideoLink,
  pingRenderKeepAlive,
  prewarmAnimeCardOnTouch,
  prewarmStreamUrl,
  releasePrewarmedVideoElement,
} from '../utils/streamBufferEngine';
import { resolveOnDemandTmdbMovieStream } from '../services/expandedCatalogService';
import { getImmediatePosterPalette, extractPosterAmbientPalette, AmbientPalette } from '../utils/posterColorExtractor';
import {
  buildSandboxSafeEmbedMirrors,
  findAdminTitleStreamOverride,
  findExactVerifiedDirectStreamForTitle,
  isAnimeMediaItem,
  preconnectFastStreamingServers,
  prewarmServer1VidriftEmbed,
  resolveCompanionMultiSourceStreams,
} from '../services/streamingServerConfig';
import {
  pauseMediaDownload,
  resumeMediaDownload,
  startMediaDownload,
  useOfflineDownloads,
  type OfflineDownloadItem,
} from '../services/downloadManagerService';
import {
  getSavedCaptionsEnabled,
  getSavedPrefAudio,
  getSavedPrefSubtitle,
  getWorkingServerForVideo,
} from '../services/playbackPreferences';
import { isNativeCapacitorApk, resolveBackendApiUrl } from '../utils/apiBaseUrl';

interface AnimeDetailsModalProps {
  anime: Anime;
  allCatalog?: Anime[];
  onSelectAnime?: (anime: Anime) => void;
  onClose: () => void;
  onPlayEpisode: (episode: Episode) => void;
  isWatchlisted: boolean;
  onToggleWatchlist: (animeId: string) => void;
  initialScrollTop?: number;
}

function isValidPlayableStream(rawUrl?: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (
    !trimmed ||
    isFakeDemoStreamUrl(trimmed) ||
    isLegacyInjectedFallbackVideo(trimmed) ||
    isBlockedScraperUrl(trimmed) ||
    isContaminatedSharedStreamUrl(trimmed)
  ) {
    return false;
  }
  return validateVideoUrl(trimmed).valid;
}

function extractYoutubeEmbedId(rawUrl?: string): string | null {
  if (!rawUrl) return null;
  const m = rawUrl.match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/i);
  return m?.[1] || null;
}

function isRealCastPhotoUrl(url?: string | null): boolean {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  const lower = trimmed.toLowerCase();
  if (!lower.startsWith('http') && !trimmed.startsWith('/')) return false;
  if (
    lower.includes('ui-avatars.com') ||
    lower.includes('questionmark') ||
    lower.includes('qm_50') ||
    lower.includes('apple-touch-icon')
  ) {
    return false;
  }
  return true;
}

function isYoutubeThumbnailUrl(url?: string | null): boolean {
  if (!url || typeof url !== 'string') return false;
  const lower = url.toLowerCase();
  return lower.includes('ytimg.com') || lower.includes('youtube.com/vi');
}

function normalizeArtworkComparisonPath(url?: string | null): string {
  if (!url || typeof url !== 'string') return '';
  return url
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/t\/p\/(?:w92|w154|w185|w300|w342|w500|w780|w1280|original)\//i, '/t/p/size/');
}

function isUnrelatedHardcodedFallbackImage(url?: string | null, seriesTitle?: string): boolean {
  if (!url || typeof url !== 'string') return false;
  const lowerUrl = url.toLowerCase();
  const lowerTitle = String(seriesTitle || '').toLowerCase();
  if (lowerTitle.includes('solo leveling')) return false;
  // Reject accidentally persisted Solo Leveling / generic placeholder fallback images on other anime
  return (
    lowerUrl.includes('gecruev3elhrtr0xtjuewjt6dj1') ||
    lowerUrl.includes('xmnh87manlt9n2bmdyei6db5vfm') ||
    lowerUrl.includes('diwwsc1xtow2hyfq6todf9wrriu') ||
    lowerUrl.includes('v3jub15wybkmxdet1hwdk3j6esj')
  );
}

function isCrossContaminatedSeriesMeta(text?: string | null, title?: string): boolean {
  if (!text || typeof text !== 'string') return false;
  const lowerTitle = String(title || '').toLowerCase();
  if (lowerTitle.includes('contract with death')) return false;
  const lowerText = text.toLowerCase();
  return (
    lowerText.includes('organ transplantation') ||
    lowerText.includes('organs transplantation') ||
    lowerText.includes('contract with death') ||
    lowerText.includes('andrey myagkov') ||
    lowerText.includes('dmitriy pevtsov') ||
    lowerText.includes('anna legchilova')
  );
}

const YOUTUBE_PSEUDO_GENRES = new Set([
  'official stream',
  'india playable',
  'full movie (80m+)',
  'full movie',
  'full episode',
  'multi audio',
  'multi-audio',
  'hindi dub',
  'hindi dubbed',
  'japanese',
  'english sub',
  'subbed',
  'dubbed',
  'goldmines',
  'goldmines telefilms',
  'shemaroo',
  'shemaroo movies',
  'pen movies',
  'pen multiplex',
  'ultra movie parlour',
  'ultra bollywood',
  'rajshri',
  't-series',
  'venus',
  'muse asia',
  'muse india',
  'ani-one asia',
  'ani-one india',
  'crunchyroll',
  'crunchyroll india',
  'crunchyroll asia',
  'youtube movies',
  'anime hub',
  'new release',
  'trending',
]);

function computeInitialLikes(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) % 900;
  }
  return 120 + hash;
}

let cachedLikedIdsSet: Set<string> | null = null;
function getCachedLikedIdsSet(): Set<string> {
  if (cachedLikedIdsSet) return cachedLikedIdsSet;
  const nextSet = new Set<string>();
  try {
    const raw = typeof window !== 'undefined' ? localStorage.getItem('anivora_liked_ids_v1') : null;
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === 'string' && item) nextSet.add(item);
        }
      }
    }
  } catch {
    // ignore storage errors
  }
  cachedLikedIdsSet = nextSet;
  return nextSet;
}
function persistCachedLikedIdsSet(nextSet: Set<string>): void {
  cachedLikedIdsSet = nextSet;
  try {
    if (typeof window !== 'undefined') {
      localStorage.setItem('anivora_liked_ids_v1', JSON.stringify(Array.from(nextSet)));
    }
  } catch {
    // ignore storage errors
  }
}

function computeSeededStats(id: string, popularity?: number): { views: number; downloads: number } {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 37 + id.charCodeAt(i)) % 5000;
  }
  const popBoost = Math.max(0, Math.round((Number(popularity) || 0) * 18));
  const views = 1400 + hash * 3 + popBoost;
  const downloads = 240 + (hash % 750) + Math.round(popBoost * 0.22);
  return { views, downloads };
}

function formatCompactStatCount(n: number): string {
  const num = Math.max(0, Math.round(Number(n) || 0));
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(num);
}

function formatDurationBadge(rawDuration?: string, runtimeMinutes?: number, isMovie?: boolean): string {
  if (runtimeMinutes && runtimeMinutes > 0) {
    const hrs = Math.floor(runtimeMinutes / 60);
    const mins = runtimeMinutes % 60;
    return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
  }
  if (rawDuration && rawDuration.trim()) {
    const clean = rawDuration.trim();
    if (/^\d+h\s*\d*m?$/i.test(clean) || /^\d+\s*min/i.test(clean)) return clean;
    if (/^\d{2,3}$/.test(clean)) {
      const m = Number(clean);
      const hrs = Math.floor(m / 60);
      const rem = m % 60;
      return hrs > 0 ? `${hrs}h ${rem}m` : `${rem}m`;
    }
    return clean;
  }
  return isMovie ? '2h 15m' : '24m';
}

function withEpisodeTimeout<T>(promise: Promise<T>, timeoutMs: number, fallbackValue: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallbackValue);
      }
    }, timeoutMs);
    promise
      .then((res) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(res);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(fallbackValue);
        }
      });
  });
}

interface DetailEpisodeRowProps {
  ep: Episode;
  idx: number;
  safeAnimeId: string;
  selectedSeason: number;
  fallbackTitle: string;
  fallbackBanner: string;
  fallbackThumb: string;
  downloadRecord?: OfflineDownloadItem;
  onPlay: (ep: Episode, cleanEpTitle: string, epThumb: string) => void;
  onDownload: (ep: Episode, cleanEpTitle: string, epThumb: string) => void;
}

const DetailEpisodeRow = React.memo<DetailEpisodeRowProps>(
  ({
    ep,
    idx,
    safeAnimeId,
    selectedSeason,
    fallbackTitle,
    fallbackBanner,
    fallbackThumb,
    downloadRecord,
    onPlay,
    onDownload,
  }) => {
    const cleanEpTitle = cleanDisplayTitle(ep?.title) || `Episode ${ep?.episodeNumber || idx + 1}`;
    const epThumb = ep?.thumbnailUrl || fallbackThumb;
    const isEpDownloading = downloadRecord?.status === 'downloading';
    const isEpPaused = downloadRecord?.status === 'paused';
    const isEpDownloaded = downloadRecord?.status === 'completed';

    return (
      <div className="cv-episode-item w-full p-2.5 rounded-[16px] ios-detail-glass-list-card flex items-center gap-2.5 group">
        <button
          type="button"
          onPointerDown={(e) => {
            if (e.pointerType !== 'mouse') return;
            const touchUrl =
              (ep?.videoUrl && isValidPlayableStream(ep.videoUrl) ? ep.videoUrl.trim() : '') ||
              (Array.isArray(ep?.servers)
                ? ep.servers.find((s) => isValidPlayableStream(s?.url))?.url?.trim() || ''
                : '');
            if (touchUrl) prewarmStreamUrl(touchUrl, { prebufferMedia: true });
          }}
          onClick={() => onPlay(ep, cleanEpTitle, epThumb)}
          className="flex-1 min-w-0 text-left flex items-center gap-3 cursor-pointer active:scale-[0.985] transition-transform duration-100 touch-manipulation"
        >
          <div className="relative w-24 aspect-video rounded-[10px] overflow-hidden bg-neutral-950 border border-white/10 shrink-0">
            <PosterArtwork
              id={`${safeAnimeId}-${ep?.id || idx}`}
              title={fallbackTitle || cleanEpTitle}
              mediaType="tv"
              posterUrl={epThumb}
              bannerUrl={fallbackBanner}
              loading={idx < 12 ? 'eager' : 'lazy'}
              priority={idx < 6}
              decoding="async"
              skipSmartResolve
              compact
              className="w-full h-full relative"
              imgClassName="w-full h-full object-cover"
            />
            <div className="absolute inset-0 bg-black/35 flex items-center justify-center pointer-events-none">
              <div className="w-7 h-7 rounded-full bg-[#E50914] border border-white/30 flex items-center justify-center shadow-md">
                <Play className="w-3.5 h-3.5 fill-white text-white ml-0.5" />
              </div>
            </div>
          </div>

          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between gap-2 mb-0.5">
              <span className="text-[11.5px] font-bold text-[#ff5a64] tabular-nums">
                S{ep?.seasonNumber || selectedSeason} · E{ep?.episodeNumber || idx + 1}
              </span>
              <span className="text-[10.5px] font-medium text-white/55 tabular-nums shrink-0">
                {ep?.duration || '24m'}
              </span>
            </div>
            <h4 className="text-[13px] font-semibold text-white/95 truncate leading-snug">
              {cleanEpTitle}
            </h4>
          </div>
        </button>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onDownload(ep, cleanEpTitle, epThumb);
          }}
          aria-label={
            isEpDownloading
              ? downloadRecord?.progress && downloadRecord.progress > 0
                ? `Downloading ${cleanEpTitle} (${downloadRecord.progress}%) · tap to pause`
                : `Checking stream for ${cleanEpTitle}`
              : isEpPaused
                ? `Paused ${cleanEpTitle}${downloadRecord?.progress ? ` (${downloadRecord.progress}%)` : ''} · tap to resume`
                : isEpDownloaded
                  ? downloadRecord?.storageMode === 'in_app_stream'
                    ? `${cleanEpTitle} saved in My Downloads (Watch in App)`
                    : `${cleanEpTitle} saved offline in My Downloads`
                  : `Download ${cleanEpTitle}`
          }
          title={
            isEpDownloading
              ? downloadRecord?.progress && downloadRecord.progress > 0
                ? `Downloading ${downloadRecord.progress}% · Tap to Pause`
                : 'Checking active server stream...'
              : isEpPaused
                ? `Paused${downloadRecord?.progress ? ` ${downloadRecord.progress}%` : ''} · Tap to Resume`
                : isEpDownloaded
                  ? downloadRecord?.storageMode === 'in_app_stream'
                    ? 'Saved in My Downloads (Watch in App)'
                    : 'Saved Offline in My Downloads'
                  : 'Download Episode'
          }
          className={`w-9 h-9 rounded-full ios-detail-glass-btn flex items-center justify-center shrink-0 cursor-pointer touch-manipulation ${
            isEpDownloading
              ? 'text-sky-300 ring-1 ring-sky-400/50'
              : isEpPaused
                ? 'text-amber-300 ring-1 ring-amber-400/50'
                : isEpDownloaded
                  ? downloadRecord?.storageMode === 'in_app_stream'
                    ? 'text-sky-300 ring-1 ring-sky-400/45'
                    : 'text-emerald-300 ring-1 ring-emerald-400/45'
                  : 'text-white/90 hover:text-white'
          }`}
        >
          {isEpDownloading ? (
            downloadRecord?.progress && downloadRecord.progress > 0 ? (
              <span className="text-[9.5px] font-bold tabular-nums">{downloadRecord.progress}%</span>
            ) : (
              <span className="inline-block w-3.5 h-3.5 rounded-full border-2 border-sky-300 border-t-transparent anivora-gpu-spinner" />
            )
          ) : isEpPaused ? (
            <Pause className="w-3.5 h-3.5 text-amber-300" strokeWidth={2.2} />
          ) : isEpDownloaded ? (
            <Check
              className={`w-4 h-4 ${
                downloadRecord?.storageMode === 'in_app_stream' ? 'text-sky-300' : 'text-emerald-300'
              }`}
              strokeWidth={2.2}
            />
          ) : (
            <Download className="w-4 h-4" strokeWidth={1.9} />
          )}
        </button>
      </div>
    );
  }
);
DetailEpisodeRow.displayName = 'DetailEpisodeRow';

interface DetailSimilarCardProps {
  simItem: Anime;
  idx?: number;
  onSelect: (simItem: Anime, cleanSimTitle: string) => void;
}

const DetailSimilarCard = React.memo<DetailSimilarCardProps>(({ simItem, idx = 0, onSelect }) => {
  const cleanSimTitle = cleanDisplayTitle(simItem?.title || simItem?.originalTitle || simItem?.id);
  const isTopVisible = idx < 6;
  const isNearbyVisible = idx < 12;
  const numericRating = Number(simItem.rating || 0);
  const metaRight = simItem.type || 'Title';
  return (
    <button
      type="button"
      onPointerDown={() => {
        prewarmAnimeCardOnTouch(simItem);
        prewarmTmdbCredits(cleanSimTitle, inferIsMovieForCredits(simItem), simItem.tmdbId, { background: true });
      }}
      onClick={() => onSelect(simItem, cleanSimTitle)}
      aria-label={cleanSimTitle}
      title={cleanSimTitle}
      className="ios-spring-press flex flex-col text-left group cursor-pointer touch-manipulation select-none"
    >
      <div
        style={{ aspectRatio: '2 / 3' }}
        className="pointer-events-none relative w-full aspect-[2/3] shrink-0 rounded-[14px] overflow-hidden bg-[#14151a] border border-white/[0.11] group-hover:border-white/30 shadow-[0_10px_22px_-10px_rgba(0,0,0,0.8)]"
      >
        <PosterArtwork
          id={simItem.id}
          title={cleanSimTitle}
          posterUrl={simItem.posterUrl}
          posterPath={(simItem as any)?.poster_path}
          size="w342"
          releaseYear={simItem.releaseYear}
          mediaType={simItem.type}
          loading={isNearbyVisible ? 'eager' : 'lazy'}
          priority={isTopVisible}
          decoding="async"
          className="absolute inset-0 w-full h-full"
          imgClassName="w-full h-full object-cover"
        />
        {numericRating > 0 && (
          <span
            aria-label={`Rated ${numericRating.toFixed(1)}`}
            className="pointer-events-none absolute top-1.5 right-1.5 z-10 inline-flex items-center gap-[3px] px-1.5 py-[3px] rounded-[7px] bg-black/78 border border-white/[0.12] text-[10px] font-bold text-white leading-none tabular-nums shadow-[0_2px_8px_rgba(0,0,0,0.55)]"
          >
            <Star className="w-2.5 h-2.5 fill-amber-400 text-amber-400 shrink-0" strokeWidth={2} />
            <span>{numericRating.toFixed(1)}</span>
          </span>
        )}
      </div>
      <div className="pointer-events-none mt-1.5 px-0.5 flex flex-col gap-[2px] shrink-0 w-full">
        <span className="block text-[11.5px] font-semibold text-white leading-[16px] h-[16px] truncate tracking-[-0.015em]">
          {cleanSimTitle}
        </span>
        <div className="flex items-center justify-between gap-1 text-[10px] font-medium text-neutral-400 tabular-nums leading-[14px] h-[14px]">
          <span className="truncate">{simItem.releaseYear || metaRight}</span>
          {simItem.releaseYear ? <span className="shrink-0 truncate max-w-[58%]">{metaRight}</span> : null}
        </div>
      </div>
    </button>
  );
});
DetailSimilarCard.displayName = 'DetailSimilarCard';

interface DetailBackdropLayerProps {
  backdropImageUrl: string;
  fallbackPosterUrl?: string;
  primaryRgb: string;
  secondaryRgb: string;
}

const normalizeDetailBackdropSrc = (rawUrl?: string): string => {
  let cleaned = String(rawUrl || '').trim();
  if (!cleaned || cleaned === 'null' || cleaned === 'undefined') return '';
  if (cleaned.startsWith('//')) {
    cleaned = `https:${cleaned}`;
  } else if (cleaned.startsWith('/')) {
    return `https://image.tmdb.org/t/p/w780${cleaned}`;
  } else {
    cleaned = cleaned.replace(/^http:\/\//i, 'https://');
  }
  return cleaned.replace(
    /\/t\/p\/(?:w185|w300|w342|w500|w1280|original)\//i,
    '/t/p/w780/'
  );
};

const DetailBackdropLayer = React.memo<DetailBackdropLayerProps>(
  ({ backdropImageUrl, fallbackPosterUrl, primaryRgb, secondaryRgb }) => {
    const primarySrc = normalizeDetailBackdropSrc(backdropImageUrl);
    const fallbackSrc = normalizeDetailBackdropSrc(fallbackPosterUrl);
    const candidatesKey = `${primarySrc}|${fallbackSrc}`;
    const [useFallback, setUseFallback] = useState(false);
    const [imgFailed, setImgFailed] = useState(false);

    useEffect(() => {
      setUseFallback(false);
      setImgFailed(false);
    }, [candidatesKey]);

    const resolvedSrc =
      imgFailed
        ? ''
        : useFallback && fallbackSrc && fallbackSrc !== primarySrc
          ? fallbackSrc
          : primarySrc || fallbackSrc;

    return (
      <div
        aria-hidden="true"
        style={{ transform: 'translate3d(0, 0, 0)', contain: 'strict' }}
        className="pointer-events-none absolute inset-0 overflow-hidden z-0 bg-[#07080c]"
      >
        {resolvedSrc && (
          <img
            src={resolvedSrc}
            alt=""
            loading="eager"
            decoding="async"
            referrerPolicy="no-referrer"
            onLoad={() => rememberExternalLoadedArtworkUrl(resolvedSrc)}
            onError={() => {
              if (!useFallback && fallbackSrc && fallbackSrc !== resolvedSrc) {
                setUseFallback(true);
              } else {
                setImgFailed(true);
              }
            }}
            className="detail-backdrop-enter w-full h-full object-cover object-[50%_18%] opacity-[0.40] transform-gpu"
          />
        )}
        {/* Subtle Dynamic Poster Color Harmony (Static GPU gradient — zero live full-screen backdrop-filter scroll cost) */}
        <div
          className="absolute inset-0"
          style={{
            background: `radial-gradient(115% 58% at 50% 18%, rgba(${primaryRgb}, 0.20) 0%, rgba(${secondaryRgb}, 0.10) 44%, rgba(7, 8, 12, 0.28) 100%)`,
          }}
        />
        {/* Balanced Apple TV+ Dark Gradient Scrim for Crisp Text & Button Contrast */}
        <div
          className="absolute inset-0"
          style={{
            background:
              'linear-gradient(180deg, rgba(7,8,12,0.34) 0%, rgba(7,8,12,0.16) 22%, rgba(7,8,12,0.44) 46%, rgba(7,8,12,0.82) 66%, rgba(7,8,12,0.95) 84%, #07080c 100%)',
          }}
        />
      </div>
    );
  }
);
DetailBackdropLayer.displayName = 'DetailBackdropLayer';

interface SameMovieShowcaseCard {
  url: string;
  objectPosition: string;
}

interface DetailHeroHeaderProps {
  posterKey: string;
  displayTitle: string;
  posterUrl: string;
  posterPath?: string;
  bannerUrl: string;
  leftCard: SameMovieShowcaseCard;
  rightCard: SameMovieShowcaseCard;
  formattedYear: string | number;
  formattedDuration: string;
  formattedRating: string;
  formattedViewsCount: string;
  formattedDownloadsCount: string;
  mediaType?: Anime['type'];
  typeBadgeLabel: string;
  playAriaLabel: string;
  primaryRgb: string;
  trailerYoutubeId?: string | null;
  trailerUrl?: string | null;
  onWatch: () => void;
}

const normalizeFastSideCardUrl = (rawUrl?: string): string => {
  let cleaned = String(rawUrl || '').trim();
  if (!cleaned || cleaned === 'null' || cleaned === 'undefined') return '';
  if (cleaned.startsWith('//')) {
    cleaned = `https:${cleaned}`;
  } else if (cleaned.startsWith('/')) {
    cleaned = `https://image.tmdb.org/t/p/w342${cleaned}`;
  } else {
    cleaned = cleaned.replace(/^http:\/\//i, 'https://');
  }
  if (cleaned.includes('image.tmdb.org/t/p/')) {
    return cleaned.replace(/\/t\/p\/(?:w500|w780|w1280|original)\//i, '/t/p/w342/');
  }
  return cleaned;
};

const DetailSideCardImage = React.memo<{
  url: string;
  fallbackUrl: string;
  objectPosition: string;
}>(({ url, fallbackUrl, objectPosition }) => {
  const fastSrc = normalizeFastSideCardUrl(url);
  const fastFallback = normalizeFastSideCardUrl(fallbackUrl);
  const sourceKey = `${fastSrc}|${fastFallback}`;
  const [useFallback, setUseFallback] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setUseFallback(false);
    setImgFailed(false);
  }, [sourceKey]);

  const activeSrc =
    imgFailed
      ? ''
      : useFallback && fastFallback && fastFallback !== fastSrc
        ? fastFallback
        : fastSrc || fastFallback;

  const initialCached = Boolean(activeSrc && isPosterUrlCached(activeSrc));
  const [loadedSrc, setLoadedSrc] = useState<string>(() => (initialCached ? activeSrc : ''));
  const imgRef = useRef<HTMLImageElement | null>(null);
  const isLoaded = Boolean(activeSrc && (isPosterUrlCached(activeSrc) || loadedSrc === activeSrc));

  useLayoutEffect(() => {
    if (!activeSrc) return;
    if (isPosterUrlCached(activeSrc)) {
      setLoadedSrc(activeSrc);
      return;
    }
    const el = imgRef.current;
    if (el && el.complete) {
      if (el.naturalWidth > 0) {
        rememberExternalLoadedArtworkUrl(activeSrc);
        setLoadedSrc(activeSrc);
      } else if (!useFallback && fastFallback && fastFallback !== activeSrc) {
        setUseFallback(true);
      } else {
        setImgFailed(true);
      }
    }
  }, [activeSrc, useFallback, fastFallback]);

  useEffect(() => {
    if (!activeSrc || isLoaded || imgFailed) return;
    const timer = window.setTimeout(() => {
      const el = imgRef.current;
      if (el && el.complete && el.naturalWidth > 0) {
        rememberExternalLoadedArtworkUrl(activeSrc);
        setLoadedSrc(activeSrc);
      } else if (!useFallback && fastFallback && fastFallback !== activeSrc) {
        setUseFallback(true);
      } else {
        setImgFailed(true);
      }
    }, 1400);
    return () => window.clearTimeout(timer);
  }, [activeSrc, isLoaded, imgFailed, useFallback, fastFallback]);

  if (!activeSrc) return null;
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
        src={activeSrc}
        alt=""
        loading="eager"
        decoding="async"
        referrerPolicy="no-referrer"
        style={{ objectPosition }}
        onLoad={() => {
          rememberExternalLoadedArtworkUrl(activeSrc);
          setLoadedSrc(activeSrc);
        }}
        onError={() => {
          if (!useFallback && fastFallback && fastFallback !== activeSrc) {
            setUseFallback(true);
          } else {
            setImgFailed(true);
          }
        }}
        className={`relative z-[1] w-full h-full object-cover transform-gpu ${
          initialCached
            ? 'opacity-100'
            : isLoaded
              ? 'transition-opacity duration-200 ease-out opacity-100'
              : 'opacity-0'
        }`}
      />
    </>
  );
});
DetailSideCardImage.displayName = 'DetailSideCardImage';

const DetailSideCardTrailer = React.memo<{
  trailerYoutubeId?: string | null;
  trailerUrl?: string | null;
  cardUrl: string;
  fallbackUrl: string;
  objectPosition: string;
  side: 'left' | 'right';
}>(({ cardUrl, fallbackUrl, objectPosition, side }) => {
  return (
    <div className="relative w-full h-full rounded-[20px] overflow-hidden bg-black/75">
      {/* 1. Underlying Static Poster / Artwork */}
      <DetailSideCardImage
        url={cardUrl}
        fallbackUrl={fallbackUrl}
        objectPosition={objectPosition}
      />

      {/* 2. iOS Specular Depth & Shading Gradients (Preserving 3D Bezel Lighting) */}
      <div
        className="pointer-events-none absolute inset-0 z-10"
        style={{
          background:
            side === 'left'
              ? 'linear-gradient(90deg, rgba(6, 7, 11, 0.44) 0%, rgba(6, 7, 11, 0.08) 54%, rgba(6, 7, 11, 0.38) 100%)'
              : 'linear-gradient(270deg, rgba(6, 7, 11, 0.44) 0%, rgba(6, 7, 11, 0.08) 54%, rgba(6, 7, 11, 0.38) 100%)',
        }}
      />
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-1/3 z-10"
        style={{
          background:
            'linear-gradient(180deg, rgba(255, 255, 255, 0.16) 0%, rgba(255, 255, 255, 0) 100%)',
        }}
      />
    </div>
  );
});
DetailSideCardTrailer.displayName = 'DetailSideCardTrailer';

const DetailHeroHeader = React.memo<DetailHeroHeaderProps>(
  ({
    posterKey,
    displayTitle,
    posterUrl,
    posterPath,
    bannerUrl,
    leftCard,
    rightCard,
    formattedYear,
    formattedDuration,
    formattedRating,
    formattedViewsCount,
    formattedDownloadsCount,
    mediaType,
    typeBadgeLabel,
    playAriaLabel,
    primaryRgb,
    trailerYoutubeId,
    trailerUrl,
    onWatch,
  }) => {
    const fallbackSameMovieUrl = bannerUrl || posterUrl;

    return (
      <div className="relative w-full pt-[calc(3.9rem+env(safe-area-inset-top,0px))] pb-3.5 px-4 overflow-x-clip shrink-0">
        <div className="relative z-10 flex flex-col items-center">
          {/* Enlarged 3D iPhone / Apple TV+ 3-Card Showcase (Strictly 100% Same Selected Movie Artwork + Muted Trailer Sides) */}
          <div className="detail-triptych-stage relative flex items-center justify-center w-full max-w-[404px] sm:max-w-[492px] mx-auto pt-0.5 pb-2">
            {/* Subtle Dynamic Ambient Glow Behind Center Focal Poster */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[290px] sm:w-[360px] h-[250px] sm:h-[300px] rounded-full opacity-55"
              style={{
                background: `radial-gradient(circle at 50% 48%, rgba(${primaryRgb}, 0.36) 0%, rgba(${primaryRgb}, 0.12) 46%, rgba(0, 0, 0, 0) 74%)`,
              }}
            />

            {/* Left 3D Recessed Flanking Card with Live Muted Trailer Preview */}
            <div
              aria-hidden="true"
              className="detail-triptych-left detail-triptych-side-frame relative z-10 w-[144px] sm:w-[172px] aspect-[2/3] -mr-[46px] sm:-mr-[54px] rounded-[23px] p-[3px] shrink-0 select-none pointer-events-none"
            >
              <DetailSideCardTrailer
                trailerYoutubeId={trailerYoutubeId}
                trailerUrl={trailerUrl}
                cardUrl={leftCard.url}
                fallbackUrl={fallbackSameMovieUrl}
                objectPosition={leftCard.objectPosition}
                side="left"
              />
            </div>

            {/* Center Focal 3D Movie Poster Frame (iPhone Glass Bezel + Specular Red Play FAB) */}
            <div
              className="detail-triptych-center detail-triptych-center-frame relative z-20 w-[186px] sm:w-[218px] aspect-[2/3] rounded-[25px] p-[2.5px] shrink-0"
              style={{
                boxShadow: `0 30px 64px rgba(0, 0, 0, 0.88), 0 14px 40px rgba(${primaryRgb}, 0.36), inset 0 1px 0 rgba(255, 255, 255, 0.50)`,
              }}
            >
              <div className="relative w-full h-full rounded-[22.5px] overflow-hidden bg-black/55">
                <PosterArtwork
                  id={posterKey}
                  title={displayTitle}
                  posterUrl={posterUrl}
                  posterPath={posterPath}
                  bannerUrl={bannerUrl}
                  variant="poster"
                  size="w500"
                  loading="eager"
                  decoding="async"
                  priority={true}
                  releaseYear={formattedYear}
                  mediaType={mediaType}
                  className="w-full h-full relative"
                  imgClassName="w-full h-full object-cover"
                />
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 rounded-[22.5px] ring-1 ring-inset ring-white/22"
                />
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 top-0 h-16"
                  style={{
                    background:
                      'linear-gradient(180deg, rgba(255, 255, 255, 0.15) 0%, rgba(255, 255, 255, 0) 100%)',
                  }}
                />

                <button
                  type="button"
                  onClick={onWatch}
                  aria-label={playAriaLabel}
                  className="ios-spring-press absolute bottom-2.5 right-2.5 z-20 w-11 h-11 rounded-full bg-[#E50914] hover:bg-[#ff1d28] border border-white/40 flex items-center justify-center text-white cursor-pointer touch-manipulation"
                  style={{
                    boxShadow:
                      '0 8px 20px rgba(229, 9, 20, 0.52), 0 4px 12px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.42)',
                  }}
                >
                  <Play className="w-[18px] h-[18px] fill-white text-white ml-0.5" />
                </button>
              </div>
            </div>

            {/* Right 3D Recessed Flanking Card with Live Muted Trailer Preview */}
            <div
              aria-hidden="true"
              className="detail-triptych-right detail-triptych-side-frame relative z-10 w-[144px] sm:w-[172px] aspect-[2/3] -ml-[46px] sm:-ml-[54px] rounded-[23px] p-[3px] shrink-0 select-none pointer-events-none"
            >
              <DetailSideCardTrailer
                trailerYoutubeId={trailerYoutubeId}
                trailerUrl={trailerUrl}
                cardUrl={rightCard.url}
                fallbackUrl={fallbackSameMovieUrl}
                objectPosition={rightCard.objectPosition}
                side="right"
              />
            </div>
          </div>

        {/* Display Title */}
        <h1 className="mt-4 text-[23px] sm:text-[28px] font-bold tracking-[-0.025em] leading-[1.12] text-white text-center drop-shadow-[0_4px_16px_rgba(0,0,0,0.85)] text-balance max-w-[336px] sm:max-w-md">
          {displayTitle}
        </h1>

        {/* Clean Single-Row Metadata Strip: Movie · Year · Duration · FREE · HD */}
        <div className="mt-2.5 flex items-center justify-center flex-wrap gap-1.5 text-xs">
          <span className="px-2.5 py-[3px] rounded-full ios-detail-glass-pill text-[10.5px] font-semibold tracking-wide text-white/95 whitespace-nowrap">
            {typeBadgeLabel}
          </span>
          <span className="px-1 text-[12px] font-medium text-white/85 tabular-nums whitespace-nowrap">
            {formattedYear}
            <span className="mx-1.5 text-white/35">·</span>
            {formattedDuration}
          </span>
          <span className="px-2.5 py-[3px] rounded-full bg-emerald-500/20 border border-emerald-400/35 text-emerald-200 text-[10px] font-bold uppercase tracking-wider whitespace-nowrap">
            FREE
          </span>
          <span className="px-2 py-[3px] rounded-full ios-detail-glass-pill text-white/95 text-[10px] font-bold tracking-wider whitespace-nowrap">
            HD
          </span>
        </div>

        {/* Unified Flagship Translucent Stats Capsule: Rating | Views | Downloads */}
        <div className="mt-3 inline-flex items-center rounded-full ios-detail-glass-pill px-1 py-1 divide-x divide-white/[0.12] max-w-full">
          <span className="px-2.5 inline-flex items-center gap-1 text-amber-200 text-[11.5px] font-bold tabular-nums whitespace-nowrap">
            <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400 shrink-0" />
            <span>{formattedRating}</span>
          </span>

          <span className="px-2.5 inline-flex items-center gap-1 text-white/95 text-[11.5px] font-semibold tabular-nums whitespace-nowrap">
            <Eye className="w-3.5 h-3.5 text-sky-300 shrink-0" />
            <span>{formattedViewsCount}</span>
            <span className="text-[10px] font-medium text-white/60">Views</span>
          </span>

          <span className="px-2.5 inline-flex items-center gap-1 text-white/95 text-[11.5px] font-semibold tabular-nums whitespace-nowrap">
            <Download className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
            <span>{formattedDownloadsCount}</span>
            <span className="text-[10px] font-medium text-white/60">Downloads</span>
          </span>
        </div>
      </div>
    </div>
    );
  }
);
DetailHeroHeader.displayName = 'DetailHeroHeader';

const unwrapWsrvProxyUrl = (rawUrl: string): string => {
  try {
    if (!rawUrl.includes('wsrv.nl')) return '';
    const parsed = new URL(rawUrl);
    const inner = parsed.searchParams.get('url');
    if (inner && inner.startsWith('http')) return inner.replace(/^http:\/\//i, 'https://');
  } catch {
    // ignore URL parse error
  }
  return '';
};

const resolvedCastAvatarUrlCache = new Map<string, string>();
const failedCastAvatarUrlSet = new Set<string>();

const normalizeCastAvatarSrc = (rawUrl?: string): string => {
  const cleaned = String(rawUrl || '').trim();
  if (!cleaned || !isRealCastPhotoUrl(cleaned)) return '';
  if (cleaned.startsWith('/') && !cleaned.startsWith('//')) {
    return `https://image.tmdb.org/t/p/w185${cleaned}`;
  }
  if (cleaned.includes('wsrv.nl')) {
    const unwrapped = unwrapWsrvProxyUrl(cleaned);
    if (unwrapped) return unwrapped;
  }
  if (cleaned.includes('image.tmdb.org/t/p/')) {
    return cleaned.replace(/\/t\/p\/(?:w342|w500|w780|w1280|original)\//i, '/t/p/w185/');
  }
  return cleaned.replace(/^http:\/\//i, 'https://');
};

const buildCastAvatarCandidateUrls = (rawUrl?: string): string[] => {
  const primary = normalizeCastAvatarSrc(rawUrl);
  if (!primary) return [];

  const candidates: string[] = [];
  const pushUnique = (u?: string) => {
    if (!u || failedCastAvatarUrlSet.has(u)) return;
    if (!candidates.includes(u)) candidates.push(u);
  };

  const cachedWinner = resolvedCastAvatarUrlCache.get(primary);
  if (cachedWinner) {
    pushUnique(cachedWinner);
  }

  pushUnique(primary);

  const tmdbMatch = primary.match(
    /(?:image\.tmdb\.org|media\.themoviedb\.org)\/t\/p\/[^/]+(\/[A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp))$/i
  );
  if (tmdbMatch?.[1]) {
    const path = tmdbMatch[1];
    pushUnique(`https://image.tmdb.org/t/p/w185${path}`);
    pushUnique(`https://media.themoviedb.org/t/p/w185${path}`);
    const resolvedProxy = resolveBackendApiUrl(`/api/tmdb/profile?path=${encodeURIComponent(path)}`);
    if (!isNativeCapacitorApk() && resolvedProxy.startsWith('http')) {
      pushUnique(resolvedProxy);
    }
  } else {
    if (primary.includes('cdn.myanimelist.net') && /\.webp(?:\?.*)?$/i.test(primary)) {
      pushUnique(primary.replace(/\.webp(\?.*)?$/i, '.jpg$1'));
    } else if (primary.includes('cdn.myanimelist.net') && /\.jpe?g(?:\?.*)?$/i.test(primary)) {
      pushUnique(primary.replace(/\.jpe?g(\?.*)?$/i, '.webp$1'));
    }
  }

  return candidates.slice(0, 3);
};

const rememberResolvedCastAvatar = (primaryKey: string, loadedUrl: string) => {
  if (!primaryKey || !loadedUrl) return;
  if (resolvedCastAvatarUrlCache.size > 500) {
    const first = resolvedCastAvatarUrlCache.keys().next().value;
    if (first) resolvedCastAvatarUrlCache.delete(first);
  }
  resolvedCastAvatarUrlCache.set(primaryKey, loadedUrl);
};

const rememberFailedCastAvatar = (url: string) => {
  if (!url) return;
  if (failedCastAvatarUrlSet.size > 500) {
    const first = failedCastAvatarUrlSet.values().next().value;
    if (first) failedCastAvatarUrlSet.delete(first);
  }
  failedCastAvatarUrlSet.add(url);
};

const prewarmedCastAvatarSet = new Set<string>();
const prewarmCastAvatarUrls = (profiles: Array<{ photoUrl?: string }>, limit = 20) => {
  if (typeof window === 'undefined' || typeof Image === 'undefined' || !profiles?.length) return;
  let queued = 0;
  for (const profile of profiles) {
    if (queued >= limit) break;
    const primaryKey = normalizeCastAvatarSrc(profile?.photoUrl);
    if (!primaryKey || resolvedCastAvatarUrlCache.has(primaryKey) || prewarmedCastAvatarSet.has(primaryKey)) {
      continue;
    }
    const candidates = buildCastAvatarCandidateUrls(profile?.photoUrl);
    const target = candidates[0];
    if (!target) continue;
    prewarmedCastAvatarSet.add(primaryKey);
    if (prewarmedCastAvatarSet.size > 500) {
      const oldest = prewarmedCastAvatarSet.values().next().value;
      if (oldest) prewarmedCastAvatarSet.delete(oldest);
    }
    queued += 1;
    try {
      const img = new Image();
      img.decoding = 'async';
      img.fetchPriority = queued <= 10 ? 'high' : 'auto';
      img.referrerPolicy = 'no-referrer';
      img.onload = () => {
        rememberExternalLoadedArtworkUrl(target);
        rememberResolvedCastAvatar(primaryKey, target);
      };
      img.onerror = () => {
        rememberFailedCastAvatar(target);
        const backup = candidates[1];
        if (backup && backup !== target) {
          const retryImg = new Image();
          retryImg.decoding = 'async';
          retryImg.referrerPolicy = 'no-referrer';
          retryImg.onload = () => {
            rememberExternalLoadedArtworkUrl(backup);
            rememberResolvedCastAvatar(primaryKey, backup);
          };
          retryImg.src = backup;
        }
      };
      img.src = target;
    } catch {
      // ignore prewarm failures
    }
  }
};

const CAST_INITIALS_GRADIENTS = [
  'from-[#3b2533] via-[#241926] to-[#14131c]',
  'from-[#243347] via-[#1a2232] to-[#12151f]',
  'from-[#253b36] via-[#192826] to-[#11191a]',
  'from-[#3b3222] via-[#262019] to-[#161412]',
  'from-[#312647] via-[#211b32] to-[#14121f]',
  'from-[#3c2727] via-[#261a1c] to-[#161216]',
];

const pickCastGradient = (name: string): string => {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  return CAST_INITIALS_GRADIENTS[Math.abs(hash) % CAST_INITIALS_GRADIENTS.length];
};

const CastAvatarImage = React.memo<{
  photoUrl?: string;
  name: string;
  sizeClass: string;
  pixelSize?: number;
  borderClass: string;
  initialsTextClass?: string;
  eager?: boolean;
  style?: React.CSSProperties;
}>(({ photoUrl, name, sizeClass, pixelSize = 54, borderClass, initialsTextClass = 'text-xs', eager = true, style }) => {
  const primaryKey = normalizeCastAvatarSrc(photoUrl);
  const candidates = useMemo(() => buildCastAvatarCandidateUrls(photoUrl), [photoUrl]);
  const [attemptIdx, setAttemptIdx] = useState<number>(0);
  const activeSrc = attemptIdx < candidates.length ? candidates[attemptIdx] : '';
  const isAlreadyCached = Boolean(
    activeSrc &&
      ((primaryKey && resolvedCastAvatarUrlCache.get(primaryKey) === activeSrc) ||
        isPosterUrlCached(activeSrc))
  );
  const [isImgLoaded, setIsImgLoaded] = useState<boolean>(() => isAlreadyCached);
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    setAttemptIdx(0);
  }, [primaryKey]);

  useEffect(() => {
    const cached = Boolean(
      activeSrc &&
        ((primaryKey && resolvedCastAvatarUrlCache.get(primaryKey) === activeSrc) ||
          isPosterUrlCached(activeSrc))
    );
    if (cached && primaryKey && activeSrc) {
      rememberResolvedCastAvatar(primaryKey, activeSrc);
    }
    setIsImgLoaded(cached);
  }, [activeSrc, primaryKey]);

  const hasValidImage = Boolean(activeSrc);

  useLayoutEffect(() => {
    if (!activeSrc) return;
    const el = imgRef.current;
    if (!el || !el.complete) return;
    if (el.naturalWidth > 0) {
      rememberExternalLoadedArtworkUrl(activeSrc);
      rememberResolvedCastAvatar(primaryKey, activeSrc);
      setIsImgLoaded(true);
    } else {
      rememberFailedCastAvatar(activeSrc);
      setAttemptIdx((prev) => prev + 1);
    }
  }, [activeSrc, primaryKey]);

  // Bounded fast stall recovery so a hanging remote portrait never stays stuck
  useEffect(() => {
    if (!activeSrc || isImgLoaded) return;
    const timeoutMs = attemptIdx === 0 ? 1250 : 950;
    const timer = window.setTimeout(() => {
      const el = imgRef.current;
      if (el && el.complete && el.naturalWidth > 0) {
        rememberExternalLoadedArtworkUrl(activeSrc);
        rememberResolvedCastAvatar(primaryKey, activeSrc);
        setIsImgLoaded(true);
      } else {
        rememberFailedCastAvatar(activeSrc);
        setAttemptIdx((prev) => prev + 1);
      }
    }, timeoutMs);
    return () => window.clearTimeout(timer);
  }, [activeSrc, isImgLoaded, attemptIdx, primaryKey]);

  const initials = useMemo(
    () =>
      String(name || '')
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((w) => w[0]?.toUpperCase() || '')
        .join('') || '?',
    [name]
  );

  const fallbackGradient = useMemo(() => pickCastGradient(name || '?'), [name]);

  const boxStyle: React.CSSProperties = useMemo(
    () => ({
      width: pixelSize,
      height: pixelSize,
      minWidth: pixelSize,
      minHeight: pixelSize,
      ...style,
    }),
    [pixelSize, style]
  );

  return (
    <div
      style={boxStyle}
      className={`${sizeClass} relative rounded-full overflow-hidden ${borderClass} bg-gradient-to-br ${fallbackGradient} flex items-center justify-center shrink-0 [contain:layout_style_paint]`}
    >
      {/* Initials sit immediately visible underneath with zero opaque blur/shimmer covering */}
      <span
        className={`${initialsTextClass} relative z-[0] font-bold text-white/90 tracking-tight select-none pointer-events-none`}
      >
        {initials}
      </span>

      {hasValidImage && (
        <img
          ref={imgRef}
          src={activeSrc}
          alt={name}
          width={pixelSize}
          height={pixelSize}
          loading={eager ? 'eager' : 'lazy'}
          decoding="async"
          fetchPriority={eager ? 'high' : 'auto'}
          referrerPolicy="no-referrer"
          draggable={false}
          onLoad={() => {
            rememberExternalLoadedArtworkUrl(activeSrc);
            rememberResolvedCastAvatar(primaryKey, activeSrc);
            setIsImgLoaded(true);
          }}
          onError={() => {
            rememberFailedCastAvatar(activeSrc);
            setIsImgLoaded(false);
            setAttemptIdx((prev) => prev + 1);
          }}
          className={`absolute inset-0 z-[2] w-full h-full object-cover object-top transform-gpu select-none pointer-events-none ${
            isAlreadyCached
              ? 'opacity-100'
              : isImgLoaded
                ? 'transition-opacity duration-100 ease-out opacity-100'
                : 'opacity-0'
          }`}
        />
      )}
    </div>
  );
});
CastAvatarImage.displayName = 'CastAvatarImage';

interface CastMemberSheetRowProps {
  member: WikiCastProfile;
  roleText: string;
  accentBorderClass: string;
  index: number;
  onSelect: (member: WikiCastProfile) => void;
}

const CastMemberSheetRow = React.memo<CastMemberSheetRowProps>(
  ({ member, roleText, accentBorderClass, index, onSelect }) => (
    <button
      type="button"
      onClick={() => onSelect(member)}
      className="ios-spring-press w-full py-2.5 px-1 flex items-center justify-between gap-3 text-left hover:bg-white/[0.04] rounded-xl cursor-pointer min-h-[60px] touch-manipulation"
    >
      <div className="flex items-center gap-3 min-w-0 flex-1">
        <CastAvatarImage
          photoUrl={member.photoUrl}
          name={member.name}
          sizeClass="w-12 h-12"
          pixelSize={48}
          borderClass={accentBorderClass}
          initialsTextClass="text-xs font-black text-neutral-200"
          eager={index < 12}
        />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-white truncate leading-snug">
            {member.name}
          </p>
          <p className="text-xs text-neutral-400 truncate mt-0.5">
            {roleText}
          </p>
        </div>
      </div>
      <ChevronRight className="w-4 h-4 text-neutral-500 shrink-0" />
    </button>
  )
);
CastMemberSheetRow.displayName = 'CastMemberSheetRow';

interface DetailStarringCardProps {
  isLoadingCast: boolean;
  hasCastOrTeam: boolean;
  topStarringProfiles: WikiCastProfile[];
  starringHeading: string;
  starringSubtitle: string;
  onOpenCastSheet: () => void;
}

const DetailStarringCard = React.memo<DetailStarringCardProps>(
  ({
    isLoadingCast,
    hasCastOrTeam,
    topStarringProfiles,
    starringHeading,
    starringSubtitle,
    onOpenCastSheet,
  }) => {
    if (isLoadingCast && !hasCastOrTeam) {
      return (
        <div className="w-full rounded-[18px] ios-detail-glass-card px-3.5 py-2.5 flex items-center justify-between gap-3 h-[62px]">
          <div className="flex items-center gap-3 flex-1 min-w-0">
            <div className="flex items-center -space-x-2.5 shrink-0">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="w-9 h-9 rounded-full ring-2 ring-[#0e1017] ios-frosted-skeleton skeleton-shimmer"
                />
              ))}
            </div>
            <div className="space-y-1.5 flex-1">
              <div className="h-2.5 w-20 rounded bg-[#E50914]/35 skeleton-shimmer" />
              <div className="h-3 w-44 rounded ios-frosted-skeleton skeleton-shimmer" />
            </div>
          </div>
          <div className="w-7 h-7 rounded-full bg-white/[0.06] flex items-center justify-center shrink-0">
            <ChevronRight className="w-4 h-4 text-white/40" />
          </div>
        </div>
      );
    }

    if (!hasCastOrTeam) return null;

    return (
      <button
        type="button"
        onClick={onOpenCastSheet}
        className="ios-spring-press w-full rounded-[18px] ios-detail-glass-card px-3.5 py-2.5 flex items-center justify-between gap-3 cursor-pointer text-left min-h-[62px] touch-manipulation"
      >
        <div className="flex items-center gap-3 min-w-0 flex-1">
          {topStarringProfiles.length > 0 && (
            <div className="flex items-center -space-x-2.5 shrink-0">
              {topStarringProfiles.map((actor, idx) => (
                <CastAvatarImage
                  key={actor.id}
                  photoUrl={actor.photoUrl}
                  name={actor.name}
                  sizeClass="w-9 h-9"
                  pixelSize={36}
                  borderClass="ring-2 ring-[#0e1017] shadow-md"
                  initialsTextClass="text-[10px]"
                  eager={true}
                  style={{ zIndex: 3 - idx }}
                />
              ))}
            </div>
          )}

          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-semibold text-[#ff5a64] tracking-[0.01em] leading-tight">
              {starringHeading}
            </p>
            <p className="text-[13px] font-medium text-white/95 truncate mt-0.5 leading-snug">
              {starringSubtitle}
            </p>
          </div>
        </div>

        <span className="w-7 h-7 rounded-full bg-white/[0.07] border border-white/[0.08] flex items-center justify-center shrink-0">
          <ChevronRight className="w-4 h-4 text-white/75" />
        </span>
      </button>
    );
  }
);
DetailStarringCard.displayName = 'DetailStarringCard';

interface DetailCastCarouselProps {
  isLoadingCast: boolean;
  isAnime: boolean;
  displayTitle: string;
  castProfiles: WikiCastProfile[];
  teamProfiles: WikiCastProfile[];
  onSelectMember: (member: WikiCastProfile) => void;
  onOpenAll: () => void;
}

const DetailCastCarousel = React.memo<DetailCastCarouselProps>(
  ({ isLoadingCast, isAnime, castProfiles, teamProfiles, onSelectMember, onOpenAll }) => {
    const displayCards = useMemo(() => {
      const sourceList = castProfiles.length > 0 ? castProfiles : teamProfiles;
      const merged: WikiCastProfile[] = [];
      const seen = new Set<string>();
      for (const m of sourceList) {
        if (!m || !m.name) continue;
        const key = m.name.trim().toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        merged.push(m);
      }
      // Show members with real TMDB/MAL portrait photos first so cards look rich and authentic
      const withPhotos = merged.filter((m) => isRealCastPhotoUrl(m.photoUrl));
      const withoutPhotos = merged.filter((m) => !isRealCastPhotoUrl(m.photoUrl));
      return [...withPhotos, ...withoutPhotos].slice(0, 16);
    }, [castProfiles, teamProfiles]);

    useEffect(() => {
      if (displayCards.length > 0) {
        prewarmCastAvatarUrls(displayCards, 12);
      }
    }, [displayCards]);

    if (!isLoadingCast && displayCards.length === 0) return null;

    return (
      <section aria-label={isAnime ? 'Characters & Voice Cast' : 'Cast & Characters'} className="space-y-1.5">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="w-[3px] h-3.5 rounded-full bg-[#E50914] shrink-0" />
            <h2 className="text-[12px] font-bold text-white/95 tracking-tight truncate">
              {isAnime ? 'Characters & Cast' : 'Cast & Characters'}
            </h2>
            {displayCards.length > 0 && (
              <span className="text-[10.5px] font-semibold text-white/50 tabular-nums shrink-0">
                {displayCards.length}
              </span>
            )}
          </div>
          {displayCards.length > 0 && (
            <button
              type="button"
              onClick={onOpenAll}
              className="text-[10.5px] font-semibold text-white/70 hover:text-white flex items-center gap-0.5 cursor-pointer shrink-0 touch-manipulation"
            >
              <span>See All</span>
              <ChevronRight className="w-3 h-3" />
            </button>
          )}
        </div>

        {isLoadingCast && displayCards.length === 0 ? (
          <div className="flex items-stretch gap-2.5 overflow-x-auto no-scrollbar pb-1" aria-hidden="true">
            {[0, 1, 2, 3, 4].map((idx) => (
              <div
                key={idx}
                className="w-[94px] min-h-[116px] shrink-0 rounded-[16px] ios-detail-glass-card px-2 pt-2.5 pb-2.5 flex flex-col items-center justify-between gap-1.5"
              >
                <div className="w-[54px] h-[54px] rounded-full ios-frosted-skeleton skeleton-shimmer" />
                <div className="w-full flex flex-col items-center gap-1.5 pb-0.5">
                  <div className="h-2.5 w-14 rounded-full ios-frosted-skeleton skeleton-shimmer" />
                  <div className="h-2 w-11 rounded-full ios-frosted-skeleton skeleton-shimmer opacity-80" />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="scroll-x-touch flex items-stretch gap-2.5 overflow-x-auto no-scrollbar pb-1">
            {displayCards.map((member, idx) => {
              const rawRole = String(member.role || '').trim();
              const cleanRole = rawRole
                ? rawRole
                    .replace(/^as\s+/i, '')
                    .replace(/^(?:main|supporting|voice)\s*[•·|-]\s*/i, '')
                    .replace(/\s*\(voice\)\s*/gi, '')
                    .split(/\s*\/\s*/)[0]
                    .trim() || (isAnime ? 'Character' : 'Cast')
                : isAnime
                  ? 'Character'
                  : 'Cast';
              return (
                <button
                  key={`cast-card-${member.id}`}
                  type="button"
                  onClick={() => onSelectMember(member)}
                  className="ios-spring-press w-[94px] min-h-[116px] shrink-0 rounded-[16px] ios-detail-glass-card px-2 pt-2.5 pb-2.5 flex flex-col items-center justify-between text-center gap-1.5 cursor-pointer touch-manipulation hover:bg-white/[0.08] transition-colors"
                >
                  <CastAvatarImage
                    photoUrl={member.photoUrl}
                    name={member.name}
                    sizeClass="w-[54px] h-[54px]"
                    pixelSize={54}
                    borderClass="ring-1 ring-white/25 shadow-md"
                    initialsTextClass="text-[11.5px] font-bold text-white/90"
                    eager={idx < 16}
                  />
                  <div className="w-full min-w-0 flex flex-col items-center justify-center gap-0.5 pb-0.5">
                    <p className="w-full text-[11px] font-semibold text-white leading-[1.35] truncate px-0.5">
                      {member.name}
                    </p>
                    <p className="w-full text-[10px] font-medium text-white/70 leading-[1.35] truncate px-0.5">
                      {cleanRole}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>
    );
  }
);
DetailCastCarousel.displayName = 'DetailCastCarousel';

interface DetailCreatorsSectionProps {
  isLoadingCast: boolean;
  teamProfiles: WikiCastProfile[];
  studiosList: string[];
  onSelectMember: (member: WikiCastProfile) => void;
}

const DetailCreatorsSection = React.memo<DetailCreatorsSectionProps>(
  ({ isLoadingCast, teamProfiles, studiosList, onSelectMember }) => {
    const creatorCards = useMemo(() => {
      const unique: WikiCastProfile[] = [];
      const seen = new Set<string>();
      for (const member of teamProfiles) {
        if (!member?.name) continue;
        const key = member.name.trim().toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        unique.push(member);
      }
      const withPhotos = unique.filter((m) => isRealCastPhotoUrl(m.photoUrl));
      const withoutPhotos = unique.filter((m) => !isRealCastPhotoUrl(m.photoUrl));
      return [...withPhotos, ...withoutPhotos].slice(0, 10);
    }, [teamProfiles]);

    useEffect(() => {
      if (creatorCards.length > 0) {
        prewarmCastAvatarUrls(creatorCards, 8);
      }
    }, [creatorCards]);

    if (!isLoadingCast && creatorCards.length === 0 && studiosList.length === 0) {
      return null;
    }

    return (
      <section aria-label="Creators & Directors" className="space-y-1.5">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="w-[3px] h-3.5 rounded-full bg-amber-400 shrink-0" />
            <h2 className="text-[12px] font-bold text-white/95 tracking-tight truncate">
              Creators &amp; Directors
            </h2>
            {creatorCards.length > 0 && (
              <span className="text-[10.5px] font-semibold text-white/50 tabular-nums shrink-0">
                {creatorCards.length}
              </span>
            )}
          </div>
          {studiosList.length > 0 && (
            <span className="text-[10px] font-semibold text-white/55 truncate max-w-[160px]">
              {studiosList[0]}
            </span>
          )}
        </div>

        {isLoadingCast && creatorCards.length === 0 ? (
          <div className="flex items-stretch gap-2.5 overflow-x-auto no-scrollbar pb-1" aria-hidden="true">
            {[0, 1, 2, 3].map((idx) => (
              <div
                key={`creator-skel-${idx}`}
                className="min-w-[152px] h-[58px] shrink-0 rounded-[15px] ios-detail-glass-card px-2.5 py-2 flex items-center gap-2.5"
              >
                <div className="w-10 h-10 rounded-full ios-frosted-skeleton skeleton-shimmer shrink-0" />
                <div className="flex-1 min-w-0 space-y-1.5">
                  <div className="h-2.5 w-20 rounded-full ios-frosted-skeleton skeleton-shimmer" />
                  <div className="h-2 w-14 rounded-full ios-frosted-skeleton skeleton-shimmer opacity-80" />
                </div>
              </div>
            ))}
          </div>
        ) : creatorCards.length > 0 ? (
          <div className="scroll-x-touch flex items-stretch gap-2.5 overflow-x-auto no-scrollbar pb-1">
            {creatorCards.map((member, idx) => (
              <button
                key={`creator-card-${member.id}`}
                type="button"
                onClick={() => onSelectMember(member)}
                className="ios-spring-press min-w-[152px] max-w-[196px] h-[58px] shrink-0 rounded-[15px] ios-detail-glass-card px-2.5 py-2 flex items-center gap-2.5 text-left cursor-pointer touch-manipulation hover:bg-white/[0.08] transition-colors"
              >
                <CastAvatarImage
                  photoUrl={member.photoUrl}
                  name={member.name}
                  sizeClass="w-10 h-10"
                  pixelSize={40}
                  borderClass="ring-1 ring-amber-400/50 shadow-sm"
                  initialsTextClass="text-[10.5px] font-bold text-white/90"
                  eager={idx < 6}
                />
                <div className="min-w-0 flex-1">
                  <p className="text-[11px] font-semibold text-white truncate leading-tight">
                    {member.name}
                  </p>
                  <p className="text-[10px] font-medium text-amber-300/85 truncate mt-0.5 leading-tight">
                    {member.role || 'Creator'}
                  </p>
                </div>
              </button>
            ))}
          </div>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {studiosList.slice(0, 6).map((studio) => (
              <span
                key={`detail-studio-${studio}`}
                className="px-2.5 py-1 rounded-lg ios-detail-glass-card text-[11px] font-semibold text-white/85"
              >
                {studio}
              </span>
            ))}
          </div>
        )}
      </section>
    );
  }
);
DetailCreatorsSection.displayName = 'DetailCreatorsSection';

interface DetailActionDockProps {
  watchLabel: string;
  myListLabel: string;
  savedLabel: string;
  trailerLabel: string;
  shareLabel: string;
  isWatchlisted: boolean;
  isLiked: boolean;
  likeCount: number;
  downloadStatus?: OfflineDownloadItem['status'];
  downloadProgress?: number;
  downloadStorageMode?: OfflineDownloadItem['storageMode'];
  nextEpisodeLabel: string | null;
  onPointerPrewarmWatch: () => void;
  onWatch: () => void;
  onPlayNextEpisode: () => void;
  onToggleWatchlist: () => void;
  onToggleLike: () => void;
  onDownload: () => void;
  onOpenTrailer: () => void;
  onShare: () => void;
}

const DetailActionDock = React.memo<DetailActionDockProps>(
  ({
    watchLabel,
    myListLabel,
    savedLabel,
    trailerLabel,
    shareLabel,
    isWatchlisted,
    isLiked,
    likeCount,
    downloadStatus,
    downloadProgress,
    downloadStorageMode,
    nextEpisodeLabel,
    onPointerPrewarmWatch,
    onWatch,
    onPlayNextEpisode,
    onToggleWatchlist,
    onToggleLike,
    onDownload,
    onOpenTrailer,
    onShare,
  }) => {
    const isDownloading = downloadStatus === 'downloading';
    const isPaused = downloadStatus === 'paused';
    const isDownloaded = downloadStatus === 'completed';
    const isSavedStream = isDownloaded && downloadStorageMode === 'in_app_stream';

    return (
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onPointerDown={(e) => {
              if (e.pointerType !== 'mouse') return;
              onPointerPrewarmWatch();
            }}
            onClick={onWatch}
            data-tv-priority="true"
            className="flex-1 py-3 px-5 rounded-full prism-glass-capsule text-white text-[15px] font-bold tracking-[-0.01em] flex items-center justify-center gap-2.5 cursor-pointer min-h-[52px] touch-manipulation"
          >
            <span className="prism-ring-badge w-8 h-8 shrink-0">
              <Play className="w-4 h-4 fill-white text-white ml-0.5" />
            </span>
            <span>{watchLabel}</span>
          </button>

          {nextEpisodeLabel && (
            <button
              type="button"
              onClick={onPlayNextEpisode}
              className="py-3 px-4 rounded-full ios-detail-glass-btn text-white text-xs font-bold flex items-center justify-center gap-1 cursor-pointer min-h-[52px] shrink-0 touch-manipulation"
              title="Play Next Episode"
            >
              <span className="text-cyan-300 tabular-nums">{nextEpisodeLabel}</span>
              <ChevronRight className="w-4 h-4 text-cyan-300" />
            </button>
          )}
        </div>

        {/* Balanced 5-Item Flagship Action Dock */}
        <div className="grid grid-cols-5 gap-1.5">
          <button
            type="button"
            onClick={onToggleWatchlist}
            className="flex flex-col items-center justify-center gap-1.5 py-2.5 px-1 rounded-[16px] ios-detail-glass-btn cursor-pointer min-h-[58px] touch-manipulation"
          >
            {isWatchlisted ? (
              <Check className="w-[18px] h-[18px] text-[#ff4d58]" strokeWidth={2.1} />
            ) : (
              <Plus className="w-[18px] h-[18px] text-white/95" strokeWidth={1.85} />
            )}
            <span className="text-[10px] font-medium text-white/90 whitespace-nowrap leading-none">
              {isWatchlisted ? savedLabel : myListLabel}
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleLike}
            className="flex flex-col items-center justify-center gap-1.5 py-2.5 px-1 rounded-[16px] ios-detail-glass-btn cursor-pointer min-h-[58px] touch-manipulation"
          >
            <Heart
              className={`w-[18px] h-[18px] transition-transform duration-100 ${
                isLiked ? 'fill-[#E50914] text-[#E50914]' : 'text-white/95'
              }`}
              strokeWidth={1.85}
            />
            <span className="text-[10px] font-medium text-white/90 tabular-nums whitespace-nowrap leading-none">
              {likeCount}
            </span>
          </button>

          <button
            type="button"
            onClick={onDownload}
            aria-label={
              isDownloading
                ? (downloadProgress ?? 0) > 0
                  ? `Downloading ${downloadProgress}% (tap to pause)`
                  : 'Checking active server stream'
                : isPaused
                  ? `Paused${downloadProgress ? ` at ${downloadProgress}%` : ''} (tap to resume)`
                  : isSavedStream
                    ? 'Stream saved in My Downloads for in-app playback'
                    : isDownloaded
                      ? 'Saved Offline in My Downloads'
                      : 'Download video in app'
            }
            className={`flex flex-col items-center justify-center gap-1.5 py-2.5 px-1 rounded-[16px] ios-detail-glass-btn cursor-pointer min-h-[58px] touch-manipulation ${
              isDownloading
                ? 'ring-1 ring-sky-400/55 text-sky-300'
                : isPaused
                  ? 'ring-1 ring-amber-400/55 text-amber-300'
                  : isSavedStream
                    ? 'ring-1 ring-sky-400/45 text-sky-300'
                    : isDownloaded
                      ? 'ring-1 ring-emerald-400/45 text-emerald-300'
                      : ''
            }`}
          >
            {isDownloading ? (
              <span className="inline-block w-[18px] h-[18px] rounded-full border-2 border-sky-300 border-t-transparent anivora-gpu-spinner" />
            ) : isPaused ? (
              <Pause className="w-[18px] h-[18px] text-amber-300" strokeWidth={2.1} />
            ) : isSavedStream ? (
              <Check className="w-[18px] h-[18px] text-sky-300" strokeWidth={2.2} />
            ) : isDownloaded ? (
              <Check className="w-[18px] h-[18px] text-emerald-300" strokeWidth={2.2} />
            ) : (
              <Download className="w-[18px] h-[18px] text-white/95" strokeWidth={1.85} />
            )}
            <span className="text-[10px] font-medium text-white/90 tabular-nums whitespace-nowrap leading-none">
              {isDownloading
                ? (downloadProgress ?? 0) > 0
                  ? `${downloadProgress}%`
                  : 'Checking'
                : isPaused
                  ? 'Resume'
                  : isSavedStream
                    ? 'In-App'
                    : isDownloaded
                      ? 'Offline'
                      : 'Download'}
            </span>
          </button>

          <button
            type="button"
            onClick={onOpenTrailer}
            className="flex flex-col items-center justify-center gap-1.5 py-2.5 px-1 rounded-[16px] ios-detail-glass-btn cursor-pointer min-h-[58px] touch-manipulation"
          >
            <Video className="w-[18px] h-[18px] text-white/95" strokeWidth={1.85} />
            <span className="text-[10px] font-medium text-white/90 whitespace-nowrap leading-none">
              {trailerLabel}
            </span>
          </button>

          <button
            type="button"
            onClick={onShare}
            className="flex flex-col items-center justify-center gap-1.5 py-2.5 px-1 rounded-[16px] ios-detail-glass-btn cursor-pointer min-h-[58px] touch-manipulation"
          >
            <Share2 className="w-[18px] h-[18px] text-white/95" strokeWidth={1.85} />
            <span className="text-[10px] font-medium text-white/90 whitespace-nowrap leading-none">
              {shareLabel}
            </span>
          </button>
        </div>

        {isDownloading && (
          <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full bg-sky-400 rounded-full transition-[width] duration-200"
              style={{ width: `${Math.max(4, Math.min(100, downloadProgress ?? 0))}%` }}
            />
          </div>
        )}
      </div>
    );
  }
);
DetailActionDock.displayName = 'DetailActionDock';

interface DetailSynopsisCardProps {
  synopsis: string;
  isExpanded: boolean;
  readMoreLabel: string;
  showLessLabel: string;
  genres: string[];
  activeGenreFilter: string | null;
  onToggleExpand: () => void;
  onSelectGenre: (genre: string) => void;
}

const DetailSynopsisCard = React.memo<DetailSynopsisCardProps>(
  ({
    synopsis,
    isExpanded,
    readMoreLabel,
    showLessLabel,
    genres,
    activeGenreFilter,
    onToggleExpand,
    onSelectGenre,
  }) => (
    <div className="space-y-3">
      <div className="rounded-[18px] ios-detail-glass-card px-4 py-3.5">
        <p
          className={`text-[13.5px] text-white/85 leading-[1.6] ${
            isExpanded ? '' : 'line-clamp-3'
          }`}
        >
          {synopsis}
        </p>
        {synopsis.length > 110 && (
          <button
            type="button"
            onClick={onToggleExpand}
            className="mt-1.5 inline-flex items-center text-[12px] font-semibold text-[#ff5a64] hover:text-red-400 cursor-pointer touch-manipulation"
          >
            {isExpanded ? showLessLabel : readMoreLabel}
          </button>
        )}
      </div>

      {genres.length > 0 && (
        <div className="flex items-center flex-wrap gap-2">
          {genres.map((genre) => {
            const isSelected = activeGenreFilter === genre;
            return (
              <button
                key={genre}
                type="button"
                onClick={() => onSelectGenre(genre)}
                className={`px-3.5 py-1.5 rounded-full text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer touch-manipulation ${
                  isSelected
                    ? 'iphone-glass-btn-red text-white'
                    : 'ios-detail-glass-btn text-white/90'
                }`}
              >
                <span>{genre}</span>
                <ChevronRight className={`w-3.5 h-3.5 ${isSelected ? 'text-white/90' : 'text-white/50'}`} />
              </button>
            );
          })}
        </div>
      )}
    </div>
  )
);
DetailSynopsisCard.displayName = 'DetailSynopsisCard';

export const AnimeDetailsModal: React.FC<AnimeDetailsModalProps> = React.memo(({
  anime,
  allCatalog = [],
  onSelectAnime,
  onClose,
  onPlayEpisode,
  isWatchlisted,
  onToggleWatchlist,
  initialScrollTop = 0,
}) => {
  const { t } = useI18n();
  const modalScrollRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isClosing, setIsClosing] = useState(false);
  const rawId = String(anime?.id || (anime as any)?._id || (anime as any)?.docId || '').trim();
  const rawTitle = String(anime?.title || anime?.originalTitle || '').trim();
  const isOggy = false;

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.anivoraDetailsOpen = 'true';
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('anivora-player-visibility-change', { detail: { open: true, source: 'details' } })
      );
    }
    return () => {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      if (typeof document !== 'undefined') {
        delete document.documentElement.dataset.anivoraDetailsOpen;
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('anivora-player-visibility-change', { detail: { open: false, source: 'details' } })
        );
      }
      cancelWorkerGroup('details');
    };
  }, []);

  const safeAnimeId = useMemo(() => {
    if (rawId) return rawId;
    return `title-${Date.now()}`;
  }, [rawId]);

  useEffect(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    setIsClosing(false);
  }, [safeAnimeId]);

  const handleSmoothClose = useCallback(() => {
    if (isClosing) return;
    cancelWorkerGroup('details');
    setIsClosing(true);
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      onClose();
    }, 150);
  }, [isClosing, onClose]);

  const safeAnime: Anime = useMemo(() => ({
    ...(anime || ({} as Anime)),
    id: safeAnimeId,
    title: rawTitle || 'AniVora',
  }), [anime, rawTitle, safeAnimeId]);

  const rawYoutubeId = String(
    safeAnime.youtubeVideoId || (safeAnime as any)?.youtubeId || (safeAnime as any)?.videoId || ''
  ).trim();
  const safeInitialVideoUrl = String(
    safeAnime.videoUrl ||
      (Array.isArray(safeAnime.servers) && safeAnime.servers[0]?.url ? safeAnime.servers[0].url : '') ||
      (safeAnime as any)?.streamUrl ||
      ''
  ).trim();

  const displayTitle = useMemo(
    () => cleanDisplayTitle(safeAnime.title || safeAnime.originalTitle || safeAnimeId || 'AniVora'),
    [safeAnime.title, safeAnime.originalTitle, safeAnimeId]
  );

  const isBiggBoss = useMemo(() => isBiggBossItem(safeAnime), [safeAnime]);

  // Determine whether title/metadata points to Anime vs Movie/TV
  const looksLikeAnime = useMemo(() => {
    if (isBiggBoss) return false;
    return isStrictAnimeItem(safeAnime);
  }, [safeAnime, isBiggBoss]);

  const titleHasSeriesMarkers = useMemo(() => {
    const raw = `${safeAnime.title || ''} ${safeAnime.originalTitle || ''}`;
    return /\b(?:season\s*\d+|episode\s*\d+|ep\.?\s*\d+|s\d{1,2}\s*e\d{1,3})\b/i.test(raw);
  }, [safeAnime.title, safeAnime.originalTitle]);

  // Credits, Jikan Anime Metadata, Wikipedia Enrichment, Cast & Production Team state (strictly scoped by anime.id)
  const initialPreferMovie = useMemo(() => inferIsMovieForCredits(safeAnime), [safeAnime]);

  const initialEffectiveTmdbId = useMemo(() => {
    const syncResolved = resolveInstantTmdbIdSync(
      displayTitle,
      initialPreferMovie,
      safeAnime.tmdbId,
      safeAnimeId
    );
    return syncResolved > 0 ? syncResolved : undefined;
  }, [displayTitle, initialPreferMovie, safeAnime.tmdbId, safeAnimeId]);

  const initialCachedCredits = useMemo(
    () => getCachedTmdbCredits(displayTitle, initialPreferMovie, initialEffectiveTmdbId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [safeAnimeId]
  );

  const buildQuickCastFromCredits = (res: TmdbCreditsResult | null): WikiCastProfile[] => {
    if (!res?.cast?.length) return [];
    const seen = new Set<string>();
    const out: WikiCastProfile[] = [];
    for (let i = 0; i < res.cast.length && out.length < 20; i++) {
      const m = res.cast[i];
      if (!m || m.isDirector) continue;
      const cleanName = String(m.name || '').trim();
      if (!cleanName || cleanName.length < 2) continue;
      const key = cleanName.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const cachedOrDirect =
        m.hasRealPhoto && isRealCastPhotoUrl(m.profileUrl)
          ? m.profileUrl
          : getCachedWikipediaPersonPhoto(cleanName);
      out.push({
        id: `cast-${out.length}-${key.replace(/\s+/g, '-')}`,
        name: cleanName,
        role: m.character || 'Cast',
        photoUrl: isRealCastPhotoUrl(cachedOrDirect) ? cachedOrDirect : '',
      });
    }
    return out;
  };

  const buildQuickTeamFromCredits = (res: TmdbCreditsResult | null): WikiCastProfile[] => {
    if (!res) return [];
    const seen = new Set<string>();
    const out: WikiCastProfile[] = [];
    const push = (name?: string, role?: string, photoUrl?: string, hasRealPhoto?: boolean) => {
      const cleanName = String(name || '').trim();
      if (!cleanName || cleanName.length < 2 || out.length >= 10) return;
      const key = cleanName.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      const direct =
        hasRealPhoto && isRealCastPhotoUrl(photoUrl)
          ? photoUrl!
          : getCachedWikipediaPersonPhoto(cleanName);
      out.push({
        id: `team-${out.length}-${key.replace(/\s+/g, '-')}`,
        name: cleanName,
        role: role || 'Production Team',
        photoUrl: isRealCastPhotoUrl(direct) ? direct : '',
      });
    };
    for (const c of res.crewMembers || []) {
      push(c.name, c.character, c.profileUrl, c.hasRealPhoto);
    }
    if (res.directorName) {
      push(res.directorName, 'Director', res.directorProfileUrl, Boolean(res.directorProfileUrl));
    }
    return out;
  };

  const [stateOwnerId, setStateOwnerId] = useState<string>(safeAnimeId);
  const [creditsSettledOwnerId, setCreditsSettledOwnerId] = useState<string>(() =>
    initialCachedCredits ? safeAnimeId : ''
  );
  const isCreditsSettled = creditsSettledOwnerId === safeAnimeId;
  const [rawCredits, setCredits] = useState<TmdbCreditsResult | null>(() => initialCachedCredits);
  const [rawJikanInfo, setJikanInfo] = useState<JikanAnimeDetails | null>(null);
  const [rawWikiMovieInfo, setWikiMovieInfo] = useState<WikiMovieEnrichment | null>(null);
  const [wikiCastProfiles, setWikiCastProfiles] = useState<WikiCastProfile[]>(() =>
    buildQuickCastFromCredits(initialCachedCredits)
  );
  const [teamProfiles, setTeamProfiles] = useState<WikiCastProfile[]>(() =>
    buildQuickTeamFromCredits(initialCachedCredits)
  );
  const [studiosList, setStudiosList] = useState<string[]>(() =>
    Array.isArray(initialCachedCredits?.studios) ? initialCachedCredits!.studios!.slice(0, 5) : []
  );
  const [isLoadingCast, setIsLoadingCast] = useState<boolean>(() => !initialCachedCredits);
  const [resolvedTmdbEntry, setResolvedTmdbEntry] = useState<{ animeId: string; tmdbId: number } | null>(() =>
    initialEffectiveTmdbId && initialEffectiveTmdbId > 0
      ? { animeId: safeAnimeId, tmdbId: initialEffectiveTmdbId }
      : null
  );

  // Guarded getters so switching from Anime A to Anime B NEVER reads Anime A's stale state on the first render frame
  const isCurrentOwner = stateOwnerId === safeAnimeId;
  const credits = isCurrentOwner ? rawCredits : null;
  const jikanInfo = isCurrentOwner ? rawJikanInfo : null;
  const wikiMovieInfo = isCurrentOwner ? rawWikiMovieInfo : null;
  const resolvedTmdbId =
    initialEffectiveTmdbId && initialEffectiveTmdbId > 0
      ? initialEffectiveTmdbId
      : resolvedTmdbEntry?.animeId === safeAnimeId
        ? resolvedTmdbEntry.tmdbId
        : undefined;
  const setResolvedTmdbId = (tid?: number) => {
    if (tid && Number(tid) > 0) {
      setResolvedTmdbEntry({ animeId: safeAnimeId, tmdbId: Number(tid) });
    } else {
      setResolvedTmdbEntry(null);
    }
  };

  // Interactive UI states
  const [showCastSheet, setShowCastSheet] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showTrailerModal, setShowTrailerModal] = useState(false);
  const [isSynopsisExpanded, setIsSynopsisExpanded] = useState(false);
  const [activeGenreFilter, setActiveGenreFilter] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [selectedActorNotice, setSelectedActorNotice] = useState<WikiCastProfile | null>(null);

  // Persisted likes state (in-memory Set cache avoids repeated localStorage JSON.parse)
  const [isLiked, setIsLiked] = useState<boolean>(() => getCachedLikedIdsSet().has(safeAnimeId));
  const baseLikes = useMemo(() => computeInitialLikes(safeAnimeId || displayTitle), [safeAnimeId, displayTitle]);
  const likeCount = baseLikes + (isLiked ? 1 : 0);

  const readLocalCachedEpisodes = (
    targetId: string,
    aliases?: string[],
    isOggySeries?: boolean
  ): Episode[] => {
    if (typeof window === 'undefined' || !targetId) return [];
    const primaryKey = `anivora_local_episodes_${targetId}`;
    const aliasKeys: string[] = [];
    if (Array.isArray(aliases)) {
      for (const aid of aliases) {
        const c = String(aid || '').trim();
        if (c && c !== targetId) aliasKeys.push(`anivora_local_episodes_${c}`);
      }
    }
    if (isOggySeries) {
      const oggyKey = 'anivora_local_episodes_oggy_and_the_cockroaches_master_series';
      if (oggyKey !== primaryKey && !aliasKeys.includes(oggyKey)) {
        aliasKeys.push(oggyKey);
      }
    }

    const collected = new Map<string, Episode>();
    const parseKeyIntoMap = (storageKey: string, allowOverwrite: boolean): number => {
      let addedCount = 0;
      try {
        const raw = localStorage.getItem(storageKey);
        if (!raw) return 0;
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return 0;
        for (const ep of parsed) {
          if (!ep || !isValidPlayableStream(ep.videoUrl)) continue;
          const idSeMatch = String(ep.id || '').match(/[-_]?s(\d{1,2})e(\d{1,4})\b/i);
          const titleMeta = extractEpisodeMetaFromTitle(String(ep.title || ''), 1);
          const rawS = Number(ep.seasonNumber);
          const rawE = Number(ep.episodeNumber);
          const sNum = Math.max(
            1,
            Number.isFinite(rawS) && rawS >= 1
              ? rawS
              : idSeMatch?.[1]
                ? parseInt(idSeMatch[1], 10)
                : titleMeta.seasonNumber || 1
          );
          const eNum = Math.max(
            1,
            Number.isFinite(rawE) && rawE >= 1
              ? rawE
              : idSeMatch?.[2]
                ? parseInt(idSeMatch[2], 10)
                : titleMeta.episodeNumber || 1
          );
          const seq = `s${sNum}e${eNum}`;
          if (allowOverwrite || !collected.has(seq)) {
            collected.set(seq, {
              ...ep,
              id: ep.id || `${targetId}-${seq}`,
              animeId: targetId,
              seasonNumber: sNum,
              episodeNumber: eNum,
            });
            addedCount++;
          }
        }
      } catch {
        // ignore
      }
      return addedCount;
    };

    for (const k of aliasKeys) {
      parseKeyIntoMap(k, false);
    }
    parseKeyIntoMap(primaryKey, true);
    return sortEpisodesAscending(Array.from(collected.values()));
  };

  const localCachedEpisodes = useMemo(
    () => readLocalCachedEpisodes(safeAnimeId, (safeAnime as any).aliasIds, isOggy),
    [safeAnimeId, (safeAnime as any).aliasIds, isOggy]
  );

  // Track episodes discovered directly from Firestore (so fresh APK installs with empty localStorage
  // or items tagged Movie/untyped still unlock their full Episodes list the moment Firestore responds)
  const [discoveredFirestoreEpisodesCount, setDiscoveredFirestoreEpisodesCount] = useState<number>(0);

  useEffect(() => {
    setDiscoveredFirestoreEpisodesCount(0);
  }, [safeAnimeId]);

  // Compute accurate Movie vs Series flag strictly from item type, episodes/seasons metadata, Jikan, TMDB & Firestore episodes
  const isMovie = useMemo(() => {
    if (isBiggBoss || isOggy) return false;

    const rawType = String(safeAnime.type || '').trim().toLowerCase();
    const rawCategory = String(safeAnime.category || '').trim().toLowerCase();

    const isExplicitMovieType =
      rawType === 'movie' || rawType === 'film' || rawType === 'feature film';
    const isExplicitSeriesType =
      rawType === 'tv series' ||
      rawType === 'web series' ||
      rawType === 'webseries' ||
      rawType === 'anime series' ||
      rawType === 'series' ||
      rawType === 'tv' ||
      rawType === 'anime' ||
      rawType === 'ova' ||
      rawType === 'ona' ||
      rawType === 'special' ||
      rawType === 'show' ||
      rawType === 'cartoon' ||
      rawType === 'donghua' ||
      rawType === 'kdrama' ||
      rawType === 'k-drama';

    const isSeriesCategory =
      rawCategory === 'anime' ||
      rawCategory.includes('anime') ||
      rawCategory.includes('web series') ||
      rawCategory.includes('tv series') ||
      rawCategory.includes('series') ||
      rawCategory.includes('cartoon') ||
      rawCategory.includes('donghua') ||
      rawCategory.includes('k-drama') ||
      rawCategory.includes('kdrama');

    const hasSeasonsOrEpisodesData =
      titleHasSeriesMarkers ||
      Boolean(safeAnime.youtubePlaylistId) ||
      Number(safeAnime.totalSeasons || 0) > 1 ||
      Number(safeAnime.totalEpisodes || 0) > 1 ||
      localCachedEpisodes.length > 1 ||
      (localCachedEpisodes.length > 0 && !isExplicitMovieType) ||
      (!isExplicitMovieType &&
        (safeAnimeId.toLowerCase().startsWith('series-') ||
          safeAnimeId.toLowerCase().startsWith('anime-')));

    // Only flip to Series from discovered Firestore episodes when there are multiple episodes OR item is not explicitly a Movie
    if (discoveredFirestoreEpisodesCount > 1 || (discoveredFirestoreEpisodesCount > 0 && !isExplicitMovieType)) {
      return false;
    }

    // 1. Explicit Movie without multi-episode/season/playlist metadata stays Movie (including Anime feature films)
    const isExplicitAnimeFilm =
      isExplicitMovieType &&
      !hasSeasonsOrEpisodesData &&
      (rawCategory === 'anime' || rawCategory.includes('anime'));
    if (isExplicitMovieType && !hasSeasonsOrEpisodesData && (!isSeriesCategory || isExplicitAnimeFilm)) {
      return true;
    }

    // 2. Explicit Series / Anime / Web Series / OVA / ONA / Special OR series category / episodes data -> Series
    if (isExplicitSeriesType || isSeriesCategory || hasSeasonsOrEpisodesData) {
      return false;
    }

    // 3. Long feature-length videos (>= 65 min) without series metadata -> Movie
    if (Number(safeAnime.durationSeconds || 0) >= 3900) {
      return true;
    }

    // 4. Category indicates a movie collection and doesn't look like an episodic anime series -> Movie
    if (
      !looksLikeAnime &&
      (rawCategory.includes('movie') ||
        rawCategory.includes('bollywood') ||
        rawCategory.includes('hollywood') ||
        rawCategory.includes('south'))
    ) {
      return true;
    }

    // 5. Fallback metadata enrichment (Jikan / TMDB) only when item itself lacks an explicit type
    if (jikanInfo) {
      if (jikanInfo.type === 'Movie' && (jikanInfo.episodesCount || 1) <= 1) return true;
      if (jikanInfo.type === 'TV' || jikanInfo.type === 'ONA' || (jikanInfo.episodesCount && jikanInfo.episodesCount > 1)) {
        return false;
      }
    }
    if (credits?.mediaType === 'tv') return false;
    if (credits?.mediaType === 'movie') return true;

    // Default: if an untyped item lacks episodes/seasons data, hide Episodes unless it's anime
    return !looksLikeAnime;
  }, [
    isBiggBoss,
    isOggy,
    discoveredFirestoreEpisodesCount,
    safeAnime.type,
    safeAnime.category,
    safeAnime.youtubePlaylistId,
    safeAnime.totalSeasons,
    safeAnime.totalEpisodes,
    safeAnime.durationSeconds,
    safeAnimeId,
    titleHasSeriesMarkers,
    looksLikeAnime,
    localCachedEpisodes.length,
    jikanInfo,
    credits?.mediaType,
  ]);

  // Season & Episode state (reuses memoized localCachedEpisodes to avoid duplicate synchronous localStorage parsing)
  const [selectedSeason, setSelectedSeason] = useState<number>(() => {
    if (isBiggBoss) return 18;
    if (localCachedEpisodes.length > 0) {
      const seasons = Array.from(
        new Set(localCachedEpisodes.map((e) => Math.max(1, Number(e.seasonNumber) || 1)))
      ).sort((a, b) => a - b);
      if (seasons.length > 0) return seasons[0];
    }
    return 1;
  });
  const [totalSeasonsCount, setTotalSeasonsCount] = useState<number>(() =>
    Math.max(1, isBiggBoss ? 18 : Number(safeAnime.totalSeasons) || 1)
  );
  const [episodes, setEpisodes] = useState<Episode[]>(() =>
    localCachedEpisodes.length > 0 ? localCachedEpisodes : []
  );
  const [episodeVisibleCount, setEpisodeVisibleCount] = useState<number>(24);
  const [episodeSortOrder, setEpisodeSortOrder] = useState<'classic' | 'newest'>('classic');
  const [episodeRangeStart, setEpisodeRangeStart] = useState<number>(0);
  const [isLoadingEpisodes, setIsLoadingEpisodes] = useState<boolean>(false);
  const [isModalBodyReady, setIsModalBodyReady] = useState<boolean>(true);
  const [resolvedCustomUrl, setResolvedCustomUrl] = useState<string>(() => {
    if (isValidPlayableStream(safeInitialVideoUrl)) return safeInitialVideoUrl;
    if (rawYoutubeId) {
      return `https://www.youtube.com/watch?v=${rawYoutubeId}`;
    }
    return '';
  });

  const safeAnimeRef = useRef<Anime>(safeAnime);
  safeAnimeRef.current = safeAnime;
  const localCachedEpisodesRef = useRef<Episode[]>(localCachedEpisodes);
  localCachedEpisodesRef.current = localCachedEpisodes;

  // Reset UI states cleanly ONLY when switching to a different title (never mid-scroll on background metadata refresh)
  useEffect(() => {
    const currentAnime = safeAnimeRef.current;
    preconnectFastStreamingServers();
    setStateOwnerId(safeAnimeId);
    setIsModalBodyReady(true);
    setShowCastSheet(false);
    setShowMoreMenu(false);
    setShowTrailerModal(false);
    setIsSynopsisExpanded(false);
    setActiveGenreFilter(null);
    setSelectedActorNotice(null);
    const cachedCreditsNow = getCachedTmdbCredits(
      cleanDisplayTitle(currentAnime.title || currentAnime.originalTitle || safeAnimeId),
      inferIsMovieForCredits(currentAnime),
      currentAnime.tmdbId
    );
    setCredits(cachedCreditsNow);
    setCreditsSettledOwnerId(cachedCreditsNow ? safeAnimeId : '');
    setJikanInfo(null);
    setWikiMovieInfo(null);
    setWikiCastProfiles(buildQuickCastFromCredits(cachedCreditsNow));
    setTeamProfiles(buildQuickTeamFromCredits(cachedCreditsNow));
    setStudiosList(
      Array.isArray(cachedCreditsNow?.studios) ? cachedCreditsNow!.studios!.slice(0, 5) : []
    );
    setIsLoadingCast(!cachedCreditsNow);
    const immediateLocal = localCachedEpisodesRef.current;
    setEpisodes(immediateLocal);
    setEpisodeVisibleCount(24);
    setEpisodeSortOrder('classic');
    setEpisodeRangeStart(0);
    if (isBiggBoss) {
      setSelectedSeason(18);
    } else if (immediateLocal.length > 0) {
      const seasons = Array.from(
        new Set(immediateLocal.map((e) => Math.max(1, Number(e.seasonNumber) || 1)))
      ).sort((a, b) => a - b);
      setSelectedSeason(seasons[0] || 1);
    } else {
      setSelectedSeason(1);
    }
    const maxLocalSeason = immediateLocal.reduce((m, e) => Math.max(m, Number(e.seasonNumber) || 1), 1);
    setTotalSeasonsCount(Math.max(1, isBiggBoss ? 18 : currentAnime.totalSeasons || 1, maxLocalSeason));
    const immediatePlayableUrl = isValidPlayableStream(currentAnime.videoUrl)
      ? currentAnime.videoUrl!.trim()
      : immediateLocal[0]?.videoUrl ||
          (currentAnime.youtubeVideoId && currentAnime.youtubeVideoId.trim()
            ? `https://www.youtube.com/watch?v=${currentAnime.youtubeVideoId.trim()}`
            : '');
    setResolvedCustomUrl(immediatePlayableUrl);
    if (immediatePlayableUrl) {
      pingRenderKeepAlive(immediatePlayableUrl, true);
      prewarmStreamUrl(immediatePlayableUrl, { prebufferMedia: true });
    }
    setResolvedTmdbId(currentAnime.tmdbId && Number(currentAnime.tmdbId) > 0 ? Number(currentAnime.tmdbId) : undefined);
    setIsLiked(getCachedLikedIdsSet().has(safeAnimeId));
    if (modalScrollRef.current) {
      modalScrollRef.current.scrollTop = Math.max(0, Number(initialScrollTop) || 0);
    }
  }, [safeAnimeId, initialScrollTop, isBiggBoss, isOggy]);

  const toastTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const triggerToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToastMsg((prev) => (prev === msg ? null : prev));
    }, 2600);
  }, []);

  // Escape / Backspace / Android remote Back close topmost sub-modal first before closing details page
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA');
      const isBackKey =
        e.key === 'Escape' ||
        e.key === 'Backspace' ||
        e.code === 'BrowserBack' ||
        (e as any).keyCode === 4 ||
        (e as any).keyCode === 27;

      if (isBackKey && !isInput) {
        e.preventDefault();
        if (showTrailerModal) setShowTrailerModal(false);
        else if (showCastSheet) setShowCastSheet(false);
        else if (showMoreMenu) setShowMoreMenu(false);
        else onClose();
      }
    };
    const onHardwareBack = (e: Event) => {
      if (showTrailerModal) {
        e.preventDefault();
        setShowTrailerModal(false);
      } else if (showCastSheet) {
        e.preventDefault();
        setShowCastSheet(false);
      } else if (showMoreMenu) {
        e.preventDefault();
        setShowMoreMenu(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('anivora-details-hardware-back', onHardwareBack);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('anivora-details-hardware-back', onHardwareBack);
    };
  }, [onClose, showCastSheet, showMoreMenu, showTrailerModal]);

  // 1. Fetch Jikan Anime Details + TMDB Credits/Details + Wikipedia Summary in parallel
  useEffect(() => {
    let isMounted = true;
    const targetAnimeId = safeAnimeId;
    const rawType = String(safeAnime.type || '').trim().toLowerCase();
    const isExplicitSeries =
      rawType === 'tv series' ||
      rawType === 'series' ||
      rawType === 'tv' ||
      rawType === 'anime' ||
      rawType === 'ova' ||
      rawType === 'special';
    const isExplicitMovieOnly = rawType === 'movie' || rawType === 'film' || rawType === 'feature film';
    const hasSeriesEvidence =
      isExplicitSeries ||
      titleHasSeriesMarkers ||
      Boolean(safeAnime.youtubePlaylistId) ||
      safeAnimeId.toLowerCase().startsWith('series-') ||
      safeAnimeId.toLowerCase().startsWith('tmdb-tv-') ||
      localCachedEpisodes.length > 0 ||
      Number(safeAnime.totalSeasons || 0) > 1 ||
      Number(safeAnime.totalEpisodes || 0) > 1;
    const preferMovieFirst = isExplicitMovieOnly && !hasSeriesEvidence;

    const extractedIdMatch = safeAnimeId.match(/^tmdb-(?:tv-|movie-|spotlight-|crowd-|featured-|anime-movie-|srk-)?(\d+)$/i);
    const effectiveTmdbId =
      safeAnime.tmdbId && Number(safeAnime.tmdbId) > 0
        ? Number(safeAnime.tmdbId)
        : extractedIdMatch?.[1]
          ? Number(extractedIdMatch[1])
          : undefined;

    let wikiFallbackTimer: number | null = null;
    const castSafetyTimer = window.setTimeout(() => {
      if (!isMounted) return;
      setCreditsSettledOwnerId(targetAnimeId);
      setIsLoadingCast(false);
    }, 1100);

    const prewarmCreditsMedia = (res: TmdbCreditsResult) => {
      const avatarUrls: string[] = [];
      for (const c of (res.cast || []).slice(0, 14)) {
        if (c.hasRealPhoto && c.profileUrl) avatarUrls.push(c.profileUrl);
      }
      for (const crew of (res.crewMembers || []).slice(0, 6)) {
        if (crew.hasRealPhoto && crew.profileUrl) avatarUrls.push(crew.profileUrl);
      }
      if (avatarUrls.length > 0) {
        prewarmAvatarUrls(avatarUrls, { maxCount: 20 });
      }
      window.setTimeout(() => {
        if (!isMounted) return;
        const sideArt = [
          ...(res.galleryPosters || []).slice(0, 3),
          ...(res.galleryBackdrops || []).slice(0, 2),
        ];
        if (sideArt.length > 0) {
          prewarmPosterUrls(sideArt, 'w342', { maxCount: 5, immediate: false });
        }
        if (Array.isArray(res.similarItems) && res.similarItems.length > 0) {
          prewarmPosterUrls(
            res.similarItems.slice(0, 9).map((s) => s.posterUrl),
            'w342',
            { maxCount: 9, immediate: false }
          );
        }
      }, 380);
    };

    const cachedSync = getCachedTmdbCredits(displayTitle, preferMovieFirst, effectiveTmdbId);
    if (cachedSync) {
      setStateOwnerId(targetAnimeId);
      setCredits(cachedSync);
      setCreditsSettledOwnerId(targetAnimeId);
      setIsLoadingCast(false);
      prewarmCreditsMedia(cachedSync);
      if (cachedSync.tmdbId && cachedSync.tmdbId > 0) {
        setResolvedTmdbEntry({ animeId: targetAnimeId, tmdbId: Number(cachedSync.tmdbId) });
      }
    }

    if (looksLikeAnime && !isBiggBoss) {
      void fetchJikanAnimeDetails(displayTitle)
        .catch(() => null)
        .then((jikanRes) => {
          if (!isMounted || !jikanRes) return;
          setStateOwnerId(targetAnimeId);
          setJikanInfo(jikanRes);
          if ((jikanRes.cast && jikanRes.cast.length > 0) || (jikanRes.staff && jikanRes.staff.length > 0)) {
            if (jikanRes.cast && jikanRes.cast.length > 0) {
              const quickJikanCast: WikiCastProfile[] = jikanRes.cast.slice(0, 16).map((c, idx) => ({
                id: c.id || `jikan-cast-${idx}`,
                name: c.name,
                role: c.role || 'Character',
                photoUrl: isRealCastPhotoUrl(c.photoUrl) ? c.photoUrl : '',
              }));
              setWikiCastProfiles((prev) => (prev.length > 0 ? prev : quickJikanCast));
            }
            setCreditsSettledOwnerId(targetAnimeId);
            setIsLoadingCast(false);
            prewarmAvatarUrls(
              [
                ...(jikanRes.cast || []).slice(0, 12).map((c) => c.photoUrl),
                ...(jikanRes.staff || []).slice(0, 6).map((s) => s.photoUrl),
              ],
              { maxCount: 16 }
            );
          }
        });
    }

    fetchTmdbCredits(displayTitle, preferMovieFirst, effectiveTmdbId)
      .catch(() => null)
      .then((res) => {
        if (!isMounted) return;
        if (res) {
          setStateOwnerId(targetAnimeId);
          setCredits(res);
          const quickCast = buildQuickCastFromCredits(res);
          const quickTeam = buildQuickTeamFromCredits(res);
          if (quickCast.length > 0) {
            setWikiCastProfiles((prev) => (prev.length > 0 ? prev : quickCast));
          }
          if (quickTeam.length > 0) {
            setTeamProfiles((prev) => (prev.length > 0 ? prev : quickTeam));
          }
          setCreditsSettledOwnerId(targetAnimeId);
          if (!looksLikeAnime || quickCast.length > 0 || quickTeam.length > 0) {
            setIsLoadingCast(false);
          }
          prewarmCreditsMedia(res);
          if (res.tmdbId && res.tmdbId > 0) {
            setResolvedTmdbEntry({ animeId: targetAnimeId, tmdbId: Number(res.tmdbId) });
          }
          // Only query Wikipedia movie fallback if TMDB returned neither cast nor overview
          if (res.cast.length > 0 && res.overview) {
            return;
          }
        }
        // Run Wikipedia enrichment only when TMDB had missing cast/overview
        wikiFallbackTimer = window.setTimeout(() => {
          if (!isMounted) return;
          void fetchWikipediaMovieEnrichment(displayTitle)
            .then((wikiRes) => {
              if (isMounted && wikiRes) {
                setStateOwnerId(targetAnimeId);
                setWikiMovieInfo(wikiRes);
              }
            })
            .catch(() => {})
            .finally(() => {
              if (isMounted) {
                setCreditsSettledOwnerId(targetAnimeId);
                setIsLoadingCast(false);
              }
            });
        }, 60);
      });

    if (!safeAnime.tmdbId && !cachedSync?.tmdbId) {
      resolveTmdbIdForAnime(displayTitle, preferMovieFirst, safeAnime.tmdbId, targetAnimeId).then((tid) => {
        if (isMounted && tid && tid > 0) {
          setResolvedTmdbEntry({ animeId: targetAnimeId, tmdbId: Number(tid) });
        }
      });
    }

    if (!isBiggBoss && !cachedSync) {
      void enrichContentMetadata({
        id: targetAnimeId,
        title: displayTitle,
        releaseYear: safeAnime.releaseYear,
        type: safeAnime.type,
        category: safeAnime.category,
        tmdbId: safeAnime.tmdbId,
        imdbId: safeAnime.imdbId,
        malId: safeAnime.malId,
        anilistId: safeAnime.anilistId,
      })
        .then((enriched) => {
          if (!isMounted || !enriched) return;
          if (enriched.ids?.tmdbId && enriched.ids.tmdbId > 0 && !safeAnime.tmdbId) {
            setResolvedTmdbEntry({ animeId: targetAnimeId, tmdbId: Number(enriched.ids.tmdbId) });
          }
        })
        .catch(() => {});
    }

    return () => {
      isMounted = false;
      window.clearTimeout(castSafetyTimer);
      if (wikiFallbackTimer !== null) window.clearTimeout(wikiFallbackTimer);
    };
  }, [displayTitle, safeAnime.type, safeAnime.category, safeAnime.releaseYear, safeAnime.tmdbId, safeAnime.imdbId, safeAnime.malId, safeAnime.anilistId, safeAnimeId, looksLikeAnime, titleHasSeriesMarkers, isBiggBoss]);

  const parsedDescCredits = useMemo(
    () => extractCreditsFromRawDescription(safeAnime.description, safeAnime.originalTitle || safeAnime.title),
    [safeAnime.description, safeAnime.originalTitle, safeAnime.title]
  );

  // Build real dynamic Voice Cast, Characters, Production Team & Studios per anime/movie (ZERO hardcoded or duplicate entries)
  useEffect(() => {
    let isMounted = true;

    const castToFetch: Array<{
      name: string;
      role: string;
      photoUrl?: string;
      hasRealPhoto?: boolean;
    }> = [];
    const seenCastKeys = new Set<string>();

    const pushCast = (person: { name: string; role: string; photoUrl?: string; hasRealPhoto?: boolean }) => {
      const cleanName = String(person.name || '').trim();
      if (!cleanName || cleanName.length < 2) return;
      const key = cleanName.toLowerCase();
      if (seenCastKeys.has(key)) return;
      seenCastKeys.add(key);
      castToFetch.push({
        name: cleanName,
        role: person.role || 'Cast',
        photoUrl: person.photoUrl,
        hasRealPhoto: Boolean(person.hasRealPhoto && isRealCastPhotoUrl(person.photoUrl)),
      });
    };

    // Always prioritize official TMDB cast & character credits (3a9faa0be96dc0e751bac7f6be5c4732) first
    if (credits?.cast && credits.cast.length > 0) {
      for (const member of credits.cast) {
        if (member.isDirector) continue;
        pushCast({
          name: member.name,
          role: member.character || 'Cast',
          photoUrl: member.profileUrl,
          hasRealPhoto: Boolean(member.hasRealPhoto && isRealCastPhotoUrl(member.profileUrl)),
        });
      }
    }

    const tmdbHasRealCastPhotos = castToFetch.some((c) => c.hasRealPhoto);
    const tmdbExplicitlyNonAnimated =
      Array.isArray(credits?.genres) &&
      credits.genres.length > 0 &&
      !credits.genres.some((g) => /animation|anime/i.test(String(g || ''))) &&
      !String(safeAnime.category || '').toLowerCase().includes('anime');

    // Only use Jikan/AniList cast as supplementary fallback for genuine anime when TMDB has no cast photos yet
    if (
      looksLikeAnime &&
      !tmdbExplicitlyNonAnimated &&
      !tmdbHasRealCastPhotos &&
      jikanInfo?.cast &&
      jikanInfo.cast.length > 0
    ) {
      for (const jMember of jikanInfo.cast) {
        pushCast({
          name: jMember.name,
          role: jMember.role,
          photoUrl: jMember.photoUrl,
          hasRealPhoto: isRealCastPhotoUrl(jMember.photoUrl),
        });
      }
    }

    if (castToFetch.length === 0) {
      if (wikiMovieInfo?.actors && wikiMovieInfo.actors.length > 0) {
        wikiMovieInfo.actors.forEach((a) => {
          if (!isCrossContaminatedSeriesMeta(a, displayTitle)) {
            pushCast({ name: a, role: 'Main Cast' });
          }
        });
      }
      if (parsedDescCredits.starcast && parsedDescCredits.starcast.length > 0 && !isCrossContaminatedSeriesMeta(safeAnime.description, displayTitle)) {
        parsedDescCredits.starcast.forEach((a) => {
          if (!isCrossContaminatedSeriesMeta(a, displayTitle)) {
            pushCast({ name: a, role: 'Cast' });
          }
        });
      }
      if (Array.isArray(safeAnime.cast) && safeAnime.cast.length > 0) {
        safeAnime.cast.forEach((a) => {
          if (!isCrossContaminatedSeriesMeta(a, displayTitle)) {
            pushCast({ name: a, role: 'Cast' });
          }
        });
      }
    }

    // Build dynamic Production Team (Director, Character Design, Music, Creator, Producer)
    const teamToFetch: Array<{
      name: string;
      role: string;
      photoUrl?: string;
      hasRealPhoto?: boolean;
    }> = [];
    const seenTeamKeys = new Set<string>();

    const pushTeam = (person: { name: string; role: string; photoUrl?: string; hasRealPhoto?: boolean }) => {
      const cleanName = String(person.name || '').trim();
      if (!cleanName || cleanName.length < 2) return;
      const key = cleanName.toLowerCase();
      if (seenTeamKeys.has(key)) return;
      seenTeamKeys.add(key);
      teamToFetch.push({
        name: cleanName,
        role: person.role || 'Production Team',
        photoUrl: person.photoUrl,
        hasRealPhoto: Boolean(person.hasRealPhoto && isRealCastPhotoUrl(person.photoUrl)),
      });
    };

    if (jikanInfo?.staff && jikanInfo.staff.length > 0) {
      for (const sMember of jikanInfo.staff) {
        pushTeam({
          name: sMember.name,
          role: sMember.role,
          photoUrl: sMember.photoUrl,
          hasRealPhoto: isRealCastPhotoUrl(sMember.photoUrl),
        });
      }
    }

    if (credits?.crewMembers && credits.crewMembers.length > 0) {
      for (const cMember of credits.crewMembers) {
        pushTeam({
          name: cMember.name,
          role: cMember.character || 'Production Team',
          photoUrl: cMember.profileUrl,
          hasRealPhoto: Boolean(cMember.hasRealPhoto && isRealCastPhotoUrl(cMember.profileUrl)),
        });
      }
    }

    const fallbackDirector = credits?.directorName || wikiMovieInfo?.director || parsedDescCredits.director || safeAnime.director;
    if (fallbackDirector) {
      pushTeam({
        name: fallbackDirector,
        role: 'Director',
        photoUrl: credits?.directorProfileUrl,
        hasRealPhoto: Boolean(credits?.directorProfileUrl && isRealCastPhotoUrl(credits.directorProfileUrl)),
      });
    }

    const fallbackProducer = parsedDescCredits.producer || safeAnime.producer;
    if (fallbackProducer) {
      fallbackProducer
        .split(/,|&|\band\b/i)
        .map((n) => n.trim())
        .filter((n) => n.length >= 2)
        .slice(0, 3)
        .forEach((pName) => pushTeam({ name: pName, role: 'Producer' }));
    }

    // Build dynamic Studios list (Animation Studios / Production Companies)
    const mergedStudios = Array.from(
      new Set(
        [
          ...(Array.isArray(jikanInfo?.studios) ? jikanInfo.studios : []),
          ...(Array.isArray(credits?.studios) ? credits.studios : []),
        ]
          .map((s) => String(s || '').trim())
          .filter(Boolean)
      )
    ).slice(0, 5);
    const finalStudios = mergedStudios.length > 0 ? mergedStudios : [looksLikeAnime ? 'Animation Studio' : 'Production Studio', 'AniVora Studios'];
    setStudiosList(finalStudios);

    const hasRealPeople = castToFetch.length > 0 || teamToFetch.length > 0;
    const hasResolvedSource = Boolean(credits || jikanInfo || wikiMovieInfo);

    // INSTANT NON-BLOCKING RENDER: Show TMDB/Jikan/cached cast & team cards immediately without waiting for Wikipedia!
    const toImmediateProfiles = (
      list: Array<{ name: string; role: string; photoUrl?: string; hasRealPhoto?: boolean }>,
      prefix: string
    ): WikiCastProfile[] =>
      list.slice(0, 20).map((person, idx) => {
        const directPhoto =
          person.hasRealPhoto && isRealCastPhotoUrl(person.photoUrl)
            ? person.photoUrl!
            : getCachedWikipediaPersonPhoto(person.name);
        return {
          id: `${prefix}-${idx}-${person.name.toLowerCase().replace(/\s+/g, '-')}`,
          name: person.name,
          role: person.role,
          photoUrl: isRealCastPhotoUrl(directPhoto) ? directPhoto : '',
        };
      });

    const immediateCast = toImmediateProfiles(castToFetch, 'cast');
    const immediateTeam = toImmediateProfiles(teamToFetch.slice(0, 10), 'team');

    if (immediateCast.length > 0 || immediateTeam.length > 0) {
      setWikiCastProfiles(immediateCast);
      setTeamProfiles(immediateTeam);
      setIsLoadingCast(false);
      prewarmAvatarUrls(
        [...immediateCast.slice(0, 12), ...immediateTeam.slice(0, 6)].map((p) => p.photoUrl),
        { maxCount: 18 }
      );
    } else if (!hasResolvedSource && !isCreditsSettled) {
      setIsLoadingCast(true);
    } else {
      setIsLoadingCast(false);
    }

    // Quiet background enrichment ONLY for top members who still lack a real TMDB/cached photo (never blocks UI)
    const missingCast = castToFetch
      .slice(0, 8)
      .filter((p) => !(p.hasRealPhoto && isRealCastPhotoUrl(p.photoUrl)) && !getCachedWikipediaPersonPhoto(p.name));
    const missingTeam = teamToFetch
      .slice(0, 5)
      .filter((p) => !(p.hasRealPhoto && isRealCastPhotoUrl(p.photoUrl)) && !getCachedWikipediaPersonPhoto(p.name));

    if (!hasRealPeople || (missingCast.length === 0 && missingTeam.length === 0)) {
      return () => {
        isMounted = false;
      };
    }

    const bgTimer = window.setTimeout(() => {
      if (!isMounted) return;
      Promise.all([
        missingCast.length > 0 ? resolveWikipediaCastProfiles(missingCast, 6) : Promise.resolve([]),
        missingTeam.length > 0 ? resolveWikipediaCastProfiles(missingTeam, 4) : Promise.resolve([]),
      ])
        .then(([resolvedCast, resolvedTeam]) => {
          if (!isMounted) return;
          const castPhotoMap = new Map<string, string>();
          for (const p of resolvedCast || []) {
            if (isRealCastPhotoUrl(p?.photoUrl)) castPhotoMap.set(p.name.toLowerCase(), p.photoUrl);
          }
          const teamPhotoMap = new Map<string, string>();
          for (const p of resolvedTeam || []) {
            if (isRealCastPhotoUrl(p?.photoUrl)) teamPhotoMap.set(p.name.toLowerCase(), p.photoUrl);
          }
          if (castPhotoMap.size > 0) {
            prewarmAvatarUrls(Array.from(castPhotoMap.values()), { maxCount: 8 });
            setWikiCastProfiles((prev) =>
              prev.map((item) => {
                if (item.photoUrl) return item;
                const found = castPhotoMap.get(item.name.toLowerCase());
                return found ? { ...item, photoUrl: found } : item;
              })
            );
          }
          if (teamPhotoMap.size > 0) {
            prewarmAvatarUrls(Array.from(teamPhotoMap.values()), { maxCount: 6 });
            setTeamProfiles((prev) =>
              prev.map((item) => {
                if (item.photoUrl) return item;
                const found = teamPhotoMap.get(item.name.toLowerCase());
                return found ? { ...item, photoUrl: found } : item;
              })
            );
          }
        })
        .catch(() => {});
    }, 120);

    return () => {
      isMounted = false;
      window.clearTimeout(bgTimer);
    };
  }, [
    looksLikeAnime,
    titleHasSeriesMarkers,
    jikanInfo,
    credits,
    wikiMovieInfo,
    isCreditsSettled,
    parsedDescCredits,
    safeAnime.director,
    safeAnime.producer,
    safeAnime.cast,
  ]);

  // Choose clean wide landscape Hero Artwork without jarring backdrop swaps on open
  const heroArtSources = useMemo(() => {
    const rawMeta = safeAnime as any;
    const cleanJikan = jikanInfo?.posterUrl || '';
    const cleanTmdbBackdrop = credits?.backdropUrl || '';
    const cleanTmdbPoster = credits?.posterUrl || '';
    const rawBanner =
      safeAnime.bannerUrl ||
      rawMeta?.backdropUrl ||
      rawMeta?.backdrop_url ||
      rawMeta?.backdrop_path ||
      '';
    const rawPoster = safeAnime.posterUrl || rawMeta?.poster_url || rawMeta?.poster_path || '';

    const nonYtBanner =
      rawBanner &&
      !isYoutubeThumbnailUrl(rawBanner) &&
      !isUnrelatedHardcodedFallbackImage(rawBanner, displayTitle)
        ? rawBanner
        : '';
    const nonYtPoster =
      rawPoster &&
      !isYoutubeThumbnailUrl(rawPoster) &&
      !isUnrelatedHardcodedFallbackImage(rawPoster, displayTitle)
        ? rawPoster
        : '';

    const hasVerifiedOwnBanner = Boolean(
      nonYtBanner &&
        normalizeArtworkComparisonPath(nonYtBanner) !== normalizeArtworkComparisonPath(nonYtPoster)
    );
    const hasVerifiedOwnPoster = Boolean(nonYtPoster);

    const preferredBanner =
      cleanTmdbBackdrop ||
      (hasVerifiedOwnBanner ? nonYtBanner : '') ||
      nonYtBanner ||
      cleanJikan ||
      cleanTmdbPoster ||
      nonYtPoster ||
      rawBanner ||
      rawPoster;

    const preferredPoster =
      (hasVerifiedOwnPoster ? nonYtPoster : '') ||
      cleanJikan ||
      cleanTmdbPoster ||
      cleanTmdbBackdrop ||
      nonYtBanner ||
      rawPoster ||
      rawBanner;

    return {
      bannerUrl: preferredBanner,
      posterUrl: preferredPoster,
    };
  }, [jikanInfo?.posterUrl, credits?.backdropUrl, credits?.posterUrl, safeAnime.bannerUrl, safeAnime.posterUrl, displayTitle]);

  // Build left & right flanking showcase cards strictly from the SAME selected movie's own artwork/stills (never other movies)
  const sameMovieShowcaseSides = useMemo<{
    leftCard: SameMovieShowcaseCard;
    rightCard: SameMovieShowcaseCard;
  }>(() => {
    const centerUrl = heroArtSources.posterUrl || heroArtSources.bannerUrl || '';
    const centerNorm = normalizeArtworkComparisonPath(centerUrl);
    const seen = new Set<string>(centerNorm ? [centerNorm] : []);
    const distinctAlternates: Array<{ url: string; isBackdrop: boolean }> = [];

    const tryPushSameMovieArt = (rawUrl?: string | null, isBackdrop = false) => {
      const url = String(rawUrl || '').trim();
      if (!url || !/^https?:\/\//i.test(url)) return;
      if (isYoutubeThumbnailUrl(url)) return;
      if (isUnrelatedHardcodedFallbackImage(url, displayTitle)) return;
      const norm = normalizeArtworkComparisonPath(url);
      if (!norm || seen.has(norm)) return;
      seen.add(norm);
      distinctAlternates.push({ url, isBackdrop });
    };

    // 1. Same-movie alternate official posters from TMDB /images
    for (const pUrl of credits?.galleryPosters || []) {
      tryPushSameMovieArt(pUrl, false);
    }
    // 2. Same-movie cinematic backdrops/stills from TMDB /images
    for (const bUrl of credits?.galleryBackdrops || []) {
      tryPushSameMovieArt(bUrl, true);
    }
    // 3. Same-movie primary backdrop/banner (if distinct from center poster)
    tryPushSameMovieArt(heroArtSources.bannerUrl, true);
    // 4. Same-series verified episode stills (only for series/anime episodes belonging to this title)
    if (!isMovie && Array.isArray(episodes) && episodes.length > 0) {
      for (const ep of episodes.slice(0, 6)) {
        tryPushSameMovieArt(ep?.thumbnailUrl, true);
        if (distinctAlternates.length >= 4) break;
      }
    }
    // 5. Same-title Jikan artwork if distinct
    tryPushSameMovieArt(jikanInfo?.posterUrl, false);

    if (distinctAlternates.length >= 2) {
      const first = distinctAlternates[0];
      const second = distinctAlternates[1];
      return {
        leftCard: {
          url: first.url,
          objectPosition: first.isBackdrop ? '42% center' : 'center center',
        },
        rightCard: {
          url: second.url,
          objectPosition: second.isBackdrop ? '58% center' : 'center center',
        },
      };
    }

    if (distinctAlternates.length === 1) {
      const onlyAlt = distinctAlternates[0];
      return {
        leftCard: {
          url: onlyAlt.url,
          objectPosition: onlyAlt.isBackdrop ? '24% center' : 'center center',
        },
        rightCard: {
          url: onlyAlt.url,
          objectPosition: onlyAlt.isBackdrop ? '76% center' : 'center center',
        },
      };
    }

    // Immediate frame-0 fallback when only the movie's main poster is available:
    // uses the same selected movie's own artwork with clean symmetrical framing
    return {
      leftCard: {
        url: centerUrl,
        objectPosition: '18% center',
      },
      rightCard: {
        url: centerUrl,
        objectPosition: '82% center',
      },
    };
  }, [
    heroArtSources.posterUrl,
    heroArtSources.bannerUrl,
    credits?.galleryPosters,
    credits?.galleryBackdrops,
    jikanInfo?.posterUrl,
    episodes,
    isMovie,
    displayTitle,
  ]);

  const [ambientPalette, setAmbientPalette] = useState<AmbientPalette>(() =>
    getImmediatePosterPalette(heroArtSources.posterUrl || heroArtSources.bannerUrl, safeAnime)
  );

  useEffect(() => {
    const artUrl = heroArtSources.posterUrl || heroArtSources.bannerUrl;
    if (!artUrl) return;
    const currentAnime = safeAnimeRef.current;
    const immediate = getImmediatePosterPalette(artUrl, currentAnime);
    setAmbientPalette(immediate);

    let isMounted = true;
    const timer = window.setTimeout(() => {
      if (!isMounted) return;
      void extractPosterAmbientPalette(artUrl, currentAnime).then((res) => {
        if (isMounted && res) {
          setAmbientPalette(res);
        }
      });
    }, 120);
    return () => {
      isMounted = false;
      window.clearTimeout(timer);
    };
  }, [safeAnimeId, heroArtSources.posterUrl, heroArtSources.bannerUrl]);

  const jikanInfoRef = useRef(jikanInfo);
  jikanInfoRef.current = jikanInfo;
  const heroPosterRef = useRef<string>(heroArtSources.posterUrl || safeAnime.posterUrl || '');
  heroPosterRef.current = heroArtSources.posterUrl || safeAnime.posterUrl || '';
  const tmdbIdRef = useRef<number | undefined>(
    resolvedTmdbId || safeAnime.tmdbId || credits?.tmdbId
  );
  tmdbIdRef.current = resolvedTmdbId || safeAnime.tmdbId || credits?.tmdbId;

  useEffect(() => {
    const activeTid = Number(resolvedTmdbId || safeAnime.tmdbId || credits?.tmdbId) || 0;
    if (activeTid > 0 && !isBiggBossItem(safeAnime)) {
      prewarmServer1VidriftEmbed(activeTid, !isMovie, 1, 1);
    }
  }, [resolvedTmdbId, safeAnime.tmdbId, credits?.tmdbId, isMovie, safeAnime]);

  // 2. Resolve custom/YouTube stream AND populate real playable Episode List for Series/Anime
  useEffect(() => {
    let isMounted = true;
    const currentAnimeId = safeAnimeId;
    const aliasIdsList: string[] = Array.isArray((safeAnime as any).aliasIds)
      ? (safeAnime as any).aliasIds
      : [];
    setIsLoadingEpisodes(true);

    let localVideoUrl = (
      safeAnime.videoUrl ||
      (safeAnime as any).video_url ||
      (safeAnime as any).streamUrl ||
      (safeAnime as any).stream_url ||
      ''
    ).trim();
    if (!localVideoUrl) {
      try {
        const rawCustomMovies = localStorage.getItem('anivora_custom_movies');
        if (rawCustomMovies) {
          const localMovies = JSON.parse(rawCustomMovies);
          const targetTid = Number(safeAnime.tmdbId) || 0;
          const targetYr = Number(safeAnime.releaseYear) || 0;
          const foundMovie = Array.isArray(localMovies)
            ? localMovies.find((m: any) => {
                if (!m) return false;
                const mId = String(m.id || '').trim();
                const mTid = Number(m.tmdbId) || 0;
                const mYr = Number(m.releaseYear) || 0;
                if (targetTid > 0 && mTid > 0 && mTid !== targetTid) return false;
                if (mId && mId === currentAnimeId) return true;
                if (targetTid > 0 && mTid === targetTid) return true;
                const sameTitle =
                  String(m.title || '').trim().toLowerCase() ===
                  String(safeAnime.title || '').trim().toLowerCase();
                if (!sameTitle) return false;
                if (targetYr > 1920 && mYr > 1920 && Math.abs(mYr - targetYr) > 1) return false;
                if (targetTid > 0 && mTid <= 0 && (targetYr <= 1920 || mYr <= 1920)) return false;
                return true;
              })
            : null;
          const foundUrl =
            foundMovie?.videoUrl ||
            foundMovie?.streamUrl ||
            foundMovie?.stream_url ||
            (Array.isArray(foundMovie?.servers) ? foundMovie.servers[0]?.url : '');
          if (foundUrl) {
            localVideoUrl = String(foundUrl).trim();
          }
        }
      } catch {
        // ignore storage errors
      }
    }

    const hasKnownFastCatalogId =
      !isBiggBossItem(safeAnime) &&
      (Number(tmdbIdRef.current || safeAnime.tmdbId) > 0 ||
        Number(safeAnime.anilistId) > 0 ||
        Number(safeAnime.malId) > 0);
    const isSlowArchiveUrl = (raw?: string): boolean =>
      /(?:^|\.|\/\/)archive\.org\b/i.test(String(raw || ''));

    const allowYoutubeWatchNow = !isMovie || isYoutubeOnlyCatalogItem(safeAnime);
    const isPlayableForWatchNow = (url?: string) =>
      Boolean(
        url &&
          isValidPlayableStream(url) &&
          (allowYoutubeWatchNow || !isYoutubeUrl(url)) &&
          !(hasKnownFastCatalogId && isSlowArchiveUrl(url))
      );

    const fallbackYtUrl =
      allowYoutubeWatchNow && safeAnime.youtubeVideoId && safeAnime.youtubeVideoId.trim()
        ? `https://www.youtube.com/watch?v=${safeAnime.youtubeVideoId.trim()}`
        : '';

    const immediatePlayable = isPlayableForWatchNow(localVideoUrl)
      ? localVideoUrl
      : fallbackYtUrl;

    setResolvedCustomUrl(immediatePlayable || '');

    if (isMovie) {
      const detailAbort = typeof AbortController !== 'undefined' ? new AbortController() : null;
      fetchMovieVideoUrlFromFirestore(currentAnimeId, safeAnime.title, {
        tmdbId: tmdbIdRef.current || safeAnime.tmdbId,
        imdbId: safeAnime.imdbId,
        releaseYear: safeAnime.releaseYear,
      })
        .then((firestoreVideoUrl) => {
          if (isMounted && firestoreVideoUrl && isPlayableForWatchNow(firestoreVideoUrl)) {
            const cleanUrl = firestoreVideoUrl.trim();
            setResolvedCustomUrl(cleanUrl);
            prewarmStreamUrl(cleanUrl, { prebufferMedia: true });
          } else if (
            isMounted &&
            !immediatePlayable &&
            !hasKnownFastCatalogId &&
            (safeAnime as any)?.isTmdbAutoCatalog
          ) {
            // Early silent background full-movie stream resolution when no fast TMDB catalog ID exists (never YouTube trailers)
            void resolveOnDemandTmdbMovieStream(
              Number(safeAnime.tmdbId) || undefined,
              safeAnime.title || displayTitle,
              safeAnime.releaseYear,
              detailAbort?.signal
            )
              .then((onDemandUrl) => {
                if (isMounted && onDemandUrl && isPlayableForWatchNow(onDemandUrl)) {
                  const cleanOnDemand = onDemandUrl.trim();
                  setResolvedCustomUrl(cleanOnDemand);
                  prewarmStreamUrl(cleanOnDemand, { prebufferMedia: true });
                }
              })
              .catch(() => {});
          }
        })
        .catch(() => {});

      setEpisodes([]);
      setIsLoadingEpisodes(false);

      return () => {
        isMounted = false;
        try {
          detailAbort?.abort();
        } catch {
          // ignore
        }
      };
    }

    const tidInitial = tmdbIdRef.current;
    if (isBiggBoss) {
      const initialBiggBossEps = buildBiggBossSeasonEpisodes(selectedSeason, undefined, safeAnime);
      setEpisodes(initialBiggBossEps);
      setTotalSeasonsCount(Math.max(18, Number(safeAnime.totalSeasons) || 18));
      getEpisodesForAnime(currentAnimeId, {
        title: displayTitle,
        tmdbId: tidInitial,
        aliasIds: aliasIdsList,
      })
        .then((rawSaved) => {
          if (!isMounted) return;
          const savedForBb = (rawSaved || []).filter(
            (s) => s && (String(s.animeId || '').trim() === currentAnimeId || isBiggBossItem(s))
          );
          setEpisodes(buildBiggBossSeasonEpisodes(selectedSeason, savedForBb, safeAnime));
        })
        .catch(() => {})
        .finally(() => {
          if (isMounted) setIsLoadingEpisodes(false);
        });
      return () => {
        isMounted = false;
      };
    }

    const buildFallbackEpisodes = (): Episode[] => {
      const fallbackPoster = heroPosterRef.current || safeAnime.posterUrl || '';
      const fallbackBanner = heroArtSources.bannerUrl || safeAnime.bannerUrl || fallbackPoster;
      const thumb =
        (!isUnrelatedHardcodedFallbackImage(fallbackBanner, displayTitle) ? fallbackBanner : '') ||
        (!isUnrelatedHardcodedFallbackImage(fallbackPoster, displayTitle) ? fallbackPoster : '');
      const count = Math.min(24, Math.max(12, Number(safeAnime.totalEpisodes) || 12));
      return Array.from({ length: count }, (_, idx) => {
        const epNum = idx + 1;
        return {
          id: `${currentAnimeId}-s${selectedSeason}e${epNum}`,
          animeId: currentAnimeId,
          seasonNumber: selectedSeason,
          episodeNumber: epNum,
          title: `Episode ${epNum}`,
          duration: safeAnime.duration || '24m',
          thumbnailUrl: thumb,
          videoUrl: '',
          streamType: 'embed',
          published: true,
          locked: false,
          isLocked: false,
          isPaid: false,
        };
      });
    };

    const cachedOnInit = readLocalCachedEpisodes(currentAnimeId, aliasIdsList, isOggy);
    if (cachedOnInit.length > 0) {
      const seasonCached = cachedOnInit.filter(
        (e) => (Number(e.seasonNumber) || 1) === selectedSeason
      );
      setEpisodes(seasonCached.length > 0 ? seasonCached : cachedOnInit);
    } else {
      setEpisodes(buildFallbackEpisodes());
    }

    const loadSeriesEpisodes = async () => {
      try {
        const ytPlaylistPromise = (async (): Promise<Episode[]> => {
          if (safeAnime.youtubePlaylistId && selectedSeason === 1) {
            const direct = await withEpisodeTimeout(
              fetchYoutubePlaylistEpisodes(safeAnime.youtubePlaylistId, displayTitle, currentAnimeId),
              3500,
              [] as Episode[]
            );
            if (direct.length > 0) return direct;
          }
          return [];
        })();

        const [rawSavedList, rawYtPlaylistEps, tmdbRes] = await Promise.all([
          withEpisodeTimeout(
            getEpisodesForAnime(currentAnimeId, {
              title: displayTitle,
              tmdbId: tidInitial,
              aliasIds: aliasIdsList,
            }),
            2500,
            [] as Episode[]
          ),
          ytPlaylistPromise,
          withEpisodeTimeout(
            fetchTmdbTvSeasonEpisodes(displayTitle, selectedSeason, tidInitial, currentAnimeId),
            4000,
            null
          ),
        ]);

        if (!isMounted) return;

        const fallbackPoster = heroPosterRef.current || safeAnime.posterUrl || '';
        const fallbackBanner = heroArtSources.bannerUrl || safeAnime.bannerUrl || fallbackPoster;
        const safeSeriesPoster = isUnrelatedHardcodedFallbackImage(fallbackPoster, displayTitle) ? '' : fallbackPoster;
        const safeSeriesBanner = isUnrelatedHardcodedFallbackImage(fallbackBanner, displayTitle) ? safeSeriesPoster : fallbackBanner;
        const fallbackThumbForEpisode = safeSeriesBanner || safeSeriesPoster || '';

        const seriesNormPaths = new Set(
          [
            safeAnime.posterUrl,
            safeAnime.bannerUrl,
            heroPosterRef.current,
            heroArtSources.bannerUrl,
          ]
            .map((u) => normalizeArtworkComparisonPath(u))
            .filter(Boolean)
        );

        const isCurrentOggy = isOggy || currentAnimeId.toLowerCase().includes('oggy') || displayTitle.toLowerCase().includes('oggy');
        const allowedOwnerIds = new Set<string>([
          currentAnimeId,
          ...aliasIdsList.map((a) => String(a || '').trim()).filter(Boolean),
        ]);

        const savedList = (rawSavedList || [])
          .map((s) => {
            if (!s) return null;
            const backupArr = Array.isArray((s as any).backupStreamUrls) ? (s as any).backupStreamUrls : [];
            const resolvedUrl =
              ((s as any).hindiStreamUrl && String((s as any).hindiStreamUrl).trim()) ||
              (s.videoUrl && s.videoUrl.trim()) ||
              (backupArr[0] && String(backupArr[0]).trim()) ||
              (s.servers?.[0]?.url && s.servers[0].url.trim()) ||
              ((s as any).youtubeVideoId ? `https://www.youtube.com/watch?v=${String((s as any).youtubeVideoId).trim()}` : '');
            if (!isValidPlayableStream(resolvedUrl)) return null;
            return {
              ...s,
              videoUrl: resolvedUrl,
              animeId: currentAnimeId,
            };
          })
          .filter((s): s is Episode => Boolean(s));

        // Detect duplicated episode thumbnails (e.g., series cover or a single still copied across multiple episodes)
        const epThumbCounts = new Map<string, number>();
        for (const s of savedList) {
          const p = normalizeArtworkComparisonPath(s.thumbnailUrl);
          if (p) epThumbCounts.set(p, (epThumbCounts.get(p) || 0) + 1);
        }

        const ytPlaylistEps = (rawYtPlaylistEps || [])
          .filter((y) => {
            if (!y) return false;
            const yOwner = String(y.animeId || '').trim();
            if (allowedOwnerIds.has(yOwner)) return true;
            if (isCurrentOggy) {
              return yOwner.toLowerCase().includes('oggy') || String(y.title || '').toLowerCase().includes('oggy');
            }
            return false;
          })
          .map((y) => ({
            ...y,
            animeId: currentAnimeId,
          }));

        if (tmdbRes?.tmdbId && tmdbRes.tmdbId > 0) {
          setResolvedTmdbId(tmdbRes.tmdbId);
        }

        // AUTHORITATIVE ADMIN/FIRESTORE PRIORITY: Never let TMDB/Jikan wipe, overwrite, or bury uploaded episodes
        if (savedList.length > 0) {
          const availableSeasons = Array.from(
            new Set(savedList.map((ep) => Math.max(1, Number(ep.seasonNumber) || 1)))
          ).sort((a, b) => a - b);
          const maxSavedSeason = availableSeasons[availableSeasons.length - 1] || 1;
          setTotalSeasonsCount((prev) => Math.max(prev, maxSavedSeason, Number(safeAnime.totalSeasons) || 1));

          const seasonFiltered = savedList.filter(
            (ep) => (Number(ep.seasonNumber) || 1) === selectedSeason
          );

          let activeSeasonNum = selectedSeason;
          let listToRender = seasonFiltered;
          if (seasonFiltered.length === 0 && availableSeasons.length > 0) {
            const preferredAutoSeason =
              isCurrentOggy && availableSeasons.includes(4) ? 4 : availableSeasons[0];
            activeSeasonNum = preferredAutoSeason;
            listToRender = savedList.filter(
              (ep) => (Number(ep.seasonNumber) || 1) === preferredAutoSeason
            );
            if (preferredAutoSeason !== selectedSeason) {
              setSelectedSeason(preferredAutoSeason);
            }
          }

          // If TMDB episodes for the active auto-switched season weren't fetched yet, fetch them now
          let activeTmdbRes = tmdbRes;
          if (
            activeSeasonNum !== selectedSeason &&
            (!activeTmdbRes || !activeTmdbRes.episodes?.some((e) => Number(e.seasonNumber) === activeSeasonNum))
          ) {
            activeTmdbRes = await withEpisodeTimeout(
              fetchTmdbTvSeasonEpisodes(displayTitle, activeSeasonNum, tidInitial, currentAnimeId),
              3500,
              tmdbRes
            );
            if (!isMounted) return;
          }

          const firstSavedUrl =
            listToRender.find((e) => isValidPlayableStream(e.videoUrl))?.videoUrl?.trim() ||
            savedList.find((e) => isValidPlayableStream(e.videoUrl))?.videoUrl?.trim();
          if (firstSavedUrl) {
            setResolvedCustomUrl(firstSavedUrl);
          }

          const jInfo = jikanInfoRef.current;
          // Preserve ALL posted episodes across seasons in state so nothing gets truncated!
          const authoritativeEps = sortEpisodesAscending(
            savedList.map((ep, idx) => {
              const epNum = Math.max(1, Number(ep.episodeNumber) || idx + 1);
              const epSNum = Math.max(1, Number(ep.seasonNumber) || activeSeasonNum);
              const tmdbMeta = activeTmdbRes?.episodes?.find(
                (tEp) =>
                  Number(tEp.episodeNumber) === epNum &&
                  (Number(tEp.seasonNumber) || activeSeasonNum) === epSNum
              );
              const jikanMeta =
                epSNum === 1 ? jInfo?.episodes?.find((jEp) => Number(jEp.episodeNumber) === epNum) : undefined;
              const rawEpTitle = cleanDisplayTitle(ep.title);
              const isGenericTitle =
                !rawEpTitle ||
                /^(?:episode|ep)\s*\d+$/i.test(rawEpTitle) ||
                rawEpTitle.toLowerCase().endsWith(`· episode ${epNum}`);
              const resolvedTitle = !isGenericTitle
                ? rawEpTitle
                : cleanDisplayTitle(tmdbMeta?.title || jikanMeta?.title) || rawEpTitle || `Episode ${epNum}`;

              const rawEpThumb = String(ep.thumbnailUrl || '').trim();
              const normRawThumb = normalizeArtworkComparisonPath(rawEpThumb);
              const isGenericOrCorruptThumb =
                !rawEpThumb ||
                isYoutubeThumbnailUrl(rawEpThumb) ||
                isUnrelatedHardcodedFallbackImage(rawEpThumb, displayTitle) ||
                (normRawThumb && seriesNormPaths.has(normRawThumb)) ||
                (normRawThumb && (epThumbCounts.get(normRawThumb) || 0) >= 2);

              const verifiedTmdbStill =
                tmdbMeta?.thumbnailUrl &&
                !isYoutubeThumbnailUrl(tmdbMeta.thumbnailUrl) &&
                !isUnrelatedHardcodedFallbackImage(tmdbMeta.thumbnailUrl, displayTitle)
                  ? tmdbMeta.thumbnailUrl
                  : '';

              const resolvedThumb = !isGenericOrCorruptThumb
                ? rawEpThumb
                : verifiedTmdbStill || fallbackThumbForEpisode;

              return {
                ...ep,
                id: ep.id || `${currentAnimeId}-s${epSNum}e${epNum}`,
                animeId: currentAnimeId,
                seasonNumber: epSNum,
                episodeNumber: epNum,
                title: resolvedTitle,
                duration: ep.duration || tmdbMeta?.duration || jikanMeta?.duration || jInfo?.duration || '24m',
                thumbnailUrl: resolvedThumb,
                published: true,
                locked: false,
                isLocked: false,
                isPaid: false,
              };
            })
          );

          setTotalSeasonsCount((prev) =>
            Math.max(prev, maxSavedSeason, activeTmdbRes?.totalSeasons || 1, Number(safeAnime.totalSeasons) || 1)
          );

          // Merge any remaining TMDB episodes for the active season so the Full Episodes list (1, 2, 3...) is always complete
          const savedEpKeySet = new Set(
            authoritativeEps.map((e) => `s${Number(e.seasonNumber) || 1}e${Number(e.episodeNumber) || 1}`)
          );
          const additionalTmdbEps: Episode[] = (activeTmdbRes?.episodes || [])
            .filter((tEp) => {
              const epNum = Math.max(1, Number(tEp.episodeNumber) || 1);
              const sNum = Math.max(1, Number(tEp.seasonNumber) || activeSeasonNum);
              return !savedEpKeySet.has(`s${sNum}e${epNum}`);
            })
            .map((tEp) => {
              const epNum = Math.max(1, Number(tEp.episodeNumber) || 1);
              const sNum = Math.max(1, Number(tEp.seasonNumber) || activeSeasonNum);
              return {
                id: `${currentAnimeId}-s${sNum}e${epNum}`,
                animeId: currentAnimeId,
                seasonNumber: sNum,
                episodeNumber: epNum,
                title: cleanDisplayTitle(tEp.title) || `Episode ${epNum}`,
                duration: tEp.duration || jInfo?.duration || '24m',
                thumbnailUrl:
                  (tEp.thumbnailUrl &&
                  !isYoutubeThumbnailUrl(tEp.thumbnailUrl) &&
                  !isUnrelatedHardcodedFallbackImage(tEp.thumbnailUrl, displayTitle)
                    ? tEp.thumbnailUrl
                    : '') || fallbackThumbForEpisode,
                videoUrl: '',
                streamType: 'embed',
                published: true,
                locked: false,
                isLocked: false,
                isPaid: false,
              };
            });

          setEpisodes(sortEpisodesAscending([...authoritativeEps, ...additionalTmdbEps]));
          return;
        }

        const findExactPlaylistEp = (targetEpNum: number, targetSeason: number): Episode | undefined => {
          return ytPlaylistEps.find((y) => {
            const parsed = extractEpisodeMetaFromTitle(y?.title, Number(y?.episodeNumber) || 0);
            const yEp = Number(y?.episodeNumber) || parsed.episodeNumber;
            const ySeason = Number(y?.seasonNumber) || parsed.seasonNumber || 1;
            return yEp === targetEpNum && ySeason === targetSeason;
          });
        };

        // 1. TMDB Season Episodes (when no Firestore saved episodes exist)
        if (tmdbRes && tmdbRes.episodes && tmdbRes.episodes.length > 0) {
          setTotalSeasonsCount((prev) =>
            Math.max(prev, tmdbRes.totalSeasons || 1, Number(safeAnime.totalSeasons) || 1)
          );
          const tmdbMapped: Episode[] = tmdbRes.episodes.map((ep) => {
            const epNum = Math.max(1, Number(ep.episodeNumber) || 1);
            const sNum = Math.max(1, Number(ep.seasonNumber) || selectedSeason);
            const matchingYt = findExactPlaylistEp(epNum, sNum);

            const realEpUrl =
              (isValidPlayableStream(matchingYt?.videoUrl) && matchingYt!.videoUrl.trim()) ||
              '';

            return {
              id: `${currentAnimeId}-s${sNum}e${epNum}`,
              animeId: currentAnimeId,
              seasonNumber: sNum,
              episodeNumber: epNum,
              title: cleanDisplayTitle(ep.title || matchingYt?.title) || `Episode ${epNum}`,
              duration: ep.duration || jikanInfoRef.current?.duration || '24m',
              thumbnailUrl:
                (ep.thumbnailUrl && !isYoutubeThumbnailUrl(ep.thumbnailUrl) && !isUnrelatedHardcodedFallbackImage(ep.thumbnailUrl, displayTitle) ? ep.thumbnailUrl : '') ||
                fallbackThumbForEpisode,
              videoUrl: realEpUrl,
              servers: undefined,
              subtitleUrl: safeAnime.subtitleUrl,
              youtubeVideoId: matchingYt?.youtubeVideoId,
              streamType:
                realEpUrl && !realEpUrl.includes('youtube') && !realEpUrl.includes('youtu.be')
                  ? 'mp4'
                  : 'embed',
              published: true,
              locked: false,
              isLocked: false,
              isPaid: false,
            };
          });

          setEpisodes(sortEpisodesAscending(tmdbMapped));
          return;
        }

        // 3. YouTube Playlist Episodes directly
        if (ytPlaylistEps.length > 0) {
          setEpisodes(
            sortEpisodesAscending(
              ytPlaylistEps.map((ep, idx) => {
                const parsed = extractEpisodeMetaFromTitle(ep.title, Number(ep.episodeNumber) || idx + 1);
                const epNum = Math.max(1, Number(ep.episodeNumber) || parsed.episodeNumber || idx + 1);
                return {
                  ...ep,
                  id: `${currentAnimeId}-s${selectedSeason}e${epNum}`,
                  animeId: currentAnimeId,
                  seasonNumber: selectedSeason,
                  episodeNumber: epNum,
                  title: cleanDisplayTitle(ep.title) || `Episode ${epNum}`,
                  thumbnailUrl: fallbackThumbForEpisode || ep.thumbnailUrl,
                  locked: false,
                  isLocked: false,
                  isPaid: false,
                };
              })
            )
          );
          return;
        }

        // 4. Fallback Episodes 1..12+ guaranteed if APIs returned empty
        setEpisodes(buildFallbackEpisodes());
      } catch {
        if (isMounted) {
          setEpisodes((prev) =>
            Array.isArray(prev) &&
            prev.length > 0 &&
            prev.every((e) => String(e?.animeId || '').trim() === currentAnimeId)
              ? prev
              : buildFallbackEpisodes()
          );
        }
      } finally {
        if (isMounted) {
          setIsLoadingEpisodes(false);
        }
      }
    };

    void loadSeriesEpisodes();

    const onEpisodesUpdated = (e: Event) => {
      const detail = (
        e as CustomEvent<{ animeId?: string; siblingIds?: string[]; episodes?: Episode[] }>
      ).detail;
      const updatedId = detail?.animeId ? String(detail.animeId).trim() : '';
      const detailSiblings = Array.isArray(detail?.siblingIds) ? detail.siblingIds : [];
      if (
        !updatedId ||
        updatedId === currentAnimeId ||
        aliasIdsList.includes(updatedId) ||
        detailSiblings.includes(currentAnimeId) ||
        (isOggy && updatedId.toLowerCase().includes('oggy'))
      ) {
        if (Array.isArray(detail?.episodes) && detail.episodes.length > 0) {
          setEpisodes((prev) => {
            const merged = new Map<string, Episode>();
            for (const existingEp of prev) {
              if (!existingEp) continue;
              const s = Math.max(1, Number(existingEp.seasonNumber) || 1);
              const n = Math.max(1, Number(existingEp.episodeNumber) || 1);
              merged.set(`s${s}e${n}`, existingEp);
            }
            for (const nextEp of detail.episodes!) {
              if (!nextEp) continue;
              const s = Math.max(1, Number(nextEp.seasonNumber) || 1);
              const n = Math.max(1, Number(nextEp.episodeNumber) || 1);
              merged.set(`s${s}e${n}`, {
                ...nextEp,
                animeId: currentAnimeId,
                seasonNumber: s,
                episodeNumber: n,
              });
            }
            return sortEpisodesAscending(Array.from(merged.values()));
          });
        }
        void loadSeriesEpisodes();
      }
    };
    window.addEventListener('anivora-episodes-updated', onEpisodesUpdated);

    return () => {
      isMounted = false;
      window.removeEventListener('anivora-episodes-updated', onEpisodesUpdated);
    };
  }, [
    displayTitle,
    safeAnime.title,
    safeAnime.id,
    safeAnimeId,
    safeAnime.videoUrl,
    safeAnime.youtubeVideoId,
    safeAnime.youtubePlaylistId,
    safeAnime.posterUrl,
    safeAnime.totalSeasons,
    safeAnime.totalEpisodes,
    credits?.tmdbId,
    selectedSeason,
    isMovie,
    isBiggBoss,
    isOggy,
  ]);

  // Background pre-warm primary movie / active season Episode 1 stream URLs & HTTP media cache
  useEffect(() => {
    const seasonEps = (episodes || []).filter(
      (ep) => (Number(ep?.seasonNumber) || 1) === selectedSeason
    );
    const activeEpList = seasonEps.length > 0 ? seasonEps : episodes || [];
    const firstEpUrl = activeEpList[0]?.videoUrl || activeEpList[0]?.servers?.[0]?.url || '';
    const secondEpUrl = activeEpList[1]?.videoUrl || activeEpList[1]?.servers?.[0]?.url || '';

    if (resolvedCustomUrl || firstEpUrl) {
      pingRenderKeepAlive(resolvedCustomUrl || firstEpUrl, true);
    }
    if (resolvedCustomUrl && isValidPlayableStream(resolvedCustomUrl)) {
      prewarmStreamUrl(resolvedCustomUrl, { prebufferMedia: true });
    } else if (firstEpUrl && isValidPlayableStream(firstEpUrl)) {
      prewarmStreamUrl(firstEpUrl, { prebufferMedia: true });
    }
    if (firstEpUrl && resolvedCustomUrl && firstEpUrl !== resolvedCustomUrl && isValidPlayableStream(firstEpUrl)) {
      prewarmStreamUrl(firstEpUrl, { prebufferMedia: false });
    }
    if (secondEpUrl && secondEpUrl !== firstEpUrl && isValidPlayableStream(secondEpUrl)) {
      prewarmStreamUrl(secondEpUrl, { prebufferMedia: false });
    }
    return () => {
      releasePrewarmedVideoElement();
    };
  }, [resolvedCustomUrl, episodes, selectedSeason]);

  // Clean Storyline (Jikan MAL / TMDB / Wikipedia plot priority — zero cross-contamination or YouTube promo text)
  const cleanSynopsis = useMemo(() => {
    if (jikanInfo?.synopsis && jikanInfo.synopsis.length >= 30 && !isCrossContaminatedSeriesMeta(jikanInfo.synopsis, displayTitle)) {
      return cleanMovieSynopsis(jikanInfo.synopsis, displayTitle);
    }
    if (credits?.overview && credits.overview.trim().length >= 25 && !isCrossContaminatedSeriesMeta(credits.overview, displayTitle)) {
      return cleanMovieSynopsis(credits.overview, displayTitle);
    }
    if (wikiMovieInfo?.cleanSynopsis && wikiMovieInfo.cleanSynopsis.trim().length >= 30 && !isCrossContaminatedSeriesMeta(wikiMovieInfo.cleanSynopsis, displayTitle)) {
      return cleanMovieSynopsis(wikiMovieInfo.cleanSynopsis, displayTitle);
    }
    if (!isCrossContaminatedSeriesMeta(safeAnime.description, displayTitle)) {
      return cleanMovieSynopsis(safeAnime.description, displayTitle);
    }
    return `${displayTitle} — Streaming in HD on AniVora.`;
  }, [jikanInfo?.synopsis, credits?.overview, wikiMovieInfo?.cleanSynopsis, safeAnime.description, displayTitle]);

  // Clean Genre Pills (zero YouTube channel names like "Crunchyroll India" or "Muse Asia")
  const cleanGenres = useMemo(() => {
    const merged = [
      ...(Array.isArray(jikanInfo?.genres) ? jikanInfo.genres : []),
      ...(Array.isArray(credits?.genres) ? credits.genres : []),
      ...(Array.isArray(safeAnime.genres) ? safeAnime.genres : []),
    ];
    const seen = new Set<string>();
    const filtered: string[] = [];
    for (const g of merged) {
      const trimmed = String(g || '').trim();
      const lower = trimmed.toLowerCase();
      if (
        !trimmed ||
        YOUTUBE_PSEUDO_GENRES.has(lower) ||
        lower.includes('crunchyroll') ||
        lower.includes('muse') ||
        lower.includes('ani-one') ||
        lower.includes('goldmines') ||
        lower.includes('dubbed') ||
        seen.has(lower)
      ) {
        continue;
      }
      seen.add(lower);
      filtered.push(trimmed);
    }
    return filtered.length > 0
      ? filtered.slice(0, 4)
      : ['Action', 'Drama'];
  }, [jikanInfo?.genres, credits?.genres, safeAnime.genres]);

  // Dynamic Rating Score (never hardcoded 8.2!)
  const formattedRating = useMemo(() => {
    if (jikanInfo?.score && jikanInfo.score > 0) {
      return jikanInfo.score.toFixed(1);
    }
    if (credits?.voteAverage && credits.voteAverage > 0) {
      return credits.voteAverage.toFixed(1);
    }
    const raw = Number(safeAnime.rating);
    if (Number.isFinite(raw) && raw > 0) {
      return raw <= 5 ? Math.min(9.5, raw * 1.67).toFixed(1) : raw.toFixed(1);
    }
    return '7.8';
  }, [jikanInfo?.score, credits?.voteAverage, safeAnime.rating]);

  // Dynamic Release Year (never hardcoded 2026 and scrubs contaminated 1998 movie collision)
  const formattedYear = useMemo(() => {
    const safeYearRaw = Number(safeAnime.releaseYear);
    const contaminated1998 =
      safeYearRaw === 1998 &&
      (isCrossContaminatedSeriesMeta(safeAnime.description, displayTitle) ||
        Number(credits?.tmdbId) === 296437 ||
        Number(safeAnime.tmdbId) === 296437);
    const fallbackYear = !contaminated1998 && safeYearRaw > 1950 ? safeYearRaw : undefined;
    const candidate = jikanInfo?.year || credits?.releaseYear || fallbackYear;
    return candidate && Number(candidate) > 1950 ? Number(candidate) : 2026;
  }, [jikanInfo?.year, credits?.releaseYear, credits?.tmdbId, safeAnime.releaseYear, safeAnime.description, safeAnime.tmdbId, displayTitle]);

  const castSession = useCastSessionState();

  // Dynamic Duration / Episode Count
  const formattedDuration = useMemo(() => {
    if (isMovie) {
      return formatDurationBadge(safeAnime.duration || jikanInfo?.duration, credits?.runtimeMinutes, true);
    }
    const epTotal =
      episodes.length > 0
        ? episodes.length
        : jikanInfo?.episodesCount ||
          (safeAnime.totalEpisodes && safeAnime.totalEpisodes > 1 ? safeAnime.totalEpisodes : 12);
    return `${totalSeasonsCount || 1}S · ${epTotal} Ep`;
  }, [isMovie, safeAnime.duration, safeAnime.totalEpisodes, jikanInfo?.duration, jikanInfo?.episodesCount, credits?.runtimeMinutes, episodes.length, totalSeasonsCount]);

  // Top 3 cast/team profiles for overlapping Starring Bar (prioritizing real portraits, with clean initials fallback)
  const topStarringProfiles = useMemo(() => {
    const withPhotos = wikiCastProfiles.filter((p) => isRealCastPhotoUrl(p?.photoUrl));
    if (withPhotos.length >= 3) return withPhotos.slice(0, 3);
    const seen = new Set(withPhotos.map((p) => p.id));
    const filled = [...withPhotos];
    for (const candidate of [...wikiCastProfiles, ...teamProfiles]) {
      if (!candidate || seen.has(candidate.id)) continue;
      seen.add(candidate.id);
      filled.push(candidate);
      if (filled.length >= 3) break;
    }
    return filled;
  }, [wikiCastProfiles, teamProfiles]);
  const starringNamesLine = useMemo(() => {
    const source = topStarringProfiles.length > 0 ? topStarringProfiles : wikiCastProfiles.slice(0, 3);
    return source.length > 0 ? source.map((p) => p.name).join(' • ') : '';
  }, [topStarringProfiles, wikiCastProfiles]);

  // Similar Movies / Anime 3-column grid (strictly verified playable titles so users never hit dead cards)
  const similarMoviesList = useMemo(() => {
    const targetGenre = activeGenreFilter?.toLowerCase();
    const currentGenresLower = new Set((cleanGenres || []).map((g) => String(g || '').toLowerCase()));
    const normTitleKey = (t?: string) =>
      String(t || '')
        .toLowerCase()
        .replace(/\([^)]*\)/g, ' ')
        .replace(/[^a-z0-9]/g, '');

    const currentIsAnime = isStrictAnimeItem(safeAnime);
    const playableCatalog = (allCatalog || []).filter(
      (item) =>
        Boolean(item && item.id && item.id !== safeAnimeId) &&
        !isInternetArchiveAutoPostItem(item) &&
        !isBiggBossCatalogShow(item) &&
        !isExcludedBiggBossItem(item) &&
        (currentIsAnime ? isStrictAnimeItem(item) : !isStrictAnimeItem(item)) &&
        !isUnreleasedPlaceholderMovie(item) &&
        (hasPlayableDirectStream(item) || Boolean(item.tmdbId))
    );

    const playableByTmdb = new Map<number, Anime>();
    const playableByTitle = new Map<string, Anime>();
    for (const item of playableCatalog) {
      const tid = Number(item.tmdbId) || 0;
      if (tid > 0 && !playableByTmdb.has(tid)) playableByTmdb.set(tid, item);
      const nk = normTitleKey(item.title);
      if (nk && !playableByTitle.has(nk)) playableByTitle.set(nk, item);
    }

    const catalogMatches = playableCatalog
      .map((item) => {
        const itemGenres = (item?.genres || []).map((g) => String(g || '').toLowerCase());
        let score = 0;
        if (targetGenre && itemGenres.includes(targetGenre)) score += 10;
        for (const g of itemGenres) {
          if (currentGenresLower.has(g)) score += 3;
        }
        if (item?.type === safeAnime?.type) score += 2;
        return { item, score };
      })
      .filter((x) => (targetGenre ? x.score >= 10 : true))
      .sort((a, b) => b.score - a.score)
      .map((x) => x.item);

    // Cross-match TMDB similar suggestions strictly to verified playable entries in our catalog
    const matchedTmdbSimilar: Anime[] = [];
    for (const rawSim of credits?.similarItems || []) {
      if (!rawSim || rawSim.id === safeAnimeId) continue;
      const tid = Number(rawSim.tmdbId) || 0;
      const nk = normTitleKey(rawSim.title);
      const linked =
        (tid > 0 ? playableByTmdb.get(tid) : undefined) ||
        (nk ? playableByTitle.get(nk) : undefined);
      if (linked && !isExcludedBiggBossItem(linked)) {
        matchedTmdbSimilar.push(linked);
      }
    }

    const merged: Anime[] = [];
    const seenIds = new Set<string>([safeAnimeId]);
    const seenTitles = new Set<string>([displayTitle.toLowerCase()]);

    for (const candidate of [...matchedTmdbSimilar, ...catalogMatches]) {
      if (!candidate || !candidate.id) continue;
      const cTitle = cleanDisplayTitle(candidate.title || candidate.id).toLowerCase();
      if (seenIds.has(candidate.id) || (cTitle && seenTitles.has(cTitle))) continue;
      seenIds.add(candidate.id);
      if (cTitle) seenTitles.add(cTitle);
      merged.push(candidate);
      if (merged.length >= 6) break;
    }

    return merged;
  }, [allCatalog, credits?.similarItems, safeAnimeId, safeAnime.type, displayTitle, cleanGenres, activeGenreFilter]);

  useEffect(() => {
    if (!similarMoviesList || similarMoviesList.length === 0) return;
    const urls = similarMoviesList
      .map((item) => item?.posterUrl || (item as any)?.poster_path || item?.bannerUrl)
      .filter(Boolean) as string[];
    if (urls.length > 0) {
      prewarmPosterUrls(urls, 'w342', { maxCount: 6, immediate: false });
    }
  }, [similarMoviesList]);

  const effectiveTrailerUrl = jikanInfo?.trailerUrl || credits?.trailerUrl || safeAnime.trailerUrl || '';
  const trailerYoutubeId = extractYoutubeEmbedId(effectiveTrailerUrl);

  // Action Handlers
  const resolveInstantCachedLaunchUrl = (rawUrl: string): string => {
    const trimmed = (rawUrl || '').trim();
    if (!trimmed) return '';
    const archiveInfo = parseArchiveOrgVideoLink(trimmed);
    if (archiveInfo) {
      const cachedArchive = getCachedArchiveOrgStreamUrl(archiveInfo.identifier);
      if (cachedArchive) return cachedArchive;
    }
    if (isRenderStreamUrl(trimmed)) {
      const cachedRender = getCachedResolvedRenderStreamUrl(trimmed);
      if (cachedRender) return cachedRender;
    }
    return trimmed;
  };

  const handleWatchMainAction = async () => {
    // Release any detail-screen prebuffer socket so VideoPlayer starts immediately with 100% bandwidth
    releasePrewarmedVideoElement();

    const effectiveLaunchTmdbId =
      Number(resolvedTmdbId || safeAnime.tmdbId || credits?.tmdbId) || 0;
    const hasFastLaunchCatalogIds =
      !isBiggBossItem(safeAnime) &&
      (effectiveLaunchTmdbId > 0 ||
        Number(safeAnime.anilistId) > 0 ||
        Number(safeAnime.malId) > 0);
    const isSlowArchiveLaunchUrl = (raw?: string): boolean =>
      /(?:^|\.|\/\/)archive\.org\b/i.test(String(raw || ''));

    const allowYoutubeWatchNow = !isMovie || isYoutubeOnlyCatalogItem(safeAnime);
    const isWatchNowStreamValid = (url?: string) =>
      Boolean(
        url &&
          isValidPlayableStream(url) &&
          (allowYoutubeWatchNow || !isYoutubeUrl(url)) &&
          !(hasFastLaunchCatalogIds && isSlowArchiveLaunchUrl(url))
      );

    const directYoutubeUrl =
      allowYoutubeWatchNow && rawYoutubeId
        ? `https://www.youtube.com/watch?v=${rawYoutubeId}`
        : '';

    const ownedResolvedCustomUrl = isCurrentOwner ? resolvedCustomUrl : '';
    const primaryPlayableUrl =
      (ownedResolvedCustomUrl && isWatchNowStreamValid(ownedResolvedCustomUrl) ? ownedResolvedCustomUrl : '') ||
      (isWatchNowStreamValid(safeInitialVideoUrl) ? safeInitialVideoUrl : '') ||
      directYoutubeUrl;

    let candidateEpisodes = (isCurrentOwner ? episodes : []).filter(
      (e) => !e?.animeId || String(e.animeId).trim() === safeAnimeId
    );
    if (!isMovie && candidateEpisodes.length === 0 && typeof window !== 'undefined') {
      try {
        const rawCached = localStorage.getItem(`anivora_local_episodes_${safeAnimeId}`);
        if (rawCached) {
          const parsed = JSON.parse(rawCached);
          if (Array.isArray(parsed) && parsed.length > 0) {
            candidateEpisodes = parsed;
          }
        }
      } catch {
        // ignore
      }
    }
    if (!isMovie && candidateEpisodes.length > 0) {
      const sortedEps = sortEpisodesAscending(candidateEpisodes);
      const firstEp = sortedEps.find((e) => Number(e.episodeNumber) === 1) || sortedEps[0];
      if (firstEp) {
        const rawChosenUrl =
          (firstEp.videoUrl && isValidPlayableStream(firstEp.videoUrl) ? firstEp.videoUrl : '') ||
          '';
        const chosenUrl = resolveInstantCachedLaunchUrl(rawChosenUrl);
        if (chosenUrl) {
          pingRenderKeepAlive(chosenUrl, true);
        }
        const filteredEpServers = Array.isArray(firstEp.servers)
          ? firstEp.servers.filter((s) => isValidPlayableStream(s?.url))
          : [];
        onPlayEpisode({
          ...firstEp,
          animeId: safeAnimeId,
          youtubeVideoId: firstEp.youtubeVideoId || undefined,
          videoUrl: chosenUrl,
          servers: filteredEpServers.length > 0 ? filteredEpServers : undefined,
          subtitleUrl: firstEp.subtitleUrl || safeAnime.subtitleUrl,
          ...(effectiveLaunchTmdbId > 0 ? { resolvedTmdbId: effectiveLaunchTmdbId } : {}),
          resolvedMediaType: 'tv',
        } as Episode);
        return;
      }
    }

    const cleanAnimeServers = Array.isArray(safeAnime.servers)
      ? safeAnime.servers.filter((s) => isWatchNowStreamValid(s?.url))
      : [];

    if (primaryPlayableUrl || cleanAnimeServers.length > 0) {
      const effectivePrimaryUrl =
        primaryPlayableUrl || (cleanAnimeServers[0]?.url ? cleanAnimeServers[0].url : '');
      const cleanCustom = sanitizeVideoStream(
        effectivePrimaryUrl,
        safeAnime.streamType,
        safeAnimeId || displayTitle,
        looksLikeAnime
      );
      const launchUrl = resolveInstantCachedLaunchUrl(cleanCustom.videoUrl || effectivePrimaryUrl);
      if (launchUrl) {
        pingRenderKeepAlive(launchUrl, true);
      }
      onPlayEpisode({
        id: `${safeAnimeId}-play`,
        animeId: safeAnimeId,
        seasonNumber: 1,
        episodeNumber: 1,
        title: displayTitle,
        duration: safeAnime.duration || jikanInfo?.duration || 'Full Stream',
        thumbnailUrl: heroArtSources.posterUrl || safeAnime.posterUrl || '',
        videoUrl: launchUrl,
        servers: cleanAnimeServers,
        subtitleUrl: safeAnime.subtitleUrl,
        youtubeVideoId: allowYoutubeWatchNow ? rawYoutubeId || undefined : undefined,
        streamType: cleanCustom.streamType,
        published: true,
        ...(Number(resolvedTmdbId || safeAnime.tmdbId || credits?.tmdbId) > 0
          ? { resolvedTmdbId: Number(resolvedTmdbId || safeAnime.tmdbId || credits?.tmdbId) }
          : {}),
        resolvedMediaType: isMovie ? 'movie' : 'tv',
      } as Episode);
      return;
    }

    const tid = resolvedTmdbId || safeAnime.tmdbId || credits?.tmdbId;
    if (!tid) {
      void resolveTmdbIdForAnime(displayTitle, isMovie, undefined, safeAnimeId).then((foundTid) => {
        if (foundTid) setResolvedTmdbId(foundTid);
      });
    }

    onPlayEpisode({
      id: `${safeAnimeId}-stream-${tid || 'direct'}`,
      animeId: safeAnimeId,
      seasonNumber: 1,
      episodeNumber: 1,
      title: displayTitle,
      duration: safeAnime?.duration || jikanInfo?.duration || 'Full Stream',
      thumbnailUrl: heroArtSources.posterUrl || safeAnime?.posterUrl || '',
      videoUrl: '',
      servers: cleanAnimeServers,
      subtitleUrl: safeAnime?.subtitleUrl,
      youtubeVideoId: allowYoutubeWatchNow ? rawYoutubeId || undefined : undefined,
      streamType: 'mp4',
      published: true,
      ...(Number(tid) > 0 ? { resolvedTmdbId: Number(tid) } : {}),
      resolvedMediaType: isMovie ? 'movie' : 'tv',
    } as Episode);
  };

  const handleToggleLike = () => {
    const next = !isLiked;
    setIsLiked(next);
    const set = new Set(getCachedLikedIdsSet());
    if (next) set.add(safeAnimeId);
    else set.delete(safeAnimeId);
    persistCachedLikedIdsSet(set);
  };

  const handleShare = async () => {
    const shareUrl = window.location.href;
    const shareText = `Watch ${displayTitle} on AniVora`;
    if (navigator.share) {
      try {
        await navigator.share({ title: displayTitle, text: shareText, url: shareUrl });
        return;
      } catch {
        // user cancelled or unsupported -> fall back to clipboard
      }
    }
    try {
      await navigator.clipboard.writeText(`${shareText} - ${shareUrl}`);
      triggerToast(t('details.linkCopied'));
    } catch {
      triggerToast(`${displayTitle}`);
    }
  };

  // Memoize Next Episode suggestion after Frame 1 hydration so open tap never scans localStorage synchronously
  const nextEpisodeQuickObj = useMemo(() => {
    if (!isModalBodyReady || isMovie) return null;
    const seasonEps = (episodes || []).filter((e) => (Number(e?.seasonNumber) || 1) === selectedSeason);
    const activeEps = seasonEps.length > 0 ? seasonEps : episodes;
    if (activeEps.length <= 1) return null;

    let lastEpNum = 1;
    if (typeof window !== 'undefined') {
      try {
        const lowerDisplayTitle = displayTitle.toLowerCase();
        const uid = auth.currentUser?.uid;
        const candidateKeys = [
          uid ? `anivora_history_${uid}` : '',
          'anivora_history_guest_local',
        ].filter(Boolean);
        for (const k of candidateKeys) {
          const raw = localStorage.getItem(k);
          if (!raw) continue;
          const arr = JSON.parse(raw);
          if (!Array.isArray(arr)) continue;
          const found = arr.find(
            (r: any) =>
              r &&
              (r.animeId === safeAnimeId ||
                String(r.episodeId || '').startsWith(safeAnimeId) ||
                String(r.title || '').toLowerCase().includes(lowerDisplayTitle))
          );
          if (found) {
            const m = String(found.episodeId || found.title || '').match(/e(?:p(?:isode)?)?\s*(\d+)/i);
            if (m) {
              lastEpNum = Math.max(1, Number(m[1]) || 1);
            }
            break;
          }
        }
      } catch {
        // ignore storage errors
      }
    }

    return (
      activeEps.find((e) => (Number(e?.episodeNumber) || 0) === lastEpNum + 1) ||
      activeEps[1] ||
      null
    );
  }, [isModalBodyReady, isMovie, episodes, selectedSeason, safeAnimeId, displayTitle]);

  const displaySeasonEpisodes = useMemo(() => {
    if (!Array.isArray(episodes) || episodes.length === 0) return [];
    const seasonEps = episodes.filter((ep) => (Number(ep?.seasonNumber) || 1) === selectedSeason);
    const base = seasonEps.length > 0 ? seasonEps : episodes;
    if (base.length <= 60) return base;
    return episodeSortOrder === 'newest' ? base.slice().reverse() : base;
  }, [episodes, selectedSeason, episodeSortOrder]);

  const episodeRangeBuckets = useMemo(() => {
    const total = displaySeasonEpisodes.length;
    if (total <= 60) return [];
    const step = total > 800 ? 500 : total > 240 ? 100 : 50;
    const buckets: Array<{ startIdx: number; label: string }> = [];
    for (let start = 0; start < total; start += step) {
      const end = Math.min(total - 1, start + step - 1);
      const firstEpNum = Number(displaySeasonEpisodes[start]?.episodeNumber) || start + 1;
      const lastEpNum = Number(displaySeasonEpisodes[end]?.episodeNumber) || end + 1;
      buckets.push({
        startIdx: start,
        label: `Ep ${firstEpNum}–${lastEpNum}`,
      });
    }
    return buckets;
  }, [displaySeasonEpisodes]);

  const handlePlayEpisodeRow = useCallback(
    (ep: Episode, cleanEpTitle: string, epThumb: string) => {
      const epSpecificUrl =
        ep?.videoUrl && isValidPlayableStream(ep.videoUrl) ? ep.videoUrl.trim() : '';
      const epSpecificServers = Array.isArray(ep?.servers)
        ? ep.servers.filter((s) => isValidPlayableStream(s?.url))
        : undefined;
      const effectiveTid = Number(tmdbIdRef.current || safeAnimeRef.current?.tmdbId) || 0;
      onPlayEpisode({
        ...ep,
        animeId: safeAnimeId,
        title: cleanEpTitle,
        thumbnailUrl: epThumb,
        videoUrl: epSpecificUrl,
        servers: epSpecificServers && epSpecificServers.length > 0 ? epSpecificServers : undefined,
        subtitleUrl: ep?.subtitleUrl || safeAnimeRef.current?.subtitleUrl,
        ...(effectiveTid > 0 ? { resolvedTmdbId: effectiveTid } : {}),
        resolvedMediaType: isMovie ? 'movie' : 'tv',
      } as Episode);
    },
    [onPlayEpisode, safeAnimeId, isMovie]
  );

  const handleSelectSimilarItem = useCallback(
    (simItem: Anime, cleanSimTitle: string) => {
      if (onSelectAnime) {
        const isSimMovie = inferIsMovieForCredits(simItem);
        prewarmTmdbCredits(cleanSimTitle, isSimMovie, simItem.tmdbId);
        onSelectAnime(simItem);
        return;
      }
      const simYtId =
        simItem?.youtubeVideoId || (simItem as any)?.youtubeId || (simItem as any)?.videoId;
      const isSimMovie = inferIsMovieForCredits(simItem);
      const simTid = Number(simItem?.tmdbId) || 0;
      void onPlayEpisode({
        id: `${simItem.id}-sim`,
        animeId: simItem.id,
        seasonNumber: 1,
        episodeNumber: 1,
        title: cleanSimTitle,
        duration: simItem.duration || 'Full Stream',
        thumbnailUrl: simItem.posterUrl,
        videoUrl:
          simItem.videoUrl ||
          (simYtId ? `https://www.youtube.com/watch?v=${simYtId}` : ''),
        streamType: 'embed',
        published: true,
        ...(simTid > 0 ? { resolvedTmdbId: simTid } : {}),
        resolvedMediaType: isSimMovie ? 'movie' : 'tv',
      } as Episode);
    },
    [onSelectAnime, onPlayEpisode]
  );

  const visibleSeasonEpisodes = useMemo(() => {
    const safeStart =
      episodeRangeStart > 0 && episodeRangeStart < displaySeasonEpisodes.length
        ? episodeRangeStart
        : 0;
    return displaySeasonEpisodes.slice(safeStart, safeStart + episodeVisibleCount);
  }, [displaySeasonEpisodes, episodeRangeStart, episodeVisibleCount]);

  const episodeFallbackThumb =
    heroArtSources?.bannerUrl || heroArtSources?.posterUrl || safeAnime.bannerUrl || safeAnime.posterUrl || '';
  const episodeFallbackBanner =
    heroArtSources?.bannerUrl || safeAnime.bannerUrl || safeAnime.posterUrl || '';

  const handleWatchMainActionRef = useRef(handleWatchMainAction);
  handleWatchMainActionRef.current = handleWatchMainAction;
  const handleToggleLikeRef = useRef(handleToggleLike);
  handleToggleLikeRef.current = handleToggleLike;
  const handleShareRef = useRef(handleShare);
  handleShareRef.current = handleShare;
  const nextEpisodeQuickRef = useRef(nextEpisodeQuickObj);
  nextEpisodeQuickRef.current = nextEpisodeQuickObj;
  const heroArtSourcesRef = useRef(heroArtSources);
  heroArtSourcesRef.current = heroArtSources;
  const episodesRef = useRef(episodes);
  episodesRef.current = episodes;
  const selectedSeasonRef = useRef(selectedSeason);
  selectedSeasonRef.current = selectedSeason;

  const handleStableWatch = useCallback(() => {
    void handleWatchMainActionRef.current();
  }, []);

  const handleStablePrewarmWatch = useCallback(() => {
    const currentAnime = safeAnimeRef.current;
    prewarmAnimeCardOnTouch(currentAnime, { prebufferMedia: true });
    if (!isMovie && episodesRef.current.length > 0) {
      const firstEp =
        episodesRef.current.find((ep) => (Number(ep?.seasonNumber) || 1) === selectedSeasonRef.current) ||
        episodesRef.current[0];
      if (firstEp?.videoUrl) prewarmStreamUrl(firstEp.videoUrl, { prebufferMedia: true });
    }
  }, [isMovie]);

  const handleStablePlayNextEpisode = useCallback(() => {
    const nextEp = nextEpisodeQuickRef.current;
    if (!nextEp) return;
    const art = heroArtSourcesRef.current;
    const currentAnime = safeAnimeRef.current;
    const cleanEpTitle =
      cleanDisplayTitle(nextEp.title) || `Episode ${nextEp.episodeNumber || 2}`;
    const epThumb =
      nextEp.thumbnailUrl ||
      art?.bannerUrl ||
      art?.posterUrl ||
      currentAnime.bannerUrl ||
      currentAnime.posterUrl ||
      '';
    const effectiveTid = Number(tmdbIdRef.current || currentAnime?.tmdbId) || 0;
    onPlayEpisode({
      ...nextEp,
      animeId: safeAnimeId,
      title: cleanEpTitle,
      thumbnailUrl: epThumb,
      videoUrl:
        nextEp.videoUrl && isValidPlayableStream(nextEp.videoUrl)
          ? nextEp.videoUrl.trim()
          : '',
      subtitleUrl: nextEp.subtitleUrl || currentAnime?.subtitleUrl,
      ...(effectiveTid > 0 ? { resolvedTmdbId: effectiveTid } : {}),
      resolvedMediaType: isMovie ? 'movie' : 'tv',
    } as Episode);
  }, [onPlayEpisode, safeAnimeId, isMovie]);

  const handleStableToggleWatchlist = useCallback(() => {
    onToggleWatchlist(safeAnimeId);
  }, [onToggleWatchlist, safeAnimeId]);

  const handleStableToggleLike = useCallback(() => {
    handleToggleLikeRef.current();
  }, []);

  const handleStableOpenTrailer = useCallback(() => {
    setShowTrailerModal(true);
  }, []);

  const handleStableShare = useCallback(() => {
    void handleShareRef.current();
  }, []);

  const offlineDownloads = useOfflineDownloads();
  const offlineDownloadsById = useMemo(() => {
    const map = new Map<string, OfflineDownloadItem>();
    for (const item of offlineDownloads) {
      map.set(item.id, item);
    }
    return map;
  }, [offlineDownloads]);

  const activeSeasonEpsForDownload = useMemo(
    () => (episodes || []).filter((ep) => (Number(ep?.seasonNumber) || 1) === selectedSeason),
    [episodes, selectedSeason]
  );
  const primaryEpisodeForDownload = useMemo(() => {
    if (isMovie) return undefined;
    const pool = activeSeasonEpsForDownload.length > 0 ? activeSeasonEpsForDownload : episodes || [];
    return pool.find((e) => Number(e?.episodeNumber) === 1) || pool[0];
  }, [isMovie, activeSeasonEpsForDownload, episodes]);

  const mainDownloadId = useMemo(
    () =>
      !isMovie && primaryEpisodeForDownload?.id
        ? `${safeAnimeId}__${primaryEpisodeForDownload.id}`
        : safeAnimeId,
    [isMovie, primaryEpisodeForDownload?.id, safeAnimeId]
  );
  const mainDownloadRecord = offlineDownloadsById.get(mainDownloadId);

  // Read-only resolver: inspects ONLY the currently active server / resolved stream URL (zero server mutations)
  const resolveEpisodeActiveServerDownloadUrl = useCallback(
    (ep: Episode): string => {
      const epSeason = Math.max(1, Number(ep?.seasonNumber) || selectedSeasonRef.current || 1);
      const epNumber = Math.max(1, Number(ep?.episodeNumber) || 1);
      const perEpisodeStorageId = `${safeAnimeId}-s${epSeason}e${epNumber}`;
      const audioPref = getSavedPrefAudio();
      const savedActiveServer = getWorkingServerForVideo(perEpisodeStorageId, audioPref);
      const directCandidate =
        (ep?.videoUrl && isValidPlayableStream(ep.videoUrl) ? ep.videoUrl.trim() : '') ||
        ((ep as any)?.primaryStreamUrl && isValidPlayableStream((ep as any).primaryStreamUrl)
          ? String((ep as any).primaryStreamUrl).trim()
          : '') ||
        ((ep as any)?.hindiStreamUrl && isValidPlayableStream((ep as any).hindiStreamUrl)
          ? String((ep as any).hindiStreamUrl).trim()
          : '') ||
        (Array.isArray(ep?.servers)
          ? ep.servers.find((s) => isValidPlayableStream(s?.url))?.url?.trim() || ''
          : '') ||
        (savedActiveServer?.url && isValidPlayableStream(savedActiveServer.url)
          ? savedActiveServer.url.trim()
          : '');
      if (directCandidate) return resolveInstantCachedLaunchUrl(directCandidate);

      const tid = Number(tmdbIdRef.current || safeAnimeRef.current?.tmdbId) || 0;
      if (tid > 0 && !isBiggBossItem(safeAnimeRef.current)) {
        const activeMirror = buildSandboxSafeEmbedMirrors(tid, true, epSeason, epNumber, {
          videoId: perEpisodeStorageId,
          isAnime: isAnimeMediaItem(safeAnimeRef.current),
          anilistId: Number(safeAnimeRef.current?.anilistId) || undefined,
          malId: Number(safeAnimeRef.current?.malId) || undefined,
          title: cleanDisplayTitle(safeAnimeRef.current?.title || ep?.title || ''),
          audioPref: audioPref || 'hi',
          subPref: getSavedPrefSubtitle() || 'hi',
          captionsOn: getSavedCaptionsEnabled(),
        })[0];
        if (activeMirror) return activeMirror;
      }
      return '';
    },
    [safeAnimeId]
  );

  const resolveMainActiveServerDownloadUrlSync = useCallback((): string => {
    const currentAnime = safeAnimeRef.current;
    const audioPref = getSavedPrefAudio();
    const savedActiveServer = getWorkingServerForVideo(safeAnimeId, audioPref);
    if (savedActiveServer?.url && isValidPlayableStream(savedActiveServer.url)) {
      return resolveInstantCachedLaunchUrl(savedActiveServer.url.trim());
    }

    const adminOv = findAdminTitleStreamOverride({
      tmdbId: Number(tmdbIdRef.current || currentAnime?.tmdbId) || 0,
      title: displayTitle,
      videoId: safeAnimeId,
    });
    const adminOvUrl =
      audioPref === 'en'
        ? adminOv?.server1EnUrl || adminOv?.server1HiUrl
        : adminOv?.server1HiUrl || adminOv?.server1EnUrl;
    if (adminOvUrl && isValidPlayableStream(adminOvUrl)) {
      return resolveInstantCachedLaunchUrl(adminOvUrl.trim());
    }

    const ownedResolvedCustomUrl = isCurrentOwner ? resolvedCustomUrl : '';
    const candidate =
      (ownedResolvedCustomUrl && isValidPlayableStream(ownedResolvedCustomUrl)
        ? ownedResolvedCustomUrl.trim()
        : '') ||
      (isValidPlayableStream(safeInitialVideoUrl) ? safeInitialVideoUrl.trim() : '') ||
      (Array.isArray(currentAnime?.servers)
        ? currentAnime.servers.find((s) => isValidPlayableStream(s?.url))?.url?.trim() || ''
        : '') ||
      (rawYoutubeId ? `https://www.youtube.com/watch?v=${rawYoutubeId}` : '');
    if (candidate) return resolveInstantCachedLaunchUrl(candidate);

    const tid = Number(tmdbIdRef.current || currentAnime?.tmdbId) || 0;
    if (tid > 0 && !isBiggBossItem(currentAnime)) {
      const verified = findExactVerifiedDirectStreamForTitle({
        tmdbId: tid,
        title: displayTitle,
        isSeries: false,
      });
      if (verified?.primaryUrl && isValidPlayableStream(verified.primaryUrl)) {
        return resolveInstantCachedLaunchUrl(verified.primaryUrl.trim());
      }
    }
    return '';
  }, [displayTitle, isCurrentOwner, rawYoutubeId, resolvedCustomUrl, safeAnimeId, safeInitialVideoUrl]);

  const handleDownloadEpisodeRow = useCallback(
    (ep: Episode, cleanEpTitle: string, epThumb: string) => {
      const dlId = `${safeAnimeId}__${ep.id}`;
      const existing = offlineDownloadsById.get(dlId);
      if (existing?.status === 'downloading') {
        pauseMediaDownload(dlId);
        triggerToast(`Paused at ${existing.progress}% · Tap again to Resume or manage in My Downloads.`);
        return;
      }
      if (existing?.status === 'paused') {
        void resumeMediaDownload(dlId, triggerToast);
        return;
      }

      const activeEpUrl = resolveEpisodeActiveServerDownloadUrl(ep);
      const epSeasonNum = Math.max(1, Number(ep?.seasonNumber) || selectedSeasonRef.current || 1);
      const epNumberVal = Math.max(1, Number(ep?.episodeNumber) || 1);
      const currentAnime = safeAnimeRef.current;
      const epCandidateUrls = [
        activeEpUrl,
        ...(Array.isArray(ep?.servers)
          ? ep.servers.map((s) => (s?.url ? String(s.url).trim() : ''))
          : []),
      ].filter(Boolean);

      void startMediaDownload({
        id: dlId,
        animeId: safeAnimeId,
        episodeId: ep.id,
        tmdbId: Number(tmdbIdRef.current || currentAnime?.tmdbId) || undefined,
        mediaType: 'tv',
        title: displayTitle,
        episodeTitle: `S${epSeasonNum}·E${epNumberVal}${cleanEpTitle ? ` · ${cleanEpTitle}` : ''}`,
        posterUrl: epThumb || currentAnime?.posterUrl || currentAnime?.bannerUrl || '',
        videoUrl: activeEpUrl && !activeEpUrl.startsWith('anivora-companion://') ? activeEpUrl : '',
        candidateUrls: epCandidateUrls,
        resolveDynamicUrl:
          activeEpUrl && !activeEpUrl.startsWith('anivora-companion://')
            ? undefined
            : async () => {
                let resolvedTid = Number(tmdbIdRef.current || currentAnime?.tmdbId) || 0;
                if (resolvedTid <= 0) {
                  resolvedTid =
                    Number(
                      await withEpisodeTimeout(
                        resolveTmdbIdForAnime(displayTitle, false, currentAnime?.tmdbId, safeAnimeId),
                        1500,
                        0
                      )
                    ) || 0;
                }
                if ((resolvedTid > 0 || Number(currentAnime?.anilistId) > 0) && !isBiggBossItem(currentAnime)) {
                  const companionTracks = await withEpisodeTimeout(
                    resolveCompanionMultiSourceStreams({
                      tmdbId: resolvedTid,
                      isSeries: true,
                      season: epSeasonNum,
                      episode: epNumberVal,
                      isAnime: isAnimeMediaItem(currentAnime),
                      anilistId: Number(currentAnime?.anilistId) || undefined,
                      title: cleanDisplayTitle(currentAnime?.title || ep?.title || displayTitle),
                      preferredAudio: (getSavedPrefAudio() || 'hi') as any,
                    }).catch(() => []),
                    2400,
                    []
                  );
                  const directCompanion = companionTracks.find((t) => Boolean(t?.streamUrl))?.streamUrl;
                  if (directCompanion) return directCompanion;

                  if (activeEpUrl && !activeEpUrl.startsWith('anivora-companion://')) {
                    return activeEpUrl;
                  }
                  const mirror = buildSandboxSafeEmbedMirrors(resolvedTid, true, epSeasonNum, epNumberVal, {
                    videoId: `${safeAnimeId}-s${epSeasonNum}e${epNumberVal}`,
                    isAnime: isAnimeMediaItem(currentAnime),
                    anilistId: Number(currentAnime?.anilistId) || undefined,
                    malId: Number(currentAnime?.malId) || undefined,
                    title: cleanDisplayTitle(currentAnime?.title || ep?.title || displayTitle),
                    audioPref: getSavedPrefAudio() || 'hi',
                    subPref: getSavedPrefSubtitle() || 'hi',
                    captionsOn: getSavedCaptionsEnabled(),
                  })[0];
                  if (mirror) return mirror;
                }
                return activeEpUrl || '';
              },
        allowStreamingSaveFallback: true,
        onToast: triggerToast,
      });
    },
    [displayTitle, offlineDownloadsById, resolveEpisodeActiveServerDownloadUrl, safeAnimeId, triggerToast]
  );

  const handleDownloadMainAction = useCallback(() => {
    const existing = offlineDownloadsById.get(mainDownloadId);
    if (existing?.status === 'downloading') {
      pauseMediaDownload(mainDownloadId);
      triggerToast(
        existing.progress > 0
          ? `Paused at ${existing.progress}% · Tap again to Resume or manage in My Downloads.`
          : 'Download paused · Tap again to Resume or manage in My Downloads.'
      );
      return;
    }
    if (existing?.status === 'paused') {
      void resumeMediaDownload(mainDownloadId, triggerToast);
      return;
    }

    if (!isMovie && primaryEpisodeForDownload) {
      const cleanEpTitle =
        cleanDisplayTitle(primaryEpisodeForDownload.title) ||
        `Episode ${primaryEpisodeForDownload.episodeNumber || 1}`;
      const art = heroArtSourcesRef.current;
      const epThumb =
        primaryEpisodeForDownload.thumbnailUrl ||
        art?.bannerUrl ||
        art?.posterUrl ||
        safeAnimeRef.current?.posterUrl ||
        '';
      handleDownloadEpisodeRow(primaryEpisodeForDownload, cleanEpTitle, epThumb);
      return;
    }

    const currentAnime = safeAnimeRef.current;
    const syncActiveUrl = resolveMainActiveServerDownloadUrlSync();
    const tid = Number(tmdbIdRef.current || currentAnime?.tmdbId) || 0;

    void startMediaDownload({
      id: mainDownloadId,
      animeId: safeAnimeId,
      tmdbId: tid || undefined,
      mediaType: 'movie',
      title: displayTitle,
      posterUrl:
        heroArtSourcesRef.current?.posterUrl ||
        currentAnime?.posterUrl ||
        currentAnime?.bannerUrl ||
        '',
      videoUrl: syncActiveUrl && !syncActiveUrl.startsWith('anivora-companion://') ? syncActiveUrl : '',
      resolveDynamicUrl:
        syncActiveUrl && !syncActiveUrl.startsWith('anivora-companion://')
          ? undefined
          : async () => {
              let resolvedTid = tid;
              if (resolvedTid <= 0) {
                resolvedTid =
                  Number(
                    await withEpisodeTimeout(
                      resolveTmdbIdForAnime(displayTitle, true, currentAnime?.tmdbId, safeAnimeId),
                      1200,
                      0
                    )
                  ) || 0;
              }

              const [fsUrl, onDemand, companionTracks] = await Promise.all([
                withEpisodeTimeout(
                  fetchMovieVideoUrlFromFirestore(safeAnimeId, currentAnime?.title, {
                    tmdbId: resolvedTid || undefined,
                    imdbId: currentAnime?.imdbId,
                    releaseYear: currentAnime?.releaseYear,
                  }).catch(() => ''),
                  2200,
                  ''
                ),
                withEpisodeTimeout(
                  resolveOnDemandTmdbMovieStream(
                    resolvedTid || undefined,
                    displayTitle,
                    currentAnime?.releaseYear
                  ).catch(() => ''),
                  2200,
                  ''
                ),
                (resolvedTid > 0 || Number(currentAnime?.anilistId) > 0) && !isBiggBossItem(currentAnime)
                  ? withEpisodeTimeout(
                      resolveCompanionMultiSourceStreams({
                        tmdbId: resolvedTid,
                        isSeries: false,
                        season: 1,
                        episode: 1,
                        isAnime: isAnimeMediaItem(currentAnime),
                        anilistId: Number(currentAnime?.anilistId) || undefined,
                        title: displayTitle,
                        preferredAudio: (getSavedPrefAudio() || 'hi') as any,
                      }).catch(() => []),
                      2800,
                      []
                    )
                  : Promise.resolve([]),
              ]);

              if (fsUrl && isValidPlayableStream(fsUrl)) return fsUrl.trim();
              if (onDemand && isValidPlayableStream(onDemand)) return onDemand.trim();
              const directCompanion = companionTracks.find((t) => Boolean(t?.streamUrl))?.streamUrl;
              if (directCompanion) return directCompanion;

              if ((resolvedTid > 0 || Number(currentAnime?.anilistId) > 0) && !isBiggBossItem(currentAnime)) {
                const mirror = buildSandboxSafeEmbedMirrors(resolvedTid, false, 1, 1, {
                  videoId: safeAnimeId,
                  isAnime: isAnimeMediaItem(currentAnime),
                  anilistId: Number(currentAnime?.anilistId) || undefined,
                  malId: Number(currentAnime?.malId) || undefined,
                  title: displayTitle,
                  audioPref: getSavedPrefAudio() || 'hi',
                  subPref: getSavedPrefSubtitle() || 'hi',
                  captionsOn: getSavedCaptionsEnabled(),
                })[0];
                if (mirror) return mirror;
              }
              return syncActiveUrl || '';
            },
      allowStreamingSaveFallback: true,
      onToast: triggerToast,
    });
  }, [
    displayTitle,
    handleDownloadEpisodeRow,
    isMovie,
    mainDownloadId,
    offlineDownloadsById,
    primaryEpisodeForDownload,
    resolveMainActiveServerDownloadUrlSync,
    safeAnimeId,
    triggerToast,
  ]);

  const handleDownloadMainActionRef = useRef(handleDownloadMainAction);
  handleDownloadMainActionRef.current = handleDownloadMainAction;
  const handleStableDownloadMain = useCallback(() => {
    handleDownloadMainActionRef.current();
  }, []);

  const handleStableOpenCastSheet = useCallback(() => {
    setShowCastSheet(true);
  }, []);

  const handleStableSelectCastCard = useCallback((member: WikiCastProfile) => {
    setSelectedActorNotice(member);
    setShowCastSheet(true);
  }, []);

  const handleStableToggleSynopsis = useCallback(() => {
    setIsSynopsisExpanded((prev) => !prev);
  }, []);

  const handleStableSelectGenre = useCallback((genre: string) => {
    setActiveGenreFilter((prev) => (prev === genre ? null : genre));
  }, []);

  const seededHeaderStats = useMemo(
    () => computeSeededStats(safeAnimeId || displayTitle, (safeAnime as any)?.tmdbPopularity),
    [safeAnimeId, displayTitle, safeAnime]
  );

  if (!anime || typeof anime !== 'object') {
    return (
      <div className={`fixed inset-0 z-[100000] ${isClosing ? 'ios-modal-exit' : 'ios-modal-enter'} bg-[#0a0a0a] flex flex-col items-center justify-center p-6 text-center text-white`}>
        <button
          type="button"
          onClick={handleSmoothClose}
          style={{ zIndex: 100005 }}
          aria-label={t('common.back')}
          className="fixed top-[calc(0.85rem+env(safe-area-inset-top,0px))] left-4 w-11 h-11 rounded-full bg-black/85 hover:bg-black border border-white/25 flex items-center justify-center text-white shadow-xl cursor-pointer touch-manipulation"
        >
          <ChevronLeft className="w-5 h-5" />
        </button>
        <p className="text-sm font-bold text-neutral-300">{t('details.unableToDisplay')}</p>
      </div>
    );
  }

  const rawViewsCount = Number(
    (safeAnime as any)?.viewsCount ||
      (safeAnime as any)?.viewCount ||
      (safeAnime as any)?.views ||
      seededHeaderStats.views
  );
  const rawDownloadsCount = Number(
    (safeAnime as any)?.downloadCount ||
      (safeAnime as any)?.downloads ||
      seededHeaderStats.downloads
  );
  const formattedViewsCount = formatCompactStatCount(rawViewsCount);
  const formattedDownloadsCount = formatCompactStatCount(rawDownloadsCount);

  const primaryRgb = ambientPalette.primary.join(',');
  const secondaryRgb = ambientPalette.secondary.join(',');
  const backdropImageUrl =
    heroArtSources.posterUrl ||
    heroArtSources.bannerUrl ||
    (safeAnime as any)?.poster_path ||
    (safeAnime as any)?.backdrop_path ||
    '';
  const fallbackBackdropUrl =
    heroArtSources.bannerUrl ||
    heroArtSources.posterUrl ||
    (safeAnime as any)?.backdrop_path ||
    (safeAnime as any)?.poster_path ||
    '';
  const typeBadgeLabel =
    isBiggBoss || isBiggBossCatalogShow(safeAnime)
      ? 'Bigg Boss'
      : isMovie
        ? t('details.typeMovies')
        : t('details.typeSeries');
  const starringSubtitle =
    starringNamesLine ||
    studiosList.join(' • ') ||
    teamProfiles
      .slice(0, 2)
      .map((member) => member.name)
      .join(' • ');
  const nextEpisodeLabel = nextEpisodeQuickObj
    ? `Next S${nextEpisodeQuickObj.seasonNumber || selectedSeason}:E${nextEpisodeQuickObj.episodeNumber || 2}`
    : null;

  return (
    <div
      data-tv-dialog="true"
      style={{ contain: 'layout style paint', isolation: 'isolate' }}
      className={`fixed inset-0 z-[100000] ${isClosing ? 'ios-modal-exit' : 'ios-modal-enter'} bg-[#07080c] overflow-hidden select-none`}
    >
      {/* Full-Screen Subtly Discernible Movie Poster/Backdrop + Frosted Glass Blur + Dynamic Color Extraction */}
      <DetailBackdropLayer
        backdropImageUrl={backdropImageUrl}
        fallbackPosterUrl={fallbackBackdropUrl}
        primaryRgb={primaryRgb}
        secondaryRgb={secondaryRgb}
      />

      {/* Floating Glass Top Bar: Back (<), Cast to TV & More Options (⋮)
          Mounted OUTSIDE modalScrollRef on its own static GPU layer so vertical scrolling NEVER causes fixed-bar jitter */}
      <div
        style={{ zIndex: 100005, transform: 'translate3d(0, 0, 0)' }}
        className="absolute top-0 left-0 right-0 md:max-w-md lg:max-w-2xl xl:max-w-3xl mx-auto pt-[calc(0.85rem+env(safe-area-inset-top,0px))] px-4 flex items-center justify-between pointer-events-none"
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            handleSmoothClose();
          }}
          aria-label="Back"
          className="pointer-events-auto w-11 h-11 rounded-full iphone-glass-icon flex items-center justify-center text-white cursor-pointer touch-manipulation"
        >
          <ChevronLeft className="w-[19px] h-[19px]" strokeWidth={1.95} />
        </button>

        <div className="relative flex items-center gap-2 pointer-events-auto">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              openCastToTvModal({
                title: displayTitle,
                subtitle: safeAnime?.type === 'Movie' ? 'Movie • Cast to Smart TV' : 'Series • Cast to Smart TV',
                posterUrl: heroArtSources.posterUrl || heroArtSources.bannerUrl,
              });
            }}
            aria-label={castSession.isConnected ? `Casting to ${castSession.deviceName}` : 'Cast to TV'}
            title={castSession.isConnected ? `Casting to ${castSession.deviceName}` : 'Cast / Connect to TV'}
            className={`w-11 h-11 rounded-full iphone-glass-icon flex items-center justify-center cursor-pointer touch-manipulation ${
              castSession.isConnected
                ? 'text-sky-300 ring-1 ring-sky-400/60 shadow-[0_0_14px_rgba(56,189,248,0.45)]'
                : 'text-white'
            }`}
          >
            <Cast className="w-[18px] h-[18px]" strokeWidth={1.85} />
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setShowMoreMenu((prev) => !prev);
            }}
            aria-label="More options"
            className="w-11 h-11 rounded-full iphone-glass-icon flex items-center justify-center text-white cursor-pointer touch-manipulation"
          >
            <MoreVertical className="w-[18px] h-[18px]" strokeWidth={1.9} />
          </button>

          {showMoreMenu && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="ios-popover-enter absolute right-0 top-12 w-44 rounded-2xl ios-detail-glass-card border border-white/25 shadow-2xl py-1.5 z-[170] overflow-hidden"
            >
              <button
                type="button"
                onClick={() => {
                  onToggleWatchlist(safeAnimeId);
                  setShowMoreMenu(false);
                }}
                className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-white hover:bg-white/10 flex items-center gap-2 cursor-pointer touch-manipulation"
              >
                {isWatchlisted ? <Check className="w-3.5 h-3.5 text-[#E50914]" /> : <Plus className="w-3.5 h-3.5" />}
                <span>{isWatchlisted ? t('details.removeFromList') : t('details.addToMyList')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowMoreMenu(false);
                  handleStableDownloadMain();
                }}
                className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-white hover:bg-white/10 flex items-center gap-2 cursor-pointer touch-manipulation"
              >
                <Download className="w-3.5 h-3.5 text-sky-400" />
                <span>
                  {mainDownloadRecord?.status === 'downloading'
                    ? mainDownloadRecord.progress > 0
                      ? `Downloading ${mainDownloadRecord.progress}%`
                      : 'Checking stream...'
                    : mainDownloadRecord?.status === 'paused'
                      ? mainDownloadRecord.progress > 0
                        ? `Resume (${mainDownloadRecord.progress}%)`
                        : 'Resume Download'
                      : mainDownloadRecord?.status === 'completed'
                        ? mainDownloadRecord.storageMode === 'in_app_stream'
                          ? 'Saved in My Downloads (In-App)'
                          : 'Saved Offline in My Downloads'
                        : 'Download'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowMoreMenu(false);
                  void handleShare();
                }}
                className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-white hover:bg-white/10 flex items-center gap-2 cursor-pointer touch-manipulation"
              >
                <Share2 className="w-3.5 h-3.5" />
                <span>{t('details.shareTitle')}</span>
              </button>
              {wikiCastProfiles.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setShowMoreMenu(false);
                    setShowCastSheet(true);
                  }}
                  className="w-full px-3.5 py-2.5 text-left text-xs font-semibold text-white hover:bg-white/10 flex items-center gap-2 cursor-pointer touch-manipulation"
                >
                  <ChevronRight className="w-3.5 h-3.5 text-[#E50914]" />
                  <span>{t('details.fullCastCrew')}</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Scrollable Foreground View over Fixed Blurred Poster Backdrop */}
      <div
        ref={modalScrollRef}
        data-anivora-details-scroll="true"
        className="ios-detail-scroll relative z-10 w-full h-full overflow-y-auto flex justify-center"
      >
      <div className="w-full md:max-w-md lg:max-w-2xl xl:max-w-3xl min-h-full pb-[calc(2.5rem+env(safe-area-inset-bottom,0px))] flex flex-col relative">
        {/* 1 & 2) Centered 3-Card Same-Movie Poster Showcase, Title, Metadata & Stats */}
        <DetailHeroHeader
          posterKey={`${safeAnimeId}-${jikanInfo?.malId || credits?.tmdbId || 'poster'}`}
          displayTitle={displayTitle}
          posterUrl={heroArtSources.posterUrl}
          posterPath={(safeAnime as any)?.poster_path}
          bannerUrl={heroArtSources.bannerUrl}
          leftCard={sameMovieShowcaseSides.leftCard}
          rightCard={sameMovieShowcaseSides.rightCard}
          formattedYear={formattedYear}
          formattedDuration={formattedDuration}
          formattedRating={formattedRating}
          formattedViewsCount={formattedViewsCount}
          formattedDownloadsCount={formattedDownloadsCount}
          mediaType={safeAnime?.type}
          typeBadgeLabel={typeBadgeLabel}
          playAriaLabel={isMovie ? t('common.watchNow') : t('details.playEp1')}
          primaryRgb={primaryRgb}
          trailerYoutubeId={trailerYoutubeId}
          trailerUrl={effectiveTrailerUrl}
          onWatch={handleStableWatch}
        />

        {/* Main Content Body */}
        <div className="px-4 relative z-10 flex flex-col space-y-3.5">
          {/* 3) Frosted Glass Character & Cast Cards Row — directly below Rating/Views/Downloads stats row */}
          <DetailCastCarousel
            isLoadingCast={isLoadingCast}
            isAnime={looksLikeAnime}
            displayTitle={displayTitle}
            castProfiles={wikiCastProfiles}
            teamProfiles={teamProfiles}
            onSelectMember={handleStableSelectCastCard}
            onOpenAll={handleStableOpenCastSheet}
          />

          {/* Sponsored ad — wide strip directly below the cast cards */}
          <div className="w-full empty:hidden !-mt-2 !mb-2">
            <AdPromoSlot slot="home" />
          </div>

          {/* 4) High-Contrast Watch Now Primary CTA + Balanced 5-Item Action Dock */}
          <DetailActionDock
            watchLabel={isMovie ? t('common.watchNow') : t('details.playEp1')}
            myListLabel={t('details.myList')}
            savedLabel={t('details.saved')}
            trailerLabel={t('details.trailer')}
            shareLabel={t('details.share')}
            isWatchlisted={isWatchlisted}
            isLiked={isLiked}
            likeCount={likeCount}
            downloadStatus={mainDownloadRecord?.status}
            downloadProgress={mainDownloadRecord?.progress}
            downloadStorageMode={mainDownloadRecord?.storageMode}
            nextEpisodeLabel={nextEpisodeLabel}
            onPointerPrewarmWatch={handleStablePrewarmWatch}
            onWatch={handleStableWatch}
            onPlayNextEpisode={handleStablePlayNextEpisode}
            onToggleWatchlist={handleStableToggleWatchlist}
            onToggleLike={handleStableToggleLike}
            onDownload={handleStableDownloadMain}
            onOpenTrailer={handleStableOpenTrailer}
            onShare={handleStableShare}
          />

          {/* 5) Well-Padded Synopsis Card & Clean Genre Strip */}
          <DetailSynopsisCard
            synopsis={cleanSynopsis}
            isExpanded={isSynopsisExpanded}
            readMoreLabel={t('details.readMore')}
            showLessLabel={t('details.showLess')}
            genres={cleanGenres || []}
            activeGenreFilter={activeGenreFilter}
            onToggleExpand={handleStableToggleSynopsis}
            onSelectGenre={handleStableSelectGenre}
          />

          {/* 5b) Creators, Directors & Studios Strip with Shimmer Skeletons */}
          <DetailCreatorsSection
            isLoadingCast={isLoadingCast}
            teamProfiles={teamProfiles}
            studiosList={studiosList}
            onSelectMember={handleStableSelectCastCard}
          />

          {/* 6) Actual Populated Episodes List for Series/Anime (Strictly Isolated to safeAnimeId & selectedSeason) */}
          {isModalBodyReady && !isMovie && (episodes.length > 0 || isLoadingEpisodes) && (
            <div className="pt-3 space-y-3 border-t border-white/[0.10]">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="w-1 h-5 rounded-full bg-[#E50914]" />
                  <h2 className="text-sm font-bold text-white flex items-center gap-1.5 tracking-tight">
                    <Layers className="w-3.5 h-3.5 text-[#E50914]" />
                    <span>
                      {t('details.episodesHeading', {
                        count: displaySeasonEpisodes.length || episodes.length,
                      })}
                    </span>
                    {isLoadingEpisodes && (
                      <span className="inline-block w-3 h-3 rounded-full border-2 border-[#E50914] border-t-transparent anivora-gpu-spinner ml-1" />
                    )}
                  </h2>
                </div>

                {totalSeasonsCount > 1 && (
                  <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar max-w-[190px]">
                    {Array.from({ length: totalSeasonsCount }, (_, i) => i + 1).map((sNum) => (
                      <button
                        key={sNum}
                        type="button"
                        onClick={() => {
                          setSelectedSeason(sNum);
                          setEpisodeRangeStart(0);
                          setEpisodeVisibleCount(24);
                        }}
                        className={`px-2.5 py-1 rounded-full text-[10.5px] font-bold transition-transform duration-100 active:scale-95 cursor-pointer shrink-0 touch-manipulation ${
                          selectedSeason === sNum
                            ? 'iphone-glass-btn-red text-white'
                            : 'ios-detail-glass-pill text-white/80 hover:text-white'
                        }`}
                      >
                        S{sNum}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {displaySeasonEpisodes.length > 60 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setEpisodeSortOrder('newest');
                          setEpisodeRangeStart(0);
                          setEpisodeVisibleCount(24);
                        }}
                        className={`px-2.5 py-1 rounded-full text-[10.5px] font-bold cursor-pointer touch-manipulation ${
                          episodeSortOrder === 'newest'
                            ? 'iphone-glass-btn-red text-white'
                            : 'ios-detail-glass-pill text-white/80 hover:text-white'
                        }`}
                      >
                        Newest Episodes
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEpisodeSortOrder('classic');
                          setEpisodeRangeStart(0);
                          setEpisodeVisibleCount(24);
                        }}
                        className={`px-2.5 py-1 rounded-full text-[10.5px] font-bold cursor-pointer touch-manipulation ${
                          episodeSortOrder === 'classic'
                            ? 'iphone-glass-btn-red text-white'
                            : 'ios-detail-glass-pill text-white/80 hover:text-white'
                        }`}
                      >
                        Classic (Ep 1+)
                      </button>
                    </div>
                    <span className="text-[10px] font-semibold text-neutral-400 tabular-nums shrink-0">
                      {displaySeasonEpisodes.length.toLocaleString()} eps
                    </span>
                  </div>

                  {episodeRangeBuckets.length > 1 && (
                    <div className="scroll-x-touch flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                      {episodeRangeBuckets.map((bucket) => {
                        const isBucketActive = episodeRangeStart === bucket.startIdx;
                        return (
                          <button
                            key={`ep-range-${episodeSortOrder}-${bucket.startIdx}`}
                            type="button"
                            onClick={() => {
                              setEpisodeRangeStart(bucket.startIdx);
                              setEpisodeVisibleCount(24);
                            }}
                            className={`px-2.5 py-1 rounded-full text-[10px] font-bold cursor-pointer shrink-0 touch-manipulation ${
                              isBucketActive
                                ? 'bg-white text-black'
                                : 'bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-neutral-300'
                            }`}
                          >
                            {bucket.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {episodes.length === 0 && isLoadingEpisodes ? (
                <div className="space-y-2">
                  {Array.from({ length: 4 }).map((_, idx) => (
                    <div key={idx} className="p-2.5 rounded-xl ios-detail-glass-list-card flex items-center gap-3">
                      <div className="w-24 aspect-video rounded-lg skeleton-shimmer shrink-0" />
                      <div className="flex-1 space-y-2">
                        <div className="h-3 w-16 rounded skeleton-shimmer" />
                        <div className="h-3.5 w-3/4 rounded skeleton-shimmer" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="space-y-2">
                  {visibleSeasonEpisodes.map((ep, idx) => (
                    <DetailEpisodeRow
                      key={`episode-${safeAnimeId}-${ep?.id || idx}-${idx}`}
                      ep={ep}
                      idx={idx}
                      safeAnimeId={safeAnimeId}
                      selectedSeason={selectedSeason}
                      fallbackTitle={safeAnime.title || displayTitle}
                      fallbackBanner={episodeFallbackBanner}
                      fallbackThumb={episodeFallbackThumb}
                      downloadRecord={ep?.id ? offlineDownloadsById.get(`${safeAnimeId}__${ep.id}`) : undefined}
                      onPlay={handlePlayEpisodeRow}
                      onDownload={handleDownloadEpisodeRow}
                    />
                  ))}
                  {episodeRangeStart + visibleSeasonEpisodes.length < displaySeasonEpisodes.length && (
                    <button
                      type="button"
                      onClick={() => setEpisodeVisibleCount((prev) => prev + 24)}
                      className="ios-spring-press w-full py-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-neutral-200 cursor-pointer touch-manipulation"
                    >
                      {t('details.loadMoreEpisodes', {
                        count:
                          displaySeasonEpisodes.length -
                          (episodeRangeStart + visibleSeasonEpisodes.length),
                      })}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Similar Movies / Anime 3-Column Poster Grid */}
          {isModalBodyReady && similarMoviesList.length > 0 && (
            <div className="pt-2 space-y-3 border-t border-white/10">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="w-1 h-5 rounded-full bg-[#E50914]" />
                  <h2 className="text-sm font-bold text-white tracking-tight">
                    {activeGenreFilter
                      ? t('details.similarIn', { genre: activeGenreFilter })
                      : isMovie
                        ? t('details.similarMovies')
                        : t('details.similarSeries')}
                  </h2>
                </div>
                {activeGenreFilter && (
                  <button
                    type="button"
                    onClick={() => setActiveGenreFilter(null)}
                    className="text-[11px] font-semibold text-[#E50914] cursor-pointer touch-manipulation"
                  >
                    {t('details.showAll')}
                  </button>
                )}
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                {(similarMoviesList || []).map((simItem, simIdx) => {
                  if (!simItem) return null;
                  return (
                    <DetailSimilarCard
                      key={simItem.id}
                      simItem={simItem}
                      idx={simIdx}
                      onSelect={handleSelectSimilarItem}
                    />
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
      </div>

      {/* Cast & Production Team Bottom Sheet Popup */}
      {showCastSheet && (isLoadingCast || wikiCastProfiles.length > 0 || teamProfiles.length > 0) && (
        <div
          onClick={() => setShowCastSheet(false)}
          className="fixed inset-0 z-[180] bg-black/75 flex items-end justify-center"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="ios-sheet-enter w-full md:max-w-md bg-[#111115] border-t border-white/15 rounded-t-3xl max-h-[82dvh] flex flex-col shadow-2xl pb-[env(safe-area-inset-bottom,16px)]"
          >
            <div className="w-10 h-1 rounded-full bg-white/25 mx-auto mt-2.5 mb-1 shrink-0" />

            <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-1 h-5 rounded-full bg-[#E50914] shrink-0" />
                <h3 className="text-base font-bold text-white tracking-tight">
                  {t('details.castTeamStudios')}
                </h3>
                <span className="px-2.5 py-0.5 rounded-full bg-[#E50914]/20 border border-[#E50914]/40 text-[#ff4d56] text-[11px] font-bold tabular-nums whitespace-nowrap">
                  {wikiCastProfiles.length + teamProfiles.length}
                </span>
              </div>

              <button
                type="button"
                onClick={() => setShowCastSheet(false)}
                aria-label={t('common.close')}
                className="ios-spring-press w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-white cursor-pointer shrink-0 touch-manipulation"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {selectedActorNotice && (
              <div className="mx-4 mt-3 px-3.5 py-2.5 rounded-xl bg-[#1A1A20] border border-[#E50914]/40 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-white truncate">{selectedActorNotice.name}</p>
                  <p className="text-[11px] text-neutral-300 truncate">
                    {selectedActorNotice.role}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedActorNotice(null)}
                  className="text-xs font-bold text-[#E50914] cursor-pointer shrink-0"
                >
                  {t('common.done')}
                </button>
              </div>
            )}

            <div className="ios-detail-scroll overflow-y-auto px-4 py-3 space-y-4 flex-1">
              {isLoadingCast && wikiCastProfiles.length === 0 && teamProfiles.length === 0 && (
                <div className="space-y-3" aria-hidden="true">
                  {[0, 1, 2, 3, 4, 5].map((idx) => (
                    <div key={`sheet-skel-${idx}`} className="flex items-center gap-3 py-1.5">
                      <div className="w-12 h-12 rounded-full ios-frosted-skeleton skeleton-shimmer shrink-0" />
                      <div className="flex-1 space-y-2">
                        <div className="h-3.5 w-36 rounded-full ios-frosted-skeleton skeleton-shimmer" />
                        <div className="h-2.5 w-24 rounded-full ios-frosted-skeleton skeleton-shimmer opacity-80" />
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {studiosList.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">
                    {t('details.animStudios')}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {studiosList.map((studio) => (
                      <span
                        key={`sheet-studio-${studio}`}
                        className="px-3 py-1 rounded-lg bg-[#1A1A22] border border-white/15 text-xs font-semibold text-white"
                      >
                        {studio}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {wikiCastProfiles.length > 0 && (
                <div className="space-y-1">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-[#E50914]">
                    {t('details.voiceCast')}
                  </p>
                  <div className="divide-y divide-white/[0.06]">
                    {wikiCastProfiles.map((member, idx) => {
                      const roleLabel = member.role
                        ? member.role.toLowerCase().startsWith('as ')
                          ? member.role
                          : `as ${member.role}`
                        : 'as Cast';
                      return (
                        <CastMemberSheetRow
                          key={member.id}
                          member={member}
                          roleText={roleLabel}
                          accentBorderClass="border-2 border-[#E50914]"
                          index={idx}
                          onSelect={setSelectedActorNotice}
                        />
                      );
                    })}
                  </div>
                </div>
              )}

              {teamProfiles.length > 0 && (
                <div className="space-y-1">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-amber-400">
                    {t('details.productionTeam')}
                  </p>
                  <div className="divide-y divide-white/[0.06]">
                    {teamProfiles.map((member, idx) => (
                      <CastMemberSheetRow
                        key={`team-${member.id}`}
                        member={member}
                        roleText={member.role}
                        accentBorderClass="border-2 border-amber-400/70"
                        index={idx}
                        onSelect={setSelectedActorNotice}
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Trailer Inline Modal */}
      {showTrailerModal && (
        <div
          onClick={() => setShowTrailerModal(false)}
          className="fixed inset-0 z-[190] bg-black/90 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full md:max-w-md rounded-2xl bg-[#121216] border border-white/15 overflow-hidden shadow-2xl"
          >
            <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-1 h-4 rounded-full bg-[#E50914]" />
                <h3 className="text-sm font-bold text-white truncate">
                  {t('details.officialTrailer', { title: displayTitle })}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowTrailerModal(false)}
                className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="aspect-video w-full bg-black flex items-center justify-center">
              {trailerYoutubeId ? (
                <AniVoraTrailerPlayer
                  youtubeId={trailerYoutubeId}
                  title={displayTitle}
                  posterUrl={safeAnime?.posterUrl || safeAnime?.bannerUrl || ''}
                />
              ) : (
                <div className="p-6 text-center space-y-3">
                  <p className="text-xs text-neutral-300">
                    {t('details.trailerUnavailable')}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setShowTrailerModal(false);
                      void handleWatchMainAction();
                    }}
                    className="px-4 py-2.5 rounded-xl bg-[#E50914] text-white text-xs font-bold cursor-pointer"
                  >
                    {isMovie ? t('details.playFullMovie') : t('details.playFullEpisode')}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Non-intrusive Feedback Toast */}
      {toastMsg && (
        <div className="fixed bottom-8 left-1/2 -translate-x-1/2 z-[200] px-4 py-2.5 rounded-full bg-[#18181D] border border-white/15 text-xs font-semibold text-white shadow-xl whitespace-nowrap">
          {toastMsg}
        </div>
      )}
    </div>
  );
});
AnimeDetailsModal.displayName = 'AnimeDetailsModal';
