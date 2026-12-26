import React, { useState, useEffect, useRef, useMemo, useCallback, useDeferredValue, startTransition } from 'react';
import { createPortal } from 'react-dom';
import {
  Radio,
  Play,
  Pause,
  Volume2,
  VolumeX,
  X,
  RefreshCw,
  Maximize2,
  Search,
  SkipBack,
  SkipForward,
  Trophy,
  ArrowLeft,
  LayoutGrid,
  Newspaper,
  Sparkles,
  Film,
  Tv,
  Music,
  Award,
  Clapperboard,
  Compass,
} from 'lucide-react';
import { LiveChannel } from '../types';
import {
  getHiddenPublicChannelUrls,
  getLiveChannels,
  getPublicIptvChannels,
  isCricketBroadcastChannel,
  isKnownDeadLiveStreamUrl,
  mergeLiveChannels,
  subscribeToFirestoreLiveChannels,
  VERIFIED_CRICKET_LIVE_CHANNELS,
  VERIFIED_CURATED_LIVE_CHANNELS,
} from '../services/firestoreService';
import {
  evaluateInterstitialAdTrigger,
  openExternalAdTab,
  useCmsSiteConfig,
} from '../services/cmsConfigService';
import { InterstitialAdModal } from './InterstitialAdModal';
import { CricketLiveSection } from './CricketLiveSection';
import { AdPromoSlot } from './AdPromoSlot';
import { InfinityLoader } from './InfinityLoader';
import {
  isChannelMarkedDead,
  reportDeadChannel,
  reportDeadChannelsBatch,
  useDeadChannels,
} from '../services/deadChannelsService';
import {
  VERIFIED_CATEGORY_FALLBACK_STREAMS,
  VERIFIED_UNIVERSAL_FALLBACK_STREAMS,
} from '../data/verifiedLiveChannels';
import { isAndroidNativeWebView, localStreamMediaCache } from '../utils/streamBufferEngine';
import {
  isFullscreenActive,
  toggleFullscreenWithLandscape,
  exitFullscreenAndUnlock,
  unlockOrientation,
} from '../utils/fullscreenLandscape';
import Hls from 'hls.js';
import { useI18n } from '../i18n/I18nContext';
import {
  getFastestLiveStreamForChannel,
  saveFastestLiveStreamForChannel,
} from '../services/playbackPreferences';
import { useNetworkStatus } from '../hooks/useNetworkStatus';
import { resolveBackendApiUrl } from '../utils/apiBaseUrl';
import catRealAllImg from '../assets/images/livetv_real_all.jpg';
import catRealNewsImg from '../assets/images/livetv_real_news.jpg';
import catRealCricketImg from '../assets/images/livetv_real_cricket.jpg';
import catRealKidsImg from '../assets/images/livetv_real_kids.jpg';
import catRealMoviesImg from '../assets/images/livetv_real_movies.jpg';
import catRealEntertainmentImg from '../assets/images/livetv_real_entertainment.jpg';
import catRealMusicImg from '../assets/images/livetv_real_music.jpg';
import catRealSportsImg from '../assets/images/livetv_real_sports.jpg';
import catRealSerialImg from '../assets/images/livetv_real_serial.jpg';
import catRealDramaImg from '../assets/images/livetv_real_drama.jpg';
import catRealLifestyleImg from '../assets/images/livetv_real_lifestyle.jpg';

interface HubViewProps {
  animeList?: any[];
  onSelectAnime?: (anime: any) => void;
  onOpenChannel?: (channel: LiveChannel) => void;
  onRequireVerificationGate?: () => boolean;
  verificationUserKey?: string | null;
  isActive?: boolean;
}

const CHANNELS_PER_PAGE =
  typeof window !== 'undefined' && window.innerWidth < 768 ? 24 : 48;
const HUB_SESSION_STATE_KEY = 'anivora_hub_session_state_v2';
const LIVE_TV_ALL_CATEGORY = 'All';
const LIVE_TV_CRICKET_CATEGORY = '__cricket__';
let cachedHubLiveChannels: LiveChannel[] | null = null;

function resolveLiveChannelCategoryBucket(ch: LiveChannel): string {
  const rawCat = String(ch.category || '').trim();
  const catLower = rawCat.toLowerCase();
  const groupLower = String(ch.groupTitle || '').trim().toLowerCase();
  const nameLower = String(ch.name || '').trim().toLowerCase();

  // Keep 18+/adult tags excluded cleanly
  if (/(^|\b)(18\+|adult|xxx|nsfw|erotic)(\b|$)/i.test(`${catLower} ${groupLower}`)) {
    return 'Entertainment';
  }

  if (
    catLower === 'news' ||
    catLower.endsWith(' news') ||
    catLower.includes('news') ||
    /\bnews\b/i.test(groupLower)
  ) {
    return 'News';
  }

  if (
    catLower === 'anime/cartoon' ||
    catLower === 'kids' ||
    catLower === 'kids/cartoon' ||
    catLower === 'kids & cartoons' ||
    catLower === 'animation' ||
    catLower === 'cartoons' ||
    /\b(kids|cartoon|animation|anime)\b/i.test(groupLower)
  ) {
    return 'Kids / Cartoons';
  }

  if (
    catLower === 'movies' ||
    catLower === 'anime & movies' ||
    /\b(movies?|cinema|film)\b/i.test(groupLower)
  ) {
    return 'Movies';
  }

  if (catLower === 'music' || /\bmusic\b/i.test(groupLower)) {
    return 'Music';
  }

  if (catLower === 'sports' || /\bsports?\b/i.test(groupLower)) {
    return 'Sports';
  }

  if (catLower === 'hindi serial') return 'Hindi Serial';
  if (catLower === 'bangla serial') return 'Bangla Serial';
  if (catLower === 'bangla natok') return 'Bangla Natok';

  if (catLower === 'lifestyle' || /\blifestyle\b/i.test(groupLower)) {
    return 'Lifestyle';
  }

  if (catLower === 'entertainment' || /\bentertainment\b/i.test(groupLower)) {
    if (
      /\b(news|samachar|aaj tak|ndtv|republic|abp|wion|bbc world|cnn|al jazeera|euronews|bloomberg|cnbc)\b/i.test(
        nameLower
      )
    ) {
      return 'News';
    }
    return 'Entertainment';
  }

  return rawCat || 'Entertainment';
}

interface LiveCategoryFilterOption {
  id: string;
  label: string;
  count?: number;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  inactiveIconColor: string;
  thumbnail: string;
  fallbackGradient: string;
  imagePosition?: string;
}

const ORDERED_LIVE_CATEGORIES: Array<{
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  inactiveIconColor: string;
  thumbnail: string;
  fallbackGradient: string;
  imagePosition?: string;
}> = [
  {
    id: 'News',
    label: 'News',
    icon: Newspaper,
    inactiveIconColor: 'text-sky-400',
    thumbnail: catRealNewsImg,
    fallbackGradient: 'from-sky-950 via-slate-900 to-black',
    imagePosition: 'object-center',
  },
  {
    id: LIVE_TV_CRICKET_CATEGORY,
    label: 'Cricket',
    icon: Trophy,
    inactiveIconColor: 'text-emerald-400',
    thumbnail: catRealCricketImg,
    fallbackGradient: 'from-emerald-950 via-green-950 to-black',
    imagePosition: 'object-center',
  },
  {
    id: 'Kids / Cartoons',
    label: 'Kids',
    icon: Sparkles,
    inactiveIconColor: 'text-amber-400',
    thumbnail: catRealKidsImg,
    fallbackGradient: 'from-amber-950 via-sky-950 to-black',
    imagePosition: 'object-center',
  },
  {
    id: 'Movies',
    label: 'Movies',
    icon: Film,
    inactiveIconColor: 'text-rose-400',
    thumbnail: catRealMoviesImg,
    fallbackGradient: 'from-rose-950 via-neutral-900 to-black',
    imagePosition: 'object-center',
  },
  {
    id: 'Entertainment',
    label: 'Entertainment',
    icon: Tv,
    inactiveIconColor: 'text-purple-400',
    thumbnail: catRealEntertainmentImg,
    fallbackGradient: 'from-purple-950 via-rose-950 to-black',
    imagePosition: 'object-center',
  },
  {
    id: 'Music',
    label: 'Music',
    icon: Music,
    inactiveIconColor: 'text-fuchsia-400',
    thumbnail: catRealMusicImg,
    fallbackGradient: 'from-fuchsia-950 via-purple-950 to-black',
    imagePosition: 'object-center',
  },
  {
    id: 'Sports',
    label: 'Sports',
    icon: Award,
    inactiveIconColor: 'text-emerald-400',
    thumbnail: catRealSportsImg,
    fallbackGradient: 'from-teal-950 via-emerald-950 to-black',
    imagePosition: 'object-center',
  },
  {
    id: 'Hindi Serial',
    label: 'Hindi Serial',
    icon: Clapperboard,
    inactiveIconColor: 'text-orange-400',
    thumbnail: catRealSerialImg,
    fallbackGradient: 'from-orange-950 via-amber-950 to-black',
    imagePosition: 'object-center',
  },
  {
    id: 'Bangla Serial',
    label: 'Bangla Serial',
    icon: Clapperboard,
    inactiveIconColor: 'text-cyan-400',
    thumbnail: catRealDramaImg,
    fallbackGradient: 'from-cyan-950 via-slate-950 to-black',
    imagePosition: 'object-top',
  },
  {
    id: 'Bangla Natok',
    label: 'Bangla Natok',
    icon: Tv,
    inactiveIconColor: 'text-pink-400',
    thumbnail: catRealDramaImg,
    fallbackGradient: 'from-pink-950 via-neutral-950 to-black',
    imagePosition: 'object-center',
  },
  {
    id: 'Lifestyle',
    label: 'Lifestyle',
    icon: Compass,
    inactiveIconColor: 'text-teal-400',
    thumbnail: catRealLifestyleImg,
    fallbackGradient: 'from-teal-950 via-slate-950 to-black',
    imagePosition: 'object-center',
  },
];

const LiveCategoryPhotoCard: React.FC<{
  cat: LiveCategoryFilterOption;
  isSelected: boolean;
  isCricketTab: boolean;
  onSelect: (id: string, el: HTMLButtonElement | null) => void;
}> = React.memo(({ cat, isSelected, isCricketTab, onSelect }) => {
  const [imgFailed, setImgFailed] = useState(false);
  const Icon = cat.icon;

  return (
    <button
      type="button"
      role="tab"
      aria-selected={isSelected}
      onClick={(e) => onSelect(cat.id, e.currentTarget)}
      className={`group ios-spring-press relative shrink-0 w-[110px] sm:w-[124px] h-[68px] sm:h-[72px] rounded-2xl overflow-hidden text-left cursor-pointer touch-manipulation select-none transition-[transform,border-color,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914] bg-[#101115] ${
        isSelected
          ? isCricketTab
            ? 'border-2 border-emerald-400 shadow-[0_6px_20px_rgba(16,185,129,0.38)]'
            : 'border-2 border-[#E50914] shadow-[0_6px_20px_rgba(229,9,20,0.42)]'
          : 'border border-white/12 hover:border-white/25 active:scale-[0.98]'
      }`}
    >
      {!imgFailed && (
        <img
          src={cat.thumbnail}
          alt={cat.label}
          loading="eager"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className={`absolute inset-0 w-full h-full object-cover ${cat.imagePosition || 'object-center'} transition-all duration-300 ${
            isSelected
              ? 'opacity-85 scale-[1.03] brightness-105'
              : 'opacity-50 scale-100 brightness-90 group-hover:opacity-70 group-hover:scale-[1.02]'
          }`}
        />
      )}

      {/* Cinematic dark scrim for crisp text legibility */}
      <div
        className={`absolute inset-0 transition-colors duration-150 ${
          isSelected
            ? isCricketTab
              ? 'bg-gradient-to-t from-black via-black/55 to-emerald-950/25'
              : 'bg-gradient-to-t from-black via-black/55 to-red-950/25'
            : 'bg-gradient-to-t from-[#0a0a0c] via-[#0a0a0c]/65 to-black/20'
        }`}
      />

      {/* Top Header: Broadcast Category Icon Badge & Status */}
      <div className="absolute top-2 left-2.5 z-10">
        <div
          className={`w-6 h-6 rounded-lg flex items-center justify-center transition-colors ${
            isSelected
              ? isCricketTab
                ? 'bg-emerald-400 text-black shadow-sm'
                : 'bg-[#E50914] text-white shadow-sm'
              : 'bg-black/60 backdrop-blur-md border border-white/15 text-white/90'
          }`}
        >
          <Icon className="w-3.5 h-3.5" />
        </div>
      </div>

      {isSelected && (
        <div className="absolute top-2 right-2.5 z-10 flex items-center">
          <span
            className={`flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[8px] font-black uppercase tracking-wider ${
              isCricketTab
                ? 'bg-emerald-400 text-black shadow-sm'
                : 'bg-[#E50914] text-white shadow-sm'
            }`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${isCricketTab ? 'bg-black' : 'bg-white'} animate-pulse`} />
            LIVE
          </span>
        </div>
      )}

      {/* Bottom Typography: Category Name + Live Channel Count */}
      <div className="absolute inset-x-0 bottom-0 px-2.5 pb-1.5 pt-2 flex flex-col justify-end min-w-0 z-10">
        <span className="text-[12px] sm:text-[12.5px] font-black text-white leading-tight tracking-tight truncate drop-shadow-[0_1px_3px_rgba(0,0,0,0.95)]">
          {cat.label}
        </span>
        <span
          className={`text-[9.5px] font-bold tabular-nums leading-none mt-0.5 truncate flex items-center gap-1 ${
            isSelected
              ? isCricketTab
                ? 'text-emerald-300'
                : 'text-red-300'
              : 'text-white/70'
          }`}
        >
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              isSelected
                ? isCricketTab
                  ? 'bg-emerald-400'
                  : 'bg-red-500'
                : 'bg-red-500/80'
            }`}
          />
          {typeof cat.count === 'number' && cat.count > 0 ? `${cat.count} live` : 'Live TV'}
        </span>
      </div>
    </button>
  );
});
LiveCategoryPhotoCard.displayName = 'LiveCategoryPhotoCard';

function loadHubSessionState(): { searchQuery: string; visibleCount: number } {
  if (typeof window === 'undefined') {
    return { searchQuery: '', visibleCount: CHANNELS_PER_PAGE };
  }
  try {
    const raw = sessionStorage.getItem(HUB_SESSION_STATE_KEY);
    if (!raw) return { searchQuery: '', visibleCount: CHANNELS_PER_PAGE };
    const parsed = JSON.parse(raw);
    return {
      searchQuery: '', // Always start fresh so stray search queries never hide live channels
      visibleCount:
        Number.isFinite(Number(parsed?.visibleCount)) && Number(parsed?.visibleCount) > CHANNELS_PER_PAGE
          ? Number(parsed.visibleCount)
          : CHANNELS_PER_PAGE,
    };
  } catch {
    return { searchQuery: '', visibleCount: CHANNELS_PER_PAGE };
  }
}

function getChannelInitials(name: string): string {
  const cleaned = (name || 'TV')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .trim();
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'TV';
  if (words.length === 1) {
    return words[0].slice(0, 3).toUpperCase();
  }
  return (words[0][0] + words[1][0]).toUpperCase();
}

const NEON_FALLBACK_THEMES = [
  {
    bg: 'from-fuchsia-950/90 via-[#12091c] to-black',
    border: 'border-fuchsia-500/35',
    badge: 'bg-fuchsia-500/15 border-fuchsia-400/35 text-fuchsia-300',
    glow: 'bg-transparent',
  },
  {
    bg: 'from-cyan-950/90 via-[#08151c] to-black',
    border: 'border-cyan-500/35',
    badge: 'bg-cyan-500/15 border-cyan-400/35 text-cyan-300',
    glow: 'bg-transparent',
  },
  {
    bg: 'from-purple-950/90 via-[#11091f] to-black',
    border: 'border-purple-500/35',
    badge: 'bg-purple-500/15 border-purple-400/35 text-purple-300',
    glow: 'bg-transparent',
  },
  {
    bg: 'from-rose-950/90 via-[#1c0810] to-black',
    border: 'border-rose-500/35',
    badge: 'bg-rose-500/15 border-rose-400/35 text-rose-300',
    glow: 'bg-transparent',
  },
  {
    bg: 'from-emerald-950/90 via-[#071914] to-black',
    border: 'border-emerald-500/35',
    badge: 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300',
    glow: 'bg-transparent',
  },
  {
    bg: 'from-amber-950/90 via-[#1c1307] to-black',
    border: 'border-amber-500/35',
    badge: 'bg-amber-500/15 border-amber-400/35 text-amber-300',
    glow: 'bg-transparent',
  },
];

function getNeonTheme(name: string) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return NEON_FALLBACK_THEMES[hash % NEON_FALLBACK_THEMES.length];
}

const loadedChannelLogoCache = new Set<string>();

const ChannelPosterCard: React.FC<{
  name: string;
  logoUrl?: string;
  size?: 'grid' | 'pill';
  eager?: boolean;
}> = React.memo(({ name, logoUrl, size = 'grid', eager = false }) => {
  const rawLogo = typeof logoUrl === 'string' ? logoUrl.trim() : '';
  const trimmedLogo = rawLogo.startsWith('//')
    ? `https:${rawLogo}`
    : rawLogo.replace(/^http:\/\//i, 'https://');
  const [failedLogo, setFailedLogo] = useState<string>('');
  const [loadedLogo, setLoadedLogo] = useState<string>(() =>
    trimmedLogo && loadedChannelLogoCache.has(trimmedLogo) ? trimmedLogo : ''
  );
  const imgRef = useRef<HTMLImageElement | null>(null);
  const imgFailed = Boolean(trimmedLogo && failedLogo === trimmedLogo && !loadedChannelLogoCache.has(trimmedLogo));
  const showFallback = !trimmedLogo || imgFailed;
  const isAlreadyCached = Boolean(trimmedLogo && loadedChannelLogoCache.has(trimmedLogo));
  const isLoaded = Boolean(trimmedLogo && (isAlreadyCached || loadedLogo === trimmedLogo));
  const initials = useMemo(() => getChannelInitials(name), [name]);
  const neon = useMemo(() => getNeonTheme(name), [name]);

  const handleLoad = useCallback(() => {
    if (trimmedLogo) {
      loadedChannelLogoCache.add(trimmedLogo);
      setLoadedLogo(trimmedLogo);
      if (failedLogo === trimmedLogo) setFailedLogo('');
    }
  }, [trimmedLogo, failedLogo]);

  const handleError = useCallback(() => {
    if (trimmedLogo && !loadedChannelLogoCache.has(trimmedLogo)) {
      setFailedLogo(trimmedLogo);
    }
  }, [trimmedLogo]);

  useEffect(() => {
    if (!trimmedLogo || showFallback || isLoaded) return;
    const el = imgRef.current;
    if (el && el.complete) {
      if (el.naturalWidth > 0) {
        loadedChannelLogoCache.add(trimmedLogo);
        setLoadedLogo(trimmedLogo);
      } else {
        setFailedLogo(trimmedLogo);
      }
      return;
    }
    const stallTimer = window.setTimeout(() => {
      const currentEl = imgRef.current;
      if (currentEl && currentEl.complete && currentEl.naturalWidth > 0) {
        loadedChannelLogoCache.add(trimmedLogo);
        setLoadedLogo(trimmedLogo);
      } else {
        setFailedLogo(trimmedLogo);
      }
    }, 2400);
    return () => window.clearTimeout(stallTimer);
  }, [trimmedLogo, showFallback, isLoaded]);

  if (size === 'pill') {
    if (showFallback) {
      return (
        <div
          className={`w-6 h-6 rounded-lg bg-gradient-to-br ${neon.bg} border ${neon.border} flex items-center justify-center text-[9px] font-black text-white shrink-0`}
        >
          {initials.slice(0, 2)}
        </div>
      );
    }
    return (
      <div className="relative w-6 h-6 rounded-lg overflow-hidden bg-neutral-950 shrink-0 border border-white/10">
        {!isLoaded && (
          <div aria-hidden="true" className="absolute inset-0 skeleton-shimmer pointer-events-none" />
        )}
        <img
          ref={imgRef}
          src={trimmedLogo}
          alt={name}
          loading="eager"
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={handleLoad}
          onError={handleError}
          className={`relative z-[1] w-full h-full object-contain p-0.5 transition-opacity duration-150 ${
            isLoaded ? 'opacity-100' : 'opacity-0'
          }`}
        />
      </div>
    );
  }

  if (showFallback) {
    return (
      <div
        className={`relative w-full h-full bg-gradient-to-br ${neon.bg} flex flex-col items-center justify-center p-3 text-center select-none overflow-hidden`}
      >
        <div className={`absolute -top-4 -right-4 w-16 h-16 rounded-full opacity-65 pointer-events-none ${neon.glow}`} />
        <div
          className={`relative z-10 w-12 h-12 rounded-2xl border flex items-center justify-center mb-1.5 ${neon.badge}`}
        >
          <span className="text-sm font-black tracking-wider">{initials}</span>
        </div>
        <span className="relative z-10 text-[9px] font-bold text-white/90 line-clamp-1 max-w-[92%] tracking-wide">
          {name}
        </span>
      </div>
    );
  }

  return (
    <div className="relative w-full h-full bg-[radial-gradient(circle_at_50%_20%,rgba(255,255,255,0.08),transparent_70%),linear-gradient(180deg,#161824_0%,#090a0f_100%)] flex items-center justify-center p-3 overflow-hidden">
      {!isLoaded && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-[0] ios-frosted-skeleton skeleton-shimmer"
        />
      )}
      <img
        ref={imgRef}
        src={trimmedLogo}
        alt={name}
        loading={eager ? 'eager' : 'lazy'}
        decoding="async"
        referrerPolicy="no-referrer"
        onLoad={handleLoad}
        onError={handleError}
        className={`relative z-[1] max-w-full max-h-full object-contain group-hover:scale-105 transition-[transform,opacity] duration-150 transform-gpu ${
          isAlreadyCached ? 'opacity-100' : isLoaded ? 'opacity-100' : 'opacity-0'
        }`}
      />
    </div>
  );
});
ChannelPosterCard.displayName = 'ChannelPosterCard';

const CATEGORY_FALLBACK_STREAMS: Record<string, string[]> = VERIFIED_CATEGORY_FALLBACK_STREAMS;

const UNIVERSAL_WORKING_FALLBACK_STREAMS: string[] = [...VERIFIED_UNIVERSAL_FALLBACK_STREAMS];

function getDecodedVideoFrames(video: HTMLVideoElement): number | null {
  try {
    if (typeof video.getVideoPlaybackQuality === 'function') {
      const q = video.getVideoPlaybackQuality();
      if (q && typeof q.totalVideoFrames === 'number' && Number.isFinite(q.totalVideoFrames)) {
        return q.totalVideoFrames;
      }
    }
    const legacy = (video as HTMLVideoElement & { webkitDecodedFrameCount?: number })
      .webkitDecodedFrameCount;
    if (typeof legacy === 'number' && Number.isFinite(legacy)) {
      return legacy;
    }
  } catch {
    // ignore playback quality API errors
  }
  return null;
}

const sessionUnhealthyLiveStreamSet = new Set<string>();
const sessionVerifiedHealthyStreamSet = new Set<string>();

function normalizeLiveStreamKey(rawUrl?: string): string {
  return String(rawUrl || '')
    .trim()
    .toLowerCase()
    .replace(/[?&]_av_live=\d+/g, '')
    .replace(/[?&]$/, '');
}

function markLiveStreamSessionUnhealthy(rawUrl?: string): void {
  const key = normalizeLiveStreamKey(rawUrl);
  if (key) {
    sessionUnhealthyLiveStreamSet.add(key);
    sessionVerifiedHealthyStreamSet.delete(key);
  }
}

function clearLiveStreamSessionHealthy(rawUrl?: string): void {
  const key = normalizeLiveStreamKey(rawUrl);
  if (key) {
    sessionUnhealthyLiveStreamSet.delete(key);
    sessionVerifiedHealthyStreamSet.add(key);
  }
}

function isLiveStreamSessionUnhealthy(rawUrl?: string): boolean {
  const key = normalizeLiveStreamKey(rawUrl);
  return Boolean(key && sessionUnhealthyLiveStreamSet.has(key));
}

function isLiveStreamSessionVerifiedHealthy(rawUrl?: string): boolean {
  const key = normalizeLiveStreamKey(rawUrl);
  return Boolean(key && sessionVerifiedHealthyStreamSet.has(key));
}

async function probeDirectHlsManifestFast(rawUrl: string, timeoutMs = 3200): Promise<'ok' | 'dead' | 'opaque'> {
  const clean = String(rawUrl || '').trim();
  if (!clean || !/^https?:\/\//i.test(clean)) return 'dead';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(clean, {
      method: 'GET',
      mode: 'cors',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) {
      return res.status >= 400 ? 'dead' : 'opaque';
    }
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('video/') || contentType.includes('mpegurl')) {
      return 'ok';
    }
    const text = await res.text();
    if (text.includes('#EXTM3U')) return 'ok';
    // HTML error pages or empty responses are dead streams
    if (/<html|<!doctype|<title/i.test(text) || text.trim().length < 8) {
      return 'dead';
    }
    return 'opaque';
  } catch (err: any) {
    if (err?.name === 'AbortError') return 'dead';
    // Network/CORS error on browser — return opaque so native ExoPlayer streams aren't wrongly killed
    return 'opaque';
  } finally {
    clearTimeout(timer);
  }
}

function buildOrderedChannelStreams(channel: LiveChannel): string[] {
  const seen = new Set<string>();
  const rawList: string[] = [];
  const isAndroidApk = isAndroidNativeWebView();
  const isHttpsPage =
    typeof window !== 'undefined' && window.location.protocol === 'https:';

  const pushUrl = (raw?: string, allowHttpOnHttps = false) => {
    const clean = typeof raw === 'string' ? raw.trim() : '';
    if (!clean || seen.has(clean) || isKnownDeadLiveStreamUrl(clean)) return;
    // Skip cleartext http:// streams on HTTPS web browsers (mixed-content blocked immediately); allow inside native Android APK
    if (!isAndroidApk && !allowHttpOnHttps && isHttpsPage && clean.toLowerCase().startsWith('http://')) {
      return;
    }
    seen.add(clean);
    rawList.push(clean);
  };

  // 1) Channel's own primary and configured fallback server URLs
  pushUrl(channel.streamUrl, isAndroidApk);
  if (Array.isArray(channel.fallbackStreamUrls)) {
    for (const u of channel.fallbackStreamUrls) pushUrl(u, isAndroidApk);
  }
  // 2) Verified category-matched backup HLS streams
  const catFallbacks = CATEGORY_FALLBACK_STREAMS[channel.category] || [];
  for (const u of catFallbacks) {
    if (rawList.length >= 5) break;
    pushUrl(u, isAndroidApk);
  }
  // 3) Guaranteed universal working HLS fallback streams so playback never hits a dead end
  for (const u of UNIVERSAL_WORKING_FALLBACK_STREAMS) {
    if (rawList.length >= 7) break;
    pushUrl(u, isAndroidApk);
  }

  if (rawList.length === 0 && channel.streamUrl) {
    rawList.push(channel.streamUrl.trim());
  }

  const healthy: string[] = [];
  const unhealthy: string[] = [];
  for (const u of rawList) {
    if (isLiveStreamSessionUnhealthy(u)) {
      unhealthy.push(u);
    } else {
      healthy.push(u);
    }
  }

  // Promote localStorage-cached fastest/working URL for this channel to index 0 if healthy
  const fastestUrl = getFastestLiveStreamForChannel(channel.id);
  if (fastestUrl && healthy.length > 1) {
    const fastestKey = normalizeLiveStreamKey(fastestUrl);
    const idx = healthy.findIndex((u) => normalizeLiveStreamKey(u) === fastestKey);
    if (idx > 0) {
      const [promoted] = healthy.splice(idx, 1);
      healthy.unshift(promoted);
    }
  }

  // Never waste time retrying already-failed URLs when healthy candidates exist
  const finalPool = healthy.length > 0 ? healthy : unhealthy;
  return finalPool.slice(0, 6);
}

function buildManualBackupStreams(channel: LiveChannel, primaryOrdered: string[]): string[] {
  const seen = new Set<string>(primaryOrdered);
  const backups: string[] = [];
  const pushBackup = (raw?: string) => {
    const clean = typeof raw === 'string' ? raw.trim() : '';
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    backups.push(clean);
  };
  const catFallbacks = CATEGORY_FALLBACK_STREAMS[channel.category] || [];
  for (const u of catFallbacks) pushBackup(u);
  for (const u of UNIVERSAL_WORKING_FALLBACK_STREAMS) pushBackup(u);
  return backups;
}

function buildLiveCacheBustedUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed || trimmed.startsWith('blob:') || trimmed.startsWith('data:')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed, typeof window !== 'undefined' ? window.location.origin : 'https://localhost');
    parsed.searchParams.set('_av_live', String(Date.now()));
    return parsed.toString();
  } catch {
    const sep = trimmed.includes('?') ? '&' : '?';
    return `${trimmed}${sep}_av_live=${Date.now()}`;
  }
}

// Solid 1x1 #000000 PNG prevents Android WebView / Chromium from drawing its default giant grey play-triangle / oval poster behind the red loading spinner
const SOLID_BLACK_VIDEO_POSTER =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

const LIVE_ATTEMPT_TIMEOUT_MS = 3500;
const LIVE_NATIVE_FALLBACK_TIMEOUT_MS = 2800;
const LIVE_WAITING_STALL_MS = 3800;
const LIVE_CANDIDATE_HARD_CAP_MS = 4000;

const LiveHlsVideoPlayer: React.FC<{
  channel: LiveChannel;
  onPrevChannel: () => void;
  onNextChannel: () => void;
  onGoBack: () => void;
  onDeadChannelAutoSkip?: (failedChannel: LiveChannel) => boolean;
  onStreamHealthy?: () => void;
}> = ({ channel, onPrevChannel, onNextChannel, onGoBack, onDeadChannelAutoSkip, onStreamHealthy }) => {
  const { t } = useI18n();
  const primarySrc = channel.streamUrl;
  const channelName = channel.name;
  const fallbackUrlsSignature = Array.isArray(channel.fallbackStreamUrls)
    ? channel.fallbackStreamUrls.join('|')
    : '';
  const streamCandidates = useMemo(
    () => buildOrderedChannelStreams(channel),
    [channel.id, channel.streamUrl, channel.category, fallbackUrlsSignature]
  );
  const manualBackupStreams = useMemo(
    () => buildManualBackupStreams(channel, streamCandidates),
    [channel.id, channel.category, streamCandidates]
  );

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const hlsMountGenRef = useRef(0);
  const networkRetryCountRef = useRef(0);
  const mediaRetryCountRef = useRef(0);
  const nativeRetryCountRef = useRef(0);
  const freshReloadUsedForCandidateRef = useRef(false);
  const candidateIdxRef = useRef(0);
  const manualBackupIdxRef = useRef(-1);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const overallDeadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const waitingStallTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deadReportedForChannelRef = useRef(false);
  const slowRevealTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recoveryBackoffTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stallWatchdogIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastBufferNudgeAtRef = useRef(0);
  const isPlayingRef = useRef<boolean>(false);
  const hasStartedPlaybackRef = useRef<boolean>(false);
  const userPausedRef = useRef<boolean>(false);
  const lastObservedTimeRef = useRef<number>(0);
  const lastWatchdogTimeRef = useRef<number>(0);
  const consecutiveStallChecksRef = useRef<number>(0);
  const lastAdvanceAtRef = useRef<number>(Date.now());
  const healthySinceRef = useRef<number>(0);
  const candidateConnectStartedAtRef = useRef<number>(Date.now());

  const [activeSrc, setActiveSrc] = useState<string>(streamCandidates[0] || primarySrc);
  const [candidateIndex, setCandidateIndex] = useState(0);
  const [playbackMode, setPlaybackMode] = useState<'hlsjs' | 'native'>('hlsjs');
  const [reconnectKey, setReconnectKey] = useState(0);
  const [freshReloadNonce, setFreshReloadNonce] = useState(0);
  const [isBuffering, setIsBuffering] = useState<boolean>(true);
  const [showSlowActions, setShowSlowActions] = useState<boolean>(false);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [volume, setVolume] = useState<number>(1);
  const [streamError, setStreamError] = useState<string | null>(null);

  const clearHandshakeTimers = useCallback(() => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    if (slowRevealTimerRef.current) {
      clearTimeout(slowRevealTimerRef.current);
      slowRevealTimerRef.current = null;
    }
    if (waitingStallTimerRef.current) {
      clearTimeout(waitingStallTimerRef.current);
      waitingStallTimerRef.current = null;
    }
  }, []);

  const clearOverallDeadTimer = useCallback(() => {
    if (overallDeadTimerRef.current) {
      clearTimeout(overallDeadTimerRef.current);
      overallDeadTimerRef.current = null;
    }
  }, []);

  const clearAllTimers = useCallback(() => {
    clearHandshakeTimers();
    if (recoveryBackoffTimerRef.current) {
      clearTimeout(recoveryBackoffTimerRef.current);
      recoveryBackoffTimerRef.current = null;
    }
    if (stallWatchdogIntervalRef.current) {
      clearInterval(stallWatchdogIntervalRef.current);
      stallWatchdogIntervalRef.current = null;
    }
  }, [clearHandshakeTimers]);

  const hardStopMediaElement = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    try {
      video.pause();
    } catch {
      // ignore pause errors
    }
    try {
      video.removeAttribute('src');
      video.load();
    } catch {
      // ignore media reset errors
    }
  }, []);

  const destroyCurrentHlsInstance = useCallback(() => {
    if (hlsRef.current) {
      const inst = hlsRef.current;
      hlsRef.current = null;
      try {
        inst.stopLoad();
      } catch {
        // ignore stopLoad errors
      }
      try {
        inst.detachMedia();
      } catch {
        // ignore detachMedia errors
      }
      try {
        inst.destroy();
      } catch {
        // ignore hls destroy errors
      }
    }
  }, []);

  const resetPlaybackCounters = useCallback(() => {
    networkRetryCountRef.current = 0;
    mediaRetryCountRef.current = 0;
    nativeRetryCountRef.current = 0;
    hasStartedPlaybackRef.current = false;
    userPausedRef.current = false;
    isPlayingRef.current = false;
    lastObservedTimeRef.current = 0;
    lastWatchdogTimeRef.current = 0;
    consecutiveStallChecksRef.current = 0;
    lastAdvanceAtRef.current = Date.now();
    healthySinceRef.current = 0;
  }, []);

  const handleTerminalDeadChannel = useCallback(
    (_errMsg: string) => {
      hlsMountGenRef.current += 1;
      clearAllTimers();
      clearOverallDeadTimer();
      destroyCurrentHlsInstance();
      hardStopMediaElement();
      setIsBuffering(false);
      setShowSlowActions(false);
      setIsPlaying(false);

      // Automatically mark any failed stream dead & skip seamlessly to next working channel
      if (!deadReportedForChannelRef.current) {
        deadReportedForChannelRef.current = true;
        markLiveStreamSessionUnhealthy(channel.streamUrl);
        void reportDeadChannel(channel);
        const didAutoSkip = onDeadChannelAutoSkip?.(channel) ?? false;
        if (didAutoSkip) {
          return;
        }
      }

      // If auto-skip could not find another channel yet, try an untouched universal backup before ever showing a fallback screen
      const untouchedBackup = manualBackupStreams.find((u) => !isLiveStreamSessionUnhealthy(u));
      if (untouchedBackup) {
        manualBackupIdxRef.current = manualBackupStreams.indexOf(untouchedBackup);
        freshReloadUsedForCandidateRef.current = false;
        resetPlaybackCounters();
        setPlaybackMode('hlsjs');
        setStreamError(null);
        setIsBuffering(true);
        setShowSlowActions(false);
        setIsPlaying(false);
        setActiveSrc(untouchedBackup);
        setFreshReloadNonce((n) => n + 1);
        return;
      }

      setStreamError('Live signal is temporarily paused. Tap Retry or switch to another channel.');
    },
    [
      channel,
      manualBackupStreams,
      clearAllTimers,
      clearOverallDeadTimer,
      destroyCurrentHlsInstance,
      hardStopMediaElement,
      resetPlaybackCounters,
      onDeadChannelAutoSkip,
    ]
  );

  const armOverallWatchdog = useCallback(
    (limitMs: number, message: string) => {
      clearOverallDeadTimer();
      overallDeadTimerRef.current = setTimeout(() => {
        overallDeadTimerRef.current = null;
        const vid = videoRef.current;
        const hasDecodedFrames =
          hasStartedPlaybackRef.current ||
          (vid !== null && (vid.readyState >= 2 || vid.videoWidth > 0 || vid.currentTime > 0));
        if (!hasDecodedFrames && !userPausedRef.current) {
          handleTerminalDeadChannel(message);
        }
      }, limitMs);
    },
    [clearOverallDeadTimer, handleTerminalDeadChannel]
  );

  useEffect(() => {
    clearAllTimers();
    clearOverallDeadTimer();
    destroyCurrentHlsInstance();
    hardStopMediaElement();
    deadReportedForChannelRef.current = false;
    candidateIdxRef.current = 0;
    manualBackupIdxRef.current = -1;
    freshReloadUsedForCandidateRef.current = false;
    resetPlaybackCounters();
    // Always restore 100% unmuted default volume on channel change
    setIsMuted(false);
    setVolume(1);
    setCandidateIndex(0);
    setPlaybackMode('hlsjs');
    setActiveSrc(streamCandidates[0] || primarySrc);
    setStreamError(null);
    setIsBuffering(true);
    setShowSlowActions(false);
    setIsPlaying(false);

    const isEmbed =
      channel.streamType === 'embed' ||
      /youtube\.com\/embed|youtu\.be\//i.test(primarySrc || '');
    if (!isEmbed) {
      armOverallWatchdog(LIVE_CANDIDATE_HARD_CAP_MS, 'Switching to available live stream...');
    }

    return () => {
      clearOverallDeadTimer();
    };
  }, [
    channel.id,
    channel.streamType,
    primarySrc,
    reconnectKey,
    streamCandidates,
    clearAllTimers,
    clearOverallDeadTimer,
    destroyCurrentHlsInstance,
    hardStopMediaElement,
    resetPlaybackCounters,
    armOverallWatchdog,
  ]);

  const switchToFallbackOrError = useCallback(
    (errMsg: string) => {
      hlsMountGenRef.current += 1;
      clearAllTimers();
      clearOverallDeadTimer();
      destroyCurrentHlsInstance();
      hardStopMediaElement();

      // Mark failed/slow source URL unhealthy for this session so future opens skip it immediately
      const failedUrl = streamCandidates[candidateIdxRef.current] || activeSrc;
      if (failedUrl) {
        markLiveStreamSessionUnhealthy(failedUrl);
      }

      // Advance smoothly through configured & verified backup stream candidates (each gets a clean 5-6.8s window)
      const nextIdx = candidateIdxRef.current + 1;
      if (nextIdx < streamCandidates.length) {
        candidateIdxRef.current = nextIdx;
        freshReloadUsedForCandidateRef.current = false;
        resetPlaybackCounters();
        candidateConnectStartedAtRef.current = Date.now();
        setCandidateIndex(nextIdx);
        setPlaybackMode('hlsjs');
        setStreamError(null);
        setIsBuffering(true);
        setShowSlowActions(false);
        setIsPlaying(false);
        setActiveSrc(streamCandidates[nextIdx]);
        armOverallWatchdog(LIVE_CANDIDATE_HARD_CAP_MS, 'Switching to next live source...');
      } else {
        handleTerminalDeadChannel(
          errMsg || 'Stream temporarily offline. Try Backup, Next Channel, or Go Back.'
        );
      }
    },
    [
      activeSrc,
      streamCandidates,
      clearAllTimers,
      clearOverallDeadTimer,
      destroyCurrentHlsInstance,
      hardStopMediaElement,
      resetPlaybackCounters,
      armOverallWatchdog,
      handleTerminalDeadChannel,
    ]
  );

  const handleManualTryBackupStream = useCallback(() => {
    hlsMountGenRef.current += 1;
    clearAllTimers();
    destroyCurrentHlsInstance();
    hardStopMediaElement();
    resetPlaybackCounters();
    deadReportedForChannelRef.current = false;
    armOverallWatchdog(LIVE_CANDIDATE_HARD_CAP_MS, 'Switching to working backup stream...');

    if (candidateIdxRef.current + 1 < streamCandidates.length) {
      const nextIdx = candidateIdxRef.current + 1;
      candidateIdxRef.current = nextIdx;
      freshReloadUsedForCandidateRef.current = false;
      setCandidateIndex(nextIdx);
      setPlaybackMode('hlsjs');
      setStreamError(null);
      setIsBuffering(true);
      setShowSlowActions(false);
      setIsPlaying(false);
      setActiveSrc(streamCandidates[nextIdx]);
      setFreshReloadNonce((n) => n + 1);
      return;
    }

    if (manualBackupStreams.length > 0) {
      const nextBackupIdx = (manualBackupIdxRef.current + 1) % manualBackupStreams.length;
      manualBackupIdxRef.current = nextBackupIdx;
      freshReloadUsedForCandidateRef.current = false;
      setPlaybackMode('hlsjs');
      setStreamError(null);
      setIsBuffering(true);
      setShowSlowActions(false);
      setIsPlaying(false);
      setActiveSrc(manualBackupStreams[nextBackupIdx]);
      setFreshReloadNonce((n) => n + 1);
      return;
    }

    setStreamError(null);
    setReconnectKey((k) => k + 1);
  }, [
    streamCandidates,
    manualBackupStreams,
    clearAllTimers,
    destroyCurrentHlsInstance,
    hardStopMediaElement,
    resetPlaybackCounters,
    armOverallWatchdog,
  ]);

  const isEmbedChannel =
    channel.streamType === 'embed' ||
    /youtube\.com\/embed|youtu\.be\//i.test(primarySrc || '');

  useEffect(() => {
    if (isEmbedChannel) {
      clearAllTimers();
      destroyCurrentHlsInstance();
      setIsBuffering(false);
      setShowSlowActions(false);
      setStreamError(null);
      return;
    }
    const video = videoRef.current;
    if (!video || !activeSrc) return;

    const mountGen = (hlsMountGenRef.current += 1);
    clearAllTimers();
    destroyCurrentHlsInstance();

    setStreamError(null);
    setIsBuffering(true);
    setShowSlowActions(false);
    isPlayingRef.current = false;
    hasStartedPlaybackRef.current = false;
    userPausedRef.current = false;
    lastObservedTimeRef.current = 0;
    lastWatchdogTimeRef.current = 0;
    consecutiveStallChecksRef.current = 0;
    lastAdvanceAtRef.current = Date.now();
    healthySinceRef.current = 0;
    if (playbackMode === 'hlsjs') {
      candidateConnectStartedAtRef.current = Date.now();
    }
    networkRetryCountRef.current = 0;
    mediaRetryCountRef.current = 0;

    let hls: Hls | null = null;
    let isCleanedUp = false;
    const isStale = () => isCleanedUp || mountGen !== hlsMountGenRef.current;

    try {
      video.muted = isMuted;
      video.volume = isMuted ? 0 : volume;
    } catch {
      // ignore initial volume/mute errors
    }

    const lowerSrc = activeSrc.toLowerCase();
    const isDirectVideo =
      channel.streamType === 'mp4' ||
      /\.(mp4|webm|mkv|mov|m4v)(\?|$|#)/i.test(lowerSrc) ||
      /\/stream\//i.test(lowerSrc);
    const useHlsJs = playbackMode === 'hlsjs' && !isDirectVideo && Hls.isSupported();
    const isAndroidApk = isAndroidNativeWebView();
    const supportsNativeHls =
      isDirectVideo ||
      isAndroidApk ||
      Boolean(
        video.canPlayType &&
          (video.canPlayType('application/vnd.apple.mpegurl') ||
            video.canPlayType('application/x-mpegURL'))
      );

    // Reveal compact quick actions if handshake takes more than 2.2s so the player never feels stuck
    slowRevealTimerRef.current = setTimeout(() => {
      if (!isStale() && !isPlayingRef.current) {
        setShowSlowActions(true);
      }
    }, 2200);

    const fallbackToNativeOrAdvance = (errMsg: string) => {
      if (isStale()) return;
      if (useHlsJs && supportsNativeHls) {
        // Stage 2 (only on native HLS-capable Safari / Android WebView ExoPlayer): try CORS-free native <video src>
        isCleanedUp = true;
        hlsMountGenRef.current += 1;
        clearAllTimers();
        destroyCurrentHlsInstance();
        hardStopMediaElement();
        nativeRetryCountRef.current = 0;
        setPlaybackMode('native');
        return;
      }
      switchToFallbackOrError(errMsg);
    };

    // Fast 3.5s HLS / 2.8s native handshake watchdog so stalling/dead HLS streams automatically roll over cleanly
    const attemptTimeoutMs =
      playbackMode === 'native' && !isDirectVideo
        ? LIVE_NATIVE_FALLBACK_TIMEOUT_MS
        : LIVE_ATTEMPT_TIMEOUT_MS;
    timeoutRef.current = setTimeout(() => {
      if (!isStale() && !hasStartedPlaybackRef.current && video.readyState < 2) {
        fallbackToNativeOrAdvance('Switching to working backup stream...');
      }
    }, attemptTimeoutMs);

    const markStreamReady = () => {
      if (isStale()) return;
      isPlayingRef.current = true;
      hasStartedPlaybackRef.current = true;
      lastAdvanceAtRef.current = Date.now();
      const canonicalCandidate = streamCandidates[candidateIdxRef.current] || activeSrc;
      clearLiveStreamSessionHealthy(canonicalCandidate);
      saveFastestLiveStreamForChannel(
        channel.id,
        canonicalCandidate,
        Math.max(50, Date.now() - candidateConnectStartedAtRef.current)
      );
      setIsBuffering(false);
      setShowSlowActions(false);
      clearHandshakeTimers();
      clearOverallDeadTimer();
      onStreamHealthy?.();
    };

    const attemptPlay = () => {
      if (isStale() || !video || userPausedRef.current) return;
      try {
        video.muted = isMuted;
        video.volume = isMuted ? 0 : volume;
      } catch {
        // ignore
      }
      const playPromise = video.play();
      if (!playPromise) return;
      playPromise
        .then(() => {
          if (!isStale()) {
            setIsPlaying(true);
            if (video.readyState >= 2) {
              markStreamReady();
            }
          }
        })
        .catch(() => {
          if (isStale() || userPausedRef.current) return;
          if (!video.muted) {
            video.muted = true;
            setIsMuted(true);
            video
              .play()
              .then(() => {
                if (!isStale()) {
                  setIsPlaying(true);
                  if (video.readyState >= 2) {
                    markStreamReady();
                  }
                }
              })
              .catch(() => {
                if (!isStale()) {
                  setIsPlaying(false);
                }
              });
          } else {
            setIsPlaying(false);
          }
        });
    };

    const seekToLiveEdgeAndResume = (reason: string, forceLiveEdgeReload = false) => {
      if (isStale() || userPausedRef.current) return;
      try {
        const cur = Number.isFinite(video.currentTime) ? video.currentTime : 0;
        let targetTime: number | null = null;
        if (
          hls &&
          typeof hls.liveSyncPosition === 'number' &&
          Number.isFinite(hls.liveSyncPosition) &&
          hls.liveSyncPosition > cur + 0.5
        ) {
          targetTime = hls.liveSyncPosition;
        } else if (video.buffered && video.buffered.length > 0) {
          const bufEnd = video.buffered.end(video.buffered.length - 1);
          const safeForwardEdge = bufEnd - 0.6;
          if (Number.isFinite(safeForwardEdge) && safeForwardEdge > cur + 0.5) {
            targetTime = safeForwardEdge;
          }
        }
        if (targetTime !== null && Number.isFinite(targetTime) && targetTime > cur + 0.4) {
          video.currentTime = targetTime;
        }
      } catch {
        // ignore seek bounds exceptions
      }
      try {
        if (hls) {
          hls.startLoad(forceLiveEdgeReload ? -1 : undefined);
        }
      } catch {
        // ignore
      }
      if (reason) {
        attemptPlay();
      }
    };

    const reloadFreshOrSwitchFallback = (fallbackErrMsg: string) => {
      if (isStale()) return;
      if (!hasStartedPlaybackRef.current) {
        // Never started playing -> immediately fail over to native or next healthy backup stream without wasting a reload cycle
        fallbackToNativeOrAdvance(fallbackErrMsg);
        return;
      }

      isCleanedUp = true;
      hlsMountGenRef.current += 1;
      clearAllTimers();
      hardStopMediaElement();
      if (hls) {
        const inst = hls;
        hls = null;
        try {
          inst.destroy();
        } catch {
          // ignore
        }
        if (hlsRef.current === inst) {
          hlsRef.current = null;
        }
      }
      destroyCurrentHlsInstance();

      if (!freshReloadUsedForCandidateRef.current) {
        freshReloadUsedForCandidateRef.current = true;
        setIsBuffering(true);
        setIsPlaying(false);
        setShowSlowActions(false);
        setActiveSrc((prev) =>
          buildLiveCacheBustedUrl(streamCandidates[candidateIdxRef.current] || prev)
        );
        setFreshReloadNonce((n) => n + 1);
        return;
      }

      if (useHlsJs && supportsNativeHls) {
        setPlaybackMode('native');
        return;
      }

      switchToFallbackOrError(fallbackErrMsg || 'Switching to working backup stream...');
    };

    const scheduleRecoveryBackoff = (delayMs: number, fn: () => void) => {
      if (recoveryBackoffTimerRef.current) {
        clearTimeout(recoveryBackoffTimerRef.current);
        recoveryBackoffTimerRef.current = null;
      }
      recoveryBackoffTimerRef.current = setTimeout(() => {
        recoveryBackoffTimerRef.current = null;
        if (!isStale() && !userPausedRef.current) {
          fn();
        }
      }, delayMs);
    };

    if (useHlsJs) {
      try {
        hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
          liveSyncDurationCount: 3,
          liveMaxLatencyDurationCount: 10,
          maxBufferHole: 1.5,
          nudgeOffset: 0.2,
          nudgeMaxRetry: 8,
          backBufferLength: 10,
          maxBufferLength: isAndroidApk ? 14 : 22,
          maxMaxBufferLength: isAndroidApk ? 28 : 44,
          maxBufferSize: isAndroidApk ? 32 * 1000 * 1000 : 80 * 1000 * 1000,
          maxStarvationDelay: 2,
          maxLoadingDelay: 2,
          manifestLoadingTimeOut: 3000,
          manifestLoadingMaxRetry: 1,
          manifestLoadingRetryDelay: 150,
          manifestLoadingMaxRetryTimeout: 1200,
          levelLoadingTimeOut: 3000,
          levelLoadingMaxRetry: 1,
          levelLoadingRetryDelay: 150,
          levelLoadingMaxRetryTimeout: 1200,
          fragLoadingTimeOut: 3500,
          fragLoadingMaxRetry: 1,
          fragLoadingRetryDelay: 150,
          fragLoadingMaxRetryTimeout: 1500,
          xhrSetup: (xhr) => {
            xhr.withCredentials = false;
          },
        });
        hlsRef.current = hls;
        hls.loadSource(activeSrc);
        hls.attachMedia(video);

        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (!isStale()) {
            attemptPlay();
          }
        });

        hls.on(Hls.Events.FRAG_BUFFERED, () => {
          if (isStale()) return;
          if (hasStartedPlaybackRef.current && video.readyState >= 3 && !userPausedRef.current) {
            setIsBuffering(false);
            setShowSlowActions(false);
          }
        });

        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (isStale()) return;
          const details = data?.details;

          // Non-fatal buffer stalls: gently nudge forward
          if (
            details === Hls.ErrorDetails.BUFFER_STALLED_ERROR ||
            details === Hls.ErrorDetails.BUFFER_NUDGE_ON_STALL
          ) {
            const now = Date.now();
            if (now - lastBufferNudgeAtRef.current >= 2000) {
              lastBufferNudgeAtRef.current = now;
              seekToLiveEdgeAndResume('buffer-stall', false);
            }
            if (!data.fatal) return;
          }

          if (!data.fatal) {
            if (
              details === Hls.ErrorDetails.FRAG_LOAD_ERROR ||
              details === Hls.ErrorDetails.FRAG_LOAD_TIMEOUT ||
              details === Hls.ErrorDetails.LEVEL_LOAD_ERROR ||
              details === Hls.ErrorDetails.LEVEL_LOAD_TIMEOUT
            ) {
              if (networkRetryCountRef.current < 3) {
                networkRetryCountRef.current += 1;
                scheduleRecoveryBackoff(550 * networkRetryCountRef.current, () => {
                  try {
                    hls?.startLoad();
                    attemptPlay();
                  } catch {
                    // ignore
                  }
                });
              }
            }
            return;
          }

          // Fatal manifest CORS / network error before playback starts -> jump straight to CORS-free native HTML5!
          const isManifestOrCorsFailure =
            !hasStartedPlaybackRef.current &&
            (details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR ||
              details === Hls.ErrorDetails.MANIFEST_LOAD_TIMEOUT ||
              details === Hls.ErrorDetails.MANIFEST_PARSING_ERROR ||
              data.type === Hls.ErrorTypes.NETWORK_ERROR);

          if (isManifestOrCorsFailure) {
            fallbackToNativeOrAdvance('Switching to direct player engine...');
            return;
          }

          switch (data.type) {
            case Hls.ErrorTypes.NETWORK_ERROR: {
              if (hasStartedPlaybackRef.current && networkRetryCountRef.current < 2) {
                networkRetryCountRef.current += 1;
                const delayMs = networkRetryCountRef.current === 1 ? 450 : 900;
                setIsBuffering(true);
                scheduleRecoveryBackoff(delayMs, () => {
                  seekToLiveEdgeAndResume('fatal-network-retry');
                });
              } else {
                reloadFreshOrSwitchFallback('Switching to working backup stream...');
              }
              break;
            }
            case Hls.ErrorTypes.MEDIA_ERROR: {
              if (hasStartedPlaybackRef.current && mediaRetryCountRef.current < 2) {
                mediaRetryCountRef.current += 1;
                const attempt = mediaRetryCountRef.current;
                const delayMs = attempt === 1 ? 350 : 800;
                setIsBuffering(true);
                scheduleRecoveryBackoff(delayMs, () => {
                  try {
                    if (attempt === 2) {
                      hls?.swapAudioCodec();
                    }
                    hls?.recoverMediaError();
                    seekToLiveEdgeAndResume('fatal-media-retry');
                  } catch {
                    reloadFreshOrSwitchFallback('Switching to working backup stream...');
                  }
                });
              } else {
                reloadFreshOrSwitchFallback('Switching to working backup stream...');
              }
              break;
            }
            default: {
              fallbackToNativeOrAdvance('Switching to direct player engine...');
              break;
            }
          }
        });
      } catch {
        fallbackToNativeOrAdvance('Switching to direct player engine...');
      }
    } else {
      // Native HTML5 <video src> engine (CORS-free for Android WebView ExoPlayer, iOS Safari, and direct MP4/MKV/HLS streams)
      try {
        video.removeAttribute('crossorigin');
        video.src = activeSrc;
        video.load();
        attemptPlay();
      } catch {
        switchToFallbackOrError('Switching to working backup stream...');
      }
    }

    // Fast Stall Watchdog (2s cadence: gentle nudge at 2s, switch/recover at 4s — zero infinite loading)
    stallWatchdogIntervalRef.current = setInterval(() => {
      if (isStale() || userPausedRef.current) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      if (!hasStartedPlaybackRef.current) return;

      const cur = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      const prevTime = lastWatchdogTimeRef.current;
      lastWatchdogTimeRef.current = cur;

      const isTrulyStuck = !video.paused && Math.abs(cur - prevTime) <= 0.05;
      if (!isTrulyStuck && !video.ended) {
        consecutiveStallChecksRef.current = 0;
        lastAdvanceAtRef.current = Date.now();
        if (healthySinceRef.current === 0) {
          healthySinceRef.current = Date.now();
        } else if (Date.now() - healthySinceRef.current >= 10000) {
          networkRetryCountRef.current = 0;
          mediaRetryCountRef.current = 0;
          nativeRetryCountRef.current = 0;
        }
        return;
      }

      healthySinceRef.current = 0;
      consecutiveStallChecksRef.current += 1;

      if (consecutiveStallChecksRef.current === 1) {
        // Gentle forward live-edge nudge after 2s of zero progress
        seekToLiveEdgeAndResume('gentle-stall-nudge', false);
        return;
      }

      if (consecutiveStallChecksRef.current >= 2) {
        // 4s genuinely frozen: immediately switch to next working stream
        consecutiveStallChecksRef.current = 0;
        reloadFreshOrSwitchFallback('Switching to working backup stream...');
      }
    }, 2000);

    return () => {
      isCleanedUp = true;
      try {
        clearAllTimers();
      } catch {
        // ignore
      }
      if (hls) {
        const inst = hls;
        hls = null;
        try {
          inst.stopLoad();
          inst.detachMedia();
          inst.destroy();
        } catch {
          // ignore
        }
        if (hlsRef.current === inst) {
          hlsRef.current = null;
        }
      }
      hardStopMediaElement();
      if (isAndroidApk) {
        try {
          localStreamMediaCache.clear();
        } catch {
          // ignore
        }
      }
    };
  }, [
    activeSrc,
    playbackMode,
    channel.streamType,
    isEmbedChannel,
    freshReloadNonce,
    streamCandidates,
    clearHandshakeTimers,
    clearAllTimers,
    destroyCurrentHlsInstance,
    hardStopMediaElement,
    switchToFallbackOrError,
  ]);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      userPausedRef.current = false;
      lastAdvanceAtRef.current = Date.now();
      consecutiveStallChecksRef.current = 0;
      try {
        const hls = hlsRef.current;
        if (hls && typeof hls.liveSyncPosition === 'number' && Number.isFinite(hls.liveSyncPosition) && hls.liveSyncPosition > 0) {
          if (hls.liveSyncPosition > video.currentTime + 6) {
            video.currentTime = hls.liveSyncPosition;
          }
          hls.startLoad();
        }
      } catch {
        // ignore
      }
      const resumeCur = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      lastWatchdogTimeRef.current = resumeCur;
      lastObservedTimeRef.current = resumeCur;
      video
        .play()
        .then(() => {
          isPlayingRef.current = true;
          hasStartedPlaybackRef.current = true;
          setIsPlaying(true);
        })
        .catch(() => {});
    } else {
      userPausedRef.current = true;
      video.pause();
      setIsPlaying(false);
    }
  };

  const toggleMute = () => {
    const video = videoRef.current;
    const next = !isMuted;
    setIsMuted(next);
    if (video) {
      video.muted = next;
      if (!next && video.volume === 0) {
        video.volume = 1;
        setVolume(1);
      }
    }
  };

  const handleVolume = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number(e.target.value);
    setVolume(val);
    const muted = val === 0;
    setIsMuted(muted);
    if (videoRef.current) {
      videoRef.current.volume = val;
      videoRef.current.muted = muted;
    }
  };

  const clearAllBufferOverlaysAndTimers = useCallback(() => {
    const isInitialStart = !hasStartedPlaybackRef.current;
    isPlayingRef.current = true;
    hasStartedPlaybackRef.current = true;
    if (isInitialStart) {
      const video = videoRef.current;
      const cur = Number(video?.currentTime || 0);
      lastObservedTimeRef.current = cur;
      lastWatchdogTimeRef.current = cur;
      lastAdvanceAtRef.current = Date.now();
      const canonicalCandidate = streamCandidates[candidateIdxRef.current] || activeSrc;
      if (canonicalCandidate) {
        clearLiveStreamSessionHealthy(canonicalCandidate);
        saveFastestLiveStreamForChannel(
          channel.id,
          canonicalCandidate,
          Math.max(50, Date.now() - candidateConnectStartedAtRef.current)
        );
      }
    }
    setIsBuffering(false);
    setShowSlowActions(false);
    setStreamError(null);
    clearHandshakeTimers();
  }, [activeSrc, channel.id, clearHandshakeTimers, streamCandidates]);

  if (isEmbedChannel) {
    return (
      <div className="relative w-full h-full bg-black flex flex-col items-center justify-center overflow-hidden">
        <iframe
          key={primarySrc}
          src={primarySrc}
          title={channelName}
          allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
          allowFullScreen
          referrerPolicy="no-referrer-when-downgrade"
          className="w-full h-full border-0 bg-black"
        />
        <div className="w-full bg-neutral-950/95 border-t border-white/10 px-4 py-2.5 flex items-center justify-between gap-3 z-30">
          <div className="flex items-center gap-2">
            <button
              onClick={onPrevChannel}
              className="p-2 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-neutral-200 cursor-pointer"
              title="Previous Channel"
            >
              <SkipBack className="w-4 h-4" />
            </button>
            <button
              onClick={onNextChannel}
              className="p-2 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-neutral-200 cursor-pointer"
              title="Next Channel"
            >
              <SkipForward className="w-4 h-4" />
            </button>
          </div>
          <span className="px-2 py-0.5 rounded-md bg-red-600/20 border border-red-500/40 text-[10px] font-black text-red-400 flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-red-500" />
            LIVE STREAM
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="relative w-full h-full bg-black flex flex-col items-center justify-center overflow-hidden">
      {isBuffering && !streamError && (
        <div
          className="absolute inset-0 z-20 bg-[#000000] flex flex-col items-center justify-center gap-4 px-6 text-center"
          style={{ backgroundColor: '#000000' }}
        >
          <InfinityLoader
            size="md"
            label="Loading..."
            subLabel={
              candidateIndex > 0
                ? `Trying backup stream ${candidateIndex + 1} of ${streamCandidates.length}...`
                : t('hub.connectingChannel', { name: channelName })
            }
          />

          {showSlowActions && (
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setReconnectKey((k) => k + 1)}
                className="ios-spring-press min-h-[40px] px-3.5 py-2 rounded-xl bg-neutral-800 hover:bg-neutral-700 border border-white/10 text-xs font-bold text-white cursor-pointer touch-manipulation"
              >
                {t('hub.retryStream')}
              </button>
              {(candidateIndex + 1 < streamCandidates.length || manualBackupStreams.length > 0) && (
                <button
                  type="button"
                  onClick={handleManualTryBackupStream}
                  className="ios-spring-press min-h-[40px] px-3.5 py-2 rounded-xl bg-[#E50914] hover:bg-red-500 text-xs font-bold text-white cursor-pointer touch-manipulation"
                >
                  Try Backup Stream
                </button>
              )}
              <button
                type="button"
                onClick={onNextChannel}
                className="ios-spring-press min-h-[40px] px-3.5 py-2 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-white/10 text-xs font-bold text-neutral-200 cursor-pointer touch-manipulation"
              >
                {t('hub.nextChannel')}
              </button>
              <button
                type="button"
                onClick={onGoBack}
                className="ios-spring-press min-h-[40px] px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs font-bold text-white flex items-center gap-1.5 cursor-pointer touch-manipulation"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Go Back
              </button>
            </div>
          )}
        </div>
      )}

      {streamError && (
        <div className="absolute inset-0 z-20 bg-[#000000]/95 flex flex-col items-center justify-center p-6 text-center space-y-3.5">
          <ChannelPosterCard name={channelName} logoUrl={channel.logoUrl} size="pill" />
          <div className="space-y-1 max-w-xs">
            <p className="text-sm font-extrabold text-white tracking-tight">
              Live signal paused
            </p>
            <p className="text-[11px] font-medium text-neutral-400">
              Tap Retry or switch straight to a working backup channel.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => setReconnectKey((k) => k + 1)}
              className="ios-spring-press min-h-[44px] px-4 py-2 rounded-xl bg-white text-black hover:bg-neutral-200 text-xs font-black cursor-pointer touch-manipulation"
            >
              {t('hub.retryStream')}
            </button>
            <button
              type="button"
              onClick={handleManualTryBackupStream}
              className="ios-spring-press min-h-[44px] px-4 py-2 rounded-xl bg-neutral-800 hover:bg-neutral-700 border border-white/10 text-xs font-bold text-white cursor-pointer touch-manipulation"
            >
              Backup Stream
            </button>
            <button
              type="button"
              onClick={onNextChannel}
              className="ios-spring-press min-h-[44px] px-4 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-xs font-bold text-white cursor-pointer touch-manipulation"
            >
              {t('hub.nextChannel')}
            </button>
            <button
              type="button"
              onClick={onGoBack}
              className="ios-spring-press min-h-[44px] px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs font-bold text-white flex items-center gap-1.5 cursor-pointer touch-manipulation"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Go Back
            </button>
          </div>
        </div>
      )}

      <video
        ref={videoRef}
        poster={SOLID_BLACK_VIDEO_POSTER}
        preload="auto"
        controls={false}
        controlsList="nodownload noplaybackrate nofullscreen"
        tabIndex={-1}
        onContextMenu={(e) => e.preventDefault()}
        disablePictureInPicture
        autoPlay
        loop={false}
        playsInline
        webkit-playsinline="true"
        style={{ transform: 'translateZ(0)', backfaceVisibility: 'hidden' }}
        onLoadedData={() => {
          clearOverallDeadTimer();
          onStreamHealthy?.();
          clearAllBufferOverlaysAndTimers();
        }}
        onCanPlay={() => {
          clearOverallDeadTimer();
          onStreamHealthy?.();
          clearAllBufferOverlaysAndTimers();
        }}
        onPlaying={() => {
          clearOverallDeadTimer();
          onStreamHealthy?.();
          clearAllBufferOverlaysAndTimers();
          setIsPlaying(true);
        }}
        onTimeUpdate={() => {
          const video = videoRef.current;
          if (!video) return;
          const cur = Number.isFinite(video.currentTime) ? video.currentTime : 0;
          if (cur > lastObservedTimeRef.current + 0.1) {
            lastObservedTimeRef.current = cur;
            lastAdvanceAtRef.current = Date.now();
          }
          if (cur > 0 && isBuffering && video.readyState >= 2) {
            clearAllBufferOverlaysAndTimers();
            setIsPlaying(true);
          }
        }}
        onEnded={() => {
          if (userPausedRef.current) return;
          if (!freshReloadUsedForCandidateRef.current) {
            freshReloadUsedForCandidateRef.current = true;
            hlsMountGenRef.current += 1;
            clearAllTimers();
            destroyCurrentHlsInstance();
            hardStopMediaElement();
            setIsBuffering(true);
            setIsPlaying(false);
            setActiveSrc((prev) => buildLiveCacheBustedUrl(streamCandidates[candidateIdxRef.current] || prev));
            setFreshReloadNonce((n) => n + 1);
          } else {
            switchToFallbackOrError('Stream ended. Tap Retry to reconnect.');
          }
        }}
        onPause={() => setIsPlaying(false)}
        onWaiting={() => {
          if (userPausedRef.current) return;
          setIsBuffering(true);
          if (!slowRevealTimerRef.current) {
            slowRevealTimerRef.current = setTimeout(() => {
              slowRevealTimerRef.current = null;
              if (!userPausedRef.current) {
                setShowSlowActions(true);
              }
            }, 2200);
          }
          if (!waitingStallTimerRef.current) {
            waitingStallTimerRef.current = setTimeout(() => {
              waitingStallTimerRef.current = null;
              const vid = videoRef.current;
              if (userPausedRef.current || !vid) return;
              if (vid.readyState < 3 && !vid.paused) {
                switchToFallbackOrError('Switching to working backup stream...');
              }
            }, LIVE_WAITING_STALL_MS);
          }
        }}
        onError={() => {
          // If HLS.js is attached, HLS.js handles errors itself (and falls back to native)
          if (playbackMode === 'hlsjs' && hlsRef.current) return;

          // If channel hasn't rendered a single frame yet, fail over immediately to backup stream without stalling
          if (!hasStartedPlaybackRef.current) {
            switchToFallbackOrError('Switching to working backup stream...');
            return;
          }

          // Already-playing stream interrupted: 1 fast retry before switching to backup
          if (nativeRetryCountRef.current < 1) {
            nativeRetryCountRef.current += 1;
            setIsBuffering(true);
            if (recoveryBackoffTimerRef.current) {
              clearTimeout(recoveryBackoffTimerRef.current);
            }
            recoveryBackoffTimerRef.current = setTimeout(() => {
              recoveryBackoffTimerRef.current = null;
              setActiveSrc(buildLiveCacheBustedUrl(streamCandidates[candidateIdxRef.current] || primarySrc));
              setFreshReloadNonce((n) => n + 1);
            }, 600);
            return;
          }

          switchToFallbackOrError('Switching to working backup stream...');
        }}
        className="anivora-custom-video pointer-events-none select-none w-full h-full object-contain bg-black"
      />

      {/* Unified Live Player Control Bar */}
      <div className="w-full bg-neutral-950/95 border-t border-white/10 px-4 py-2.5 flex items-center justify-between gap-3 z-30">
        <div className="flex items-center gap-2">
          <button
            onClick={onPrevChannel}
            className="p-2 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-neutral-200 cursor-pointer"
            title="Previous Channel"
          >
            <SkipBack className="w-4 h-4" />
          </button>

          <button
            onClick={togglePlay}
            className="w-9 h-9 rounded-xl bg-red-600 hover:bg-red-500 text-white flex items-center justify-center cursor-pointer shadow"
            title={isPlaying ? t('common.pause') : t('common.play')}
          >
            {isPlaying ? <Pause className="w-4 h-4 fill-white" /> : <Play className="w-4 h-4 fill-white" />}
          </button>

          <button
            onClick={onNextChannel}
            className="p-2 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-neutral-200 cursor-pointer"
            title={t('hub.nextChannel')}
          >
            <SkipForward className="w-4 h-4" />
          </button>

          <button
            onClick={() => setReconnectKey((k) => k + 1)}
            className="p-2 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-neutral-300 cursor-pointer"
            title={t('player.reloadStream')}
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center gap-2.5">
          <span className="px-2 py-0.5 rounded-md bg-red-600/20 border border-red-500/40 text-[10px] font-black text-red-400 flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-red-500" />
            {t('hub.liveStreamBadge')}
          </span>

          <button
            onClick={toggleMute}
            className="p-2 rounded-xl bg-neutral-900 hover:bg-neutral-800 text-neutral-200 cursor-pointer"
            title={isMuted ? t('common.unmute') : t('common.mute')}
          >
            {isMuted ? <VolumeX className="w-4 h-4 text-red-400" /> : <Volume2 className="w-4 h-4" />}
          </button>

          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={isMuted ? 0 : volume}
            onChange={handleVolume}
            className="w-16 sm:w-20 h-1.5 bg-neutral-800 rounded-full appearance-none accent-red-500 cursor-pointer hidden sm:block"
          />
        </div>
      </div>
    </div>
  );
};



const HubChannelCard: React.FC<{
  channel: LiveChannel;
  liveLabel: string;
  watchArrowLabel: string;
  onOpen: (channel: LiveChannel) => void;
  eager?: boolean;
}> = React.memo(({ channel, liveLabel, watchArrowLabel, onOpen, eager = false }) => {
  const handleClick = useCallback(() => onOpen(channel), [onOpen, channel]);

  return (
    <button
      type="button"
      onClick={handleClick}
      className="cv-card ios-spring-press group iphone-glass-channel-card rounded-3xl overflow-hidden cursor-pointer flex flex-col text-left touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914]"
    >
      <div className="relative aspect-video w-full overflow-hidden bg-[#0a0b10] flex items-center justify-center">
        <ChannelPosterCard name={channel.name} logoUrl={channel.logoUrl} size="grid" eager={eager} />

        <div className="absolute top-2 left-2 px-1.5 py-0.5 rounded-lg bg-black/70 border border-white/20 text-[8px] font-bold text-white tracking-wider flex items-center gap-1 shadow-sm">
          <span className="w-1.5 h-1.5 rounded-full bg-[#E50914]" />
          {liveLabel}
        </div>

        <div className="hidden sm:flex absolute inset-0 items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity duration-150 bg-black/45">
          <div className="w-10 h-10 rounded-full iphone-glass-btn-red flex items-center justify-center text-white">
            <Play className="w-4 h-4 fill-white ml-0.5" />
          </div>
        </div>
      </div>

      <div className="p-2.5 flex-1 w-full flex flex-col justify-between">
        <div>
          <h3 className="text-[11.5px] font-bold text-white truncate mb-0.5" title={channel.name}>
            {channel.name}
          </h3>
          <p className="text-[10px] font-medium text-neutral-400 truncate">
            {channel.category}
            {channel.groupTitle && channel.groupTitle !== channel.category
              ? ` · ${channel.groupTitle}`
              : ''}
          </p>
        </div>

        <div className="mt-2 pt-1.5 border-t border-white/10 flex items-center justify-between text-[10px] text-neutral-400">
          <span className="truncate max-w-[60%] font-mono text-[9px] text-neutral-400 tabular-nums">
            {channel.viewerCount || 'HD'}
          </span>
          <span className="text-red-400 font-bold whitespace-nowrap">{watchArrowLabel}</span>
        </div>
      </div>
    </button>
  );
}, (prev, next) => (
  prev.channel.id === next.channel.id &&
  prev.channel.name === next.channel.name &&
  prev.channel.logoUrl === next.channel.logoUrl &&
  prev.channel.category === next.channel.category &&
  prev.liveLabel === next.liveLabel &&
  prev.watchArrowLabel === next.watchArrowLabel &&
  prev.onOpen === next.onOpen
));
HubChannelCard.displayName = 'HubChannelCard';

export const HubView: React.FC<HubViewProps> = React.memo(({
  onRequireVerificationGate,
  verificationUserKey,
}) => {
  const { t } = useI18n();
  const [initialHubSession] = useState(() => loadHubSessionState());
  const [channels, setChannels] = useState<LiveChannel[]>(
    () => (cachedHubLiveChannels && cachedHubLiveChannels.length > 0 ? cachedHubLiveChannels : VERIFIED_CURATED_LIVE_CHANNELS)
  );
  const [isViewingCricket, setIsViewingCricket] = useState<boolean>(false);
  const [cricketPlaylist, setCricketPlaylist] = useState<LiveChannel[]>([]);
  const [cricketLiveCount, setCricketLiveCount] = useState<number>(VERIFIED_CRICKET_LIVE_CHANNELS.length);
  const [selectedCategory, setSelectedCategory] = useState<string>(LIVE_TV_ALL_CATEGORY);
  const [searchQuery, setSearchQuery] = useState<string>(initialHubSession.searchQuery);
  const deferredCategory = useDeferredValue(selectedCategory);
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const filterScopeKey = `${deferredCategory}::${deferredSearchQuery.toLowerCase().trim()}`;
  const [visibleState, setVisibleState] = useState<{ key: string; count: number }>(() => ({
    key: `${LIVE_TV_ALL_CATEGORY}::${initialHubSession.searchQuery.toLowerCase().trim()}`,
    count: initialHubSession.visibleCount,
  }));
  const visibleCount = visibleState.key === filterScopeKey ? visibleState.count : CHANNELS_PER_PAGE;
  const channelSentinelRef = useRef<HTMLDivElement | null>(null);
  const cmsConfig = useCmsSiteConfig();
  const [activeChannel, setActiveChannel] = useState<LiveChannel | null>(null);
  const [pendingClickAdChannel, setPendingClickAdChannel] = useState<{
    channel: LiveChannel;
    playlist?: LiveChannel[];
    sponsorUrl: string;
  } | null>(null);
  const lastChannelTapRef = useRef<{ id: string; at: number }>({ id: '', at: 0 });

  const openLiveChannelNow = useCallback((ch: LiveChannel, playlist?: LiveChannel[]) => {
    const now = Date.now();
    if (
      lastChannelTapRef.current.id === ch.id &&
      now - lastChannelTapRef.current.at < 260
    ) {
      return;
    }
    lastChannelTapRef.current = { id: ch.id, at: now };
    if (playlist) {
      setCricketPlaylist(playlist);
    }
    setActiveChannel(ch);
  }, []);

  const handleOpenLiveChannel = useCallback(
    (ch: LiveChannel | null, playlist?: LiveChannel[]) => {
      if (ch) {
        if (onRequireVerificationGate?.()) {
          return;
        }
        if (cmsConfig.monetization.enabled) {
          const adDecision = evaluateInterstitialAdTrigger(
            'livetv',
            cmsConfig.monetization,
            ch.name,
            false,
            verificationUserKey
          );
          if (adDecision.shouldTrigger) {
            openExternalAdTab(adDecision.sponsorUrl);
            setPendingClickAdChannel({
              channel: ch,
              playlist,
              sponsorUrl: adDecision.sponsorUrl,
            });
            return;
          }
        }
        openLiveChannelNow(ch, playlist);
      } else {
        lastChannelTapRef.current = { id: '', at: 0 };
        setPendingClickAdChannel(null);
        setActiveChannel(null);
      }
    },
    [cmsConfig.monetization, onRequireVerificationGate, openLiveChannelNow, verificationUserKey]
  );
  const [isLiveFullscreen, setIsLiveFullscreen] = useState<boolean>(false);
  const liveModalRef = useRef<HTMLDivElement | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const isLiveOpen = Boolean(activeChannel);
    const prevHtmlOverflow = document.documentElement.style.overflow;
    const prevBodyOverflow = document.body.style.overflow;
    const prevBodyOverscroll = document.body.style.overscrollBehavior;

    if (isLiveOpen) {
      document.documentElement.dataset.anivoraLivePlayerOpen = 'true';
      document.documentElement.style.overflow = 'hidden';
      document.body.style.overflow = 'hidden';
      document.body.style.overscrollBehavior = 'none';
    } else {
      delete document.documentElement.dataset.anivoraLivePlayerOpen;
      document.documentElement.style.overflow = '';
      document.body.style.overflow = '';
      document.body.style.overscrollBehavior = '';
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('anivora-player-visibility-change', { detail: { open: isLiveOpen } })
      );
    }
    return () => {
      delete document.documentElement.dataset.anivoraLivePlayerOpen;
      if (isLiveOpen) {
        document.documentElement.style.overflow = prevHtmlOverflow;
        document.body.style.overflow = prevBodyOverflow;
        document.body.style.overscrollBehavior = prevBodyOverscroll;
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('anivora-player-visibility-change', { detail: { open: false } })
        );
      }
    };
  }, [activeChannel]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleCloseLivePlayerEvent = () => {
      if (activeChannel) {
        try {
          if (isFullscreenActive()) {
            void exitFullscreenAndUnlock();
          } else {
            unlockOrientation();
          }
        } catch {
          // ignore
        }
        setIsLiveFullscreen(false);
        handleOpenLiveChannel(null);
      }
    };
    const handleOpenLiveChannelEvent = (ev: Event) => {
      const ch = (ev as CustomEvent<LiveChannel | null>).detail;
      if (ch && ch.id) {
        try {
          sessionStorage.removeItem('anivora_pending_live_channel');
        } catch {
          // ignore
        }
        handleOpenLiveChannel(ch);
      }
    };
    try {
      const pendingRaw = sessionStorage.getItem('anivora_pending_live_channel');
      if (pendingRaw) {
        sessionStorage.removeItem('anivora_pending_live_channel');
        const pendingCh = JSON.parse(pendingRaw);
        if (pendingCh && pendingCh.id) {
          handleOpenLiveChannel(pendingCh);
        }
      }
    } catch {
      // ignore
    }
    window.addEventListener('anivora-close-live-player', handleCloseLivePlayerEvent);
    window.addEventListener('anivora-open-live-channel', handleOpenLiveChannelEvent);
    return () => {
      window.removeEventListener('anivora-close-live-player', handleCloseLivePlayerEvent);
      window.removeEventListener('anivora-open-live-channel', handleOpenLiveChannelEvent);
    };
  }, [activeChannel, handleOpenLiveChannel]);
  const dbChannelsRef = useRef<LiveChannel[]>([]);
  const publicChannelsRef = useRef<LiveChannel[]>([]);
  const hiddenUrlsRef = useRef<Set<string>>(new Set());

  const fetchChannels = async (forceRefresh: boolean = false) => {
    if (!cachedHubLiveChannels || cachedHubLiveChannels.length === 0) {
      setLoading(false);
    }
    setLoadError(null);
    try {
      const [publicList, hiddenUrls, fullMerged] = await Promise.all([
        getPublicIptvChannels(forceRefresh),
        getHiddenPublicChannelUrls(),
        getLiveChannels(forceRefresh),
      ]);
      publicChannelsRef.current = publicList;
      hiddenUrlsRef.current = hiddenUrls;
      const resolved =
        dbChannelsRef.current.length > 0
          ? mergeLiveChannels(dbChannelsRef.current, publicList, hiddenUrls)
          : fullMerged;
      if (resolved.length > 0) {
        cachedHubLiveChannels = resolved;
        startTransition(() => {
          setChannels(resolved);
        });
      }
    } catch (e: any) {
      console.warn('Error loading live channels:', e);
      if (!cachedHubLiveChannels || cachedHubLiveChannels.length === 0) {
        setLoadError('Could not load live IPTV channels. Tap Retry.');
      }
    } finally {
      setLoading(false);
    }
  };

  const network = useNetworkStatus();
  const prevOnlineEpochRef = useRef(network.onlineEpoch);

  useEffect(() => {
    void fetchChannels(false);

    // Instant real-time sync when Admin adds, edits, imports M3U, or deletes live channels in Firestore
    const unsubLiveDb = subscribeToFirestoreLiveChannels((dbChannels) => {
      dbChannelsRef.current = dbChannels;
      setChannels((prev) => {
        const publicBase =
          publicChannelsRef.current.length > 0
            ? publicChannelsRef.current
            : prev.filter((c) => !dbChannels.some((db) => db.id === c.id));
        return mergeLiveChannels(dbChannels, publicBase, hiddenUrlsRef.current);
      });
    });

    return () => unsubLiveDb();
  }, []);

  useEffect(() => {
    if (network.onlineEpoch === prevOnlineEpochRef.current) return;
    prevOnlineEpochRef.current = network.onlineEpoch;
    if (loadError || channels.length <= VERIFIED_CURATED_LIVE_CHANNELS.length) {
      void fetchChannels(true);
    }
  }, [network.onlineEpoch, loadError, channels.length]);

  useEffect(() => {
    const onFsChange = () => {
      const active = isFullscreenActive();
      setIsLiveFullscreen(active);
      if (!active) {
        unlockOrientation();
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
    };
  }, []);

  useEffect(() => {
    try {
      sessionStorage.setItem(
        HUB_SESSION_STATE_KEY,
        JSON.stringify({ searchQuery, visibleCount })
      );
    } catch {
      // ignore storage errors
    }
  }, [searchQuery, visibleCount]);

  const deadChannelsRegistry = useDeadChannels();
  const consecutiveAutoSkipRef = useRef<number>(0);
  const [healthDroppedUrls, setHealthDroppedUrls] = useState<string[]>([]);
  const [healthVerifiedVersion, setHealthVerifiedVersion] = useState<number>(0);
  const healthCheckedUrlsRef = useRef<Set<string>>(new Set());

  const healthDroppedUrlSet = useMemo(
    () => new Set(healthDroppedUrls),
    [healthDroppedUrls]
  );

  const liveWorkingChannels = useMemo(() => {
    const working = channels.filter((ch) => {
      if (isKnownDeadLiveStreamUrl(ch.streamUrl)) return false;
      const cleanUrl = normalizeLiveStreamKey(ch.streamUrl);
      if (cleanUrl && (healthDroppedUrlSet.has(cleanUrl) || isLiveStreamSessionUnhealthy(ch.streamUrl))) {
        return false;
      }
      return !isChannelMarkedDead(ch, deadChannelsRegistry);
    });
    // Promote channels verified healthy during this session so direct-play working streams appear first
    if (sessionVerifiedHealthyStreamSet.size === 0) return working;
    const verified: LiveChannel[] = [];
    const rest: LiveChannel[] = [];
    for (const ch of working) {
      if (isLiveStreamSessionVerifiedHealthy(ch.streamUrl)) {
        verified.push(ch);
      } else {
        rest.push(ch);
      }
    }
    return [...verified, ...rest];
  }, [channels, deadChannelsRegistry, healthDroppedUrlSet, healthVerifiedVersion]);

  // Pre-bucket all 4000+ live channels once per channel-list update for instant O(1) category switching
  const { categoryBuckets, categoryFilterOptions } = useMemo(() => {
    const buckets = new Map<string, LiveChannel[]>();
    const cricketFallbackMatches = new Set<string>(
      VERIFIED_CRICKET_LIVE_CHANNELS.map((c) => `${(c.name || '').toLowerCase().trim()}::${(c.streamUrl || '').trim()}`)
    );

    for (let i = 0; i < liveWorkingChannels.length; i++) {
      const ch = liveWorkingChannels[i];
      const bucketKey = resolveLiveChannelCategoryBucket(ch);
      let list = buckets.get(bucketKey);
      if (!list) {
        list = [];
        buckets.set(bucketKey, list);
      }
      list.push(ch);
      if (isCricketBroadcastChannel(ch)) {
        cricketFallbackMatches.add(`${(ch.name || '').toLowerCase().trim()}::${(ch.streamUrl || '').trim()}`);
      }
    }

    const options: LiveCategoryFilterOption[] = [
      {
        id: LIVE_TV_ALL_CATEGORY,
        label: 'All',
        count: liveWorkingChannels.length,
        icon: LayoutGrid,
        inactiveIconColor: 'text-neutral-200',
        thumbnail: catRealAllImg,
        fallbackGradient: 'from-slate-950 via-zinc-900 to-black',
        imagePosition: 'object-center',
      },
    ];

    const seenOptionIds = new Set<string>([LIVE_TV_ALL_CATEGORY]);
    for (const def of ORDERED_LIVE_CATEGORIES) {
      if (def.id === LIVE_TV_CRICKET_CATEGORY) {
        options.push({
          id: def.id,
          label: def.label,
          count: Math.max(cricketLiveCount, cricketFallbackMatches.size),
          icon: def.icon,
          inactiveIconColor: def.inactiveIconColor,
          thumbnail: def.thumbnail,
          fallbackGradient: def.fallbackGradient,
          imagePosition: def.imagePosition,
        });
        seenOptionIds.add(def.id);
        continue;
      }
      const bucketList = buckets.get(def.id);
      const count = bucketList ? bucketList.length : 0;
      // Always surface core requested categories (News, Kids, Movies, Entertainment, Music, Sports)
      // and show regional/lifestyle categories whenever channels exist
      const isPrimary =
        def.id === 'News' ||
        def.id === 'Kids / Cartoons' ||
        def.id === 'Movies' ||
        def.id === 'Entertainment' ||
        def.id === 'Music' ||
        def.id === 'Sports';
      if (isPrimary || count > 0) {
        options.push({
          id: def.id,
          label: def.label,
          count,
          icon: def.icon,
          inactiveIconColor: def.inactiveIconColor,
          thumbnail: def.thumbnail,
          fallbackGradient: def.fallbackGradient,
          imagePosition: def.imagePosition,
        });
        seenOptionIds.add(def.id);
      }
    }

    // Append any extra custom/available categories dynamically
    for (const [key, bucketList] of buckets.entries()) {
      if (seenOptionIds.has(key) || bucketList.length === 0) continue;
      options.push({
        id: key,
        label: key,
        count: bucketList.length,
        icon: Radio,
        inactiveIconColor: 'text-neutral-300',
        thumbnail: catRealNewsImg,
        fallbackGradient: 'from-neutral-900 via-zinc-900 to-black',
        imagePosition: 'object-center',
      });
    }

    return { categoryBuckets: buckets, categoryFilterOptions: options };
  }, [liveWorkingChannels, cricketLiveCount]);

  const handleSelectCategoryBox = useCallback((categoryId: string, buttonEl?: HTMLButtonElement | null) => {
    if (buttonEl) {
      requestAnimationFrame(() => {
        try {
          buttonEl.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
        } catch {
          // ignore scrollIntoView options on older webviews
        }
      });
    }
    if (categoryId === LIVE_TV_CRICKET_CATEGORY) {
      setIsViewingCricket(true);
      return;
    }
    setIsViewingCricket(false);
    setSelectedCategory(categoryId);
  }, []);

  const categoryScopedChannels = useMemo(() => {
    if (deferredCategory === LIVE_TV_ALL_CATEGORY) {
      return liveWorkingChannels;
    }
    return categoryBuckets.get(deferredCategory) ?? [];
  }, [liveWorkingChannels, categoryBuckets, deferredCategory]);

  const filteredChannels = useMemo(() => {
    const q = deferredSearchQuery.toLowerCase().trim();
    if (!q) return categoryScopedChannels;
    return categoryScopedChannels.filter((ch) => (
      ch.name.toLowerCase().includes(q) ||
      (ch.groupTitle && ch.groupTitle.toLowerCase().includes(q)) ||
      (ch.category && ch.category.toLowerCase().includes(q)) ||
      (ch.language && ch.language.toLowerCase().includes(q)) ||
      (ch.currentProgram && ch.currentProgram.toLowerCase().includes(q))
    ));
  }, [categoryScopedChannels, deferredSearchQuery]);

  const displayedChannels = useMemo(
    () => filteredChannels.slice(0, visibleCount),
    [filteredChannels, visibleCount]
  );

  // Fast dual-mode background stream health verification (3.5-4s timeout) — hides broken streams & promotes verified working channels
  useEffect(() => {
    if (isViewingCricket || displayedChannels.length === 0) {
      return;
    }

    const uncheckedChannels: LiveChannel[] = [];
    const batchUrls: string[] = [];
    for (const ch of displayedChannels) {
      if (batchUrls.length >= 16) break;
      const rawUrl = String(ch.streamUrl || '').trim();
      const key = normalizeLiveStreamKey(rawUrl);
      if (!rawUrl || !key || healthCheckedUrlsRef.current.has(key)) continue;
      if (!/^https?:\/\//i.test(rawUrl)) continue;
      healthCheckedUrlsRef.current.add(key);
      uncheckedChannels.push(ch);
      batchUrls.push(rawUrl);
    }

    if (batchUrls.length === 0) return;

    let cancelled = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const healthEndpoint = resolveBackendApiUrl('/api/livetv/health-check');

    const runDirectFallbackChecks = async () => {
      const sample = uncheckedChannels.slice(0, 6);
      const failedKeys: string[] = [];
      const failedChannels: Array<Pick<LiveChannel, 'id' | 'streamUrl'>> = [];
      let verifiedAny = false;

      await Promise.all(
        sample.map(async (ch) => {
          const rawUrl = String(ch.streamUrl || '').trim();
          const verdict = await probeDirectHlsManifestFast(rawUrl, 3200);
          if (cancelled) return;
          if (verdict === 'dead') {
            const key = normalizeLiveStreamKey(rawUrl);
            if (key) {
              failedKeys.push(key);
              markLiveStreamSessionUnhealthy(rawUrl);
              failedChannels.push({ id: ch.id, streamUrl: rawUrl });
            }
          } else if (verdict === 'ok') {
            clearLiveStreamSessionHealthy(rawUrl);
            verifiedAny = true;
          }
        })
      );

      if (cancelled) return;
      if (failedKeys.length > 0) {
        setHealthDroppedUrls((prev) => Array.from(new Set([...prev, ...failedKeys])));
        void reportDeadChannelsBatch(failedChannels);
      }
      if (verifiedAny) {
        setHealthVerifiedVersion((v) => v + 1);
      }
    };

    void fetch(healthEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ urls: batchUrls }),
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { results?: Record<string, { ok?: boolean }> } | null) => {
        if (cancelled) return;
        if (!data || !data.results || typeof data.results !== 'object') {
          void runDirectFallbackChecks();
          return;
        }
        const failedKeys: string[] = [];
        const failedChannels: Array<Pick<LiveChannel, 'id' | 'streamUrl'>> = [];
        let verifiedAny = false;

        for (const ch of uncheckedChannels) {
          const rawUrl = String(ch.streamUrl || '').trim();
          const verdict = data.results[rawUrl];
          if (verdict && verdict.ok === false) {
            const key = normalizeLiveStreamKey(rawUrl);
            if (key) {
              failedKeys.push(key);
              markLiveStreamSessionUnhealthy(rawUrl);
              failedChannels.push({ id: ch.id, streamUrl: rawUrl });
            }
          } else if (verdict && verdict.ok === true) {
            clearLiveStreamSessionHealthy(rawUrl);
            verifiedAny = true;
          }
        }

        if (failedKeys.length > 0) {
          setHealthDroppedUrls((prev) => Array.from(new Set([...prev, ...failedKeys])));
          void reportDeadChannelsBatch(failedChannels);
        }
        if (verifiedAny) {
          setHealthVerifiedVersion((v) => v + 1);
        }
      })
      .catch(() => {
        if (!cancelled) {
          void runDirectFallbackChecks();
        }
      })
      .finally(() => {
        clearTimeout(timer);
      });

    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [displayedChannels, isViewingCricket]);

  const displayedChannelChunks = useMemo(() => {
    const chunks: LiveChannel[][] = [];
    for (let i = 0; i < displayedChannels.length; i += 12) {
      chunks.push(displayedChannels.slice(i, i + 12));
    }
    return chunks;
  }, [displayedChannels]);

  const hasMoreChannels = filteredChannels.length > visibleCount;

  useEffect(() => {
    const sentinel = channelSentinelRef.current;
    if (!sentinel || !hasMoreChannels) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          startTransition(() => {
            setVisibleState((prev) => {
              const base = prev.key === filterScopeKey ? prev.count : CHANNELS_PER_PAGE;
              return { key: filterScopeKey, count: base + CHANNELS_PER_PAGE };
            });
          });
        }
      },
      { rootMargin: '600px' }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMoreChannels, filterScopeKey]);

  const handleStepChannel = (delta: number) => {
    consecutiveAutoSkipRef.current = 0;
    const activeList =
      isViewingCricket && cricketPlaylist.length > 0 ? cricketPlaylist : filteredChannels;
    if (!activeChannel || activeList.length === 0) return;
    const idx = activeList.findIndex((c) => c.id === activeChannel.id);
    const nextIdx =
      idx >= 0 ? (idx + delta + activeList.length) % activeList.length : 0;
    handleOpenLiveChannel(activeList[nextIdx]);
  };

  const handleDeadChannelAutoSkip = useCallback(
    (failedChannel: LiveChannel): boolean => {
      if (consecutiveAutoSkipRef.current >= 10) {
        return false;
      }
      const activeList =
        isViewingCricket && cricketPlaylist.length > 0 ? cricketPlaylist : filteredChannels;
      const workingList = activeList.filter(
        (c) =>
          c.id !== failedChannel.id &&
          !isChannelMarkedDead(c, deadChannelsRegistry) &&
          !isLiveStreamSessionUnhealthy(c.streamUrl)
      );

      // Prefer a session-verified working channel in the same list first for instant playback
      const verifiedMatch = workingList.find((c) => isLiveStreamSessionVerifiedHealthy(c.streamUrl));
      const curIdx = activeList.findIndex((c) => c.id === failedChannel.id);
      let nextCandidate =
        verifiedMatch ||
        (workingList.length > 0
          ? curIdx >= 0
            ? workingList.find((c) => {
                const idx = activeList.findIndex((a) => a.id === c.id);
                return idx > curIdx;
              }) || workingList[0]
            : workingList[0]
          : undefined);

      // After 1 skip (or if list is exhausted), immediately jump to a verified curated working live channel
      if (!nextCandidate || consecutiveAutoSkipRef.current >= 1) {
        const curatedCandidate =
          VERIFIED_CURATED_LIVE_CHANNELS.find(
            (c) =>
              c.id !== failedChannel.id &&
              c.category === failedChannel.category &&
              !isLiveStreamSessionUnhealthy(c.streamUrl)
          ) ||
          VERIFIED_CURATED_LIVE_CHANNELS.find(
            (c) =>
              c.id !== failedChannel.id &&
              !isLiveStreamSessionUnhealthy(c.streamUrl)
          );
        if (curatedCandidate) {
          nextCandidate = curatedCandidate;
        }
      }

      if (!nextCandidate) return false;
      consecutiveAutoSkipRef.current += 1;
      openLiveChannelNow(nextCandidate);
      return true;
    },
    [
      isViewingCricket,
      cricketPlaylist,
      filteredChannels,
      deadChannelsRegistry,
      openLiveChannelNow,
    ]
  );

  const handleStreamHealthy = useCallback(() => {
    consecutiveAutoSkipRef.current = 0;
  }, []);

  const liveBadgeText = t('common.live');
  const watchArrowText = t('hub.watchArrow');

  return (
    <div className="pb-[calc(8.5rem+env(safe-area-inset-bottom,0px))] scroll-pb-[calc(6.5rem+env(safe-area-inset-bottom,0px))] px-3 pt-3.5 sm:pt-4 w-full max-w-[100vw] overflow-x-clip md:max-w-2xl lg:max-w-5xl xl:max-w-7xl 2xl:max-w-[1600px] mx-auto select-none space-y-4 touch-pan-y">
      <div className="anivora-bg-surface space-y-4">
      {/* Clean Native App-Like Search & Cricket Action Bar */}
      <div className="flex items-center gap-2 w-full">
        <div className="relative flex items-center flex-1 min-w-0 min-h-[44px] px-3.5 py-2 iphone-glass-input rounded-2xl">
          <Search className="w-4 h-4 text-neutral-400 shrink-0 mr-2.5" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              isViewingCricket
                ? t('hub.searchCricket')
                : selectedCategory !== LIVE_TV_ALL_CATEGORY
                  ? `Search ${categoryScopedChannels.length} ${selectedCategory} channels...`
                  : t('hub.searchLiveTv', { count: liveWorkingChannels.length || channels.length || 100 })
            }
            className="w-full bg-transparent text-xs text-white placeholder-neutral-400 outline-none font-medium"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="p-1.5 -mr-1 text-neutral-400 hover:text-white cursor-pointer"
              aria-label={t('search.clear')}
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => setIsViewingCricket((prev) => !prev)}
          aria-pressed={isViewingCricket}
          className={`shrink-0 min-h-[44px] px-3.5 py-2 rounded-2xl text-[11px] font-bold tracking-wide flex items-center gap-1.5 cursor-pointer whitespace-nowrap touch-manipulation ${
            isViewingCricket
              ? 'bg-gradient-to-b from-emerald-400 to-emerald-500 border border-emerald-200/70 text-black shadow-md active:scale-[0.97] transition-transform duration-150'
              : 'iphone-glass-btn-emerald text-emerald-200 hover:text-white'
          }`}
        >
          <Trophy className={`w-3.5 h-3.5 shrink-0 ${isViewingCricket ? 'text-black' : 'text-emerald-300'}`} />
          <span>Cricket</span>
        </button>
      </div>

      {/* Compact Real-Photo Category Thumbnail Boxes (All, News, Cricket, Kids, Movies, Entertainment, Music, Sports, etc.) */}
      <div
        role="tablist"
        aria-label="Live TV Channel Categories"
        className="scroll-x-touch flex items-center gap-2.5 overflow-x-auto lg:flex-wrap lg:overflow-visible no-scrollbar py-1"
      >
        {categoryFilterOptions.map((cat) => {
          const isCricketTab = cat.id === LIVE_TV_CRICKET_CATEGORY;
          const isSelected = isCricketTab
            ? isViewingCricket
            : !isViewingCricket && selectedCategory === cat.id;

          return (
            <LiveCategoryPhotoCard
              key={cat.id}
              cat={cat}
              isSelected={isSelected}
              isCricketTab={isCricketTab}
              onSelect={handleSelectCategoryBox}
            />
          );
        })}
      </div>

      {/* Clean Sponsor / Ad Slot on Live TV Hub (Never inside HLS Player) */}
      <AdPromoSlot slot="hub" />

      {/* Subtle Channel Count (Regular IPTV) */}
      {!loading && !loadError && !isViewingCricket && (
        <div className="flex items-center justify-between px-1 text-[11px] text-neutral-400">
          <span className="tabular-nums font-medium">
            {selectedCategory === LIVE_TV_ALL_CATEGORY
              ? t('hub.showingChannels', { shown: displayedChannels.length, total: filteredChannels.length })
              : `${selectedCategory} · ${t('hub.showingChannels', { shown: displayedChannels.length, total: filteredChannels.length })}`}
          </span>
          {selectedCategory !== LIVE_TV_ALL_CATEGORY && (
            <button
              type="button"
              onClick={() => handleSelectCategoryBox(LIVE_TV_ALL_CATEGORY)}
              className="text-[11px] font-semibold text-red-400 hover:text-red-300 cursor-pointer px-1.5 py-0.5 rounded-lg"
            >
              Show All
            </button>
          )}
        </div>
      )}

      {/* Dedicated CRICKET LIVE CHANNEL Section OR Regular IPTV Grid */}
      {isViewingCricket ? (
        <CricketLiveSection
          allLiveChannels={channels}
          searchQuery={searchQuery}
          onSelectChannel={(ch, playlist) => {
            handleOpenLiveChannel(ch, playlist);
          }}
          onBackToAll={() => {
            setIsViewingCricket(false);
            setSelectedCategory(LIVE_TV_ALL_CATEGORY);
          }}
          onCountChange={setCricketLiveCount}
        />
      ) : loading && channels.length === 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          {Array.from({ length: 9 }).map((_, idx) => (
            <div key={idx} className="rounded-3xl overflow-hidden border border-white/10 bg-neutral-900">
              <div className="aspect-video w-full skeleton-shimmer" />
              <div className="p-2.5 space-y-2">
                <div className="h-3 w-3/4 rounded skeleton-shimmer" />
                <div className="h-2.5 w-1/2 rounded skeleton-shimmer" />
              </div>
            </div>
          ))}
        </div>
      ) : loadError ? (
        <div className="text-center py-12 iphone-glass-panel rounded-3xl p-6 space-y-3">
          <p className="text-xs font-bold text-red-300">{loadError}</p>
          <button
            type="button"
            onClick={() => void fetchChannels(true)}
            className="px-4 py-2.5 min-h-[44px] rounded-2xl iphone-glass-btn-red text-white text-xs font-bold cursor-pointer"
          >
            {t('hub.retryLoadingChannels')}
          </button>
        </div>
      ) : filteredChannels.length === 0 ? (
        <div className="text-center py-14 iphone-glass-panel rounded-3xl p-6 space-y-3">
          <Radio className="w-8 h-8 text-neutral-500 mx-auto mb-2" />
          <p className="text-xs font-bold text-white mb-1">{t('hub.noMatchingChannels')}</p>
          <p className="text-[11px] text-neutral-400">
            {t('hub.noMatchingChannelsDesc')}
          </p>
          {(searchQuery || selectedCategory !== LIVE_TV_ALL_CATEGORY) && (
            <div className="flex items-center justify-center gap-2 pt-1">
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="px-4 py-2 min-h-[40px] rounded-2xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-bold text-white cursor-pointer"
                >
                  Clear Search
                </button>
              )}
              {selectedCategory !== LIVE_TV_ALL_CATEGORY && (
                <button
                  type="button"
                  onClick={() => handleSelectCategoryBox(LIVE_TV_ALL_CATEGORY)}
                  className="px-4 py-2 min-h-[40px] rounded-2xl iphone-glass-btn-red text-xs font-bold text-white cursor-pointer"
                >
                  Show All Channels
                </button>
              )}
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="space-y-3">
            {displayedChannelChunks.map((chunk, chunkIdx) => (
              <HubChannelGridChunk
                key={`hub-chunk-${filterScopeKey}-${chunkIdx}`}
                channels={chunk}
                chunkIndex={chunkIdx}
                liveLabel={liveBadgeText}
                watchArrowLabel={watchArrowText}
                onOpen={handleOpenLiveChannel}
              />
            ))}
          </div>

          {filteredChannels.length > visibleCount && (
            <div ref={channelSentinelRef} className="h-8 w-full" aria-hidden="true" />
          )}
        </>
      )}
      </div>

      {/* Dedicated Isolated Full-Screen HLS.js Live TV Player View (Portaled to document.body above BottomNav) */}
      {activeChannel &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={liveModalRef}
            role="dialog"
            aria-modal="true"
            aria-label={`${activeChannel.name} Live TV Player`}
            style={{ position: 'fixed', inset: 0, zIndex: 9999 }}
            className="fixed inset-0 z-[9999] bg-black flex flex-col justify-between w-screen h-[100dvh] overflow-hidden overscroll-none select-none"
          >
            {/* Top Bar with Clear Back & Close Controls */}
            <div className="w-full bg-neutral-950/95 border-b border-white/10 px-3 sm:px-4 pt-[calc(0.75rem+env(safe-area-inset-top,0px))] pb-3 flex items-center justify-between gap-2.5 z-40 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <button
                  type="button"
                  onClick={() => {
                    if (isFullscreenActive()) {
                      void exitFullscreenAndUnlock();
                    } else {
                      unlockOrientation();
                    }
                    setIsLiveFullscreen(false);
                    handleOpenLiveChannel(null);
                  }}
                  className="ios-spring-press w-9 h-9 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-neutral-700/80 flex items-center justify-center text-white cursor-pointer touch-manipulation shrink-0"
                  aria-label="Back to Live TV"
                  title="Back to Live TV"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <ChannelPosterCard
                  name={activeChannel.name}
                  logoUrl={activeChannel.logoUrl}
                  size="pill"
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm sm:text-base font-black text-white truncate">
                      {activeChannel.name}
                    </h2>
                    <span className="px-2 py-0.5 rounded-md bg-red-600 text-[9px] font-black text-white tracking-widest uppercase shrink-0">
                      {t('common.live')}
                    </span>
                  </div>
                  <p className="text-[10px] text-neutral-400 truncate">
                    {activeChannel.category}
                    {activeChannel.groupTitle ? ` • ${activeChannel.groupTitle}` : ''}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const target = liveModalRef.current || document.documentElement;
                    void toggleFullscreenWithLandscape(target).then((active) => {
                      setIsLiveFullscreen(active);
                    });
                  }}
                  className={`ios-spring-press w-9 h-9 rounded-xl border flex items-center justify-center text-white cursor-pointer touch-manipulation ${
                    isLiveFullscreen
                      ? 'bg-red-600/80 border-red-400'
                      : 'bg-neutral-900 hover:bg-neutral-800 border-neutral-700'
                  }`}
                  title={isLiveFullscreen ? t('hub.exitFullscreen') : t('hub.fullscreenLandscape')}
                >
                  <Maximize2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (isFullscreenActive()) {
                      void exitFullscreenAndUnlock();
                    } else {
                      unlockOrientation();
                    }
                    setIsLiveFullscreen(false);
                    handleOpenLiveChannel(null);
                  }}
                  className="ios-spring-press w-9 h-9 rounded-xl bg-red-600 hover:bg-red-500 flex items-center justify-center text-white cursor-pointer touch-manipulation"
                  aria-label={t('common.close')}
                  title={t('common.close')}
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Center HLS Video Stage + Unified Controls */}
            <div className="flex-1 min-h-0 w-full bg-black flex flex-col overflow-hidden">
              <LiveHlsVideoPlayer
                key={activeChannel.id}
                channel={activeChannel}
                onPrevChannel={() => handleStepChannel(-1)}
                onNextChannel={() => handleStepChannel(1)}
                onGoBack={() => {
                  if (isFullscreenActive()) {
                    void exitFullscreenAndUnlock();
                  } else {
                    unlockOrientation();
                  }
                  setIsLiveFullscreen(false);
                  handleOpenLiveChannel(null);
                }}
                onDeadChannelAutoSkip={handleDeadChannelAutoSkip}
                onStreamHealthy={handleStreamHealthy}
              />
            </div>

            {/* Bottom Quick Channel Switcher Strip */}
            <div className="w-full bg-neutral-950 border-t border-white/10 px-3 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] sm:px-4 space-y-2 z-40 shrink-0">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-widest flex items-center gap-1.5">
                  <Radio className="w-3 h-3 text-red-500" />
                  {isViewingCricket && cricketPlaylist.length > 0
                    ? t('hub.quickSwitch', { count: cricketPlaylist.length, label: 'CRICKET LIVE CHANNEL' })
                    : t('hub.quickSwitch', {
                        count: filteredChannels.length,
                        label: selectedCategory === LIVE_TV_ALL_CATEGORY ? 'All Channels' : selectedCategory,
                      })}
                </span>
              </div>

              <div className="scroll-x-touch flex gap-2 overflow-x-auto no-scrollbar pb-1">
                {(isViewingCricket && cricketPlaylist.length > 0
                  ? cricketPlaylist
                  : filteredChannels
                )
                  .slice(0, 80)
                  .map((ch, idx) => (
                    <button
                      key={`hub-pill-${ch.id}-${idx}`}
                      type="button"
                      onClick={(e) => {
                        const targetBtn = e.currentTarget;
                        handleOpenLiveChannel(ch);
                        requestAnimationFrame(() => {
                          targetBtn?.scrollIntoView?.({
                            behavior: 'smooth',
                            inline: 'center',
                            block: 'nearest',
                          });
                        });
                      }}
                      className={`ios-spring-press px-3 py-1.5 rounded-xl text-xs font-bold shrink-0 flex items-center gap-2 cursor-pointer border touch-manipulation ${
                        activeChannel.id === ch.id
                          ? 'bg-red-600 border-red-500 text-white shadow-[0_4px_14px_rgba(229,9,20,0.45)]'
                          : 'bg-neutral-900 border-neutral-800 text-neutral-300 hover:bg-neutral-800'
                      }`}
                    >
                      <ChannelPosterCard name={ch.name} logoUrl={ch.logoUrl} size="pill" />
                      <span className="truncate max-w-[120px]">{ch.name}</span>
                    </button>
                  ))}
              </div>
            </div>
          </div>,
          document.body
        )}

      {pendingClickAdChannel && (
        <InterstitialAdModal
          episode={{
            id: pendingClickAdChannel.channel.id,
            animeId: pendingClickAdChannel.channel.id,
            seasonNumber: 1,
            episodeNumber: 1,
            title: pendingClickAdChannel.channel.name,
            videoUrl: pendingClickAdChannel.channel.streamUrl,
            thumbnailUrl: pendingClickAdChannel.channel.logoUrl || '',
            duration: 'LIVE',
          }}
          title={pendingClickAdChannel.channel.name}
          sponsorUrl={pendingClickAdChannel.sponsorUrl}
          onAdFinished={() => {
            const nextCh = pendingClickAdChannel.channel;
            const nextPlaylist = pendingClickAdChannel.playlist;
            setPendingClickAdChannel(null);
            openLiveChannelNow(nextCh, nextPlaylist);
          }}
          onCancel={() => setPendingClickAdChannel(null)}
        />
      )}
    </div>
  );
});

HubView.displayName = 'HubView';

interface HubChannelGridChunkProps {
  channels: LiveChannel[];
  chunkIndex: number;
  liveLabel: string;
  watchArrowLabel: string;
  onOpen: (channel: LiveChannel) => void;
}

const HubChannelGridChunk: React.FC<HubChannelGridChunkProps> = React.memo(
  ({ channels, chunkIndex, liveLabel, watchArrowLabel, onOpen }) => (
    <div
      className={`grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 tv-widescreen-grid ${
        chunkIndex >= 2 ? 'cv-channel-chunk' : ''
      }`}
    >
      {channels.map((channel, idx) => (
        <HubChannelCard
          key={`hub-ch-${channel.id}-${chunkIndex}-${idx}`}
          channel={channel}
          liveLabel={liveLabel}
          watchArrowLabel={watchArrowLabel}
          onOpen={onOpen}
          eager={chunkIndex === 0 && idx < 12}
        />
      ))}
    </div>
  )
);
HubChannelGridChunk.displayName = 'HubChannelGridChunk';
