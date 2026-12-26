import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Film,
  Info,
  Languages,
  Layers,
  Lock,
  Maximize2,
  MonitorPlay,
  Play,
  Radio,
  Send,
  Server,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Tv,
  X,
  Zap,
} from 'lucide-react';
import { collection, doc, getDoc, getDocs, limit, query, setDoc } from 'firebase/firestore';
import {
  auth,
  db,
  isFirestoreQuotaError,
  isFirestoreUsersQuotaPaused,
  markFirestoreUsersQuotaExceeded,
} from '../firebase';
import { OFFICIAL_TELEGRAM_URL, requestNotificationPermission } from '../hooks/useAppNotifications';
import { loadPermanentVault } from '../services/youtubeService';
import {
  getCachedExpandedMoviesCatalog,
  loadExpandedMoviesCatalog,
} from '../services/expandedCatalogService';
import { FRESH_VERIFIED_LIVE_CHANNELS } from '../data/verifiedLiveChannels';
import { HERO_SPOTLIGHT_MOVIES } from '../data/heroSpotlightMoviesCatalog';
import { STANDOUT_FEATURED_SEEDS } from '../services/standoutFeaturedService';
import { AniVoraEmblem } from './AniVoraEmblem';
import { recordApkDownloadClick } from '../services/appInstallTrackingService';
import {
  hasLiveFirebaseMasterAdmin,
  isCurrentUserVerifiedAdmin,
} from '../services/adminAuthService';
import {
  DEFAULT_APK_RELEASE,
  DEFAULT_APK_RELEASE_NOTES,
  formatReleaseDate,
  isSafeApkDownloadUrl,
  isSafeHttpsUrl,
  startSafeApkDownload,
  subscribeToLatestApkRelease,
  type ApkReleaseData,
} from '../services/apkReleaseService';
import { ApkReleaseManagerPanel } from './ApkReleaseAdminModal';

export const DOWNLOAD_PAGE_CONFIG_KEY = 'anivora_download_page_config';

export interface DownloadPageConfig {
  apkDownloadUrl: string;
  version: string;
  appSize: string;
  rating: string;
  activeUsers?: string;
  developer?: string;
  requiresAndroid?: string;
  whatsNew?: string;
  logoUrl?: string;
  screenshots: [string, string, string, string];
  updatedAt?: string;
}

export const DEFAULT_WHATS_NEW = DEFAULT_APK_RELEASE_NOTES;

export const DEFAULT_DOWNLOAD_PAGE_CONFIG: DownloadPageConfig = {
  apkDownloadUrl: '',
  version: DEFAULT_APK_RELEASE.version,
  appSize: DEFAULT_APK_RELEASE.fileSize,
  rating: '',
  activeUsers: '',
  developer: 'AniVora Studios',
  requiresAndroid: 'Android 8.0+',
  whatsNew: DEFAULT_WHATS_NEW,
  logoUrl: '',
  screenshots: ['', '', '', ''],
};

interface ShowcaseTitleCard {
  id: string;
  title: string;
  kind: 'Movie' | 'Anime' | 'Series' | 'Live TV';
  year?: string;
  meta: string;
  posterUrl: string;
  backdropUrl: string;
  tag: string;
}

const PINNED_SHOWCASE_TITLES: ShowcaseTitleCard[] = [
  {
    id: 'showcase-om-operation-mole',
    title: 'O.M: Operation Mole',
    kind: 'Movie',
    year: '2025',
    meta: 'Action · Thriller · Hindi & Multi-Server',
    posterUrl: 'https://image.tmdb.org/t/p/w500/mDZvQNZbDe61PVkx6jTRWh1I4OQ.jpg',
    backdropUrl: 'https://image.tmdb.org/t/p/w1280/wG2KOxljS6wG5J1s6PGkIPhRLSV.jpg',
    tag: 'Featured Movie',
  },
  {
    id: 'showcase-chhaava',
    title: 'Chhaava',
    kind: 'Movie',
    year: '2025',
    meta: 'Historical Epic · Action · Hindi HD',
    posterUrl: 'https://image.tmdb.org/t/p/w500/ubRsrzb6NRW8YhVTJ6jG1kpNvCi.jpg',
    backdropUrl: 'https://image.tmdb.org/t/p/w1280/s37s21YPqS7txyB0x0TRel24vgi.jpg',
    tag: 'Bollywood Blockbuster',
  },
  {
    id: 'showcase-chennai-express',
    title: 'Chennai Express',
    kind: 'Movie',
    year: '2013',
    meta: 'Action · Comedy · Hindi Full Length',
    posterUrl: 'https://image.tmdb.org/t/p/w500/9j7XfhBJKNfidMCa8JsNbqU1waV.jpg',
    backdropUrl: 'https://image.tmdb.org/t/p/w1280/6JpbbREGqdEtePnCwxJRcTNX2jZ.jpg',
    tag: 'Fan Favorite',
  },
  {
    id: 'showcase-tomb-raider-king',
    title: 'Tomb Raider King',
    kind: 'Anime',
    year: '2026',
    meta: 'Dark Fantasy · Action · Episodes & Captions',
    posterUrl: 'https://image.tmdb.org/t/p/w500/xDW6cor12UD0b2IqboQWnrIn0UO.jpg',
    backdropUrl: 'https://image.tmdb.org/t/p/w1280/irM3WhxOorkklhx5To9cfG2ktM6.jpg',
    tag: 'Featured Anime',
  },
  {
    id: 'showcase-solo-leveling',
    title: 'Solo Leveling',
    kind: 'Anime',
    year: '2024',
    meta: 'Multi-Season · Hindi Dub & Sub · HD',
    posterUrl: 'https://image.tmdb.org/t/p/w500/geCRueV3ElhRTr0xtJuEWJt6dJ1.jpg',
    backdropUrl: 'https://image.tmdb.org/t/p/w1280/xMNH87maNLt9n2bMDYeI6db5VFm.jpg',
    tag: 'Top Anime',
  },
  {
    id: 'showcase-demon-slayer',
    title: 'Demon Slayer: Kimetsu no Yaiba',
    kind: 'Anime',
    year: '2019',
    meta: 'Complete Seasons · Dual Audio · 1080p',
    posterUrl: 'https://image.tmdb.org/t/p/w500/xUfRZu2mi8jH6SzQEJGP6tjBuYj.jpg',
    backdropUrl: 'https://image.tmdb.org/t/p/w1280/nTvM4mhqNlHIvUkI1gVnW6XP7GG.jpg',
    tag: 'Anime Series',
  },
];

const CURATED_HD_BACKDROPS: string[] = [
  'https://image.tmdb.org/t/p/w1280/s37s21YPqS7txyB0x0TRel24vgi.jpg',
  'https://image.tmdb.org/t/p/w1280/wG2KOxljS6wG5J1s6PGkIPhRLSV.jpg',
  'https://image.tmdb.org/t/p/w1280/6JpbbREGqdEtePnCwxJRcTNX2jZ.jpg',
  'https://image.tmdb.org/t/p/w1280/irM3WhxOorkklhx5To9cfG2ktM6.jpg',
  'https://image.tmdb.org/t/p/w1280/xMNH87maNLt9n2bMDYeI6db5VFm.jpg',
  'https://image.tmdb.org/t/p/w1280/nTvM4mhqNlHIvUkI1gVnW6XP7GG.jpg',
];

const CURATED_HD_POSTERS: string[] = PINNED_SHOWCASE_TITLES.map((item) => item.posterUrl);

export function loadDownloadPageConfig(): DownloadPageConfig {
  if (typeof window === 'undefined') return DEFAULT_DOWNLOAD_PAGE_CONFIG;
  try {
    const raw = localStorage.getItem(DOWNLOAD_PAGE_CONFIG_KEY);
    if (!raw) return DEFAULT_DOWNLOAD_PAGE_CONFIG;
    const parsed = JSON.parse(raw);
    const rawShots = Array.isArray(parsed?.screenshots) ? parsed.screenshots : [];
    const screenshots: [string, string, string, string] = [
      String(rawShots[0] || '').trim(),
      String(rawShots[1] || '').trim(),
      String(rawShots[2] || '').trim(),
      String(rawShots[3] || '').trim(),
    ];
    const storedUrl = String(parsed?.apkDownloadUrl || '').trim();
    return {
      apkDownloadUrl: storedUrl === OFFICIAL_TELEGRAM_URL ? '' : storedUrl,
      version: String(parsed?.version || DEFAULT_DOWNLOAD_PAGE_CONFIG.version).trim(),
      appSize: String(parsed?.appSize || DEFAULT_DOWNLOAD_PAGE_CONFIG.appSize).trim(),
      rating: String(parsed?.rating || '').trim(),
      activeUsers: String(parsed?.activeUsers || '').trim(),
      developer: String(parsed?.developer || DEFAULT_DOWNLOAD_PAGE_CONFIG.developer || 'AniVora Studios').trim(),
      requiresAndroid: String(parsed?.requiresAndroid || DEFAULT_DOWNLOAD_PAGE_CONFIG.requiresAndroid || 'Android 8.0+').trim(),
      whatsNew: String(parsed?.whatsNew || DEFAULT_WHATS_NEW).trim(),
      logoUrl: String(parsed?.logoUrl || '').trim(),
      screenshots,
      updatedAt: parsed?.updatedAt,
    };
  } catch {
    return DEFAULT_DOWNLOAD_PAGE_CONFIG;
  }
}

export async function saveDownloadPageConfig(config: DownloadPageConfig): Promise<DownloadPageConfig> {
  const normalized: DownloadPageConfig = {
    apkDownloadUrl: String(config.apkDownloadUrl || '').trim(),
    version: (config.version || DEFAULT_DOWNLOAD_PAGE_CONFIG.version).trim(),
    appSize: (config.appSize || DEFAULT_DOWNLOAD_PAGE_CONFIG.appSize).trim(),
    rating: String(config.rating || '').trim(),
    activeUsers: String(config.activeUsers || '').trim(),
    developer: String(config.developer || DEFAULT_DOWNLOAD_PAGE_CONFIG.developer || 'AniVora Studios').trim(),
    requiresAndroid: String(config.requiresAndroid || DEFAULT_DOWNLOAD_PAGE_CONFIG.requiresAndroid || 'Android 8.0+').trim(),
    whatsNew: String(config.whatsNew || DEFAULT_WHATS_NEW).trim(),
    logoUrl: String(config.logoUrl || '').trim(),
    screenshots: [
      String(config.screenshots?.[0] || '').trim(),
      String(config.screenshots?.[1] || '').trim(),
      String(config.screenshots?.[2] || '').trim(),
      String(config.screenshots?.[3] || '').trim(),
    ],
    updatedAt: new Date().toISOString(),
  };

  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(DOWNLOAD_PAGE_CONFIG_KEY, JSON.stringify(normalized));
      window.dispatchEvent(new CustomEvent('anivora-download-config-updated', { detail: normalized }));
    } catch {
      // ignore
    }
  }

  try {
    if (auth.currentUser && isCurrentUserVerifiedAdmin(auth.currentUser)) {
      await setDoc(doc(db, 'app_settings', 'download_page_config'), normalized, { merge: true });
    }
  } catch {
    try {
      if (auth.currentUser && isCurrentUserVerifiedAdmin(auth.currentUser)) {
        await auth.currentUser.getIdToken(true);
        await setDoc(doc(db, 'app_settings', 'download_page_config'), normalized, { merge: true });
      }
    } catch {
      // Non-blocking remote sync
    }
  }

  return normalized;
}

export const AniVoraNeonEmblem: React.FC<{
  size?: 'sm' | 'md' | 'lg' | 'xl';
  customLogoUrl?: string;
}> = ({ size = 'lg', customLogoUrl }) => {
  return <AniVoraEmblem size={size} customLogoUrl={customLogoUrl} />;
};

interface PreviewCardSpec {
  id: string;
  tag: string;
  title: string;
  subtitle: string;
  icon: React.ReactNode;
  mockType: 'home' | 'anime' | 'livetv' | 'player';
}

const PREVIEW_CARDS: PreviewCardSpec[] = [
  {
    id: 'home',
    tag: '01 · Cinema Home',
    title: 'Movies & Originals Hub',
    subtitle: 'Full-length Bollywood, Hollywood & South blockbusters with Hindi audio and instant HD playback.',
    icon: <Film className="w-4 h-4 text-rose-400" />,
    mockType: 'home',
  },
  {
    id: 'anime',
    tag: '02 · Anime & Series',
    title: 'Multi-Season Playlists',
    subtitle: 'Organized seasons and episodes with Hindi Dub, Japanese audio, and multi-language subtitles.',
    icon: <Sparkles className="w-4 h-4 text-purple-400" />,
    mockType: 'anime',
  },
  {
    id: 'livetv',
    tag: '03 · 24/7 Live TV',
    title: 'Isolated Live Channels',
    subtitle: 'Dedicated Live TV view featuring verified News, Sports, Cartoons, Anime, and Entertainment feeds.',
    icon: <Tv className="w-4 h-4 text-cyan-400" />,
    mockType: 'livetv',
  },
  {
    id: 'player',
    tag: '04 · Cinema HUD',
    title: 'Ad-Free Custom Player',
    subtitle: 'Widescreen player with Server 1 / Server 2 switching, gesture seek, playback speed, and touch-shield lock.',
    icon: <Play className="w-4 h-4 text-emerald-400" />,
    mockType: 'player',
  },
];

const REAL_CAPABILITIES = [
  {
    title: 'Multi-Server Streaming',
    description: 'Switch smoothly between Server 1 & Server 2 directly inside the player for uninterrupted 1080p playback.',
    icon: <Server className="w-5 h-5 text-rose-400" />,
  },
  {
    title: 'Hindi, Dual-Audio & Captions',
    description: 'Filter and stream Hindi dubbed movies, regional hits, English originals, and subtitled anime seasons.',
    icon: <Languages className="w-5 h-5 text-cyan-400" />,
  },
  {
    title: '24/7 Live TV Channels',
    description: 'Dedicated Live TV hub with instant category switching across Cartoons, Anime, News, and Cinema channels.',
    icon: <Radio className="w-5 h-5 text-emerald-400" />,
  },
  {
    title: 'Chromeless Touch-Shield HUD',
    description: 'Clean cinema overlay with -10s / +10s seek, playback speed selector, orientation lock, and zero pop-up clutter.',
    icon: <MonitorPlay className="w-5 h-5 text-purple-400" />,
  },
  {
    title: 'Watchlist & Continue Watching',
    description: 'Cloud-synced bookmarks, episode progress tracking, and personalized library across phone and desktop.',
    icon: <Layers className="w-5 h-5 text-amber-400" />,
  },
  {
    title: 'Verified OTA Release Channel',
    description: 'Direct signed APK delivery managed through AniVora Admin Guardian with version & integrity verification.',
    icon: <ShieldCheck className="w-5 h-5 text-sky-400" />,
  },
];

interface AppDownloadPageProps {
  onOpenWebApp: () => void;
  isAdminPreview?: boolean;
  deferredInstallPrompt?: any;
  onTriggerPwaInstall?: () => Promise<void>;
}

type CatalogFilter = 'ALL' | 'Movie' | 'Anime' | 'Live TV';

export const AppDownloadPage: React.FC<AppDownloadPageProps> = ({
  onOpenWebApp,
  isAdminPreview = false,
  deferredInstallPrompt,
  onTriggerPwaInstall,
}) => {
  const [config, setConfig] = useState<DownloadPageConfig>(() => loadDownloadPageConfig());
  const [latestRelease, setLatestRelease] = useState<ApkReleaseData | null>(null);
  const [failedImages, setFailedImages] = useState<Record<number, boolean>>({});
  const [downloadStatus, setDownloadStatus] = useState<{
    type: 'downloading' | 'fallback' | 'info';
    title: string;
    detail: string;
    directUrl?: string;
  } | null>(null);
  const [isCheckingDownload, setIsCheckingDownload] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedDirectUrl, setCopiedDirectUrl] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [showStickyBar, setShowStickyBar] = useState(false);

  const [catalogFilter, setCatalogFilter] = useState<CatalogFilter>('ALL');
  const [selectedHeroId, setSelectedHeroId] = useState<string>(PINNED_SHOWCASE_TITLES[0].id);
  const [firestoreMovies, setFirestoreMovies] = useState<ShowcaseTitleCard[]>([]);
  const [firestoreAnime, setFirestoreAnime] = useState<ShowcaseTitleCard[]>([]);
  const [firestoreLiveChannels, setFirestoreLiveChannels] = useState<ShowcaseTitleCard[]>([]);
  const [expandedCount, setExpandedCount] = useState<number>(() => getCachedExpandedMoviesCatalog().length);

  useEffect(() => {
    try {
      window.scrollTo({ top: 0, behavior: 'auto' });
    } catch {
      // ignore
    }
  }, []);

  // Load real live Firestore movies, anime & channels + expanded catalog counts (never fabricated!)
  useEffect(() => {
    let active = true;
    const decodeCard = (
      docId: string,
      data: Record<string, any>,
      kind: 'Movie' | 'Anime' | 'Series' | 'Live TV'
    ): ShowcaseTitleCard | null => {
      const title = String(data.title || data.name || '').trim();
      const posterUrl = String(data.posterUrl || data.logoUrl || '').trim();
      const backdropUrl = String(data.bannerUrl || posterUrl).trim();
      if (!title || !posterUrl.startsWith('http')) return null;
      return {
        id: `${kind.toLowerCase()}-${docId}`,
        title,
        kind,
        year: data.releaseYear ? String(data.releaseYear) : undefined,
        meta: [data.category, data.duration, data.rating ? `${data.rating} IMDb` : '']
          .filter(Boolean)
          .slice(0, 3)
          .join(' · ') || 'HD Stream',
        posterUrl,
        backdropUrl: backdropUrl.startsWith('http') ? backdropUrl : posterUrl,
        tag: String(data.category || kind),
      };
    };

    if (!isFirestoreUsersQuotaPaused()) {
      const handleCatalogReadError = (err: unknown) => {
        if (isFirestoreQuotaError(err)) {
          markFirestoreUsersQuotaExceeded('Firestore quota exceeded loading landing showcase catalog');
        }
      };

      void getDocs(query(collection(db, 'movies'), limit(40)))
        .then((snap) => {
          if (!active) return;
          const list: ShowcaseTitleCard[] = [];
          snap.forEach((d) => {
            const card = decodeCard(d.id, d.data(), 'Movie');
            if (card) list.push(card);
          });
          setFirestoreMovies(list);
        })
        .catch(handleCatalogReadError);

      void getDocs(query(collection(db, 'anime'), limit(40)))
        .then((snap) => {
          if (!active) return;
          const list: ShowcaseTitleCard[] = [];
          snap.forEach((d) => {
            const data = d.data();
            const cat = String(data.category || '').toLowerCase();
            const card = decodeCard(d.id, data, cat.includes('series') ? 'Series' : 'Anime');
            if (card) list.push(card);
          });
          setFirestoreAnime(list);
        })
        .catch(handleCatalogReadError);

      void getDocs(query(collection(db, 'live_channels'), limit(30)))
        .then((snap) => {
          if (!active) return;
          const list: ShowcaseTitleCard[] = [];
          snap.forEach((d) => {
            const data = d.data();
            const name = String(data.name || data.title || '').trim();
            const logo = String(data.logoUrl || '').trim();
            if (name && logo.startsWith('http')) {
              list.push({
                id: `live-${d.id}`,
                title: name,
                kind: 'Live TV',
                meta: `${data.category || data.groupTitle || 'Live Stream'} · 24/7`,
                posterUrl: logo,
                backdropUrl: logo,
                tag: 'Live TV',
              });
            }
          });
          setFirestoreLiveChannels(list);
        })
        .catch(handleCatalogReadError);
    }

    void loadExpandedMoviesCatalog()
      .then((items) => {
        if (active && items.length > 0) {
          setExpandedCount(items.length);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, []);

  const showcaseMedia = useMemo(() => {
    const vault = loadPermanentVault();
    const vaultItems = (vault.allItems || []).filter(
      (item) => item && typeof item.posterUrl === 'string' && item.posterUrl.startsWith('http')
    );
    const expanded = getCachedExpandedMoviesCatalog();

    const byTitle = new Map<string, ShowcaseTitleCard>();
    const registerCard = (card: ShowcaseTitleCard) => {
      const key = card.title.trim().toLowerCase();
      if (!key) return;
      if (!byTitle.has(key)) {
        byTitle.set(key, card);
      }
    };

    // 1. Firestore live items take priority if published, followed by requested pinned titles & verified bundled catalogs
    firestoreMovies.forEach(registerCard);
    firestoreAnime.forEach(registerCard);
    PINNED_SHOWCASE_TITLES.forEach(registerCard);

    for (const s of STANDOUT_FEATURED_SEEDS) {
      if (!s.posterPath) continue;
      registerCard({
        id: `standout-${s.tmdbId}`,
        title: s.title,
        kind: s.mediaType === 'tv' ? 'Series' : 'Movie',
        year: String(s.releaseYear),
        meta: `${s.genres.slice(0, 2).join(' · ')} · ${s.duration}`,
        posterUrl: `https://image.tmdb.org/t/p/w500${s.posterPath}`,
        backdropUrl: s.backdropPath
          ? `https://image.tmdb.org/t/p/w1280${s.backdropPath}`
          : `https://image.tmdb.org/t/p/w500${s.posterPath}`,
        tag: s.category,
      });
    }

    for (const h of HERO_SPOTLIGHT_MOVIES) {
      if (!h.posterPath) continue;
      registerCard({
        id: `spotlight-${h.tmdbId}`,
        title: h.title,
        kind: 'Movie',
        year: String(h.releaseYear),
        meta: `${h.genres.slice(0, 2).join(' · ')} · ${h.duration}`,
        posterUrl: `https://image.tmdb.org/t/p/w500${h.posterPath}`,
        backdropUrl: h.backdropPath
          ? `https://image.tmdb.org/t/p/w1280${h.backdropPath}`
          : `https://image.tmdb.org/t/p/w500${h.posterPath}`,
        tag: 'Hero Spotlight',
      });
    }

    for (const v of vaultItems) {
      registerCard({
        id: `vault-${v.id}`,
        title: v.title,
        kind: (v.category || '').toLowerCase().includes('anime')
          ? 'Anime'
          : v.type === 'TV Series'
            ? 'Series'
            : 'Movie',
        year: v.releaseYear ? String(v.releaseYear) : undefined,
        meta: v.category || 'HD Catalog',
        posterUrl: v.posterUrl,
        backdropUrl: (v.bannerUrl || v.posterUrl).trim(),
        tag: v.category || v.type || 'Catalog',
      });
    }

    const liveTvCards: ShowcaseTitleCard[] = [
      ...firestoreLiveChannels,
      ...FRESH_VERIFIED_LIVE_CHANNELS.slice(0, 12).map((ch) => ({
        id: `verified-live-${ch.id}`,
        title: ch.name,
        kind: 'Live TV' as const,
        meta: `${ch.category || ch.groupTitle || 'Live Channel'} · 24/7`,
        posterUrl: ch.logoUrl?.startsWith('http') ? ch.logoUrl : CURATED_HD_POSTERS[0],
        backdropUrl: ch.logoUrl?.startsWith('http') ? ch.logoUrl : CURATED_HD_BACKDROPS[0],
        tag: ch.category || 'Live TV',
      })),
    ];

    const catalogCards = Array.from(byTitle.values());
    const moviesOnly = catalogCards.filter((c) => c.kind === 'Movie');
    const animeOnly = catalogCards.filter((c) => c.kind === 'Anime' || c.kind === 'Series');

    // Compute real catalog metrics from loaded bundled + Firestore collections
    const uniqueMovieIds = new Set<string>();
    const uniqueAnimeSeriesIds = new Set<string>();
    for (const item of [...vaultItems, ...expanded]) {
      const cat = String(item.category || '').toLowerCase();
      if (cat.includes('anime') || item.type === 'TV Series') {
        uniqueAnimeSeriesIds.add(String(item.id));
      } else {
        uniqueMovieIds.add(String(item.id));
      }
    }
    firestoreMovies.forEach((m) => uniqueMovieIds.add(m.id));
    firestoreAnime.forEach((a) => uniqueAnimeSeriesIds.add(a.id));
    HERO_SPOTLIGHT_MOVIES.forEach((h) => uniqueMovieIds.add(`tmdb-${h.tmdbId}`));
    STANDOUT_FEATURED_SEEDS.forEach((s) => {
      if (s.mediaType === 'tv') uniqueAnimeSeriesIds.add(`standout-${s.tmdbId}`);
      else uniqueMovieIds.add(`standout-${s.tmdbId}`);
    });

    const totalMoviesMetric = uniqueMovieIds.size;
    const totalSeriesMetric = uniqueAnimeSeriesIds.size;
    const totalLiveMetric = Math.max(FRESH_VERIFIED_LIVE_CHANNELS.length, firestoreLiveChannels.length);

    return {
      allHighlightCards: catalogCards.slice(0, 18),
      moviesOnly: moviesOnly.slice(0, 12),
      animeOnly: animeOnly.slice(0, 12),
      liveTvCards: liveTvCards.slice(0, 12),
      heroDeck: PINNED_SHOWCASE_TITLES.slice(0, 6),
      metrics: {
        movies: totalMoviesMetric,
        seriesAndAnime: totalSeriesMetric,
        liveChannels: totalLiveMetric,
      },
    };
  }, [firestoreMovies, firestoreAnime, firestoreLiveChannels, expandedCount]);

  const activeHeroCard = useMemo(() => {
    return (
      showcaseMedia.heroDeck.find((c) => c.id === selectedHeroId) ||
      showcaseMedia.allHighlightCards.find((c) => c.id === selectedHeroId) ||
      showcaseMedia.heroDeck[0]
    );
  }, [showcaseMedia, selectedHeroId]);

  const visibleCatalogCards = useMemo(() => {
    if (catalogFilter === 'Movie') return showcaseMedia.moviesOnly;
    if (catalogFilter === 'Anime') return showcaseMedia.animeOnly;
    if (catalogFilter === 'Live TV') return showcaseMedia.liveTvCards;
    return showcaseMedia.allHighlightCards;
  }, [catalogFilter, showcaseMedia]);

  useEffect(() => {
    let rafId: number | null = null;
    const handleScroll = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        const next = window.scrollY > 460;
        setShowStickyBar((prev) => (prev === next ? prev : next));
      });
    };
    window.addEventListener('scroll', handleScroll, { passive: true });
    handleScroll();
    return () => {
      window.removeEventListener('scroll', handleScroll);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (lightboxIndex === null) return;
      if (e.key === 'Escape') setLightboxIndex(null);
      if (e.key === 'ArrowRight') {
        setLightboxIndex((prev) => (prev === null ? null : (prev + 1) % PREVIEW_CARDS.length));
      }
      if (e.key === 'ArrowLeft') {
        setLightboxIndex((prev) =>
          prev === null ? null : (prev - 1 + PREVIEW_CARDS.length) % PREVIEW_CARDS.length
        );
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [lightboxIndex]);

  useEffect(() => {
    const unsubRelease = subscribeToLatestApkRelease((release) => {
      setLatestRelease(release);
    });
    return () => unsubRelease();
  }, []);

  useEffect(() => {
    let mounted = true;
    if (isFirestoreUsersQuotaPaused()) return () => { mounted = false; };
    getDoc(doc(db, 'app_settings', 'download_page_config'))
      .then((snap) => {
        if (!mounted || !snap.exists()) return;
        const remote = snap.data() as Partial<DownloadPageConfig>;
        const rawShots = Array.isArray(remote?.screenshots) ? remote.screenshots : [];
        const remoteUrl = String(remote.apkDownloadUrl || '').trim();
        const merged: DownloadPageConfig = {
          apkDownloadUrl: remoteUrl === OFFICIAL_TELEGRAM_URL ? '' : remoteUrl || config.apkDownloadUrl,
          version: String(remote.version || config.version || DEFAULT_APK_RELEASE.version).trim(),
          appSize: String(remote.appSize || config.appSize || DEFAULT_APK_RELEASE.fileSize).trim(),
          rating: String(remote.rating || '').trim(),
          activeUsers: String(remote.activeUsers || '').trim(),
          developer: String(remote.developer || config.developer || 'AniVora Studios').trim(),
          requiresAndroid: String(remote.requiresAndroid || config.requiresAndroid || 'Android 8.0+').trim(),
          whatsNew: String(remote.whatsNew || config.whatsNew || DEFAULT_WHATS_NEW).trim(),
          logoUrl: String(remote.logoUrl ?? config.logoUrl ?? '').trim(),
          screenshots: [
            String(rawShots[0] || config.screenshots[0] || '').trim(),
            String(rawShots[1] || config.screenshots[1] || '').trim(),
            String(rawShots[2] || config.screenshots[2] || '').trim(),
            String(rawShots[3] || config.screenshots[3] || '').trim(),
          ],
          updatedAt: remote.updatedAt,
        };
        setConfig(merged);
        try {
          localStorage.setItem(DOWNLOAD_PAGE_CONFIG_KEY, JSON.stringify(merged));
        } catch {
          // ignore
        }
      })
      .catch(() => {});

    const handleLocalUpdate = (e: Event) => {
      const detail = (e as CustomEvent<DownloadPageConfig>).detail;
      if (detail) {
        setConfig(detail);
        setFailedImages({});
      } else {
        setConfig(loadDownloadPageConfig());
      }
    };

    window.addEventListener('anivora-download-config-updated', handleLocalUpdate);
    return () => {
      mounted = false;
      window.removeEventListener('anivora-download-config-updated', handleLocalUpdate);
    };
  }, []);

  const effectiveVersion = (latestRelease?.version || config.version || DEFAULT_APK_RELEASE.version).trim();
  const effectiveFileSize = (latestRelease?.fileSize || config.appSize || DEFAULT_APK_RELEASE.fileSize).trim();
  const effectiveReleaseNotes = (latestRelease?.releaseNotes || config.whatsNew || DEFAULT_WHATS_NEW).trim();
  const effectiveFileName = (latestRelease?.fileName || DEFAULT_APK_RELEASE.fileName).trim();
  const effectiveUpdatedIso = latestRelease?.updatedAt || config.updatedAt || '';
  const effectiveUpdatedLabel = effectiveUpdatedIso ? formatReleaseDate(effectiveUpdatedIso) : 'Latest Build';

  const primaryApkUrl =
    isSafeApkDownloadUrl(latestRelease?.downloadUrl) ||
    isSafeApkDownloadUrl(latestRelease?.relativeDownloadUrl);
  const backupApkUrl = isSafeHttpsUrl(latestRelease?.backupUrl);
  const legacyApkUrl =
    config.apkDownloadUrl && config.apkDownloadUrl.trim() !== OFFICIAL_TELEGRAM_URL
      ? isSafeApkDownloadUrl(config.apkDownloadUrl)
      : '';
  const effectiveDirectApkUrl = primaryApkUrl || backupApkUrl || legacyApkUrl;
  const hasUploadedBinary = Boolean(effectiveDirectApkUrl);

  const handleDownloadApk = async () => {
    if (isCheckingDownload) return;
    setIsCheckingDownload(true);
    try {
      void recordApkDownloadClick('download_page', effectiveDirectApkUrl || window.location.href);

      if (effectiveDirectApkUrl) {
        const result = await startSafeApkDownload(effectiveDirectApkUrl, effectiveFileName);
        if (result.started) {
          setDownloadStatus({
            type: 'downloading',
            title: `Downloading ${effectiveFileName}`,
            detail: `Release ${effectiveVersion} · ${effectiveFileSize}. Check your browser Downloads folder or notification tray to install.`,
            directUrl: result.resolvedUrl,
          });
          return;
        }
        setDownloadStatus({
          type: 'fallback',
          title: 'Direct APK Package Pending Upload',
          detail:
            result.reason ||
            'No APK binary is currently attached to this release. Install the Instant Web App (PWA) or download from our Official Telegram channel.',
          directUrl: result.resolvedUrl || undefined,
        });
        return;
      }

      if (deferredInstallPrompt && onTriggerPwaInstall) {
        await onTriggerPwaInstall();
        setDownloadStatus({
          type: 'info',
          title: 'AniVora App Install Ready',
          detail: 'Confirm the installation prompt on your device to add AniVora directly to your home screen.',
        });
        return;
      }

      setDownloadStatus({
        type: 'fallback',
        title: 'Choose an Install Option',
        detail:
          'Direct APK hosting is ready once uploaded in Admin Panel. Right now you can install the full-screen Instant Web App (PWA) or get the build on Official Telegram.',
      });
    } finally {
      setIsCheckingDownload(false);
    }
  };

  const handleInstantWebInstall = async () => {
    void recordApkDownloadClick('pwa_install', window.location.href);
    if (deferredInstallPrompt && onTriggerPwaInstall) {
      await onTriggerPwaInstall();
      setDownloadStatus({
        type: 'info',
        title: 'Instant Web App Install Triggered',
        detail: 'Confirm the prompt to install AniVora onto your Android home screen.',
      });
      return;
    }
    const perm = await requestNotificationPermission();
    setDownloadStatus({
      type: 'info',
      title: 'Add AniVora to Your Home Screen',
      detail:
        perm === 'granted'
          ? 'In Chrome on Android, open the browser menu (⋮) and tap "Install app" for full-screen native playback.'
          : 'In Chrome on Android tap (⋮) → "Install app", or in Safari on iPhone tap Share → "Add to Home Screen".',
    });
  };

  const handleCopyShareUrl = async () => {
    const shareUrl = `${window.location.origin}/?page=download`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2500);
    } catch {
      // ignore
    }
  };

  const handleCopyDirectUrl = async (urlToCopy: string) => {
    const abs =
      urlToCopy.startsWith('/') && typeof window !== 'undefined'
        ? `${window.location.origin}${urlToCopy}`
        : urlToCopy;
    try {
      await navigator.clipboard.writeText(abs);
      setCopiedDirectUrl(true);
      setTimeout(() => setCopiedDirectUrl(false), 2500);
    } catch {
      // ignore
    }
  };

  const handleSafePosterFallback = (e: React.SyntheticEvent<HTMLImageElement>, idx: number) => {
    const target = e.currentTarget;
    const fallback = CURATED_HD_POSTERS[idx % CURATED_HD_POSTERS.length];
    if (target.src !== fallback) {
      target.src = fallback;
    }
  };

  const handleSafeBackdropFallback = (e: React.SyntheticEvent<HTMLImageElement>, idx: number) => {
    const target = e.currentTarget;
    const fallback = CURATED_HD_BACKDROPS[idx % CURATED_HD_BACKDROPS.length];
    if (target.src !== fallback) {
      target.src = fallback;
    }
  };

  const renderBuiltInPhoneScreen = (mockType: PreviewCardSpec['mockType']) => {
    const moviesList = showcaseMedia.moviesOnly.length > 0 ? showcaseMedia.moviesOnly : PINNED_SHOWCASE_TITLES;
    const animeList = showcaseMedia.animeOnly.length > 0 ? showcaseMedia.animeOnly : PINNED_SHOWCASE_TITLES.slice(3);
    const liveList = showcaseMedia.liveTvCards;
    const featuredMovie = moviesList[0] || PINNED_SHOWCASE_TITLES[0];
    const topAnime = animeList[0] || PINNED_SHOWCASE_TITLES[3];
    const playerTitle = moviesList[1] || featuredMovie;

    if (mockType === 'home') {
      return (
        <div className="flex flex-col h-full justify-between p-2.5 bg-[#06060b] select-none">
          <div className="flex items-center justify-between pb-1">
            <div className="flex items-center gap-1.5">
              <div className="w-4 h-4 rounded bg-gradient-to-br from-[#ff1744] to-[#9333ea] flex items-center justify-center">
                <Play className="w-2.5 h-2.5 text-white fill-white" />
              </div>
              <span className="text-[10.5px] font-bold tracking-tight text-white">
                Ani<span className="text-[#FF453A]">Vora</span>
              </span>
            </div>
            <span className="text-[7.5px] font-mono font-semibold text-emerald-400">HINDI · HD</span>
          </div>

          <div className="relative h-28 rounded-xl overflow-hidden border border-white/15 bg-neutral-900 shrink-0">
            <img
              src={featuredMovie.backdropUrl || featuredMovie.posterUrl}
              alt={featuredMovie.title}
              referrerPolicy="no-referrer"
              onError={(e) => handleSafeBackdropFallback(e, 0)}
              className="w-full h-full object-cover"
              loading="eager"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-black via-black/45 to-transparent" />
            <div className="absolute bottom-2 left-2 right-2 flex items-end justify-between gap-1.5">
              <div className="min-w-0">
                <p className="text-[7px] font-semibold text-rose-300 uppercase tracking-wider">{featuredMovie.tag}</p>
                <h4 className="text-[11px] font-bold text-white truncate">{featuredMovie.title}</h4>
              </div>
              <div className="px-2 py-1 rounded-md bg-[#E50914] text-white text-[7.5px] font-bold flex items-center gap-0.5 shrink-0">
                <Play className="w-2 h-2 fill-white" /> Watch
              </div>
            </div>
          </div>

          <div className="space-y-1.5 pt-1 flex-1 flex flex-col justify-end">
            <div className="flex items-center justify-between text-[8.5px] font-semibold text-neutral-200">
              <span>Featured Movies</span>
              <span className="text-neutral-400 font-mono">Server 1 · 2</span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {moviesList.slice(0, 6).map((item, i) => (
                <div
                  key={`preview-m-${item.id}-${i}`}
                  className="relative aspect-[2/3] rounded-lg overflow-hidden border border-white/15 bg-neutral-900"
                >
                  <img
                    src={item.posterUrl}
                    alt={item.title}
                    referrerPolicy="no-referrer"
                    onError={(e) => handleSafePosterFallback(e, i)}
                    className="w-full h-full object-cover"
                    loading="lazy"
                  />
                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/95 via-black/55 to-transparent p-1">
                    <p className="text-[6.5px] font-semibold text-white truncate">{item.title}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      );
    }

    if (mockType === 'anime') {
      return (
        <div className="flex flex-col h-full justify-between p-2.5 bg-[#06060b] select-none">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-bold text-purple-300">Anime &amp; Series</span>
            <span className="text-[7.5px] font-mono text-emerald-400">Dub &amp; Sub</span>
          </div>

          <div className="relative h-28 rounded-xl overflow-hidden border border-purple-500/35 bg-neutral-900 shrink-0">
            <img
              src={topAnime.backdropUrl || topAnime.posterUrl}
              alt={topAnime.title}
              referrerPolicy="no-referrer"
              onError={(e) => handleSafeBackdropFallback(e, 3)}
              className="w-full h-full object-cover"
              loading="eager"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-black via-black/40 to-transparent" />
            <div className="absolute bottom-2 left-2 right-2">
              <span className="text-[7px] font-mono text-purple-300 uppercase">{topAnime.tag}</span>
              <h4 className="text-[11px] font-bold text-white truncate">{topAnime.title}</h4>
            </div>
          </div>

          <div className="space-y-1.5 pt-1 flex-1 flex flex-col justify-end">
            {animeList.slice(0, 3).map((item, idx) => (
              <div
                key={`preview-a-${item.id}-${idx}`}
                className="p-1.5 rounded-xl bg-white/[0.04] border border-white/10 flex items-center gap-2"
              >
                <img
                  src={item.posterUrl}
                  alt={item.title}
                  referrerPolicy="no-referrer"
                  onError={(e) => handleSafePosterFallback(e, idx + 3)}
                  className="w-10 h-13 rounded-lg object-cover shrink-0 border border-white/10"
                  loading="lazy"
                />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <span className="text-[7px] font-mono text-purple-300">Series · {item.year || 'HD'}</span>
                  <p className="text-[9px] font-bold text-white truncate">{item.title}</p>
                  <p className="text-[7px] text-neutral-400 truncate">{item.meta}</p>
                </div>
                <div className="w-6 h-6 rounded-full bg-purple-500/25 border border-purple-400/50 flex items-center justify-center shrink-0">
                  <Play className="w-2.5 h-2.5 text-white fill-white ml-0.5" />
                </div>
              </div>
            ))}
          </div>
        </div>
      );
    }

    if (mockType === 'livetv') {
      const shownLive = liveList.slice(0, 4);
      return (
        <div className="flex flex-col h-full justify-between p-2.5 bg-[#06080f] select-none">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-bold text-cyan-300 flex items-center gap-1">
              <Radio className="w-3 h-3 text-rose-500" />
              <span>24/7 Live TV</span>
            </span>
            <span className="text-[7.5px] font-mono font-bold text-rose-400">ON AIR</span>
          </div>

          <div className="relative h-28 rounded-xl overflow-hidden border border-cyan-500/35 bg-black shrink-0">
            <img
              src={CURATED_HD_BACKDROPS[2]}
              alt="Live TV Stream"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover brightness-75"
              loading="eager"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/30 to-black/50" />
            <div className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-rose-600 text-[7px] font-bold text-white">
              LIVE STREAM
            </div>
            <div className="absolute bottom-2 left-2 right-2">
              <p className="text-[10px] font-bold text-white truncate">
                {shownLive[0]?.title || 'Verified Live Channel'}
              </p>
              <p className="text-[7.5px] text-cyan-300 truncate">Isolated Live TV Player</p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1.5 pt-1 flex-1 content-end">
            {shownLive.map((ch, idx) => (
              <div
                key={`${ch.id}-${idx}`}
                className="p-2 rounded-xl bg-white/[0.04] border border-white/10 flex flex-col justify-between gap-1"
              >
                <div className="flex items-center justify-between gap-1">
                  <img
                    src={ch.posterUrl}
                    alt={ch.title}
                    referrerPolicy="no-referrer"
                    onError={(e) => handleSafePosterFallback(e, idx)}
                    className="w-6 h-6 rounded object-cover bg-black/50 shrink-0"
                  />
                  <span className="text-[6.5px] font-mono text-rose-400 font-bold">LIVE</span>
                </div>
                <p className="text-[8px] font-bold text-white truncate">{ch.title}</p>
                <p className="text-[6.5px] text-neutral-400 truncate">{ch.tag}</p>
              </div>
            ))}
          </div>
        </div>
      );
    }

    return (
      <div className="flex flex-col h-full justify-between p-2.5 bg-[#05060a] select-none">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-bold text-emerald-300">Cinema HUD</span>
          <span className="text-[7.5px] font-mono text-neutral-300">Server 1 · 1080p</span>
        </div>

        <div className="relative h-44 rounded-xl overflow-hidden border border-rose-500/35 bg-black flex flex-col justify-between p-2.5">
          <img
            src={playerTitle.backdropUrl || playerTitle.posterUrl}
            alt={playerTitle.title}
            referrerPolicy="no-referrer"
            onError={(e) => handleSafeBackdropFallback(e, 1)}
            className="absolute inset-0 w-full h-full object-cover brightness-75"
            loading="eager"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/95 via-black/30 to-black/75" />

          <div className="relative z-10 flex items-center justify-between text-[8px] font-semibold text-white">
            <span className="truncate max-w-[130px]">{playerTitle.title}</span>
            <span className="px-1.5 py-0.5 rounded bg-white/15 text-[6.5px] font-mono">Switch Server</span>
          </div>

          <div className="relative z-10 flex items-center justify-center gap-3 my-auto">
            <div className="w-7 h-7 rounded-full bg-black/70 border border-white/25 flex items-center justify-center text-[7.5px] font-bold text-white">
              -10s
            </div>
            <div className="w-10 h-10 rounded-full bg-[#E50914] border border-white/30 flex items-center justify-center">
              <Play className="w-4 h-4 text-white fill-white ml-0.5" />
            </div>
            <div className="w-7 h-7 rounded-full bg-black/70 border border-white/25 flex items-center justify-center text-[7.5px] font-bold text-white">
              +10s
            </div>
          </div>

          <div className="relative z-10 space-y-1">
            <div className="relative w-full h-1 rounded-full bg-white/25 overflow-hidden">
              <div className="w-2/3 h-full bg-[#E50914] rounded-full" />
            </div>
            <div className="flex items-center justify-between text-[7px] font-mono text-neutral-200 tabular-nums">
              <span>Hindi · Captions</span>
              <span>1.25x · Fullscreen</span>
            </div>
          </div>
        </div>

        <div className="space-y-1.5 pt-1">
          <div className="flex items-center justify-between text-[8px] font-semibold text-neutral-300">
            <span>Continue Queue</span>
            <span className="text-emerald-400">Sync Enabled</span>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {moviesList.slice(0, 2).map((ep, idx) => (
              <div
                key={`player-q-${ep.id}-${idx}`}
                className="p-1.5 rounded-xl bg-white/[0.04] border border-white/10 flex items-center gap-1.5"
              >
                <img
                  src={ep.posterUrl}
                  alt={ep.title}
                  referrerPolicy="no-referrer"
                  onError={(e) => handleSafePosterFallback(e, idx)}
                  className="w-7 h-9 rounded-md object-cover shrink-0 bg-neutral-900"
                  loading="lazy"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-[7px] font-mono text-rose-400">NEXT</p>
                  <p className="text-[8px] font-semibold text-white truncate">{ep.title}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  };

  const whatsNewLines = useMemo(() => {
    const raw = (effectiveReleaseNotes || DEFAULT_WHATS_NEW).trim();
    return raw
      .split('\n')
      .map((line) => line.replace(/^[•\-*]\s*/, '').trim())
      .filter(Boolean);
  }, [effectiveReleaseNotes]);

  return (
    <div
      className="min-h-[100dvh] w-full bg-[#050509] text-white selection:bg-rose-600 selection:text-white pt-[env(safe-area-inset-top,0px)] pb-[calc(6rem+env(safe-area-inset-bottom,0px))] relative overflow-x-clip"
      style={{ fontFamily: "'DM Sans', -apple-system, BlinkMacSystemFont, sans-serif" }}
    >
      {/* Clean 3-Zone Top Header Bar */}
      <header className="sticky top-0 z-30 bg-[#050509]/85 backdrop-blur-2xl border-b border-white/10">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4 sm:gap-8">
          <button
            type="button"
            onClick={onOpenWebApp}
            className="flex items-center gap-2.5 text-left cursor-pointer whitespace-nowrap shrink-0"
          >
            <AniVoraNeonEmblem size="sm" customLogoUrl={config.logoUrl} />
            <span
              className="text-lg font-extrabold tracking-tight text-white"
              style={{ fontFamily: "'Plus Jakarta Sans', sans-serif" }}
            >
              Ani<span className="text-[#FF2E54]">Vora</span>
            </span>
          </button>

          <nav className="hidden md:flex items-center gap-6 text-xs font-medium text-neutral-400">
            <a href="#catalog-showcase" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              Showcase
            </a>
            <a href="#capabilities" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              Capabilities
            </a>
            <a href="#previews" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              Previews
            </a>
            <a href="#install-guide" className="hover:text-white transition-colors whitespace-nowrap shrink-0">
              Install Guide
            </a>
          </nav>

          <button
            type="button"
            onClick={onOpenWebApp}
            className={`min-h-[38px] px-4 py-1.5 rounded-full border text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shrink-0 ${
              isAdminPreview
                ? 'bg-cyan-500/20 hover:bg-cyan-500/30 border-cyan-400/45 text-cyan-100'
                : 'bg-white/[0.08] hover:bg-white/[0.14] border-white/15 text-white'
            }`}
          >
            {isAdminPreview ? (
              <>
                <ChevronLeft className="w-4 h-4 text-cyan-300" />
                <span>Back to Admin</span>
              </>
            ) : (
              <>
                <span>Open Web App</span>
                <ArrowUpRight className="w-3.5 h-3.5 text-neutral-300" />
              </>
            )}
          </button>
        </div>
      </header>

      <main className="relative z-10 max-w-6xl mx-auto px-4 sm:px-6 pt-6 sm:pt-10 space-y-12 sm:space-y-16">
        {/* 1. LUXURY DARK CINEMA HERO WITH LIVE SELECTED POSTER BACKDROP */}
        <section className="relative overflow-hidden rounded-[32px] bg-[#0a0b12] border border-white/15 p-5 sm:p-9 lg:p-11 shadow-[0_28px_90px_rgba(0,0,0,0.85)]">
          {/* Dynamic Backdrop Art from Active Showcase Poster */}
          <div aria-hidden="true" className="absolute inset-0 z-0 pointer-events-none">
            <img
              src={activeHeroCard?.backdropUrl || activeHeroCard?.posterUrl || CURATED_HD_BACKDROPS[0]}
              alt=""
              referrerPolicy="no-referrer"
              onError={(e) => handleSafeBackdropFallback(e, 0)}
              className="w-full h-full object-cover opacity-30 scale-105 blur-[2px] transition-opacity duration-500"
            />
            <div
              className="absolute inset-0"
              style={{
                background:
                  'radial-gradient(circle at 22% 24%, rgba(229,9,20,0.22) 0%, rgba(124,58,237,0.14) 44%, transparent 72%), linear-gradient(105deg, rgba(6,7,12,0.96) 0%, rgba(7,8,14,0.86) 55%, rgba(7,8,14,0.92) 100%)',
              }}
            />
          </div>

          <div className="relative z-10 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-center">
            {/* Hero Left Copy & Release Actions */}
            <div className="lg:col-span-7 space-y-6 min-w-0">
              <div className="flex items-center gap-4">
                <AniVoraNeonEmblem size="lg" customLogoUrl={config.logoUrl} />
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2 text-xs font-semibold text-emerald-400">
                    <ShieldCheck className="w-4 h-4 shrink-0" />
                    <span>
                      Official Release {effectiveVersion} · {effectiveUpdatedLabel}
                    </span>
                  </div>
                  <p className="text-xs text-neutral-400 truncate">
                    {config.developer || 'AniVora Studios'} · {config.requiresAndroid || 'Android 8.0+'} ·{' '}
                    {effectiveFileSize}
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                <h1
                  className="text-white font-extrabold tracking-[-0.03em] leading-[1.04]"
                  style={{
                    fontFamily: "'Plus Jakarta Sans', sans-serif",
                    fontSize: 'clamp(2rem, 4.4vw, 3.35rem)',
                  }}
                >
                  Cinema, Anime &amp; Live TV in One Crisp App.
                </h1>
                <p className="text-sm sm:text-base text-neutral-300 max-w-xl leading-relaxed">
                  Watch full-length Hindi, Hollywood &amp; Bollywood movies, multi-season anime, and 24/7 live channels inside AniVora&apos;s chromeless player with instant multi-server switching.
                </p>
              </div>

              {/* Clean Single Dominant CTA + Secondary Actions */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                <button
                  type="button"
                  disabled={isCheckingDownload}
                  onClick={() => void handleDownloadApk()}
                  className="min-h-[54px] px-7 py-3.5 rounded-2xl bg-gradient-to-r from-[#ff1744] via-[#e50914] to-[#c81048] hover:brightness-110 text-white font-bold text-sm sm:text-base tracking-tight shadow-[0_12px_36px_rgba(229,9,20,0.45)] border border-white/20 flex items-center justify-center gap-2.5 transition active:scale-[0.99] cursor-pointer disabled:opacity-70"
                >
                  <Download className="w-5 h-5 shrink-0" />
                  <span>
                    {isCheckingDownload
                      ? 'Checking APK...'
                      : hasUploadedBinary
                        ? `Download AniVora APK (${effectiveFileSize})`
                        : `Get AniVora App (${effectiveVersion})`}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleInstantWebInstall()}
                  className="min-h-[54px] px-5 py-3.5 rounded-2xl bg-white/[0.08] hover:bg-white/[0.14] backdrop-blur-xl border border-white/15 text-white font-semibold text-sm flex items-center justify-center gap-2 transition cursor-pointer"
                >
                  <Zap className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>Install Web App</span>
                </button>
              </div>

              {/* Utility links row */}
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-neutral-300 pt-1">
                <a
                  href={OFFICIAL_TELEGRAM_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 hover:text-white transition-colors"
                >
                  <Send className="w-3.5 h-3.5 text-[#38bdf8]" />
                  <span>Official Telegram Mirror</span>
                  <ExternalLink className="w-3 h-3 text-neutral-500" />
                </a>
                <button
                  type="button"
                  onClick={() => void handleCopyShareUrl()}
                  className="inline-flex items-center gap-1.5 hover:text-white transition-colors cursor-pointer"
                >
                  {copiedLink ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      <span className="text-emerald-300">Portal link copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5 text-cyan-400" />
                      <span>Copy portal link</span>
                    </>
                  )}
                </button>
              </div>

              {/* Inline Non-Breaking Download Status & Safe Fallback Drawer */}
              {downloadStatus && (
                <div
                  className={`p-4 rounded-2xl backdrop-blur-xl border space-y-3 ${
                    downloadStatus.type === 'downloading'
                      ? 'bg-emerald-500/12 border-emerald-400/35'
                      : downloadStatus.type === 'fallback'
                        ? 'bg-amber-500/10 border-amber-400/35'
                        : 'bg-cyan-500/10 border-cyan-400/35'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5 min-w-0">
                      {downloadStatus.type === 'downloading' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                      ) : downloadStatus.type === 'fallback' ? (
                        <AlertCircle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                      ) : (
                        <Info className="w-4 h-4 text-cyan-300 shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0 space-y-1">
                        <p className="text-xs sm:text-sm font-bold text-white">{downloadStatus.title}</p>
                        <p className="text-xs text-neutral-300 leading-relaxed">{downloadStatus.detail}</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setDownloadStatus(null)}
                      aria-label="Dismiss download status"
                      className="text-neutral-400 hover:text-white cursor-pointer shrink-0"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {downloadStatus.directUrl && downloadStatus.type === 'downloading' && (
                      <button
                        type="button"
                        onClick={() => void handleCopyDirectUrl(downloadStatus.directUrl!)}
                        className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-[11px] font-semibold text-white flex items-center gap-1.5 cursor-pointer"
                      >
                        {copiedDirectUrl ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                        <span>{copiedDirectUrl ? 'Direct URL Copied' : 'Copy Direct APK Link'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleInstantWebInstall()}
                      className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-[11px] font-semibold text-white cursor-pointer"
                    >
                      Install Web App (PWA)
                    </button>
                    <a
                      href={OFFICIAL_TELEGRAM_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-3 py-1.5 rounded-xl bg-[#229ED9]/25 hover:bg-[#229ED9]/35 border border-[#229ED9]/45 text-[11px] font-semibold text-white inline-flex items-center gap-1.5"
                    >
                      <Send className="w-3 h-3 text-[#38bdf8]" />
                      <span>Open Telegram Mirror</span>
                    </a>
                    <button
                      type="button"
                      onClick={onOpenWebApp}
                      className="px-3 py-1.5 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/35 text-[11px] font-semibold text-rose-100 cursor-pointer"
                    >
                      Stream Now in Browser
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Hero Right: Interactive Real Poster Showcase Deck */}
            <div className="lg:col-span-5 space-y-3">
              <div className="relative rounded-3xl overflow-hidden bg-black/50 backdrop-blur-xl border border-white/15 p-3.5 shadow-2xl">
                <div className="relative aspect-[16/10] rounded-2xl overflow-hidden bg-neutral-950 border border-white/10">
                  <img
                    src={activeHeroCard?.backdropUrl || activeHeroCard?.posterUrl || CURATED_HD_BACKDROPS[0]}
                    alt={activeHeroCard?.title || 'AniVora Showcase'}
                    referrerPolicy="no-referrer"
                    onError={(e) => handleSafeBackdropFallback(e, 0)}
                    className="w-full h-full object-cover"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black via-black/45 to-transparent" />
                  <div className="absolute bottom-3 left-3.5 right-3.5 flex items-end justify-between gap-3">
                    <div className="min-w-0">
                      <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-rose-400">
                        {activeHeroCard?.tag}
                      </span>
                      <h2
                        className="text-base sm:text-lg font-bold text-white truncate"
                        style={{ fontFamily: "'Plus Jakarta Sans', sans-serif" }}
                      >
                        {activeHeroCard?.title}
                      </h2>
                      <p className="text-[11px] text-neutral-300 truncate">{activeHeroCard?.meta}</p>
                    </div>
                    <button
                      type="button"
                      onClick={onOpenWebApp}
                      className="px-3 py-1.5 rounded-xl bg-[#E50914] hover:bg-[#f41622] text-white text-xs font-bold flex items-center gap-1 shrink-0 cursor-pointer transition"
                    >
                      <Play className="w-3 h-3 fill-white" />
                      <span>Watch</span>
                    </button>
                  </div>
                </div>

                {/* 6 Interactive App Posters Selector Strip */}
                <div className="grid grid-cols-6 gap-2 pt-3">
                  {showcaseMedia.heroDeck.map((card, idx) => {
                    const isSelected = card.id === activeHeroCard?.id;
                    return (
                      <button
                        key={card.id}
                        type="button"
                        onClick={() => setSelectedHeroId(card.id)}
                        title={card.title}
                        className={`relative aspect-[2/3] rounded-xl overflow-hidden border transition-all cursor-pointer ${
                          isSelected
                            ? 'border-rose-400 ring-2 ring-rose-500/40 scale-[1.03]'
                            : 'border-white/15 opacity-75 hover:opacity-100'
                        }`}
                      >
                        <img
                          src={card.posterUrl}
                          alt={card.title}
                          referrerPolicy="no-referrer"
                          onError={(e) => handleSafePosterFallback(e, idx)}
                          className="w-full h-full object-cover"
                        />
                      </button>
                    );
                  })}
                </div>
              </div>
              <p className="text-[11px] text-neutral-400 text-center">
                Tap any poster above to preview — O.M: Operation Mole, Chhaava, Chennai Express, Tomb Raider King &amp; more
              </p>
            </div>
          </div>
        </section>

        {/* 2. AUTHENTIC PLATFORM & CATALOG SNAPSHOT (REAL APP DATA, ZERO SYNTHETIC NUMBERS) */}
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          <div className="rounded-2xl bg-white/[0.04] backdrop-blur-xl border border-white/10 p-4 sm:p-5 space-y-1">
            <span className="text-xs font-medium text-neutral-400">Movies Catalog</span>
            <p className="text-2xl sm:text-3xl font-bold text-white tabular-nums tracking-tight">
              {showcaseMedia.metrics.movies.toLocaleString()}+
            </p>
            <p className="text-[11px] text-neutral-400">Hindi, Bollywood &amp; Hollywood HD</p>
          </div>

          <div className="rounded-2xl bg-white/[0.04] backdrop-blur-xl border border-white/10 p-4 sm:p-5 space-y-1">
            <span className="text-xs font-medium text-neutral-400">Anime &amp; Web Series</span>
            <p className="text-2xl sm:text-3xl font-bold text-white tabular-nums tracking-tight">
              {showcaseMedia.metrics.seriesAndAnime.toLocaleString()}+
            </p>
            <p className="text-[11px] text-neutral-400">Multi-season episodes &amp; dubs</p>
          </div>

          <div className="rounded-2xl bg-white/[0.04] backdrop-blur-xl border border-white/10 p-4 sm:p-5 space-y-1">
            <span className="text-xs font-medium text-neutral-400">24/7 Live TV</span>
            <p className="text-2xl sm:text-3xl font-bold text-emerald-400 tabular-nums tracking-tight">
              {showcaseMedia.metrics.liveChannels} Channels
            </p>
            <p className="text-[11px] text-neutral-400">News, Cartoons, Anime &amp; Cinema</p>
          </div>

          <div className="rounded-2xl bg-white/[0.04] backdrop-blur-xl border border-white/10 p-4 sm:p-5 space-y-1">
            <span className="text-xs font-medium text-neutral-400">Active Release Build</span>
            <p className="text-2xl sm:text-3xl font-bold text-cyan-300 tabular-nums tracking-tight">
              {effectiveVersion}
            </p>
            <p className="text-[11px] text-neutral-400">
              {effectiveFileSize} · {config.requiresAndroid || 'Android 8.0+'}
            </p>
          </div>
        </section>

        {/* 3. REAL APP CATALOG POSTER SHOWCASE */}
        <section id="catalog-showcase" className="space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div>
              <h2
                className="text-xl sm:text-2xl font-bold text-white tracking-tight"
                style={{ fontFamily: "'Plus Jakarta Sans', sans-serif" }}
              >
                Streaming Now Inside AniVora
              </h2>
              <p className="text-xs sm:text-sm text-neutral-400 mt-1">
                Real titles from AniVora&apos;s Movies, Anime, Web Series &amp; 24/7 Live TV library.
              </p>
            </div>

            <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-white/[0.05] border border-white/10 self-start">
              {(
                [
                  { id: 'ALL', label: 'All Highlights' },
                  { id: 'Movie', label: 'Movies' },
                  { id: 'Anime', label: 'Anime & Series' },
                  { id: 'Live TV', label: 'Live TV' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setCatalogFilter(tab.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition whitespace-nowrap ${
                    catalogFilter === tab.id
                      ? 'bg-white text-black'
                      : 'text-neutral-300 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3.5">
            {visibleCatalogCards.slice(0, 12).map((item, idx) => (
              <button
                key={`${catalogFilter}-${item.id}-${idx}`}
                type="button"
                onClick={() => {
                  if (item.kind !== 'Live TV') {
                    setSelectedHeroId(item.id);
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  } else {
                    onOpenWebApp();
                  }
                }}
                className="group text-left rounded-2xl overflow-hidden bg-white/[0.03] border border-white/10 hover:border-white/30 transition cursor-pointer flex flex-col"
              >
                <div className="relative aspect-[2/3] w-full bg-[#0d0e16] overflow-hidden">
                  <img
                    src={item.posterUrl}
                    alt={item.title}
                    referrerPolicy="no-referrer"
                    onError={(e) => handleSafePosterFallback(e, idx)}
                    className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-300"
                    loading="lazy"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/20 to-transparent" />
                  <span className="absolute top-2 left-2 px-2 py-0.5 rounded-md bg-black/75 border border-white/15 text-[10px] font-semibold text-neutral-200">
                    {item.kind}
                  </span>
                </div>
                <div className="p-2.5 space-y-0.5 min-w-0">
                  <p className="text-xs font-bold text-white truncate">{item.title}</p>
                  <p className="text-[11px] text-neutral-400 truncate">{item.meta}</p>
                </div>
              </button>
            ))}
          </div>
        </section>

        {/* 4. REAL APP & ADMIN GUARDIAN CAPABILITIES BENTO */}
        <section id="capabilities" className="space-y-5">
          <div>
            <h2
              className="text-xl sm:text-2xl font-bold text-white tracking-tight"
              style={{ fontFamily: "'Plus Jakarta Sans', sans-serif" }}
            >
              Built for Smooth Multi-Server Playback
            </h2>
            <p className="text-xs sm:text-sm text-neutral-400 mt-1">
              Every core feature engineered directly inside the AniVora Web &amp; Android application.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {REAL_CAPABILITIES.map((cap) => (
              <div
                key={cap.title}
                className="rounded-3xl bg-white/[0.035] backdrop-blur-xl border border-white/10 p-5 sm:p-6 space-y-3 hover:border-white/20 transition-colors"
              >
                <div className="w-10 h-10 rounded-2xl bg-white/[0.06] border border-white/10 flex items-center justify-center">
                  {cap.icon}
                </div>
                <h3 className="text-base font-bold text-white">{cap.title}</h3>
                <p className="text-xs sm:text-sm text-neutral-300 leading-relaxed">{cap.description}</p>
              </div>
            ))}
          </div>
        </section>

        {/* 5. INTERACTIVE APP SCREEN PREVIEWS WITH FULL-SCREEN LIGHTBOX */}
        <section id="previews" className="space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
            <div>
              <h2
                className="text-xl sm:text-2xl font-bold text-white tracking-tight"
                style={{ fontFamily: "'Plus Jakarta Sans', sans-serif" }}
              >
                Inside the AniVora Experience
              </h2>
              <p className="text-xs sm:text-sm text-neutral-400 mt-1">
                Explore the Movies Hub, Anime Series playlists, Live TV player, and Chromeless Cinema HUD.
              </p>
            </div>
            <span className="text-xs text-cyan-300 font-mono flex items-center gap-1.5 shrink-0">
              <Maximize2 className="w-3.5 h-3.5" /> Tap any preview to inspect
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {PREVIEW_CARDS.map((card, idx) => {
              const customShot = config.screenshots?.[idx]?.trim();
              const showCustomImg = Boolean(customShot && !failedImages[idx]);

              return (
                <div
                  key={card.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setLightboxIndex(idx)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setLightboxIndex(idx);
                    }
                  }}
                  className="group rounded-3xl bg-white/[0.035] border border-white/10 hover:border-rose-500/45 p-4 flex flex-col justify-between gap-3.5 transition-all cursor-pointer text-left touch-manipulation"
                >
                  <div className="relative w-full aspect-[9/16] max-h-[380px] mx-auto rounded-2xl overflow-hidden border border-white/15 bg-[#06060b]">
                    {showCustomImg ? (
                      <img
                        src={customShot}
                        alt={card.title}
                        referrerPolicy="no-referrer"
                        onError={() => setFailedImages((prev) => ({ ...prev, [idx]: true }))}
                        className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                        loading="lazy"
                      />
                    ) : (
                      <div className="w-full h-full group-hover:scale-[1.02] transition-transform duration-300">
                        {renderBuiltInPhoneScreen(card.mockType)}
                      </div>
                    )}

                    <div className="absolute top-2.5 right-2.5 w-7 h-7 rounded-lg bg-black/70 backdrop-blur-md border border-white/20 flex items-center justify-center text-white opacity-80 group-hover:opacity-100 group-hover:bg-rose-600 transition">
                      <Maximize2 className="w-3.5 h-3.5" />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px] text-neutral-400 font-mono">
                      <span>{card.tag}</span>
                      {card.icon}
                    </div>
                    <h3 className="text-sm font-bold text-white">{card.title}</h3>
                    <p className="text-xs text-neutral-400 leading-relaxed">{card.subtitle}</p>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* 6. RELEASE NOTES & PACKAGE SPECIFICATIONS */}
        <section id="whats-new" className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          <div className="lg:col-span-7 bg-white/[0.035] border border-white/10 rounded-3xl p-6 sm:p-7 flex flex-col justify-between space-y-5">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-mono font-bold text-emerald-400 uppercase tracking-wider">
                  Release Changelog
                </span>
                <span className="text-xs font-mono text-neutral-400">{effectiveUpdatedLabel}</span>
              </div>
              <h2
                className="text-lg sm:text-xl font-bold text-white tracking-tight"
                style={{ fontFamily: "'Plus Jakarta Sans', sans-serif" }}
              >
                What&apos;s New in {effectiveVersion}
              </h2>
            </div>

            <ul className="space-y-2.5">
              {whatsNewLines.map((line, i) => (
                <li key={i} className="flex items-start gap-2.5 text-xs sm:text-sm text-neutral-200 leading-relaxed">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span>{line}</span>
                </li>
              ))}
            </ul>

            <div className="pt-3 border-t border-white/10 flex flex-wrap items-center justify-between gap-3 text-xs text-neutral-400">
              <span>Direct Android APK &amp; Installable Web App</span>
              <a
                href={OFFICIAL_TELEGRAM_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="text-cyan-300 hover:underline font-semibold flex items-center gap-1"
              >
                <span>Telegram Channel</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          </div>

          <div
            id="about-app"
            className="lg:col-span-5 bg-white/[0.035] border border-white/10 rounded-3xl p-6 sm:p-7 flex flex-col justify-between space-y-5"
          >
            <div>
              <div className="flex items-center gap-2 text-xs font-semibold text-cyan-400">
                <Info className="w-4 h-4" />
                <span>Release Details</span>
              </div>
              <h2
                className="text-lg sm:text-xl font-bold text-white tracking-tight mt-1"
                style={{ fontFamily: "'Plus Jakarta Sans', sans-serif" }}
              >
                Package Information
              </h2>
            </div>

            <div className="grid grid-cols-2 gap-3 font-mono tabular-nums">
              <div className="p-3 rounded-2xl bg-white/[0.03] border border-white/10">
                <span className="text-[10px] text-neutral-400 font-sans block">Publisher</span>
                <span className="text-xs font-bold text-white truncate block mt-0.5">
                  {config.developer || 'AniVora Studios'}
                </span>
              </div>
              <div className="p-3 rounded-2xl bg-white/[0.03] border border-white/10">
                <span className="text-[10px] text-neutral-400 font-sans block">Version</span>
                <span className="text-xs font-bold text-emerald-400 block mt-0.5">{effectiveVersion}</span>
              </div>
              <div className="p-3 rounded-2xl bg-white/[0.03] border border-white/10">
                <span className="text-[10px] text-neutral-400 font-sans block">Package Size</span>
                <span className="text-xs font-bold text-cyan-300 block mt-0.5">{effectiveFileSize}</span>
              </div>
              <div className="p-3 rounded-2xl bg-white/[0.03] border border-white/10">
                <span className="text-[10px] text-neutral-400 font-sans block">Compatibility</span>
                <span className="text-xs font-bold text-white block mt-0.5">
                  {config.requiresAndroid || 'Android 8.0+'}
                </span>
              </div>
            </div>

            <div className="p-3.5 rounded-2xl bg-white/[0.03] border border-white/10 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <span className="text-[10px] text-neutral-400 block">Release Status</span>
                <span className="text-xs font-semibold text-white truncate block">
                  {hasUploadedBinary
                    ? `Verified Direct APK Ready (${effectiveFileName})`
                    : 'Web App Active · Telegram Mirror Live'}
                </span>
              </div>
              <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0" />
            </div>
          </div>
        </section>

        {/* 7. 3-STEP ANDROID INSTALL GUIDE */}
        <section id="install-guide" className="bg-white/[0.035] border border-white/10 rounded-3xl p-6 sm:p-8 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <div className="inline-flex items-center gap-2 text-xs font-semibold text-cyan-400">
                <Smartphone className="w-4 h-4" />
                <span>Android Setup</span>
              </div>
              <h2
                className="text-lg sm:text-xl font-bold text-white tracking-tight mt-1"
                style={{ fontFamily: "'Plus Jakarta Sans', sans-serif" }}
              >
                How to Install AniVora on Android
              </h2>
            </div>
            <span className="text-xs font-mono text-emerald-400">Package ID: com.anivora.app</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {[
              {
                step: 'STEP 01',
                title: 'Download the APK Package',
                desc: `Tap "Download AniVora APK" above to save ${effectiveFileName} (${effectiveVersion}) directly to your device Downloads folder.`,
              },
              {
                step: 'STEP 02',
                title: 'Allow Package Installer',
                desc: 'Open the saved .apk file and tap Install. If Android asks, allow installs from your browser once.',
              },
              {
                step: 'STEP 03',
                title: 'Sign In or Watch Instantly',
                desc: 'Launch AniVora to stream Movies, Anime, and 24/7 Live TV with synced Watchlist and multi-server controls.',
              },
            ].map((st) => (
              <div key={st.step} className="p-4 sm:p-5 rounded-2xl bg-white/[0.03] border border-white/10 space-y-2">
                <span className="text-[11px] font-mono font-bold text-rose-400">{st.step}</span>
                <h3 className="text-sm font-bold text-white">{st.title}</h3>
                <p className="text-xs text-neutral-400 leading-relaxed">{st.desc}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Subtle Footer */}
        <footer className="pt-6 border-t border-white/10 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-neutral-500">
          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 font-mono">
            <span className="text-neutral-300 font-semibold">AniVora</span>
            <span aria-hidden="true">·</span>
            <span>{effectiveVersion}</span>
            <span aria-hidden="true">·</span>
            <span>{effectiveUpdatedLabel}</span>
          </div>

          <div className="flex items-center gap-4">
            <a href="#catalog-showcase" className="hover:text-neutral-300 transition-colors">
              Showcase
            </a>
            <a href="#previews" className="hover:text-neutral-300 transition-colors">
              Previews
            </a>
            <a href="#install-guide" className="hover:text-neutral-300 transition-colors">
              Install Guide
            </a>
          </div>
        </footer>
      </main>

      {/* FULL-SCREEN INTERACTIVE SCREENSHOT ZOOM LIGHTBOX MODAL */}
      {lightboxIndex !== null && PREVIEW_CARDS[lightboxIndex] && (
        <div
          className="fixed inset-0 z-[200] bg-black/90 backdrop-blur-xl flex items-center justify-center p-4"
          onClick={() => setLightboxIndex(null)}
        >
          <div
            className="relative w-full max-w-md bg-[#0b0c14] border border-white/20 rounded-3xl p-4 sm:p-5 shadow-2xl flex flex-col gap-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <span className="text-[10px] font-mono font-bold text-rose-400 block">
                  {PREVIEW_CARDS[lightboxIndex].tag}
                </span>
                <h3 className="text-sm sm:text-base font-bold text-white">
                  {PREVIEW_CARDS[lightboxIndex].title}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setLightboxIndex(null)}
                className="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="relative w-full max-w-[290px] aspect-[9/16] mx-auto rounded-2xl overflow-hidden border border-white/20 bg-[#06060b] shadow-2xl">
              {config.screenshots?.[lightboxIndex]?.trim() && !failedImages[lightboxIndex] ? (
                <img
                  src={config.screenshots[lightboxIndex].trim()}
                  alt={PREVIEW_CARDS[lightboxIndex].title}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              ) : (
                renderBuiltInPhoneScreen(PREVIEW_CARDS[lightboxIndex].mockType)
              )}
            </div>

            <p className="text-xs text-neutral-300 text-center leading-relaxed">
              {PREVIEW_CARDS[lightboxIndex].subtitle}
            </p>

            <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/10">
              <button
                type="button"
                onClick={() =>
                  setLightboxIndex((lightboxIndex - 1 + PREVIEW_CARDS.length) % PREVIEW_CARDS.length)
                }
                className="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-semibold text-white flex items-center gap-1 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" /> Prev
              </button>

              <button
                type="button"
                onClick={() => void handleDownloadApk()}
                className="flex-1 py-2.5 px-4 rounded-xl bg-gradient-to-r from-[#ff1744] to-[#9333ea] text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{hasUploadedBinary ? `Download (${effectiveFileSize})` : 'Get App'}</span>
              </button>

              <button
                type="button"
                onClick={() => setLightboxIndex((lightboxIndex + 1) % PREVIEW_CARDS.length)}
                className="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-semibold text-white flex items-center gap-1 cursor-pointer"
              >
                Next <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* STICKY FLOATING BOTTOM DOWNLOAD BAR (Compact <=15% Mobile Height) */}
      {showStickyBar && (
        <div className="fixed inset-x-0 bottom-0 z-40 p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] pointer-events-none">
          <div className="max-w-3xl mx-auto px-4 py-2.5 rounded-2xl bg-[#0b0a14]/95 backdrop-blur-2xl border border-white/15 shadow-2xl flex items-center justify-between gap-3 pointer-events-auto">
            <div className="flex items-center gap-3 min-w-0">
              <AniVoraNeonEmblem size="sm" customLogoUrl={config.logoUrl} />
              <div className="min-w-0">
                <p className="text-xs sm:text-sm font-bold text-white truncate">AniVora Official App</p>
                <p className="text-[11px] font-mono text-emerald-400 truncate">
                  {effectiveVersion} · {effectiveFileSize}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleDownloadApk()}
              className="min-h-[38px] px-4 py-2 rounded-xl bg-gradient-to-r from-[#ff1744] via-[#e50914] to-[#9333ea] hover:brightness-110 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download APK</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

interface DownloadPageControlModalProps {
  isOpen: boolean;
  onClose: () => void;
  onShowToast?: (msg: string) => void;
}

export const DownloadPageControlModal: React.FC<DownloadPageControlModalProps> = ({
  isOpen,
  onClose,
  onShowToast,
}) => {
  const [form, setForm] = useState<DownloadPageConfig>(() => loadDownloadPageConfig());
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [activeTab, setActiveTab] = useState<'apk-release' | 'portal-config'>('apk-release');

  useEffect(() => {
    if (isOpen) {
      setForm(loadDownloadPageConfig());
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const downloadPageUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/?page=download` : '/?page=download';

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const saved = await saveDownloadPageConfig(form);
      setForm(saved);
      onShowToast?.('Download Page branding & preview configuration saved.');
    } finally {
      setSaving(false);
    }
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(downloadPageUrl);
      setCopied(true);
      onShowToast?.('Download Page link copied.');
      setTimeout(() => setCopied(false), 2500);
    } catch {
      onShowToast?.('Copy link: ' + downloadPageUrl);
    }
  };

  const updateScreenshot = (index: 0 | 1 | 2 | 3, value: string) => {
    const next: [string, string, string, string] = [...form.screenshots] as [
      string,
      string,
      string,
      string,
    ];
    next[index] = value;
    setForm({ ...form, screenshots: next });
  };

  return (
    <div
      className="fixed inset-0 z-[220] bg-black/85 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl bg-[#080911] border border-cyan-500/40 rounded-3xl p-5 sm:p-6 shadow-[0_0_40px_rgba(6,182,212,0.2)] text-white space-y-4 my-auto max-h-[92dvh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between pb-3 border-b border-white/10">
          <div className="flex items-center gap-2.5">
            <AniVoraNeonEmblem size="sm" customLogoUrl={form.logoUrl} />
            <div>
              <h3 className="text-sm sm:text-base font-black text-white uppercase tracking-wide">
                Download Portal &amp; APK Release Control
              </h3>
              <p className="text-[10px] text-emerald-400 font-mono flex items-center gap-1">
                <Lock className="w-3 h-3" />{' '}
                {hasLiveFirebaseMasterAdmin()
                  ? `Verified Admin · ${auth.currentUser?.email || 'Master Admin'}`
                  : 'Verify Firebase Admin Session Below to Upload APK'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-xl bg-white/5 hover:bg-white/10 flex items-center justify-center text-neutral-400 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Shareable Link Box */}
        <div className="p-3.5 rounded-2xl bg-[#0e111d] border border-emerald-500/35 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-bold text-emerald-300 uppercase tracking-wider">
              Standalone Download Portal Link
            </span>
            <button
              type="button"
              onClick={() => {
                try {
                  window.history.pushState(null, '', '/?page=download');
                } catch {
                  // ignore
                }
                window.dispatchEvent(new CustomEvent('anivora-open-download-portal'));
              }}
              className="text-[11px] font-bold text-cyan-300 hover:text-white flex items-center gap-1 cursor-pointer"
            >
              <span>Preview Page</span>
              <ArrowUpRight className="w-3 h-3" />
            </button>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="text"
              readOnly
              value={downloadPageUrl}
              onClick={() => {
                try {
                  window.history.pushState(null, '', '/?page=download');
                } catch {
                  // ignore
                }
                window.dispatchEvent(new CustomEvent('anivora-open-download-portal'));
              }}
              title="Tap to open Standalone Download Portal"
              className="flex-1 bg-black/60 border border-white/10 hover:border-cyan-400/50 rounded-xl px-3 py-2 text-xs font-mono text-neutral-200 outline-none cursor-pointer transition"
            />
            <button
              type="button"
              onClick={() => void handleCopyLink()}
              className="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black text-xs font-black flex items-center gap-1.5 shrink-0 cursor-pointer transition"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copied!' : 'Copy Link'}</span>
            </button>
          </div>
        </div>

        {/* Tab Switcher */}
        <div className="grid grid-cols-2 gap-2 p-1 rounded-2xl bg-white/[0.04] border border-white/10">
          <button
            type="button"
            onClick={() => setActiveTab('apk-release')}
            className={`min-h-[38px] px-3 py-2 rounded-xl text-xs font-black cursor-pointer transition ${
              activeTab === 'apk-release'
                ? 'bg-gradient-to-r from-[#ff1744] to-[#9333ea] text-white shadow'
                : 'text-neutral-300 hover:text-white'
            }`}
          >
            APK File Upload Manager
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('portal-config')}
            className={`min-h-[38px] px-3 py-2 rounded-xl text-xs font-black cursor-pointer transition ${
              activeTab === 'portal-config'
                ? 'bg-cyan-500 text-black shadow'
                : 'text-neutral-300 hover:text-white'
            }`}
          >
            Portal Branding &amp; Previews
          </button>
        </div>

        {activeTab === 'apk-release' ? (
          <ApkReleaseManagerPanel onShowToast={onShowToast} />
        ) : (
          <form onSubmit={handleSave} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-neutral-300 mb-1">
                  Fallback External APK URL (Optional)
                </label>
                <input
                  type="text"
                  value={form.apkDownloadUrl}
                  onChange={(e) => setForm({ ...form, apkDownloadUrl: e.target.value })}
                  placeholder="https://..."
                  className="w-full bg-[#10121d] border border-white/15 rounded-xl px-3 py-2 text-xs text-white focus:border-cyan-400 outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-neutral-300 mb-1">
                  Custom App Logo URL (Optional)
                </label>
                <input
                  type="text"
                  value={form.logoUrl || ''}
                  onChange={(e) => setForm({ ...form, logoUrl: e.target.value })}
                  placeholder="Leave blank for AniVora Emblem"
                  className="w-full bg-[#10121d] border border-white/15 rounded-xl px-3 py-2 text-xs text-white focus:border-cyan-400 outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div>
                <label className="block text-[11px] font-bold text-neutral-300 mb-1">Version</label>
                <input
                  type="text"
                  value={form.version}
                  onChange={(e) => setForm({ ...form, version: e.target.value })}
                  placeholder="3.6.0"
                  className="w-full bg-[#10121d] border border-white/15 rounded-xl px-3 py-2 text-xs text-white focus:border-cyan-400 outline-none"
                  required
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-neutral-300 mb-1">File Size</label>
                <input
                  type="text"
                  value={form.appSize}
                  onChange={(e) => setForm({ ...form, appSize: e.target.value })}
                  placeholder="14.2 MB"
                  className="w-full bg-[#10121d] border border-white/15 rounded-xl px-3 py-2 text-xs text-white focus:border-cyan-400 outline-none"
                  required
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-neutral-300 mb-1">Publisher</label>
                <input
                  type="text"
                  value={form.developer || ''}
                  onChange={(e) => setForm({ ...form, developer: e.target.value })}
                  placeholder="AniVora Studios"
                  className="w-full bg-[#10121d] border border-white/15 rounded-xl px-3 py-2 text-xs text-white focus:border-cyan-400 outline-none"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-neutral-300 mb-1">Requires OS</label>
                <input
                  type="text"
                  value={form.requiresAndroid || ''}
                  onChange={(e) => setForm({ ...form, requiresAndroid: e.target.value })}
                  placeholder="Android 8.0+"
                  className="w-full bg-[#10121d] border border-white/15 rounded-xl px-3 py-2 text-xs text-white focus:border-cyan-400 outline-none"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-neutral-300 mb-1">
                What&apos;s New Changelog (One line per bullet)
              </label>
              <textarea
                rows={3}
                value={form.whatsNew || ''}
                onChange={(e) => setForm({ ...form, whatsNew: e.target.value })}
                placeholder={DEFAULT_WHATS_NEW}
                className="w-full bg-[#10121d] border border-white/15 rounded-xl px-3 py-2 text-xs text-white focus:border-cyan-400 outline-none"
              />
            </div>

            <div className="space-y-1.5 pt-1">
              <label className="block text-[11px] font-bold text-neutral-300">
                Custom Preview Screenshot URLs (Optional — Defaults to Real App Poster Views)
              </label>
              {(
                [
                  'Preview 1 (Movies Hub) URL',
                  'Preview 2 (Anime & Series) URL',
                  'Preview 3 (24/7 Live TV) URL',
                  'Preview 4 (Cinema Player HUD) URL',
                ] as const
              ).map((placeholderText, idx) => (
                <input
                  key={placeholderText}
                  type="text"
                  value={form.screenshots[idx] || ''}
                  onChange={(e) => updateScreenshot(idx as 0 | 1 | 2 | 3, e.target.value)}
                  placeholder={placeholderText}
                  className="w-full bg-[#10121d] border border-white/10 rounded-xl px-3 py-1.5 text-xs text-white focus:border-cyan-400 outline-none"
                />
              ))}
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-white/10">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-bold text-neutral-300 cursor-pointer"
              >
                Close
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-emerald-500 hover:from-cyan-400 hover:to-emerald-400 text-black text-xs font-black cursor-pointer shadow-[0_0_20px_rgba(6,182,212,0.3)]"
              >
                {saving ? 'Saving...' : 'Save Download Config'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
