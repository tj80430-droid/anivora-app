import { useState, useEffect, useCallback, useMemo, useRef, Suspense, lazy, startTransition } from 'react';
import {
  Splash,
  hasCompletedProfilePickerForUser,
  markProfilePickerCompletedForUser,
} from './components/Splash';
import { AuthModal } from './components/AuthModal';
import { BottomNav, TabType } from './components/BottomNav';
import { HomeView } from './components/HomeView';
import { CompactGlassLoader } from './components/CompactGlassLoader';
import { InfinityLoader } from './components/InfinityLoader';
import { AdaptiveSuspenseFallback, NetworkStatusOverlay } from './components/NetworkAdaptiveLoader';
import { subscribeNetworkReconnect } from './hooks/useNetworkStatus';
import { initTactileTouchFeedback } from './utils/tactileTouch';

import {
  auth,
  db,
  invalidateUserDocCache,
  isFirestorePermissionError,
  isFirestoreQuotaError,
  isFirestoreUsersQuotaPaused,
  markFirestoreUsersQuotaExceeded,
  readUserDocSafe,
  testFirestoreServerConnection,
} from './firebase';
import { onAuthStateChanged, signOut, User as FirebaseUser } from 'firebase/auth';
import {
  clearGoogleRedirectPendingMarkers,
  consumePendingGoogleRedirectResultOnce,
  getPendingGoogleRedirectTimestamp,
  GOOGLE_REDIRECT_PENDING_KEY,
  isCapacitorNativePlatform,
  prewarmNativeGoogleAuth,
  resetAllGoogleAuthState,
  signOutGoogleNativeIfNeeded,
} from './utils/nativeGoogleAuth';
import { collection, deleteDoc, doc, getDoc, getDocs, increment, onSnapshot, serverTimestamp, setDoc } from 'firebase/firestore';
import {
  isMasterAdminBypassActive,
  useMaintenanceMode,
} from './services/maintenanceModeService';
import {
  DEFAULT_APP_LOCK_MESSAGE,
  DEFAULT_APP_LOCK_TELEGRAM_URL,
  DEFAULT_APP_LOCK_TITLE,
  useAppLockConfig,
} from './services/appLockService';
import {
  isExcludedBiggBossItem,
  isInternetArchiveAutoPostItem,
  useBlockedMovieIds,
  useBlockedMovieTmdbIds,
} from './services/blockedMoviesService';
import { Anime, Episode, UserProfile } from './types';
import {
  getAnimeCatalog,
  getImmediateLocalAdminItems,
  getUserWatchlist,
  toggleWatchlistItem,
  subscribeToCatalogRealtime,
  migrateAndCleanClientCatalogCaches,
  readDeletedIds,
  purgeEmptyPosterDocsFromFirestore,
  getEpisodesForAnime,
  sanitizeVideoStream,
  hasPlayableDirectStream,
  isEmptyPosterOrSeedDoc,
  consolidateOggySeriesAndEpisodes,
  syncAndLockCatalogToFirestore,
} from './services/firestoreService';
import {
  enrichCatalogWithTmdbPosters,
} from './services/tmdbService';
import {
  fetchYoutubePlaylistEpisodes,
  deduplicateAnimeList,
  loadPermanentVault,
  clearPermanentVault,
  removeItemFromPermanentVault,
  saveItemsToPermanentVault,
  mergeAnimeVaultLists,
  sortEpisodesAscending,
} from './services/youtubeService';
import {
  getCachedExpandedMoviesCatalog,
  loadExpandedMoviesCatalog,
  subscribeExpandedCatalogUpdates,
} from './services/expandedCatalogService';
import {
  clearUserSessionBackup,
  consumePendingLoginAvatarSelection,
  getSavedAccountProfileOverride,
  hydrateAccountProfileOverrides,
  hydrateUserSessionBackup,
  isDefaultAnivoraAvatarUrl,
  isPlainLetterOrSystemAvatar,
  peekPendingLoginAvatarSelection,
  persistUserSessionBackup,
  resolveEffectiveAccountAvatar,
  saveAccountProfileOverride,
} from './utils/avatar';
import {
  useAppNotifications,
  AppNotificationPayload,
  ensureServiceWorkerReady,
  showSystemNotificationBanner,
  loadAutoPilotConfig,
  saveAutoPilotConfig,
  pickFeaturedVaultItemForNotification,
  syncAutoPilotWithServiceWorker,
  openExternalTelegramLink,
} from './hooks/useAppNotifications';
import {
  detectCurrentUserLoginMethod,
  recordUserActivityLog,
  syncRegisteredUserSession,
  updateUserActivity,
} from './services/analyticsService';
import {
  initGuestUserTracker,
  registerOrHeartbeatGuestUser,
} from './services/guestTrackingService';
import {
  recordUniqueAppInstall,
  recordApkDownloadClick,
} from './services/appInstallTrackingService';
import { triggerDirectApkDownload } from './services/apkReleaseService';
import {
  cacheVerifiedFirebaseEmail,
  clearAdminSessionState,
  fetchAdminSetupStatus,
  isCurrentUserVerifiedAdmin,
  isVerifiedOwnerEmail,
  OPEN_ADMIN_AFTER_REDIRECT_KEY,
  persistVerifiedAdminSession,
  resolveAccountDisplayName,
  resolveFirebaseUserEmail,
  subscribeAdminStatus,
  VERIFIED_OWNER_EMAIL,
  VERIFIED_OWNER_UID,
  verifyMasterAdminSession,
} from './services/adminAuthService';
import {
  applyCmsBrandingToDocument,
  bindEmailToDevice,
  checkDeviceEmailBinding,
  evaluateInterstitialAdTrigger,
  getOrCreateDeviceGuestIdentity,
  getOrCreateDeviceId,
  getOrCreateDeviceProfile,
  getTimedAdGateUnlockStatus,
  getVerificationStorageScopeKey,
  hydrateDeviceEmailBinding,
  hydrateDevicePassFromFirestore,
  hydrateTimedAdGateFromFirestore,
  initPersistentDeviceIdentity,
  isGuestEmail,
  OFFICIAL_TELEGRAM_LINK,
  openExternalAdTab,
  getVerificationGateEnabled,
  recordEmailAccountSeenOnDevice,
  resetInterstitialSessionCounters,
  revokeGuestSessionPass,
  useCmsRemoteConfigLoaded,
  useCmsSiteConfig,
} from './services/cmsConfigService';
import { AniVoraEmblem } from './components/AniVoraEmblem';
import { ErrorBoundary } from './components/ErrorBoundary';
import { TimedAdGateModal } from './components/TimedAdGateModal';
import { InterstitialAdModal } from './components/InterstitialAdModal';
import { ExitConfirmModal } from './components/ExitConfirmModal';
import { CastToTvModal } from './components/CastToTvModal';
import {
  DEFAULT_MAINTENANCE_MESSAGE,
  useAppConfigStatus,
} from './services/appConfigStatusService';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { Download, Lock, RefreshCw, Wrench, Send, ShieldCheck, Sparkles } from 'lucide-react';
import { normalizeMembershipTier } from './services/adminMembershipService';
import { I18nProvider, useI18n } from './i18n/I18nContext';
import { pingRenderKeepAlive, prewarmStreamUrl } from './utils/streamBufferEngine';
import { pruneHeavyLocalStorageCaches } from './services/googleDriveAssetService';
import { exitFullscreenAndUnlock, isFullscreenActive } from './utils/fullscreenLandscape';
import { initSpatialTvNavigation } from './utils/spatialNavigationEngine';

function isDynamicImportError(err: unknown): boolean {
  const msg = String((err as { message?: unknown })?.message ?? err ?? '').toLowerCase();
  return (
    msg.includes('failed to fetch dynamically imported module') ||
    msg.includes('error loading dynamically imported module') ||
    msg.includes('importing a module script failed') ||
    msg.includes('chunkloaderror') ||
    msg.includes('loading chunk')
  );
}

function lazyWithRetry<T extends React.ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
  moduleName: string
) {
  return lazy(async () => {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const mod = await importer();
        try {
          sessionStorage.removeItem(`anivora_lazy_reload:${moduleName}`);
        } catch {
          // ignore storage errors
        }
        return mod;
      } catch (err) {
        lastError = err;
        if (!isDynamicImportError(err) || attempt === 2) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)));
      }
    }

    if (
      typeof window !== 'undefined' &&
      !isCapacitorNativePlatform() &&
      isDynamicImportError(lastError)
    ) {
      try {
        const reloadKey = `anivora_lazy_reload:${moduleName}`;
        const lastReloadAt = Number(sessionStorage.getItem(reloadKey) || '0');
        if (!lastReloadAt || Date.now() - lastReloadAt > 15000) {
          sessionStorage.setItem(reloadKey, String(Date.now()));
          window.location.reload();
          return new Promise<{ default: T }>(() => {});
        }
      } catch {
        // ignore storage errors
      }
    }

    throw lastError;
  });
}

const SearchView = lazyWithRetry(
  () => import('./components/SearchView').then((m) => ({ default: m.SearchView })),
  'SearchView'
);
const HubView = lazyWithRetry(
  () => import('./components/HubView').then((m) => ({ default: m.HubView })),
  'HubView'
);
const WatchlistView = lazyWithRetry(
  () => import('./components/WatchlistView').then((m) => ({ default: m.WatchlistView })),
  'WatchlistView'
);
const ProfileView = lazyWithRetry(
  () => import('./components/ProfileView').then((m) => ({ default: m.ProfileView })),
  'ProfileView'
);
const AnimeDetailsModal = lazyWithRetry(
  () => import('./components/AnimeDetailsModal').then((m) => ({ default: m.AnimeDetailsModal })),
  'AnimeDetailsModal'
);
const PlatformFullScreenView = lazyWithRetry(
  () => import('./components/PlatformFullScreenView').then((m) => ({ default: m.PlatformFullScreenView })),
  'PlatformFullScreenView'
);
const SpotifyMusicView = lazyWithRetry(
  () => import('./components/SpotifyMusicView').then((m) => ({ default: m.SpotifyMusicView })),
  'SpotifyMusicView'
);
const VideoPlayer = lazyWithRetry(
  () => import('./components/VideoPlayer').then((m) => ({ default: m.VideoPlayer })),
  'VideoPlayer'
);
// Admin panel code is only loaded in the admin project (see build flag).
const IS_ADMIN_BUILD = false;
const NoAdminComponent = (): null => null;
const AdminPanel = (IS_ADMIN_BUILD ? lazyWithRetry(() => import('./components/AdminPanel').then((m) => ({ default: m.AdminPanel })), 'AdminPanel') : NoAdminComponent) as any;
const AdminLogin = (IS_ADMIN_BUILD ? lazyWithRetry(() => import('./components/AdminLogin'), 'AdminLogin') : NoAdminComponent) as any;
const AccessDeniedScreen = lazyWithRetry(
  () => import('./components/AccessDeniedScreen').then((m) => ({ default: m.AccessDeniedScreen })),
  'AccessDeniedScreen'
);
const MasterAdminSetup = (IS_ADMIN_BUILD ? lazyWithRetry(() => import('./components/MasterAdminSetup').then((m) => ({ default: m.MasterAdminSetup })), 'MasterAdminSetup') : NoAdminComponent) as any;
const AppDownloadPage = lazyWithRetry(
  () => import('./components/AppDownloadPage').then((m) => ({ default: m.AppDownloadPage })),
  'AppDownloadPage'
);

const ModalSuspenseFallback = () => {
  return <CompactGlassLoader mode="modal" />;
};

type ProtectedRouteMode = 'none' | 'admin' | 'owner-setup' | 'download';

function detectProtectedRoute(): ProtectedRouteMode {
  if (typeof window === 'undefined') return 'none';
  const pathname = window.location.pathname.toLowerCase();
  const hash = window.location.hash.toLowerCase();
  const params = new URLSearchParams(window.location.search);

  if (
    params.get('page')?.toLowerCase() === 'download' ||
    pathname === '/download' ||
    pathname.startsWith('/download/') ||
    hash === '#download'
  ) {
    return 'download';
  }

  if (
    pathname === '/owner-setup' ||
    pathname.startsWith('/owner-setup/') ||
    params.get('setup') === 'owner' ||
    hash === '#owner-setup'
  ) {
    return 'owner-setup';
  }

  const appMode = String(
    (import.meta as unknown as { env?: Record<string, string | undefined> })?.env?.VITE_APP_MODE || ''
  )
    .trim()
    .toLowerCase();

  if (
    IS_ADMIN_BUILD &&
    (appMode === 'admin' ||
      pathname === '/admin' ||
      pathname.startsWith('/admin/') ||
      hash === '#admin' ||
      hash.startsWith('#/admin') ||
      params.has('admin'))
  ) {
    return 'admin';
  }

  return 'none';
}

function clearProtectedRouteUrl() {
  if (typeof window === 'undefined') return;
  if (detectProtectedRoute() !== 'none') {
    window.history.replaceState(null, '', '/');
  }
}

function loadSavedUserProfile(): UserProfile | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem('anivora_user');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && typeof parsed.uid === 'string') {
        const uidStr = parsed.uid.trim();
        const emailStr = typeof parsed.email === 'string' ? parsed.email.trim().toLowerCase() : '';
        if (emailStr === VERIFIED_OWNER_EMAIL) {
          const ownerOverride = getSavedAccountProfileOverride(uidStr, VERIFIED_OWNER_EMAIL);
          const ownerAvatar = resolveEffectiveAccountAvatar({
            uid: uidStr,
            email: VERIFIED_OWNER_EMAIL,
            localAvatar: (parsed as UserProfile).avatar,
            localAvatarUrl: (parsed as UserProfile).avatarUrl,
            localAvatarId: (parsed as UserProfile).avatarId,
          });
          const normalizedOwner: UserProfile = {
            ...(parsed as UserProfile),
            email: VERIFIED_OWNER_EMAIL,
            username: resolveAccountDisplayName(
              ownerOverride?.username || (parsed as UserProfile).username,
              VERIFIED_OWNER_EMAIL
            ),
            avatar: ownerAvatar.avatar,
            avatarUrl: ownerAvatar.avatarUrl,
            avatarId: ownerAvatar.avatarId,
            role: 'user',
          };
          return normalizedOwner;
        }
        if (uidStr.startsWith('guest_') || isGuestEmail(emailStr)) {
          const { guestUid, guestEmail } = getOrCreateDeviceGuestIdentity();
          const guestAvatar = resolveEffectiveAccountAvatar({
            uid: guestUid,
            email: guestEmail,
            localAvatar: (parsed as UserProfile).avatar,
            localAvatarUrl: (parsed as UserProfile).avatarUrl,
            localAvatarId: (parsed as UserProfile).avatarId,
          });
          if (parsed.uid !== guestUid || parsed.email !== guestEmail) {
            const upgraded: UserProfile = {
              ...(parsed as UserProfile),
              uid: guestUid,
              email: guestEmail,
              avatar: guestAvatar.avatar,
              avatarUrl: guestAvatar.avatarUrl,
              avatarId: guestAvatar.avatarId,
            };
            persistUserSessionBackup(upgraded);
            return upgraded;
          }
        }
        const savedAvatar = resolveEffectiveAccountAvatar({
          uid: uidStr,
          email: emailStr,
          localAvatar: (parsed as UserProfile).avatar,
          localAvatarUrl: (parsed as UserProfile).avatarUrl,
          localAvatarId: (parsed as UserProfile).avatarId,
        });
        return {
          ...(parsed as UserProfile),
          avatar: savedAvatar.avatar,
          avatarUrl: savedAvatar.avatarUrl,
          avatarId: savedAvatar.avatarId,
        };
      }
    }
  } catch {
    // ignore corrupt storage
  }
  return null;
}

const ACTIVE_TAB_SESSION_KEY = 'anivora_active_tab_v1';
const TAB_SCROLLS_SESSION_KEY = 'anivora_tab_scrolls_v1';
const VALID_TABS: TabType[] = ['home', 'search', 'hub', 'watchlist', 'profile'];

function loadSavedActiveTab(): TabType {
  if (typeof window === 'undefined') return 'home';
  try {
    const raw = sessionStorage.getItem(ACTIVE_TAB_SESSION_KEY) as TabType | null;
    if (raw && VALID_TABS.includes(raw)) return raw;
  } catch {
    // ignore storage errors
  }
  return 'home';
}

function loadSavedTabScrolls(): Record<TabType, number> {
  const defaults: Record<TabType, number> = { home: 0, search: 0, hub: 0, watchlist: 0, profile: 0 };
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = sessionStorage.getItem(TAB_SCROLLS_SESSION_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return defaults;
    for (const t of VALID_TABS) {
      const val = Number((parsed as any)[t]);
      if (Number.isFinite(val) && val >= 0) {
        defaults[t] = val;
      }
    }
  } catch {
    // ignore storage errors
  }
  return defaults;
}

// Cold-boot Splash guard: ensures SplashScreen runs once on every app open / page reload
// and NEVER re-triggers on VideoPlayer mount, landscape rotation, fullscreen toggle, or stream reconnect.
let hasCompletedColdBootSplash = false;

function shouldShowInitialColdBootSplash(): boolean {
  if (hasCompletedColdBootSplash) return false;
  if (typeof window === 'undefined') return false;
  try {
    if (window.location.search.includes('nosplash=1')) {
      hasCompletedColdBootSplash = true;
      return false;
    }
  } catch {
    // ignore storage errors
  }
  return true;
}

function AppContent() {
  const { t } = useI18n();
  const hasShownSplashRef = useRef<boolean>(!shouldShowInitialColdBootSplash());
  const [showSplash, setShowSplash] = useState<boolean>(() => !hasShownSplashRef.current);
  const showSplashRef = useRef<boolean>(showSplash);
  showSplashRef.current = showSplash;
  const [splashExiting, setSplashExiting] = useState<boolean>(() => hasShownSplashRef.current);
  const [splashNetworkConfirmed, setSplashNetworkConfirmed] = useState<boolean>(() => hasShownSplashRef.current);
  const [splashMountBehindReady, setSplashMountBehindReady] = useState<boolean>(() => hasShownSplashRef.current);
  const [showPostLoginProfilePicker, setShowPostLoginProfilePicker] = useState<boolean>(false);
  const profilePickerSessionDoneRef = useRef<boolean>(false);
  const handleSplashNetworkConfirmed = useCallback(() => {
    setSplashNetworkConfirmed(true);
  }, []);
  const handleSplashReadyToMountBehind = useCallback(() => {
    startTransition(() => {
      setSplashMountBehindReady(true);
    });
  }, []);
  const handleSplashExitStart = useCallback(() => {
    startTransition(() => {
      setSplashMountBehindReady(true);
    });
    setSplashExiting(true);
  }, []);
  const handleFinishSplash = useCallback(() => {
    hasCompletedColdBootSplash = true;
    hasShownSplashRef.current = true;
    showSplashRef.current = false;
    setSplashMountBehindReady(true);
    setSplashNetworkConfirmed(true);
    setSplashExiting(true);
    setShowSplash(false);
  }, []);
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(() => loadSavedUserProfile());
  const [authChecking, setAuthChecking] = useState<boolean>(true);
  const [firebaseAuthReady, setFirebaseAuthReady] = useState<boolean>(false);

  const [isMasterAdmin, setIsMasterAdmin] = useState<boolean>(() =>
    isCurrentUserVerifiedAdmin(auth.currentUser)
  );
  const [adminSetupComplete, setAdminSetupComplete] = useState(true);
  const [adminAccessReason, setAdminAccessReason] = useState<string | undefined>(undefined);
  const [adminVerifyChecking, setAdminVerifyChecking] = useState<boolean>(
    () => !isCurrentUserVerifiedAdmin(auth.currentUser)
  );
  const [routeMode, setRouteMode] = useState<ProtectedRouteMode>(() => detectProtectedRoute());
  const [showOwnerSetup, setShowOwnerSetup] = useState(false);

  const [currentTab, setCurrentTab] = useState<TabType>(() => loadSavedActiveTab());
  const [renderedTab, setRenderedTab] = useState<TabType>(() => currentTab);
  const [mountedTabs, setMountedTabs] = useState<Record<TabType, boolean>>(() => ({
    home: true,
    search: currentTab === 'search',
    hub: currentTab === 'hub',
    watchlist: currentTab === 'watchlist',
    profile: currentTab === 'profile',
  }));
  const mountedTabsRef = useRef(mountedTabs);
  mountedTabsRef.current = mountedTabs;
  const [animeList, setAnimeList] = useState<Anime[]>(() => {
    const localAdmin = getImmediateLocalAdminItems();
    const vaultItems = loadPermanentVault().allItems || [];
    const expandedCached = getCachedExpandedMoviesCatalog().slice(0, 60);
    return deduplicateAnimeList([...localAdmin, ...vaultItems, ...expandedCached]);
  });
  const [catalogNotice, setCatalogNotice] = useState<string | null>(null);
  const [selectedAnime, setSelectedAnime] = useState<Anime | null>(null);
  const [playingEpisode, setPlayingEpisode] = useState<Episode | null>(null);
  const [pendingClickAdEpisode, setPendingClickAdEpisode] = useState<{
    episode: Episode;
    title: string;
    sponsorUrl: string;
  } | null>(null);
  const [modalScrollRestore, setModalScrollRestore] = useState<{ animeId: string; top: number } | null>(null);
  const [watchlistIds, setWatchlistIds] = useState<string[]>([]);
  const [showAdmin, setShowAdmin] = useState(false);
  const [showAdminReauth, setShowAdminReauth] = useState(false);
  const animeListRef = useRef<Anime[]>(animeList);
  animeListRef.current = animeList;
  const showAdminRef = useRef<boolean>(showAdmin);
  showAdminRef.current = showAdmin;
  const appOpenLoggedRef = useRef(false);
  const lastGateBlockedLogAtRef = useRef(0);
  const sessionActivatedAtRef = useRef<number>(Date.now());
  const [activeUserBlocked, setActiveUserBlocked] = useState<{ blocked: boolean; reason: string }>({
    blocked: false,
    reason: '',
  });
  const [adminSessionTick, setAdminSessionTick] = useState(0);
  useEffect(() => {
    const bump = () => setAdminSessionTick((n) => n + 1);
    window.addEventListener('anivora-admin-session-updated', bump);
    return () => window.removeEventListener('anivora-admin-session-updated', bump);
  }, []);
  const [isDarkMode, setIsDarkMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    try {
      const saved = localStorage.getItem('anivora_theme_mode');
      return saved ? saved === 'dark' : true;
    } catch {
      return true;
    }
  });

  useEffect(() => {
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    const scheduleIdle = (cb: () => void, delayMs: number): number =>
      window.setTimeout(() => {
        if (typeof win.requestIdleCallback === 'function') {
          win.requestIdleCallback(cb, { timeout: 1200 });
        } else {
          cb();
        }
      }, delayMs);

    const preloadPlayerTimer = scheduleIdle(() => {
      void import('./components/AnimeDetailsModal').catch(() => {});
      void import('./components/VideoPlayer').catch(() => {});
      prewarmNativeGoogleAuth();
    }, 2200);

    const pruneTimer = scheduleIdle(() => {
      pruneHeavyLocalStorageCaches();
    }, 4200);

    const cleanupTv = initSpatialTvNavigation();
    return () => {
      window.clearTimeout(preloadPlayerTimer);
      window.clearTimeout(pruneTimer);
      cleanupTv();
    };
  }, []);

  // Safety guard so the app never gets stuck in scroll-lock, fullscreen, or stale player flag after closing player/modals
  const prevPlayingEpisodeForFullscreenRef = useRef<Episode | null>(null);
  useEffect(() => {
    const wasPlaying = Boolean(prevPlayingEpisodeForFullscreenRef.current);
    const isNowPlaying = Boolean(playingEpisode);
    prevPlayingEpisodeForFullscreenRef.current = playingEpisode;

    if (!isNowPlaying || showSplash) {
      if (typeof document !== 'undefined') {
        delete document.documentElement.dataset.anivoraPlayerOpen;
        if (wasPlaying !== isNowPlaying) {
          window.dispatchEvent(
            new CustomEvent('anivora-player-visibility-change', {
              detail: { open: false, wasPlaying },
            })
          );
        }
      }
      // Only unlock orientation/fullscreen when actually transitioning out of an open player (never spuriously on mount or from an iframe)
      let insideIframe = false;
      try {
        insideIframe = typeof window !== 'undefined' && window.self !== window.top;
      } catch {
        insideIframe = true;
      }
      if (wasPlaying && !isNowPlaying && !insideIframe) {
        void exitFullscreenAndUnlock();
      }
    }
    if (typeof document !== 'undefined' && !selectedAnime && document.documentElement.dataset.anivoraDetailsOpen) {
      delete document.documentElement.dataset.anivoraDetailsOpen;
    }
    if (
      !isNowPlaying &&
      !selectedAnime &&
      !showAdmin &&
      typeof document !== 'undefined' &&
      document.documentElement.dataset.anivoraLivePlayerOpen !== 'true'
    ) {
      document.body.style.overflow = '';
    }
  }, [playingEpisode, selectedAnime, showAdmin, showSplash]);

  // Track dedicated full-screen Live TV player overlay so BottomNav & background overlays hide cleanly
  const [isLivePlayerOpen, setIsLivePlayerOpen] = useState<boolean>(() =>
    typeof document !== 'undefined' && document.documentElement.dataset.anivoraLivePlayerOpen === 'true'
  );
  useEffect(() => {
    const syncLivePlayerState = () => {
      const openNow =
        typeof document !== 'undefined' &&
        document.documentElement.dataset.anivoraLivePlayerOpen === 'true';
      setIsLivePlayerOpen(openNow);
    };
    window.addEventListener('anivora-player-visibility-change', syncLivePlayerState);
    syncLivePlayerState();
    return () => {
      window.removeEventListener('anivora-player-visibility-change', syncLivePlayerState);
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem('anivora_theme_mode', isDarkMode ? 'dark' : 'light');
      if (isDarkMode) {
        document.documentElement.classList.remove('light-mode', 'light');
        document.documentElement.classList.add('dark', 'dark-mode');
        document.documentElement.style.colorScheme = 'dark';
      } else {
        document.documentElement.classList.remove('dark', 'dark-mode');
        document.documentElement.classList.add('light', 'light-mode');
        document.documentElement.style.colorScheme = 'light';
      }
    } catch {
      // ignore
    }
  }, [isDarkMode]);

  const toggleThemeMode = () => {
    setIsDarkMode((prev) => !prev);
  };

  useEffect(() => {
    return initTactileTouchFeedback();
  }, []);

  const cmsConfig = useCmsSiteConfig();
  const cmsConfigLoaded = useCmsRemoteConfigLoaded();
  const {
    status: appControlStatus,
    loaded: appControlLoaded,
    installedVersion,
  } = useAppConfigStatus();
  const [apkUpdateState, setApkUpdateState] = useState<{
    status: 'idle' | 'downloading' | 'installing' | 'permission_required' | 'error';
    progress: number;
    message: string;
  }>({ status: 'idle', progress: 0, message: '' });

  useEffect(() => {
    setApkUpdateState({ status: 'idle', progress: 0, message: '' });
  }, [appControlStatus.minVersionCode, appControlStatus.forceUpdate]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onApkUpdateProgress = (ev: Event) => {
      const detail = (ev as CustomEvent<{
        status?: 'idle' | 'downloading' | 'installing' | 'permission_required' | 'error';
        progress?: number;
        message?: string;
      }>).detail;
      if (!detail) return;
      setApkUpdateState({
        status: detail.status || 'idle',
        progress: typeof detail.progress === 'number' ? detail.progress : 0,
        message: typeof detail.message === 'string' ? detail.message : '',
      });
    };
    window.addEventListener('anivora-apk-update-progress', onApkUpdateProgress);
    return () => window.removeEventListener('anivora-apk-update-progress', onApkUpdateProgress);
  }, []);

  const fbEmailNorm = (firebaseUser?.email || '').trim().toLowerCase();
  const fbUidNorm = (firebaseUser?.uid || '').trim();
  const hasRealFirebaseAccount = Boolean(
    firebaseUser &&
      !firebaseUser.isAnonymous &&
      fbUidNorm &&
      !fbUidNorm.startsWith('guest_') &&
      !isGuestEmail(fbEmailNorm)
  );
  const activeAuthEmail = hasRealFirebaseAccount
    ? fbEmailNorm || (userProfile?.email && !isGuestEmail(userProfile.email) ? userProfile.email.trim().toLowerCase() : '')
    : (fbEmailNorm || userProfile?.email || '').trim().toLowerCase();
  const activeAuthUid = hasRealFirebaseAccount
    ? fbUidNorm
    : (fbUidNorm || userProfile?.uid || '').trim();
  const isGuestSessionUser = !hasRealFirebaseAccount && (isGuestEmail(activeAuthEmail) || activeAuthUid.startsWith('guest_') || (!activeAuthEmail && !activeAuthUid));
  const activeVerificationUserKey = isGuestSessionUser
    ? activeAuthUid.startsWith('guest_')
      ? getVerificationStorageScopeKey(`guest:${activeAuthUid}`)
      : getVerificationStorageScopeKey(`guest:${getOrCreateDeviceGuestIdentity().guestUid}`)
    : activeAuthEmail && activeAuthUid
      ? getVerificationStorageScopeKey(`acct:${activeAuthEmail}__${activeAuthUid}`)
      : activeAuthUid
        ? getVerificationStorageScopeKey(`uid:${activeAuthUid}`)
        : activeAuthEmail
          ? getVerificationStorageScopeKey(activeAuthEmail)
          : getVerificationStorageScopeKey(`guest:${getOrCreateDeviceGuestIdentity().guestUid}`);

  const [adGateUnlocked, setAdGateUnlocked] = useState<boolean>(() =>
    activeVerificationUserKey
      ? getTimedAdGateUnlockStatus(activeVerificationUserKey).isUnlocked
      : false
  );
  const [passHydrationPending, setPassHydrationPending] = useState<boolean>(false);
  const passHydrationSeqRef = useRef<number>(0);
  const lastLocalUnlockAtRef = useRef<number>(0);

  const [pendingPlayEpisode, setPendingPlayEpisode] = useState<Episode | null>(null);
  const [playbackGateRequested, setPlaybackGateRequested] = useState<boolean>(false);
  const [activePlatformId, setActivePlatformId] = useState<string | null>(null);
  const activePlatformIdRef = useRef<string | null>(null);
  activePlatformIdRef.current = activePlatformId;
  useEffect(() => {
    if (!activePlatformId && typeof document !== 'undefined' && document.documentElement.dataset.anivoraPlatformOpen) {
      delete document.documentElement.dataset.anivoraPlatformOpen;
    }
  }, [activePlatformId]);
  const [showExitConfirmModal, setShowExitConfirmModal] = useState<boolean>(false);
  const [authModalEpoch, setAuthModalEpoch] = useState<number>(0);
  const authSessionEpochRef = useRef<number>(0);
  const explicitLogoutRef = useRef<boolean>(false);
  // Route push/broadcast notifications strictly to native OS system notifications (never render in-app banner overlays)
  useAppNotifications();
  const maintenanceTapCountRef = useRef(0);
  const maintenanceTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showLockOwnerGate, setShowLockOwnerGate] = useState(false);
  const lockSecretTapCountRef = useRef(0);
  const lockSecretTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const resetLockSecretTaps = useCallback(() => {
    lockSecretTapCountRef.current = 0;
    if (lockSecretTapTimerRef.current) {
      clearTimeout(lockSecretTapTimerRef.current);
      lockSecretTapTimerRef.current = null;
    }
  }, []);

  const handleLockTopSecretTap = useCallback(() => {
    lockSecretTapCountRef.current += 1;
    if (lockSecretTapTimerRef.current) {
      clearTimeout(lockSecretTapTimerRef.current);
      lockSecretTapTimerRef.current = null;
    }
    if (lockSecretTapCountRef.current >= 20) {
      lockSecretTapCountRef.current = 0;
      setShowLockOwnerGate(true);
      return;
    }
    lockSecretTapTimerRef.current = setTimeout(() => {
      lockSecretTapCountRef.current = 0;
      lockSecretTapTimerRef.current = null;
    }, 2500);
  }, []);

  // Single source of truth: ONE shared onSnapshot listener on Firestore `app_config/maintenance`
  // (strictly defaults to enabled: false while loading or if missing; never reads localStorage)
  const maintenanceState = useMaintenanceMode();
  const appLockState = useAppLockConfig();
  const blockedMovieTmdbIds = useBlockedMovieTmdbIds();
  const blockedMovieIds = useBlockedMovieIds();

  // Hydrate persistent install deviceId (Capacitor Preferences + IndexedDB + Cookie) and strictly verify
  // per-(deviceId + email/uid or guestSessionId) 24h unlock pass against Firestore without race conditions
  useEffect(() => {
    let active = true;
    const hydrationSeq = ++passHydrationSeqRef.current;
    let failsafeTimer: number | null = null;

    const runHydration = () => {
      if (!active || passHydrationSeqRef.current !== hydrationSeq) return;
      if (!activeVerificationUserKey) {
        setAdGateUnlocked(false);
        setPassHydrationPending(false);
        return;
      }
      const localUnlocked = getTimedAdGateUnlockStatus(activeVerificationUserKey).isUnlocked;
      setAdGateUnlocked(localUnlocked);
      if (!localUnlocked && !isGuestSessionUser) {
        setPassHydrationPending(true);
        if (failsafeTimer !== null) window.clearTimeout(failsafeTimer);
        failsafeTimer = window.setTimeout(() => {
          if (active && passHydrationSeqRef.current === hydrationSeq) {
            setPassHydrationPending(false);
          }
        }, 2800);
      } else {
        setPassHydrationPending(false);
      }
      void hydrateDevicePassFromFirestore(activeVerificationUserKey)
        .then((hydrated) => {
          if (active && passHydrationSeqRef.current === hydrationSeq) {
            setAdGateUnlocked(
              hydrated || getTimedAdGateUnlockStatus(activeVerificationUserKey).isUnlocked
            );
            setPassHydrationPending(false);
            if (failsafeTimer !== null) {
              window.clearTimeout(failsafeTimer);
              failsafeTimer = null;
            }
          }
        })
        .catch(() => {
          if (active && passHydrationSeqRef.current === hydrationSeq) {
            setPassHydrationPending(false);
            if (failsafeTimer !== null) {
              window.clearTimeout(failsafeTimer);
              failsafeTimer = null;
            }
          }
        });
    };

    getOrCreateDeviceProfile();
    void initPersistentDeviceIdentity().then(() => {
      if (active && passHydrationSeqRef.current === hydrationSeq) {
        getOrCreateDeviceProfile();
        void hydrateDeviceEmailBinding().catch(() => {});
        runHydration();
        if (!appOpenLoggedRef.current) {
          appOpenLoggedRef.current = true;
          const activeGuest = getOrCreateDeviceGuestIdentity();
          const currentEmail = (
            auth.currentUser?.email ||
            userProfile?.email ||
            ''
          )
            .trim()
            .toLowerCase();
          const currentUid = (auth.currentUser?.uid || userProfile?.uid || '').trim();
          const isGuestNow =
            !currentUid || currentUid.startsWith('guest_') || isGuestEmail(currentEmail);
          void recordUserActivityLog({
            eventType: 'app_open',
            uid: isGuestNow ? activeGuest.guestUid : currentUid,
            email: isGuestNow ? activeGuest.guestEmail : currentEmail,
            username:
              auth.currentUser?.displayName ||
              userProfile?.username ||
              (isGuestNow
                ? `Guest ${activeGuest.deviceToken.slice(0, 6).toUpperCase()}`
                : currentEmail.split('@')[0] || 'Viewer'),
            accountType:
              currentEmail === VERIFIED_OWNER_EMAIL
                ? 'admin'
                : isGuestNow
                  ? 'guest'
                  : 'registered',
            loginMethod: isGuestNow
              ? 'Guest Pass'
              : detectCurrentUserLoginMethod(null, currentEmail),
            screen: 'App Launch',
            details: 'Opened AniVora app',
          });
        }
      }
    });

    window.addEventListener('anivora-device-id-hydrated', runHydration);
    return () => {
      active = false;
      if (failsafeTimer !== null) window.clearTimeout(failsafeTimer);
      window.removeEventListener('anivora-device-id-hydrated', runHydration);
    };
  }, [
    activeVerificationUserKey,
    isGuestSessionUser,
    cmsConfig.monetization.passRevokedAt,
    cmsConfig.monetization.gateEnabled,
  ]);

  // Listen for hidden admin triggers strictly for active authenticated taniyaop29@gmail.com only
  useEffect(() => {
    const onHiddenAdminOpen = () => {
      const activeUser = auth.currentUser;
      const activeEmail = resolveFirebaseUserEmail(activeUser);
      if (
        activeUser &&
        !activeUser.isAnonymous &&
        activeEmail === VERIFIED_OWNER_EMAIL &&
        isCurrentUserVerifiedAdmin(activeUser)
      ) {
        setShowAdmin(true);
      }
    };
    window.addEventListener('anivora-open-hidden-admin', onHiddenAdminOpen);
    return () => {
      window.removeEventListener('anivora-open-hidden-admin', onHiddenAdminOpen);
      if (maintenanceTapTimerRef.current) clearTimeout(maintenanceTapTimerRef.current);
    };
  }, []);

  useEffect(() => {
    let resumeHydrateTimer: number | null = null;
    const syncGate = (evt?: Event) => {
      if (!activeVerificationUserKey) {
        setAdGateUnlocked(false);
        return;
      }
      const detail = (evt as CustomEvent<{ unlockUntilMs?: number; source?: string }> | undefined)?.detail;
      if (detail && Number(detail.unlockUntilMs || 0) > Date.now()) {
        // Fresh 24h unlock granted: invalidate any in-flight background Firestore hydration immediately
        passHydrationSeqRef.current += 1;
        lastLocalUnlockAtRef.current = Date.now();
        setAdGateUnlocked(true);
        setPassHydrationPending(false);
        return;
      }
      const status = getTimedAdGateUnlockStatus(activeVerificationUserKey);
      if (status.isUnlocked) {
        setAdGateUnlocked(true);
        return;
      }
      // Never allow a transient stale event within 10s of a fresh unlock to snap back to locked
      if (Date.now() - lastLocalUnlockAtRef.current < 10_000 && detail?.source !== 'admin-revoke') {
        return;
      }
      setAdGateUnlocked(false);
    };
    const handleResumeCheck = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      syncGate();
      if (!activeVerificationUserKey) return;
      // Delay background Firestore resume hydration slightly so TimedAdGateModal's own focus/visibility
      // sponsor-return handler ALWAYS runs and commits any newly earned 24h pass FIRST.
      if (resumeHydrateTimer !== null) {
        window.clearTimeout(resumeHydrateTimer);
      }
      const scheduledSeq = passHydrationSeqRef.current;
      resumeHydrateTimer = window.setTimeout(() => {
        resumeHydrateTimer = null;
        if (passHydrationSeqRef.current !== scheduledSeq) return;
        if (Date.now() - lastLocalUnlockAtRef.current < 10_000) {
          if (getTimedAdGateUnlockStatus(activeVerificationUserKey).isUnlocked) {
            setAdGateUnlocked(true);
          }
          return;
        }
        const localAlreadyUnlocked = getTimedAdGateUnlockStatus(activeVerificationUserKey).isUnlocked;
        if (localAlreadyUnlocked) {
          setAdGateUnlocked(true);
          return;
        }
        const expectedSeq = passHydrationSeqRef.current;
        void hydrateDevicePassFromFirestore(activeVerificationUserKey)
          .then((hydrated) => {
            if (passHydrationSeqRef.current === expectedSeq) {
              const latestUnlocked =
                hydrated || getTimedAdGateUnlockStatus(activeVerificationUserKey).isUnlocked;
              setAdGateUnlocked(latestUnlocked);
            }
          })
          .catch(() => {});
      }, 300);
    };
    syncGate();
    window.addEventListener('anivora-24h-ad-gate-updated', syncGate);
    window.addEventListener('anivora-cms-config-updated', syncGate);
    window.addEventListener('storage', syncGate);
    document.addEventListener('visibilitychange', handleResumeCheck);
    window.addEventListener('focus', handleResumeCheck);
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (playingEpisodeRef.current) return;
      syncGate();
    }, 15000);
    return () => {
      if (resumeHydrateTimer !== null) window.clearTimeout(resumeHydrateTimer);
      window.removeEventListener('anivora-24h-ad-gate-updated', syncGate);
      window.removeEventListener('anivora-cms-config-updated', syncGate);
      window.removeEventListener('storage', syncGate);
      document.removeEventListener('visibilitychange', handleResumeCheck);
      window.removeEventListener('focus', handleResumeCheck);
      clearInterval(interval);
    };
  }, [activeVerificationUserKey, cmsConfig.monetization.passRevokedAt]);

  // Navigation stack, scroll preservation & synthetic history tracking
  const currentTabRef = useRef<TabType>(currentTab);
  const selectedAnimeRef = useRef<Anime | null>(selectedAnime);
  const playingEpisodeRef = useRef<Episode | null>(playingEpisode);
  const tabScrollPositionsRef = useRef<Record<TabType, number>>(loadSavedTabScrolls());
  const detailsHistoryRef = useRef<Array<{ anime: Anime; scrollTop: number }>>([]);
  const pushedHistoryDepthRef = useRef<number>(0);
  const suppressNextPopRef = useRef<boolean>(false);

  useEffect(() => {
    currentTabRef.current = currentTab;
    const timer = window.setTimeout(() => {
      try {
        sessionStorage.setItem(ACTIVE_TAB_SESSION_KEY, currentTab);
      } catch {
        // ignore storage errors
      }
    }, 150);
    return () => window.clearTimeout(timer);
  }, [currentTab]);

  useEffect(() => {
    selectedAnimeRef.current = selectedAnime;
  }, [selectedAnime]);

  useEffect(() => {
    playingEpisodeRef.current = playingEpisode;
  }, [playingEpisode]);

  const scrollPersistTimerRef = useRef<number | null>(null);

  const persistTabScrollsNow = useCallback(() => {
    if (scrollPersistTimerRef.current !== null) {
      window.clearTimeout(scrollPersistTimerRef.current);
      scrollPersistTimerRef.current = null;
    }
    try {
      sessionStorage.setItem(TAB_SCROLLS_SESSION_KEY, JSON.stringify(tabScrollPositionsRef.current));
    } catch {
      // ignore storage errors
    }
  }, []);

  const schedulePersistTabScrolls = useCallback(() => {
    if (typeof window === 'undefined') return;
    if (scrollPersistTimerRef.current !== null) {
      window.clearTimeout(scrollPersistTimerRef.current);
    }
    const writeScrolls = () => {
      try {
        sessionStorage.setItem(TAB_SCROLLS_SESSION_KEY, JSON.stringify(tabScrollPositionsRef.current));
      } catch {
        // ignore storage errors
      }
    };
    scrollPersistTimerRef.current = window.setTimeout(() => {
      scrollPersistTimerRef.current = null;
      const win = window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      };
      if (typeof win.requestIdleCallback === 'function') {
        win.requestIdleCallback(writeScrolls, { timeout: 1000 });
      } else {
        writeScrolls();
      }
    }, 320);
  }, []);

  const saveTabScrollPosition = useCallback(
    (tab: TabType, flushImmediately = true) => {
      if (typeof window === 'undefined') return;
      const y = Math.max(0, window.scrollY || window.pageYOffset || 0);
      tabScrollPositionsRef.current[tab] = y;
      if (flushImmediately) {
        persistTabScrollsNow();
      } else {
        schedulePersistTabScrolls();
      }
    },
    [persistTabScrollsNow, schedulePersistTabScrolls]
  );

  const restoreScrollRafRef = useRef<number | null>(null);

  const restoreTabScrollPosition = useCallback((tab: TabType) => {
    if (typeof window === 'undefined') return;
    const savedY = Math.max(0, Number(tabScrollPositionsRef.current[tab]) || 0);
    if (restoreScrollRafRef.current !== null) {
      cancelAnimationFrame(restoreScrollRafRef.current);
    }
    restoreScrollRafRef.current = requestAnimationFrame(() => {
      restoreScrollRafRef.current = null;
      window.scrollTo({ top: savedY, behavior: 'auto' });
    });
  }, []);

  const pushSyntheticNavHistory = useCallback((layer: 'details' | 'player' | 'platform', itemId: string) => {
    if (typeof window === 'undefined' || isCapacitorNativePlatform()) return;
    try {
      const targetUrl = window.location.pathname + window.location.search + window.location.hash;
      window.history.pushState({ __anivoraNav: true, layer, itemId }, '', targetUrl);
      pushedHistoryDepthRef.current += 1;
    } catch {
      // ignore sandbox history errors
    }
  }, []);

  const popSyntheticNavHistoryEntry = useCallback(() => {
    if (typeof window === 'undefined' || isCapacitorNativePlatform()) return;
    if (pushedHistoryDepthRef.current > 0 && (window.history.state as any)?.__anivoraNav) {
      pushedHistoryDepthRef.current = Math.max(0, pushedHistoryDepthRef.current - 1);
      suppressNextPopRef.current = true;
      window.history.back();
    }
  }, []);

  const handleOpenPlatform = useCallback(
    (platformId: string) => {
      if (!platformId || platformId === 'all') return;
      activePlatformIdRef.current = platformId;
      setActivePlatformId(platformId);
      requestAnimationFrame(() => {
        if (activePlatformIdRef.current === platformId && typeof document !== 'undefined') {
          document.body.style.overflow = 'hidden';
        }
      });
      queueMicrotask(() => {
        saveTabScrollPosition(currentTabRef.current, false);
        pushSyntheticNavHistory('platform', platformId);
      });
    },
    [pushSyntheticNavHistory, saveTabScrollPosition]
  );

  const handleClosePlatform = useCallback(
    (fromPopState = false) => {
      if (!activePlatformIdRef.current) return;
      activePlatformIdRef.current = null;
      setActivePlatformId(null);
      if (typeof document !== 'undefined' && !selectedAnimeRef.current && !playingEpisodeRef.current) {
        document.body.style.overflow = '';
      }
      if (!fromPopState) {
        popSyntheticNavHistoryEntry();
      }
      restoreTabScrollPosition(currentTabRef.current);
    },
    [popSyntheticNavHistoryEntry, restoreTabScrollPosition]
  );

  // Passively keep the active browse tab's scroll position backed up in memory & flush to sessionStorage only after scroll stops
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let scrollSettleTimer: number | null = null;
    let scrollRafId: number | null = null;
    let lastScrollEventAt = 0;

    const scheduleTrailingCheck = () => {
      if (scrollSettleTimer !== null) return;
      scrollSettleTimer = window.setTimeout(() => {
        scrollSettleTimer = null;
        if (selectedAnimeRef.current || playingEpisodeRef.current) return;
        const elapsed = Date.now() - lastScrollEventAt;
        if (elapsed < 650) {
          scrollSettleTimer = window.setTimeout(() => {
            scrollSettleTimer = null;
            if (selectedAnimeRef.current || playingEpisodeRef.current) return;
            if (Date.now() - lastScrollEventAt >= 620) {
              schedulePersistTabScrolls();
            } else {
              scheduleTrailingCheck();
            }
          }, Math.max(80, 660 - elapsed));
          return;
        }
        schedulePersistTabScrolls();
      }, 650);
    };

    const onScroll = () => {
      if (selectedAnimeRef.current || playingEpisodeRef.current) return;
      lastScrollEventAt = Date.now();
      if (scrollRafId === null) {
        scrollRafId = requestAnimationFrame(() => {
          scrollRafId = null;
          if (selectedAnimeRef.current || playingEpisodeRef.current) return;
          tabScrollPositionsRef.current[currentTabRef.current] = Math.max(
            0,
            window.scrollY || window.pageYOffset || 0
          );
        });
      }
      scheduleTrailingCheck();
    };
    const onPageHide = () => {
      saveTabScrollPosition(currentTabRef.current, true);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pagehide', onPageHide, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('pagehide', onPageHide);
      if (scrollRafId !== null) {
        cancelAnimationFrame(scrollRafId);
      }
      if (scrollSettleTimer !== null) {
        window.clearTimeout(scrollSettleTimer);
      }
      if (scrollPersistTimerRef.current !== null) {
        window.clearTimeout(scrollPersistTimerRef.current);
      }
      if (restoreScrollRafRef.current !== null) {
        cancelAnimationFrame(restoreScrollRafRef.current);
        restoreScrollRafRef.current = null;
      }
    };
  }, [saveTabScrollPosition, schedulePersistTabScrolls]);

  // Smoothly refresh catalog when device connectivity returns after being offline
  const fetchAnimeRef = useRef<((force?: boolean) => Promise<void>) | null>(null);
  useEffect(() => {
    return subscribeNetworkReconnect(() => {
      void fetchAnimeRef.current?.(true);
    });
  }, []);

  const handleNetworkRetry = useCallback(() => {
    void fetchAnimeRef.current?.(true);
  }, []);

  // Sync global App Branding title & neon accent variables whenever CMS config updates
  useEffect(() => {
    applyCmsBrandingToDocument(cmsConfig);
  }, [cmsConfig]);

  // PWA Install prompt state (used by standalone Download Page)
  const [deferredInstallPrompt, setDeferredInstallPrompt] = useState<any>(null);

  // Automatic silent Service Worker initialization whenever Notification.permission === 'granted'
  const swSyncedCatalogReadyRef = useRef(false);
  useEffect(() => {
    if (swSyncedCatalogReadyRef.current || animeList.length === 0) return;
    swSyncedCatalogReadyRef.current = true;
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
      void ensureServiceWorkerReady().then((reg) => {
        if (reg) {
          syncAutoPilotWithServiceWorker(loadAutoPilotConfig(), animeListRef.current);
        }
      });
    }
  }, [animeList.length]);

  // Deferred Lightweight Guest Tracker (runs post-paint without blocking startup frames or tab switches)
  useEffect(() => {
    let active = true;
    let stopGuestTracker: (() => void) | null = null;
    const initialScreen =
      detectProtectedRoute() === 'download' ? 'Download Page (?page=download)' : 'Home Hub';

    const startTimer = window.setTimeout(() => {
      if (!active) return;
      stopGuestTracker = initGuestUserTracker(initialScreen);
    }, 1800);

    return () => {
      active = false;
      window.clearTimeout(startTimer);
      stopGuestTracker?.();
    };
  }, []);

  // Capture PWA beforeinstallprompt for Android Home Screen installation
  useEffect(() => {
    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredInstallPrompt(e);
    };
    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    return () => window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
  }, []);

  // Listen for Lock-Screen / ServiceWorker notification clicks & ?openMedia= startup deep-links
  // Automatically opens AniVora and auto-launches the exact movie or anime episode
  useEffect(() => {
    const autoLaunchMediaEpisode = async (found: Anime) => {
      const isMovie = found.type === 'Movie' || (found.totalSeasons === 1 && found.totalEpisodes <= 1);

      if (isMovie || (found.videoUrl && !found.videoUrl.includes('playlist?list='))) {
        const cleanMovie = sanitizeVideoStream(found.videoUrl || '', found.streamType);
        if (cleanMovie.videoUrl) {
          setPlayingEpisode({
            id: `${found.id}-full`,
            animeId: found.id,
            seasonNumber: 1,
            episodeNumber: 1,
            title: found.title || found.id,
            duration: found.duration || 'Full Stream',
            thumbnailUrl: found.posterUrl,
            videoUrl: cleanMovie.videoUrl,
            streamType: cleanMovie.streamType,
            published: true,
          });
          return;
        }
      }

      // Check Firestore saved episodes (strictly isolated to found.id & sorted Ep 1, 2, 3...)
      try {
        const savedList = sortEpisodesAscending(
          (
            await getEpisodesForAnime(found.id, {
              title: found.title,
              tmdbId: found.tmdbId,
              aliasIds: (found as any).aliasIds,
            })
          ).filter((e) => String(e?.animeId || '').trim() === found.id)
        );
        const firstSavedEp = savedList.find((e) => Number(e.episodeNumber) === 1 && e.videoUrl) || savedList[0];
        if (firstSavedEp && firstSavedEp.videoUrl) {
          setPlayingEpisode({ ...firstSavedEp, animeId: found.id });
          return;
        }
      } catch {
        // ignore
      }

      // Check YouTube playlist episodes (strictly isolated to found.id & sorted Ep 1, 2, 3...)
      let ytPlaylistId = found.youtubePlaylistId;
      if (!ytPlaylistId && found.videoUrl && found.videoUrl.includes('playlist?list=')) {
        const plMatch = found.videoUrl.match(/[?&]list=([a-zA-Z0-9_-]+)/i);
        if (plMatch && plMatch[1]) ytPlaylistId = plMatch[1];
      }
      if (ytPlaylistId) {
        try {
          const ytEpisodes = sortEpisodesAscending(
            await fetchYoutubePlaylistEpisodes(ytPlaylistId, found.title, found.id)
          );
          const firstYtEp = ytEpisodes.find((e) => Number(e.episodeNumber) === 1) || ytEpisodes[0];
          if (firstYtEp) {
            setPlayingEpisode({ ...firstYtEp, animeId: found.id });
            return;
          }
        } catch {
          // ignore
        }
      }
    };

    const openMediaByIdOrTitle = async (
      animeId?: string,
      mediaTitle?: string,
      actionUrl?: string,
      autoPlay: boolean = true
    ) => {
      if (
        !animeId &&
        !mediaTitle &&
        actionUrl &&
        (/^(?:https?:|tg:)\/\//i.test(actionUrl) || /^(?:t\.me|telegram\.me)\//i.test(actionUrl)) &&
        !actionUrl.includes(window.location.origin)
      ) {
        openExternalTelegramLink(actionUrl);
        return;
      }
      if (!animeId && !mediaTitle) return;

      const targetId = (animeId || '').trim().toLowerCase();
      const targetTitle = (mediaTitle || '').trim().toLowerCase();
      const combinedCatalog = deduplicateAnimeList([
        ...animeListRef.current,
        ...(loadPermanentVault().allItems || []),
      ]);

      let found = combinedCatalog.find(
        (a) =>
          (targetId && a.id.toLowerCase() === targetId) ||
          (targetTitle && a.title.toLowerCase().includes(targetTitle))
      );

      // If not in memory yet, query Firestore anime and movies directly so notification deep-links never miss
      if (!found && targetId) {
        try {
          const snap = await getDoc(doc(db, 'anime', targetId));
          if (snap.exists()) {
            found = { id: snap.id, ...snap.data() } as Anime;
          } else {
            const movieSnap = await getDoc(doc(db, 'movies', targetId));
            if (movieSnap.exists()) {
              found = { id: movieSnap.id, ...movieSnap.data() } as Anime;
            }
          }
        } catch {
          // ignore lookup error
        }
      }

      if (found) {
        setShowSplash(false);
        setRouteMode('none');
        setShowAdmin(false);
        setShowOwnerSetup(false);
        if (!selectedAnimeRef.current) {
          saveTabScrollPosition(currentTabRef.current);
        }
        detailsHistoryRef.current = [];
        setModalScrollRestore({ animeId: found.id, top: 0 });
        setSelectedAnime(found);
        pushSyntheticNavHistory('details', found.id);
        if (autoPlay) {
          void autoLaunchMediaEpisode(found);
        }
      }
    };

    const handleOpenMediaEvent = (e: Event) => {
      const detail = (
        e as CustomEvent<{
          itemId?: string;
          animeId?: string;
          mediaTitle?: string;
          actionUrl?: string;
          url?: string;
          autoPlay?: boolean;
        }>
      ).detail;
      if (detail) {
        void openMediaByIdOrTitle(
          detail.itemId || detail.animeId,
          detail.mediaTitle,
          detail.url || detail.actionUrl,
          detail.autoPlay !== false
        );
      }
    };

    window.addEventListener('anivora-open-media', handleOpenMediaEvent);

    // Consume native Android notification intent if app opened from lock-screen / heads-up banner
    const consumeNativePendingNotification = () => {
      try {
        const winAny = window as unknown as {
          AniVoraNative?: { getPendingNotificationPayload?: () => string };
        };
        const raw = winAny.AniVoraNative?.getPendingNotificationPayload?.();
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && (parsed.mediaId || parsed.actionUrl)) {
            void openMediaByIdOrTitle(
              parsed.mediaId || parsed.animeId,
              parsed.mediaTitle,
              parsed.actionUrl || parsed.url,
              parsed.autoPlay !== false
            );
          }
        }
      } catch {
        // ignore
      }
    };
    consumeNativePendingNotification();
    const nativeTimer1 = window.setTimeout(consumeNativePendingNotification, 600);
    const nativeTimer2 = window.setTimeout(consumeNativePendingNotification, 1600);

    // Check URL query parameters ?openMedia= or ?openLink= on startup
    const tryConsumeDeepLink = () => {
      const params = new URLSearchParams(window.location.search);
      const openMediaParam = params.get('openMedia');
      if (openMediaParam) {
        const shouldAutoPlay = params.get('autoPlay') !== '0';
        void openMediaByIdOrTitle(openMediaParam, undefined, undefined, shouldAutoPlay);
        window.history.replaceState(null, '', '/');
        return;
      }
      const openLinkParam = params.get('openLink');
      if (openLinkParam) {
        window.history.replaceState(null, '', '/');
        openExternalTelegramLink(openLinkParam);
      }
    };
    tryConsumeDeepLink();
    const deepLinkFallbackTimer = window.setTimeout(tryConsumeDeepLink, 900);

    return () => {
      window.clearTimeout(nativeTimer1);
      window.clearTimeout(nativeTimer2);
      window.clearTimeout(deepLinkFallbackTimer);
      window.removeEventListener('anivora-open-media', handleOpenMediaEvent);
    };
  }, [pushSyntheticNavHistory, saveTabScrollPosition]);

  // Reliable 5-Minute Auto-Pilot Broadcast Scheduler (`300000 ms` default, timestamp-drift + Service Worker sync)
  useEffect(() => {
    const initialSyncTimer = window.setTimeout(() => {
      syncAutoPilotWithServiceWorker(loadAutoPilotConfig(), animeListRef.current);
    }, 2900);

    const checkAndFireAutoPilot = () => {
      const cfg = loadAutoPilotConfig();
      if (!cfg.autoPilotEnabled && !cfg.enabled) return;

      const intervalMs = Math.max(60000, cfg.intervalMs || (cfg.intervalMinutes || 5) * 60 * 1000);
      const lastTs =
        typeof cfg.lastSentTimestamp === 'number' && cfg.lastSentTimestamp > 0
          ? cfg.lastSentTimestamp
          : cfg.lastFiredAt
          ? new Date(cfg.lastFiredAt).getTime() || 0
          : 0;
      const now = Date.now();

      const currentList = animeListRef.current;

      // If first time initializing Auto-Pilot timestamp, record now and sync with Service Worker
      if (lastTs === 0) {
        saveAutoPilotConfig(
          {
            ...cfg,
            lastSentTimestamp: now,
            lastFiredAt: new Date(now).toISOString(),
          },
          currentList
        );
        return;
      }

      // Timestamp-drift check so throttled background tabs fire immediately once >= intervalMs has elapsed
      if (now - lastTs < intervalMs) {
        return;
      }

      const pick = pickFeaturedVaultItemForNotification(
        undefined,
        currentList,
        cfg.broadcastCount || 0
      );

      let notifTitle = '🔥 Trending Movie Alert!';
      let notifMessage = 'Stream full-length Hindi & English movies in HD now on AniVora!';
      let notifAnimeId: string | undefined = pick?.id;
      let notifMediaTitle: string | undefined = pick?.title;
      let notifPosterUrl: string | undefined = pick?.posterUrl;
      let notifActionUrl: string | undefined = pick?.id
        ? `/?openMedia=${encodeURIComponent(pick.id)}&autoPlay=1`
        : '/';

      if (pick) {
        const isSeries = pick.type === 'TV Series';
        notifTitle = isSeries
          ? `⚡ New Episode Alert: ${pick.title}`
          : `🎬 Blockbuster Full Movie: ${pick.title}`;
        notifMessage = isSeries
          ? `Watch episodes of ${pick.title} in HD on AniVora! Tap to launch now.`
          : `Stream the complete full-length movie "${pick.title}" in HD now on AniVora!`;
      }

      const payload: AppNotificationPayload = {
        id: `autopilot-${now}`,
        title: notifTitle,
        message: notifMessage,
        target: 'all',
        sender: 'Auto-Pilot Engine',
        createdAt: new Date(now).toISOString(),
        animeId: notifAnimeId,
        itemId: notifAnimeId,
        mediaTitle: notifMediaTitle,
        posterUrl: notifPosterUrl,
        image: notifPosterUrl,
        actionUrl: notifActionUrl,
        url: notifActionUrl,
        isAutoPilot: true,
      };

      saveAutoPilotConfig(
        {
          ...cfg,
          lastSentTimestamp: now,
          lastFiredAt: new Date(now).toISOString(),
          broadcastCount: (cfg.broadcastCount || 0) + 1,
        },
        currentList
      );

      try {
        const existingRaw = localStorage.getItem('anivora_notifications');
        const existing: AppNotificationPayload[] = existingRaw ? JSON.parse(existingRaw) : [];
        localStorage.setItem('anivora_notifications', JSON.stringify([payload, ...existing.slice(0, 49)]));
      } catch {
        // ignore storage errors
      }

      window.dispatchEvent(new CustomEvent('anivora-local-notification', { detail: payload }));
      showSystemNotificationBanner(payload.title, payload.message, payload.id, {
        url: payload.url,
        itemId: payload.itemId,
        actionUrl: payload.actionUrl,
        animeId: payload.animeId,
        mediaTitle: payload.mediaTitle,
        posterUrl: payload.posterUrl,
        image: payload.image,
      });
    };

    const handleWakeOrVisibility = () => {
      checkAndFireAutoPilot();
      if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
        navigator.serviceWorker.controller.postMessage({ type: 'ANIVORA_CHECK_AUTOPILOT' });
      }
    };

    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (showAdminRef.current || playingEpisodeRef.current) return;
      checkAndFireAutoPilot();
    }, 30000);
    document.addEventListener('visibilitychange', handleWakeOrVisibility);
    window.addEventListener('focus', handleWakeOrVisibility);
    window.addEventListener('online', handleWakeOrVisibility);

    return () => {
      window.clearTimeout(initialSyncTimer);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', handleWakeOrVisibility);
      window.removeEventListener('focus', handleWakeOrVisibility);
      window.removeEventListener('online', handleWakeOrVisibility);
    };
  }, []);

  const handleInstallPwaApp = useCallback(async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice.catch(() => null);
    setDeferredInstallPrompt(null);
  }, [deferredInstallPrompt]);

  // Sync protected URL hash routes and explicit Download Portal navigation events
  useEffect(() => {
    const syncHashRoute = () => {
      setRouteMode(detectProtectedRoute());
    };
    const handleOpenDownloadPortal = () => {
      try {
        if (detectProtectedRoute() !== 'download') {
          window.history.pushState(null, '', '/?page=download');
        }
      } catch {
        // ignore history errors in sandboxed/custom origins
      }
      setRouteMode('download');
      try {
        window.scrollTo({ top: 0, behavior: 'auto' });
      } catch {
        // ignore
      }
    };
    const handleCloseDownloadPortal = () => {
      setRouteMode('none');
      clearProtectedRouteUrl();
    };

    window.addEventListener('hashchange', syncHashRoute);
    window.addEventListener('anivora-open-download-portal', handleOpenDownloadPortal);
    window.addEventListener('anivora-close-download-portal', handleCloseDownloadPortal);
    return () => {
      window.removeEventListener('hashchange', syncHashRoute);
      window.removeEventListener('anivora-open-download-portal', handleOpenDownloadPortal);
      window.removeEventListener('anivora-close-download-portal', handleCloseDownloadPortal);
    };
  }, []);

  // Run one-time stale poster/demo cache scrub and verify Firestore backend connectivity after initial Splash reveal
  useEffect(() => {
    let active = true;
    let idleId: number | null = null;
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const runDeferredMaintenance = () => {
      if (!active) return;
      migrateAndCleanClientCatalogCaches(false);
      ['anivora_yt_official_india', 'anivora_yt_official_india_v2', 'anivora_yt_official_india_v3'].forEach((k) => {
        try {
          localStorage.removeItem(k);
        } catch {
          // ignore
        }
      });
      void testFirestoreServerConnection().then((ok) => {
        if (active && !ok) {
          setCatalogNotice('Offline mode active — showing cached catalog.');
        }
      });
    };
    const timer = window.setTimeout(() => {
      if (!active) return;
      if (typeof win.requestIdleCallback === 'function') {
        idleId = win.requestIdleCallback(runDeferredMaintenance, { timeout: 1500 });
      } else {
        runDeferredMaintenance();
      }
    }, 3100);
    return () => {
      active = false;
      window.clearTimeout(timer);
      if (idleId !== null) {
        win.cancelIdleCallback?.(idleId);
      }
    };
  }, []);

  const refreshMasterAdminVerification = useCallback(async (forceTokenRefresh: boolean = false) => {
    if (!auth.currentUser || auth.currentUser.isAnonymous) {
      clearAdminSessionState(true);
      setIsMasterAdmin(false);
      const status = await fetchAdminSetupStatus();
      setAdminSetupComplete(status.setupComplete);
      setAdminAccessReason('Authentication required. Sign in with an authorized Admin account.');
      setAdminVerifyChecking(false);
      return false;
    }

    const activeLiveEmail = resolveFirebaseUserEmail(auth.currentUser);
    if (!isVerifiedOwnerEmail(activeLiveEmail) && !isCurrentUserVerifiedAdmin(auth.currentUser)) {
      clearAdminSessionState(true);
      setIsMasterAdmin(false);
      setAdminVerifyChecking(false);
      setAdminAccessReason('Access Denied: Restricted to verified Master Owner account.');
      return false;
    }

    setAdminVerifyChecking(true);
    try {
      const result = await verifyMasterAdminSession(forceTokenRefresh, auth.currentUser);
      const effectiveAuthorized = Boolean(
        result.authorized || isVerifiedOwnerEmail(activeLiveEmail) || isCurrentUserVerifiedAdmin(auth.currentUser)
      );
      setIsMasterAdmin(effectiveAuthorized);
      setAdminSetupComplete(result.setupComplete);
      setAdminAccessReason(effectiveAuthorized ? undefined : result.error);
      return effectiveAuthorized;
    } catch {
      if (isCurrentUserVerifiedAdmin(auth.currentUser)) {
        setIsMasterAdmin(true);
        setAdminSetupComplete(true);
        setAdminAccessReason(undefined);
        return true;
      }
      setIsMasterAdmin(false);
      const status = await fetchAdminSetupStatus();
      setAdminSetupComplete(status.setupComplete);
      setAdminAccessReason('Access Denied: Unable to verify Admin privileges.');
      return false;
    } finally {
      setAdminVerifyChecking(false);
    }
  }, []);

  // Real-time Firestore `/admins/{uid}` RBAC subscription (strict active-account taniyaop29@gmail.com lock)
  useEffect(() => {
    const unsubscribeAdmin = subscribeAdminStatus((status) => {
      const activeLive = auth.currentUser;
      const activeLiveEmail = resolveFirebaseUserEmail(activeLive);
      const authorizedNow = Boolean(
        activeLive &&
          !activeLive.isAnonymous &&
          (isVerifiedOwnerEmail(activeLiveEmail) || isCurrentUserVerifiedAdmin(activeLive))
      );
      setIsMasterAdmin(authorizedNow);
      setAdminVerifyChecking(false);
      if (!authorizedNow) {
        setShowAdmin(false);
        setAdminAccessReason(
          status.uid
            ? 'Access Denied: This account does not have verified Admin privileges.'
            : 'Authentication required. Sign in with an authorized Admin account.'
        );
      } else {
        setAdminAccessReason(undefined);
        let alreadyLocked = false;
        try {
          alreadyLocked = Boolean(
            typeof window !== 'undefined' && sessionStorage.getItem('anivora_owner_catalog_locked_v4')
          );
        } catch {
          alreadyLocked = false;
        }
        if (typeof window !== 'undefined' && !alreadyLocked) {
          try {
            sessionStorage.setItem('anivora_owner_catalog_locked_v4', '1');
          } catch {
            // ignore storage errors in restricted WebViews
          }
          void consolidateOggySeriesAndEpisodes()
            .then(() => syncAndLockCatalogToFirestore())
            .then((res) => {
              if (res && (res.lockedMovies > 0 || res.lockedSeries > 0 || res.lockedEpisodes > 0)) {
                void fetchAnime(true);
              }
            })
            .catch(() => {});
        }
      }
    });
    return () => unsubscribeAdmin();
  }, []);

  // Firebase Authentication session listener (never grants Admin role from client storage)
  useEffect(() => {
    const hasPendingRedirect = Boolean(getPendingGoogleRedirectTimestamp());
    const canResolveRedirectResult = hasPendingRedirect;

    // Hydrate Capacitor Preferences profile overrides & user backup so in-place APK updates keep all user data intact
    void hydrateAccountProfileOverrides();
    void hydrateUserSessionBackup<UserProfile>().then((backedUp) => {
      if (!backedUp || explicitLogoutRef.current || auth.currentUser) return;
      setUserProfile((prev) => {
        if (prev) return prev;
        const backupEmail = String(backedUp.email || '').trim().toLowerCase();
        const restoredAvatar = resolveEffectiveAccountAvatar({
          uid: backedUp.uid,
          email: backupEmail,
          localAvatar: backedUp.avatar,
          localAvatarUrl: backedUp.avatarUrl,
          localAvatarId: backedUp.avatarId,
        });
        return {
          ...backedUp,
          avatar: restoredAvatar.avatar,
          avatarUrl: restoredAvatar.avatarUrl,
          avatarId: restoredAvatar.avatarId,
          role: 'user',
        };
      });
    });

    if (typeof (auth as any).authStateReady === 'function') {
      void (auth as any).authStateReady().then(() => {
        if (auth.currentUser && !auth.currentUser.isAnonymous) {
          explicitLogoutRef.current = false;
          setFirebaseUser(auth.currentUser);
        }
      }).catch(() => {});
    }

    const redirectResultPromise = canResolveRedirectResult
      ? consumePendingGoogleRedirectResultOnce()
          .then((result) => {
            if (result?.user) {
              explicitLogoutRef.current = false;
              clearGoogleRedirectPendingMarkers();
              const redirectEmail = resolveFirebaseUserEmail(result.user);
              const isOwner =
                isVerifiedOwnerEmail(redirectEmail) || isCurrentUserVerifiedAdmin(result.user);
              const override = getSavedAccountProfileOverride(result.user.uid, redirectEmail);
              const avatar = resolveEffectiveAccountAvatar({
                uid: result.user.uid,
                email: redirectEmail,
                firestoreAvatar: override?.avatar,
                firestoreAvatarUrl: override?.avatarUrl,
                firestoreAvatarId: override?.avatarId,
              });
              const displayName = resolveAccountDisplayName(
                override?.username || result.user.displayName,
                redirectEmail
              );
              const alreadyDonePicker = Boolean(
                hasCompletedProfilePickerForUser(result.user.uid, redirectEmail) ||
                  override?.profilePickerCompleted
              );
              profilePickerSessionDoneRef.current = alreadyDonePicker;
              setShowPostLoginProfilePicker(!alreadyDonePicker);
              const recoveredProfile: UserProfile = {
                uid: result.user.uid,
                email: redirectEmail,
                username: displayName,
                avatar: avatar.avatar,
                avatarUrl: avatar.avatarUrl,
                avatarId: avatar.avatarId,
                role: isOwner ? 'master_admin' : 'user',
                createdAt: new Date().toISOString(),
                ...(alreadyDonePicker ? { profilePickerCompleted: true } : {}),
              };
              setUserProfile(recoveredProfile);
              persistUserSessionBackup(recoveredProfile);
              setFirebaseUser(result.user);
              setFirebaseAuthReady(true);
              setAuthChecking(false);
            }
            return result;
          })
          .catch(() => null)
      : Promise.resolve(null);

    // Boot failsafe: allow extra settle time when returning from a Google OAuth redirect,
    // while never leaving Login/Splash stuck on an endless spinner if Firebase Auth SDK is slow/offline
    const bootFailsafeTimer = window.setTimeout(
      () => {
        setFirebaseAuthReady(true);
        setAuthChecking(false);
        setAdminVerifyChecking(false);
      },
      hasPendingRedirect ? 5500 : 1500
    );

    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      const callbackEpoch = authSessionEpochRef.current;
      if (user) {
        explicitLogoutRef.current = false;
      }
      setFirebaseUser(user);

      if (user) {
        let cleanUserEmail = resolveFirebaseUserEmail(user);
        if (!cleanUserEmail && !isCurrentUserVerifiedAdmin(user)) {
          try {
            const tokenRes = await user.getIdTokenResult(false);
            cleanUserEmail = String(tokenRes?.claims?.email || '').trim().toLowerCase();
            if (cleanUserEmail) {
              cacheVerifiedFirebaseEmail(user.uid, cleanUserEmail);
            }
          } catch {
            // ignore transient token lookup error
          }
          if (authSessionEpochRef.current !== callbackEpoch) return;
        } else if (cleanUserEmail) {
          cacheVerifiedFirebaseEmail(user.uid, cleanUserEmail);
        }
        const verifiedAdminNow =
          isVerifiedOwnerEmail(cleanUserEmail) || isCurrentUserVerifiedAdmin(user);
        if (verifiedAdminNow) {
          setIsMasterAdmin(true);
          setAdminAccessReason(undefined);
          try {
            if (sessionStorage.getItem(OPEN_ADMIN_AFTER_REDIRECT_KEY) === '1') {
              sessionStorage.removeItem(OPEN_ADMIN_AFTER_REDIRECT_KEY);
              persistVerifiedAdminSession({
                email: cleanUserEmail || VERIFIED_OWNER_EMAIL,
                uid: user.uid,
                displayName: user.displayName,
              });
              setShowAdmin(true);
            }
          } catch {
            // ignore storage errors
          }
        } else {
          // Immediately clear any previous owner admin session whenever a non-owner account is active
          clearAdminSessionState(true);
          setIsMasterAdmin(false);
          setShowAdmin(false);
          try {
            sessionStorage.removeItem(OPEN_ADMIN_AFTER_REDIRECT_KEY);
          } catch {
            // ignore storage errors
          }
        }

        if (cleanUserEmail && !verifiedAdminNow) {
          void bindEmailToDevice(cleanUserEmail, user.uid).catch(() => {});
        }
        if (cleanUserEmail) {
          recordEmailAccountSeenOnDevice(cleanUserEmail, user.uid);
        }
        const savedExisting = loadSavedUserProfile();
        const matchingSaved =
          savedExisting && savedExisting.uid === user.uid ? savedExisting : null;
        let pendingSignupUsername = '';
        try {
          const rawPending = sessionStorage.getItem('anivora_pending_signup_profile');
          if (rawPending) {
            const parsed = JSON.parse(rawPending) as {
              email?: string;
              username?: string;
              at?: number;
            };
            const pendingEmail = String(parsed?.email || '').trim().toLowerCase();
            const isRecent = typeof parsed?.at === 'number' && Date.now() - parsed.at < 60_000;
            if (isRecent && pendingEmail && pendingEmail === cleanUserEmail && parsed?.username) {
              pendingSignupUsername = String(parsed.username).trim();
              sessionStorage.removeItem('anivora_pending_signup_profile');
            } else if (!isRecent) {
              sessionStorage.removeItem('anivora_pending_signup_profile');
            }
          }
        } catch {
          // ignore storage restrictions
        }

        const immediateEmail = cleanUserEmail || (matchingSaved?.email || '').trim().toLowerCase();
        const pendingLoginAvatarId = peekPendingLoginAvatarSelection();
        const savedAccountOverride = getSavedAccountProfileOverride(user.uid, immediateEmail);
        const immediateAvatar = resolveEffectiveAccountAvatar({
          uid: user.uid,
          email: immediateEmail,
          explicitAvatarId: pendingLoginAvatarId,
          localAvatar: matchingSaved?.avatar,
          localAvatarUrl: matchingSaved?.avatarUrl,
          localAvatarId: matchingSaved?.avatarId,
        });
        const immediateProfile: UserProfile = {
          ...(matchingSaved || {}),
          uid: user.uid,
          email: immediateEmail,
          username: resolveAccountDisplayName(
            pendingSignupUsername ||
              savedAccountOverride?.username ||
              matchingSaved?.username ||
              user.displayName,
            immediateEmail
          ),
          avatar: immediateAvatar.avatar,
          avatarUrl: immediateAvatar.avatarUrl,
          avatarId: immediateAvatar.avatarId,
          role: verifiedAdminNow ? 'master_admin' : 'user',
          createdAt: matchingSaved?.createdAt || new Date().toISOString(),
          profilePickerCompleted: Boolean(
            savedAccountOverride?.profilePickerCompleted ||
              matchingSaved?.profilePickerCompleted ||
              hasCompletedProfilePickerForUser(user.uid, immediateEmail)
          ),
        };

        saveAccountProfileOverride(user.uid, immediateEmail, {
          avatarId: immediateAvatar.avatarId,
          avatar: immediateAvatar.avatar,
          avatarUrl: immediateAvatar.avatarUrl,
          username: immediateProfile.username,
          ...(immediateProfile.profilePickerCompleted ? { profilePickerCompleted: true } : {}),
        });

        // Commit authenticated session IMMEDIATELY so slow/offline WebView Firestore reads never cause login flashes or loops
        const pickerAlreadyDone = Boolean(
          immediateProfile.profilePickerCompleted ||
            profilePickerSessionDoneRef.current
        );
        profilePickerSessionDoneRef.current = pickerAlreadyDone;
        if (!pickerAlreadyDone && !showSplashRef.current) {
          setShowPostLoginProfilePicker(true);
        }
        setUserProfile(immediateProfile);
        persistUserSessionBackup({
          ...immediateProfile,
          role: verifiedAdminNow ? 'master_admin' : 'user',
        });
        window.clearTimeout(bootFailsafeTimer);
        setFirebaseAuthReady(true);
        setAuthChecking(false);

        if (verifiedAdminNow) {
          setAdminVerifyChecking(false);
          void verifyMasterAdminSession(false, user).catch(() => {});
        } else {
          setAdminVerifyChecking(false);
        }

        const resolvedLoginMethod = detectCurrentUserLoginMethod(null, immediateProfile.email);
        const resolvedAuthProvider = resolvedLoginMethod === 'Google' ? 'google' : 'email';
        const activeDeviceId = getOrCreateDeviceId();
        const resolvedPhotoUrl = String(user.photoURL || immediateProfile.avatarUrl || '').trim();

        void syncRegisteredUserSession({
          uid: user.uid,
          email: immediateProfile.email,
          username: immediateProfile.username,
          avatar: immediateProfile.avatar,
          photoURL: resolvedPhotoUrl,
          authProvider: resolvedAuthProvider,
          loginMethod: resolvedLoginMethod,
          isOnline: true,
          createdAt: immediateProfile.createdAt,
          isLoginEvent: Boolean(pendingSignupUsername || resolvedLoginMethod === 'Google'),
          forceWrite: true,
          skipFirestoreWrite: false,
        });

        // Non-blocking background profile hydration from Firestore (coalesced & quota-safe)
        void (async () => {
          if (isFirestoreUsersQuotaPaused()) return;
          try {
            const userRead = await readUserDocSafe(user.uid, { timeoutMs: 6000 });
            if (
              authSessionEpochRef.current !== callbackEpoch ||
              userRead.reason === 'quota' ||
              isFirestoreUsersQuotaPaused()
            ) {
              return;
            }
            if (!userRead.ok) {
              // Read timed out or transiently failed: ONLY write non-destructive session fields
              // so existing createdAt, custom username, custom avatar, passes, and role are preserved.
              const safeMergePayload: Record<string, unknown> = {
                uid: user.uid,
                email: immediateProfile.email,
                displayName: immediateProfile.username,
                username: immediateProfile.username,
                ...(resolvedPhotoUrl ? { photoURL: resolvedPhotoUrl } : {}),
                authProvider: resolvedAuthProvider,
                loginMethod: resolvedLoginMethod,
                deviceId: activeDeviceId,
                role: verifiedAdminNow ? 'master_admin' : 'user',
                lastActive: serverTimestamp(),
                lastActiveAt: Date.now(),
                isOnline: true,
              };
              if (pendingLoginAvatarId) {
                safeMergePayload.avatar = immediateProfile.avatar;
                safeMergePayload.avatarUrl = immediateProfile.avatarUrl;
                safeMergePayload.avatarId = immediateProfile.avatarId;
              }
              void setDoc(doc(db, 'users', user.uid), safeMergePayload, { merge: true }).catch(
                (err) => {
                  if (isFirestoreQuotaError(err)) {
                    markFirestoreUsersQuotaExceeded(
                      'Firestore quota exceeded writing users/{uid} in App'
                    );
                  }
                }
              );
              return;
            }
            if (userRead.exists && userRead.data) {
              const data = userRead.data as UserProfile;
              const hydratedEmail = cleanUserEmail || (data.email || '').trim().toLowerCase();
              const latestOverride = getSavedAccountProfileOverride(user.uid, hydratedEmail);
              const activePendingAvatarId = peekPendingLoginAvatarSelection();
              const resolvedHydratedAvatar = resolveEffectiveAccountAvatar({
                uid: user.uid,
                email: hydratedEmail,
                explicitAvatarId: activePendingAvatarId,
                firestoreAvatar: data.avatar,
                firestoreAvatarUrl: data.avatarUrl,
                firestoreAvatarId: data.avatarId,
                localAvatar: immediateProfile.avatar,
                localAvatarUrl: immediateProfile.avatarUrl,
                localAvatarId: immediateProfile.avatarId,
              });
              const hydratedUsername = resolveAccountDisplayName(
                pendingSignupUsername ||
                  latestOverride?.username ||
                  data.username ||
                  immediateProfile.username,
                hydratedEmail
              );
              const hydratedPickerCompleted = Boolean(
                data.profilePickerCompleted ||
                  latestOverride?.profilePickerCompleted ||
                  immediateProfile.profilePickerCompleted ||
                  hasCompletedProfilePickerForUser(user.uid, hydratedEmail)
              );
              if (hydratedPickerCompleted) {
                markProfilePickerCompletedForUser(user.uid, hydratedEmail);
                profilePickerSessionDoneRef.current = true;
                setShowPostLoginProfilePicker(false);
              }
              const hydratedProfile: UserProfile = {
                ...immediateProfile,
                ...data,
                uid: user.uid,
                email: hydratedEmail,
                username: hydratedUsername,
                avatar: resolvedHydratedAvatar.avatar,
                avatarUrl: resolvedHydratedAvatar.avatarUrl,
                avatarId: resolvedHydratedAvatar.avatarId,
                role: verifiedAdminNow ? 'master_admin' : 'user',
                profilePickerCompleted: hydratedPickerCompleted,
              };
              saveAccountProfileOverride(user.uid, hydratedEmail, {
                username: hydratedUsername,
                avatarId: resolvedHydratedAvatar.avatarId,
                avatar: resolvedHydratedAvatar.avatar,
                avatarUrl: resolvedHydratedAvatar.avatarUrl,
                ...(hydratedPickerCompleted ? { profilePickerCompleted: true } : {}),
              });
              setUserProfile(hydratedProfile);
              persistUserSessionBackup({
                ...hydratedProfile,
                role: verifiedAdminNow ? 'master_admin' : 'user',
              });
              const accountScopeKey = hydratedProfile.email
                ? getVerificationStorageScopeKey(`acct:${hydratedProfile.email}__${user.uid}`)
                : getVerificationStorageScopeKey(`uid:${user.uid}`);
              if (
                !verifiedAdminNow &&
                accountScopeKey !== 'anonymous' &&
                (data.passExpiresAt || data.passVerifiedAt)
              ) {
                const hydratedFromUserDoc = hydrateTimedAdGateFromFirestore(
                  data.passExpiresAt,
                  data.passVerifiedAt,
                  accountScopeKey
                );
                if (hydratedFromUserDoc) {
                  setAdGateUnlocked(true);
                }
              }
              const hasNoCustomAvatar =
                !data.avatar ||
                !data.avatarId ||
                isDefaultAnivoraAvatarUrl(data.avatar) ||
                data.avatarId === 'default' ||
                isPlainLetterOrSystemAvatar(data.avatar);

              if (!isFirestoreUsersQuotaPaused()) {
                const syncUpdatePayload: Record<string, unknown> = {
                  uid: user.uid,
                  email: hydratedProfile.email,
                  authProvider: resolvedAuthProvider,
                  loginMethod: resolvedLoginMethod,
                  deviceId: activeDeviceId,
                  ...(resolvedPhotoUrl ? { photoURL: resolvedPhotoUrl } : {}),
                  lastActive: serverTimestamp(),
                  lastActiveAt: Date.now(),
                  isOnline: true,
                };
                if (
                  Boolean(activePendingAvatarId) ||
                  hasNoCustomAvatar ||
                  (pendingSignupUsername && data.username !== pendingSignupUsername)
                ) {
                  syncUpdatePayload.avatar = hydratedProfile.avatar;
                  syncUpdatePayload.avatarUrl = hydratedProfile.avatarUrl;
                  syncUpdatePayload.avatarId = hydratedProfile.avatarId;
                  syncUpdatePayload.username = hydratedProfile.username;
                  syncUpdatePayload.displayName = hydratedProfile.username;
                }
                setDoc(doc(db, 'users', user.uid), syncUpdatePayload, { merge: true })
                  .then(() => {
                    invalidateUserDocCache(user.uid);
                  })
                  .catch((err) => {
                    if (isFirestoreQuotaError(err)) {
                      markFirestoreUsersQuotaExceeded('Firestore quota exceeded updating users/{uid}');
                    }
                  });
              }
            } else if (!isFirestoreUsersQuotaPaused()) {
              const newDocPayload = {
                ...immediateProfile,
                displayName: immediateProfile.username,
                ...(resolvedPhotoUrl ? { photoURL: resolvedPhotoUrl } : {}),
                authProvider: resolvedAuthProvider,
                deviceId: activeDeviceId,
                role: verifiedAdminNow ? ('master_admin' as const) : ('user' as const),
                loginMethod: resolvedLoginMethod,
                lastActive: serverTimestamp(),
                lastLoginAt: Date.now(),
                lastActiveAt: Date.now(),
                loginCount: increment(1),
                isOnline: true,
              };
              try {
                await setDoc(doc(db, 'users', user.uid), newDocPayload, { merge: true });
                invalidateUserDocCache(user.uid);
              } catch (err) {
                if (isFirestoreQuotaError(err)) {
                  markFirestoreUsersQuotaExceeded('Firestore quota exceeded creating users/{uid}');
                } else if (isFirestorePermissionError(err)) {
                  return;
                }
              }
            }
          } catch (err) {
            if (isFirestoreQuotaError(err)) {
              markFirestoreUsersQuotaExceeded('Firestore quota exceeded hydrating users/{uid}');
            }
            // Non-blocking profile sync
          }
        })();
        return;
      } else {
        // Wait for any pending Google OAuth redirect result BEFORE treating a null auth callback as signed-out
        if (canResolveRedirectResult) {
          try {
            const settledRedirect = await Promise.race([
              redirectResultPromise,
              new Promise<null>((resolve) =>
                setTimeout(() => resolve(null), hasPendingRedirect ? 5000 : 2500)
              ),
            ]);
            const recoveredRedirectUser = settledRedirect?.user || auth.currentUser;
            if (recoveredRedirectUser && !recoveredRedirectUser.isAnonymous) {
              explicitLogoutRef.current = false;
              clearGoogleRedirectPendingMarkers();
              const cleanRedirectEmail = resolveFirebaseUserEmail(recoveredRedirectUser);
              const isOwner = isVerifiedOwnerEmail(cleanRedirectEmail) || isCurrentUserVerifiedAdmin(recoveredRedirectUser);
              const override = getSavedAccountProfileOverride(recoveredRedirectUser.uid, cleanRedirectEmail);
              const avatar = resolveEffectiveAccountAvatar({
                uid: recoveredRedirectUser.uid,
                email: cleanRedirectEmail,
                firestoreAvatar: override?.avatar,
                firestoreAvatarUrl: override?.avatarUrl,
                firestoreAvatarId: override?.avatarId,
              });
              const displayName = resolveAccountDisplayName(
                override?.username || recoveredRedirectUser.displayName,
                cleanRedirectEmail
              );
              const alreadyDonePicker = Boolean(
                hasCompletedProfilePickerForUser(recoveredRedirectUser.uid, cleanRedirectEmail) ||
                  override?.profilePickerCompleted
              );
              profilePickerSessionDoneRef.current = alreadyDonePicker;
              setShowPostLoginProfilePicker(!alreadyDonePicker);
              const recoveredProfile: UserProfile = {
                uid: recoveredRedirectUser.uid,
                email: cleanRedirectEmail,
                username: displayName,
                avatar: avatar.avatar,
                avatarUrl: avatar.avatarUrl,
                avatarId: avatar.avatarId,
                role: isOwner ? 'master_admin' : 'user',
                createdAt: new Date().toISOString(),
                ...(alreadyDonePicker ? { profilePickerCompleted: true } : {}),
              };
              setUserProfile(recoveredProfile);
              persistUserSessionBackup(recoveredProfile);
              setFirebaseUser(recoveredRedirectUser);
              window.clearTimeout(bootFailsafeTimer);
              setFirebaseAuthReady(true);
              setAuthChecking(false);
              return;
            }
          } catch {
            // ignore redirect lookup error and continue
          }
        }
        // Ignore stale null callback if a newer Firebase sign-in already completed
        if (auth.currentUser) {
          window.clearTimeout(bootFailsafeTimer);
          setFirebaseAuthReady(true);
          setAuthChecking(false);
          return;
        }
        try {
          if (typeof (auth as any).authStateReady === 'function') {
            await (auth as any).authStateReady();
          }
        } catch {
          // ignore authStateReady error
        }
        if (authSessionEpochRef.current !== callbackEpoch || auth.currentUser) {
          window.clearTimeout(bootFailsafeTimer);
          setFirebaseAuthReady(true);
          setAuthChecking(false);
          return;
        }
        // Never grant admin privileges when Firebase Auth has no active signed-in user
        clearAdminSessionState(true);
        setIsMasterAdmin(false);
        setShowAdmin(false);
        setShowOwnerSetup(false);
        const saved = loadSavedUserProfile();
        const savedEmail = String(saved?.email || '').trim().toLowerCase();
        const savedIsGuest = Boolean(
          saved &&
            ((saved.uid || '').trim().startsWith('guest_') || isGuestEmail(saved.email))
        );
        if (saved && savedIsGuest && !explicitLogoutRef.current) {
          const guestAvatar = resolveEffectiveAccountAvatar({
            uid: saved.uid,
            email: saved.email,
            localAvatar: saved.avatar,
            localAvatarUrl: saved.avatarUrl,
            localAvatarId: saved.avatarId,
          });
          const downgradedProfile: UserProfile = {
            ...saved,
            avatar: guestAvatar.avatar,
            avatarUrl: guestAvatar.avatarUrl,
            avatarId: guestAvatar.avatarId,
            role: 'user',
          };
          setUserProfile(downgradedProfile);
          void registerOrHeartbeatGuestUser({
            currentScreen: 'Home Hub • Guest',
            isOnline: true,
            forceGuest: true,
          });
          setAdminAccessReason('Authentication required. Sign in with an authorized Admin account.');
          setAdminVerifyChecking(false);
        } else if (
          saved &&
          !savedIsGuest &&
          !explicitLogoutRef.current &&
          saved.uid &&
          !isVerifiedOwnerEmail(savedEmail)
        ) {
          // Preserve non-owner signed-in account profile on WebView/APK cold boot if Firebase SDK persistence hasn't restored yet
          const coldBootAvatar = resolveEffectiveAccountAvatar({
            uid: saved.uid,
            email: savedEmail,
            localAvatar: saved.avatar,
            localAvatarUrl: saved.avatarUrl,
            localAvatarId: saved.avatarId,
          });
          setUserProfile({
            ...saved,
            avatar: coldBootAvatar.avatar,
            avatarUrl: coldBootAvatar.avatarUrl,
            avatarId: coldBootAvatar.avatarId,
            role: 'user',
          });
          setAdminAccessReason('Authentication required. Sign in with an authorized Admin account.');
          setAdminVerifyChecking(false);
        } else {
          if (explicitLogoutRef.current) {
            clearUserSessionBackup();
          }
          setUserProfile(null);
          setAdGateUnlocked(false);
          setAdminAccessReason('Authentication required. Sign in with an authorized Admin account.');
          setAdminVerifyChecking(false);
        }
      }
      if (authSessionEpochRef.current === callbackEpoch) {
        window.clearTimeout(bootFailsafeTimer);
        setFirebaseAuthReady(true);
        setAuthChecking(false);
      }
    });

    return () => {
      window.clearTimeout(bootFailsafeTimer);
      unsubscribe();
    };
  }, [refreshMasterAdminVerification]);

  // Merge live Firestore catalog + vault (preserving all Bollywood, Hollywood, Anime Series & Anime Movies)
  const fetchAnime = useCallback(async (forceRefresh: boolean = false) => {
    try {
      setCatalogNotice(null);
      const deletedIds = readDeletedIds();
      const immediateAdmin = getImmediateLocalAdminItems().filter(
        (a) => a?.id && !deletedIds.has(a.id)
      );

      if (immediateAdmin.length > 0) {
        startTransition(() => {
          setAnimeList((prev) =>
            deduplicateAnimeList([
              ...immediateAdmin,
              ...prev.filter((a) => a?.id && !deletedIds.has(a.id)),
            ])
          );
        });
      }

      const dbCatalog = await getAnimeCatalog(forceRefresh);
      const latestAdmin = getImmediateLocalAdminItems().filter(
        (a) => a?.id && !deletedIds.has(a.id)
      );
      const vaultItems = (loadPermanentVault().allItems || []).filter(
        (a) => a?.id && !deletedIds.has(a.id)
      );
      const baseMerged = deduplicateAnimeList([
        ...latestAdmin,
        ...dbCatalog.filter((a) => a?.id && !deletedIds.has(a.id)),
        ...vaultItems,
      ]);

      if (baseMerged.length > 0) {
        saveItemsToPermanentVault(baseMerged);
      }

      const cachedExpanded = getCachedExpandedMoviesCatalog().filter(
        (a) => a?.id && !deletedIds.has(a.id)
      );
      const existingIds = new Set(baseMerged.map((m) => m.id));
      const makeScopedTmdbKey = (entry: Anime): string => {
        const tid = Number(entry?.tmdbId) || 0;
        if (tid <= 0) return '';
        const typeLower = String(entry?.type || '').toLowerCase();
        const isTv =
          typeLower.includes('series') ||
          typeLower === 'tv' ||
          String(entry?.id || '').toLowerCase().startsWith('tmdb-tv-');
        return `${isTv ? 'tv' : 'movie'}:${tid}`;
      };
      const makeScopedTitleKey = (entry: Anime): string => {
        const nt = String(entry?.title || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        if (!nt) return '';
        const typeLower = String(entry?.type || '').toLowerCase();
        const isTv =
          typeLower.includes('series') ||
          typeLower === 'tv' ||
          String(entry?.id || '').toLowerCase().startsWith('tmdb-tv-');
        const yr = Number(entry?.releaseYear) || 0;
        return `${isTv ? 'tv' : 'movie'}:${nt}:${yr > 1920 ? yr : 'any'}`;
      };
      const existingTmdb = new Set(baseMerged.map(makeScopedTmdbKey).filter(Boolean));
      const existingImdb = new Set(
        baseMerged.map((m) => String((m as any).imdbId || '').trim().toLowerCase()).filter(Boolean)
      );
      const existingTitles = new Set(baseMerged.map(makeScopedTitleKey).filter(Boolean));
      const uniqueExpanded = cachedExpanded.filter((item) => {
        if (existingIds.has(item.id)) return false;
        const tmdbKey = makeScopedTmdbKey(item);
        if (tmdbKey && existingTmdb.has(tmdbKey)) return false;
        const imdb = String((item as any).imdbId || '').trim().toLowerCase();
        if (imdb && existingImdb.has(imdb)) return false;
        const scopedTitle = makeScopedTitleKey(item);
        if (scopedTitle && existingTitles.has(scopedTitle)) return false;
        return true;
      });
      const mergedList = [...baseMerged, ...uniqueExpanded];
      startTransition(() => {
        setAnimeList(mergedList);
      });

      // Non-blocking deferred TMDB auto-poster & metadata enrichment so startup rendering is never stalled
      window.setTimeout(() => {
        const runEnrich = () => {
          void enrichCatalogWithTmdbPosters(baseMerged).then(({ updatedList, changed }) => {
            if (changed && updatedList.length > 0) {
              const enrichedById = new Map(updatedList.filter((u) => u?.id).map((u) => [u.id, u]));
              let latestMergedForVault: Anime[] | null = null;
              startTransition(() => {
                setAnimeList((prev) => {
                  const currentDeleted = readDeletedIds();
                  const freshAdmin = getImmediateLocalAdminItems().filter(
                    (a) => a?.id && !currentDeleted.has(a.id)
                  );
                  const nextList = deduplicateAnimeList([
                    ...freshAdmin,
                    ...prev
                      .filter((item) => item?.id && !currentDeleted.has(item.id))
                      .map((item) => {
                        const enriched = enrichedById.get(item.id);
                        if (!enriched) return item;
                        return {
                          ...enriched,
                          ...item,
                          posterUrl: item.posterUrl || enriched.posterUrl,
                          bannerUrl: item.bannerUrl || enriched.bannerUrl,
                          tmdbId: item.tmdbId || enriched.tmdbId,
                        };
                      }),
                  ]);
                  latestMergedForVault = nextList;
                  return nextList;
                });
              });
              window.setTimeout(() => {
                if (latestMergedForVault && latestMergedForVault.length > 0) {
                  saveItemsToPermanentVault(latestMergedForVault);
                }
              }, 350);
            }
          });
        };
        const win = window as Window & {
          requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        };
        if (typeof win.requestIdleCallback === 'function') {
          win.requestIdleCallback(runEnrich, { timeout: 2000 });
        } else {
          runEnrich();
        }
      }, showSplashRef.current ? 4200 : 2800);
    } catch {
      startTransition(() => {
        setAnimeList((prev) => {
          const localAdmin = getImmediateLocalAdminItems();
          const combined = deduplicateAnimeList([...localAdmin, ...prev]);
          return combined;
        });
      });
    }
  }, []);

  useEffect(() => {
    void fetchAnime(false);
  }, [fetchAnime]);

  // Non-blocking progressive auto-loader for 1,000+ verified TMDB & expanded catalog movies (appended strictly behind existing movies)
  useEffect(() => {
    let cancelled = false;

    const appendExpandedSnapshot = (expanded: Anime[]) => {
      if (cancelled || !expanded || expanded.length === 0) return;
      const deletedIds = readDeletedIds();
      startTransition(() => {
        setAnimeList((prev) => {
          const nextList = prev.slice();
          const indexById = new Map<string, number>();
          const indexByTmdb = new Map<string, number>();
          const indexByImdb = new Map<string, number>();
          const indexByTitle = new Map<string, number>();

          const makeTmdbKey = (entry: Anime): string => {
            const tid = Number(entry.tmdbId) || 0;
            if (tid <= 0) return '';
            const isTv =
              String(entry.type || '').toLowerCase().includes('series') ||
              String(entry.type || '').toLowerCase() === 'tv' ||
              String(entry.id || '').toLowerCase().startsWith('tmdb-tv-');
            return `${isTv ? 'tv' : 'movie'}:${tid}`;
          };

          const makeTitleKey = (entry: Anime): string => {
            const nt = String(entry.title || '').toLowerCase().replace(/[^a-z0-9]/g, '');
            if (!nt) return '';
            const isTv =
              String(entry.type || '').toLowerCase().includes('series') ||
              String(entry.type || '').toLowerCase() === 'tv' ||
              String(entry.id || '').toLowerCase().startsWith('tmdb-tv-');
            const yr = Number(entry.releaseYear) || 0;
            return `${isTv ? 'tv' : 'movie'}:${nt}:${yr > 1920 ? yr : 'any'}`;
          };

          for (let idx = 0; idx < nextList.length; idx++) {
            const m = nextList[idx];
            if (!m?.id) continue;
            indexById.set(m.id, idx);
            const tmdbKey = makeTmdbKey(m);
            if (tmdbKey && !indexByTmdb.has(tmdbKey)) indexByTmdb.set(tmdbKey, idx);
            const imdb = String((m as any).imdbId || '').trim().toLowerCase();
            if (imdb && !indexByImdb.has(imdb)) indexByImdb.set(imdb, idx);
            const scopedTitle = makeTitleKey(m);
            if (scopedTitle && !indexByTitle.has(scopedTitle)) indexByTitle.set(scopedTitle, idx);
          }

          const toAppend: Anime[] = [];
          let mutatedExisting = false;

          for (const item of expanded) {
            if (!item?.id || deletedIds.has(item.id)) continue;
            const tmdbKey = makeTmdbKey(item);
            const imdb = String((item as any).imdbId || '').trim().toLowerCase();
            const scopedTitle = makeTitleKey(item);

            const existingIdx =
              indexById.get(item.id) ??
              (tmdbKey ? indexByTmdb.get(tmdbKey) : undefined) ??
              (imdb ? indexByImdb.get(imdb) : undefined) ??
              (scopedTitle ? indexByTitle.get(scopedTitle) : undefined);

            if (existingIdx !== undefined) {
              const existing = nextList[existingIdx];
              const existingTid = Number(existing?.tmdbId) || 0;
              const itemTid = Number(item?.tmdbId) || 0;
              const existingYr = Number(existing?.releaseYear) || 0;
              const itemYr = Number(item?.releaseYear) || 0;
              const isSameFilm =
                (existingTid > 0 && itemTid > 0 ? existingTid === itemTid : true) &&
                (existingYr > 1920 && itemYr > 1920 ? Math.abs(existingYr - itemYr) <= 1 : true);
              // Backfill verified direct stream ONLY when exact film identity matches (never cross-attach remakes)
              if (existing && isSameFilm && !hasPlayableDirectStream(existing) && hasPlayableDirectStream(item)) {
                nextList[existingIdx] = {
                  ...existing,
                  videoUrl: item.videoUrl || existing.videoUrl,
                  streamType: item.streamType || existing.streamType,
                  servers:
                    Array.isArray(item.servers) && item.servers.length > 0
                      ? item.servers
                      : existing.servers,
                };
                mutatedExisting = true;
              }
              continue;
            }

            if (isExcludedBiggBossItem(item)) continue;
            const newIdx = nextList.length + toAppend.length;
            indexById.set(item.id, newIdx);
            if (tmdbKey) indexByTmdb.set(tmdbKey, newIdx);
            if (imdb) indexByImdb.set(imdb, newIdx);
            if (scopedTitle) indexByTitle.set(scopedTitle, newIdx);
            toAppend.push(item);
          }

          if (toAppend.length === 0 && !mutatedExisting) return prev;
          return toAppend.length > 0 ? [...nextList, ...toAppend] : nextList;
        });
      });
    };

    const unsubscribe = subscribeExpandedCatalogUpdates(appendExpandedSnapshot);
    const loadTimer = window.setTimeout(
      () => {
        if (!cancelled) {
          void loadExpandedMoviesCatalog().then(appendExpandedSnapshot);
        }
      },
      showSplashRef.current ? 1550 : 0
    );

    return () => {
      cancelled = true;
      window.clearTimeout(loadTimer);
      unsubscribe();
    };
  }, []);

  // Real-time silent auto-removal: whenever a broken movie's tmdbId or string ID is added to
  // `app_config/blocked_movies` (or if any legacy Internet Archive auto-post item is present),
  // remove it from the active catalog immediately across Home, Hero Banner, Search, and Similar Movies
  useEffect(() => {
    startTransition(() => {
      setAnimeList((prev) => {
        const filtered = prev.filter((item) => {
          if (!item || isInternetArchiveAutoPostItem(item) || isExcludedBiggBossItem(item)) return false;
          const tid = Number(item?.tmdbId);
          if (Number.isInteger(tid) && tid > 0 && blockedMovieTmdbIds.has(tid)) return false;
          const normId = String(item?.id || '').trim().toLowerCase();
          if (normId && blockedMovieIds.has(normId)) return false;
          return true;
        });
        return filtered.length === prev.length ? prev : filtered;
      });
    });
  }, [blockedMovieTmdbIds, blockedMovieIds]);

  // Automatic one-time Master Admin cleanup: silently delete any legacy `auto_daily_movies` docs
  // (and `app_config/daily_sync`) in Firestore on app load so old 1930s-1960s films disappear immediately for all users
  const hasPurgedAutoDailyRef = useRef(false);
  useEffect(() => {
    const activeUser = auth.currentUser;
    const canPurge =
      Boolean(activeUser && firebaseUser && activeUser.uid === firebaseUser.uid) &&
      resolveFirebaseUserEmail(activeUser) === 'taniyaop29@gmail.com' &&
      isMasterAdmin &&
      isCurrentUserVerifiedAdmin(activeUser);
    if (!canPurge || hasPurgedAutoDailyRef.current) return;
    hasPurgedAutoDailyRef.current = true;

    void (async () => {
      try {
        // Clear any stale browser localStorage caches from the removed daily auto-post feature
        if (typeof window !== 'undefined') {
          try {
            localStorage.removeItem('anivora_daily_auto_movies_v2');
            localStorage.removeItem('anivora_daily_auto_movies_v1');
          } catch {
            // ignore storage errors
          }
        }
        const snap = await getDocs(collection(db, 'auto_daily_movies'));
        if (!snap.empty) {
          await Promise.allSettled(
            snap.docs.map((d) => deleteDoc(doc(db, 'auto_daily_movies', d.id)))
          );
        }
        await deleteDoc(doc(db, 'app_config', 'daily_sync')).catch(() => {});
      } catch {
        // Fail silently without logging console errors
      }
    })();
  }, [firebaseUser, isMasterAdmin]);

  // Instant 0ms listener for Admin Panel saves ('anivora-catalog-upsert'), deletes ('anivora-catalog-deleted') and DB wipes ('anivora-catalog-flushed')
  useEffect(() => {
    const handleCatalogUpsert = (e: Event) => {
      const item = (e as CustomEvent<Anime>).detail;
      if (!item || !item.id || isEmptyPosterOrSeedDoc(item.id, item as any)) return;
      saveItemsToPermanentVault([item]);
      setAnimeList((prev) => deduplicateAnimeList([item, ...prev.filter((a) => a && a.id !== item.id)]));
      const currentSelected = selectedAnimeRef.current;
      if (currentSelected) {
        const curTitle = String(currentSelected.title || '').trim().toLowerCase();
        const itemTitle = String(item.title || '').trim().toLowerCase();
        const itemAliases = Array.isArray((item as any).aliasIds) ? (item as any).aliasIds : [];
        const matchesSelected =
          currentSelected.id === item.id ||
          itemAliases.includes(currentSelected.id) ||
          (curTitle && itemTitle && curTitle === itemTitle);
        if (matchesSelected) {
          setSelectedAnime((prev) => (prev ? { ...prev, ...item } : prev));
        }
      }
    };
    const handleCatalogDeleted = (e: Event) => {
      const detail = (e as CustomEvent<{ id?: string; title?: string }>).detail;
      const deletedId = String(detail?.id || '').trim();
      const deletedTitle = String(detail?.title || '').trim().toLowerCase();
      if (deletedId || deletedTitle) {
        removeItemFromPermanentVault(deletedId, detail?.title);
        setAnimeList((prev) =>
          prev.filter((a) => {
            if (!a) return false;
            if (deletedId && a.id === deletedId) return false;
            if (deletedTitle && String(a.title || '').trim().toLowerCase() === deletedTitle) return false;
            return true;
          })
        );
        if (
          selectedAnimeRef.current &&
          ((deletedId && selectedAnimeRef.current.id === deletedId) ||
            (deletedTitle && String(selectedAnimeRef.current.title || '').trim().toLowerCase() === deletedTitle))
        ) {
          setSelectedAnime(null);
        }
      }
    };
    const handleCatalogFlushed = () => {
      setAnimeList([]);
      if (!selectedAnimeRef.current) {
        setSelectedAnime(null);
      }
      setPlayingEpisode(null);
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

  // Real-time subscription to Firestore 'anime' and 'movies' collections
  // Defer background catalog re-renders while splash or video player is active to prevent launch/playback jank
  const pendingCatalogRefreshRef = useRef(false);
  useEffect(() => {
    const unsubscribeCatalog = subscribeToCatalogRealtime(() => {
      if (playingEpisodeRef.current || showSplashRef.current) {
        pendingCatalogRefreshRef.current = true;
        return;
      }
      void fetchAnime(true);
    });
    return () => unsubscribeCatalog();
  }, [fetchAnime]);

  useEffect(() => {
    if (!playingEpisode && !showSplash && pendingCatalogRefreshRef.current) {
      pendingCatalogRefreshRef.current = false;
      void fetchAnime(true);
    }
  }, [playingEpisode, showSplash, fetchAnime]);

  const effectiveUid = firebaseUser?.uid || userProfile?.uid || 'guest_local';

  // Record 100% real unique device install/activation once per device in Firestore (deferred post-paint)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void recordUniqueAppInstall();
    }, 1500);
    return () => window.clearTimeout(timer);
  }, []);

  // Fetch Watchlist from Firestore (registered) or localStorage (guest)
  useEffect(() => {
    if (!effectiveUid) return;
    let mounted = true;
    getUserWatchlist(effectiveUid).then((ids) => {
      if (mounted) {
        startTransition(() => {
          setWatchlistIds(ids);
        });
      }
    });
    return () => {
      mounted = false;
    };
  }, [effectiveUid]);

  // Live Active User 20s Heartbeat + 24h Pass & Visibility/Native-Resume Sync (mirrors registered user presence cleanly)
  useEffect(() => {
    const activeAuth = auth.currentUser || firebaseUser;
    const uid = activeAuth?.uid || effectiveUid;
    if (!activeAuth || activeAuth.isAnonymous || !uid || uid.startsWith('guest_')) return;

    // Ensure a signed-in registered account is never double-counted as an online guest on this device
    void registerOrHeartbeatGuestUser({ currentScreen: 'Signed In Account', isOnline: false });

    const AUTH_OFFLINE_GRACE_MS = 5_000;
    let offlineGraceTimer: ReturnType<typeof setTimeout> | null = null;
    let disposedPresence = false;

    const cancelPendingOffline = () => {
      if (offlineGraceTimer !== null) {
        clearTimeout(offlineGraceTimer);
        offlineGraceTimer = null;
      }
    };

    const pulseOnline = (opts?: { passUnlockedUntil?: number; forceWrite?: boolean }) => {
      if (disposedPresence) return;
      cancelPendingOffline();
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      void updateUserActivity(uid, undefined, {
        isOnline: true,
        ...(opts?.passUnlockedUntil ? { passUnlockedUntil: opts.passUnlockedUntil } : {}),
        forceWrite: opts?.forceWrite ?? true,
      });
    };

    const scheduleGracefulOffline = () => {
      if (disposedPresence || offlineGraceTimer !== null) return;
      offlineGraceTimer = setTimeout(() => {
        offlineGraceTimer = null;
        if (disposedPresence) return;
        if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
          pulseOnline({ forceWrite: true });
          return;
        }
        void updateUserActivity(uid, undefined, { isOnline: false, forceWrite: true });
      }, AUTH_OFFLINE_GRACE_MS);
    };

    if (typeof document === 'undefined' || !document.hidden) {
      pulseOnline({ forceWrite: true });
    }
    const interval = setInterval(() => {
      if (!document.hidden && navigator.onLine !== false) {
        void updateUserActivity(uid, undefined, { isOnline: true, forceWrite: true });
      }
    }, 20_000);

    const handleVisibility = () => {
      if (typeof document === 'undefined') return;
      if (document.visibilityState === 'visible') {
        pulseOnline({ forceWrite: true });
      } else {
        scheduleGracefulOffline();
      }
    };

    const handleFocusOrOnline = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      pulseOnline({ forceWrite: true });
    };

    const handlePassUnlocked = (event: Event) => {
      const custom = event as CustomEvent<{ unlockUntilMs?: number }>;
      const unlockUntilMs = Number(custom?.detail?.unlockUntilMs || 0);
      pulseOnline({
        passUnlockedUntil: unlockUntilMs > 0 ? unlockUntilMs : undefined,
        forceWrite: true,
      });
    };

    const handlePageHide = () => {
      cancelPendingOffline();
      void updateUserActivity(uid, undefined, { isOnline: false, forceWrite: true });
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocusOrOnline);
    window.addEventListener('online', handleFocusOrOnline);
    window.addEventListener('offline', handlePageHide);
    window.addEventListener('anivora-24h-ad-gate-updated', handlePassUnlocked);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('beforeunload', handlePageHide);

    let nativeResumeHandle: { remove: () => Promise<void> } | null = null;
    if (Capacitor.isNativePlatform()) {
      void CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        if (disposedPresence) return;
        if (isActive) {
          pulseOnline({ forceWrite: true });
        } else {
          scheduleGracefulOffline();
        }
      })
        .then((handle) => {
          if (disposedPresence) {
            void handle.remove().catch(() => {});
          } else {
            nativeResumeHandle = handle;
          }
        })
        .catch(() => {});
    }

    return () => {
      disposedPresence = true;
      cancelPendingOffline();
      clearInterval(interval);
      if (nativeResumeHandle) {
        void nativeResumeHandle.remove().catch(() => {});
        nativeResumeHandle = null;
      }
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocusOrOnline);
      window.removeEventListener('online', handleFocusOrOnline);
      window.removeEventListener('offline', handlePageHide);
      window.removeEventListener('anivora-24h-ad-gate-updated', handlePassUnlocked);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('beforeunload', handlePageHide);
    };
  }, [effectiveUid, firebaseUser]);

  // Staggered idle-time prewarm for lazy tab & detail chunks after Splash exits (zero frame drops on launch or taps)
  useEffect(() => {
    if (showSplash || typeof window === 'undefined') return;
    if (typeof navigator !== 'undefined') {
      if (navigator.onLine === false) return;
      const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
      if (conn?.saveData) return;
    }

    let cancelled = false;
    let idleId1: number | null = null;
    let idleId2: number | null = null;
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };

    const prewarmPrimary = () => {
      if (cancelled || document.hidden) return;
      void import('./components/AnimeDetailsModal').catch(() => {});
      void import('./components/PlatformFullScreenView').catch(() => {});
      void import('./components/SearchView').catch(() => {});
    };

    const prewarmSecondary = () => {
      if (cancelled || document.hidden) return;
      void import('./components/HubView').catch(() => {});
      void import('./components/WatchlistView').catch(() => {});
      void import('./components/ProfileView').catch(() => {});
      void import('./components/SpotifyMusicView').catch(() => {});
      void import('./components/VideoPlayer').catch(() => {});
    };

    const delayTimer1 = window.setTimeout(() => {
      if (cancelled) return;
      if (typeof win.requestIdleCallback === 'function') {
        idleId1 = win.requestIdleCallback(prewarmPrimary, { timeout: 1200 });
      } else {
        prewarmPrimary();
      }
    }, 450);

    const delayTimer2 = window.setTimeout(() => {
      if (cancelled) return;
      if (typeof win.requestIdleCallback === 'function') {
        idleId2 = win.requestIdleCallback(prewarmSecondary, { timeout: 1800 });
      } else {
        prewarmSecondary();
      }
    }, 1300);

    return () => {
      cancelled = true;
      window.clearTimeout(delayTimer1);
      window.clearTimeout(delayTimer2);
      if (idleId1 !== null && typeof win.cancelIdleCallback === 'function') {
        win.cancelIdleCallback(idleId1);
      }
      if (idleId2 !== null && typeof win.cancelIdleCallback === 'function') {
        win.cancelIdleCallback(idleId2);
      }
    };
  }, [showSplash]);

  // Watchlist toggle handler with functional state update & Firestore sync
  const handleToggleWatchlist = useCallback(async (animeId: string) => {
    if (!effectiveUid) return;
    setWatchlistIds((prev) =>
      prev.includes(animeId) ? prev.filter((id) => id !== animeId) : [...prev, animeId]
    );
    await toggleWatchlistItem(effectiveUid, animeId);
  }, [effectiveUid]);

  const handleTabChange = useCallback(
    (nextTab: TabType) => {
      if (nextTab === currentTabRef.current) {
        if (nextTab === 'home' && typeof window !== 'undefined') {
          tabScrollPositionsRef.current.home = 0;
          schedulePersistTabScrolls();
          window.scrollTo({ top: 0, left: 0, behavior: 'smooth' });
          document.documentElement?.scrollTo?.({ top: 0, left: 0, behavior: 'smooth' });
          document.body?.scrollTo?.({ top: 0, left: 0, behavior: 'smooth' });
          window.dispatchEvent(new CustomEvent('anivora-home-scroll-top'));
        }
        return;
      }
      const prevTab = currentTabRef.current;
      saveTabScrollPosition(prevTab, false);
      currentTabRef.current = nextTab;

      // Update active tab highlight synchronously in 0ms
      setCurrentTab(nextTab);

      // Reveal target tab inside startTransition so the dock pill glides at 60/120fps with zero tap stutter
      startTransition(() => {
        if (!mountedTabsRef.current[nextTab]) {
          setMountedTabs((prev) => (prev[nextTab] ? prev : { ...prev, [nextTab]: true }));
        }
        setRenderedTab(nextTab);
      });
      restoreTabScrollPosition(nextTab);
    },
    [restoreTabScrollPosition, saveTabScrollPosition, schedulePersistTabScrolls]
  );

  const openSelectedAnimeNow = useCallback(
    (safeAnime: Anime) => {
      const current = selectedAnimeRef.current;
      if (current && current.id === safeAnime.id) {
        return;
      }

      if (current) {
        const modalEl = document.querySelector('[data-anivora-details-scroll="true"]') as HTMLElement | null;
        detailsHistoryRef.current.push({
          anime: current,
          scrollTop: modalEl ? Math.max(0, modalEl.scrollTop) : 0,
        });
      }

      selectedAnimeRef.current = safeAnime;
      setModalScrollRestore({ animeId: safeAnime.id, top: 0 });
      setSelectedAnime(safeAnime);

      queueMicrotask(() => {
        if (!current) {
          saveTabScrollPosition(currentTabRef.current, false);
        }
        pushSyntheticNavHistory('details', safeAnime.id);
        const candidateStream = (safeAnime.videoUrl || (safeAnime as any).streamUrl || '').trim();
        if (candidateStream) {
          pingRenderKeepAlive(candidateStream);
          prewarmStreamUrl(candidateStream);
        }
      });
    },
    [pushSyntheticNavHistory, saveTabScrollPosition]
  );

  const launchEpisodePlayerNow = useCallback(
    (ep: Episode) => {
      const alreadyPlaying = Boolean(playingEpisodeRef.current);
      if (!selectedAnimeRef.current && !alreadyPlaying) {
        saveTabScrollPosition(currentTabRef.current);
      }
      const candidateStream = String(
        (ep as any).streamUrl || (ep as any).hlsUrl || ep.videoUrl || (ep as any).embedUrl || ''
      ).trim();
      if (candidateStream) {
        pingRenderKeepAlive(candidateStream);
        prewarmStreamUrl(candidateStream);
      }
      setPendingPlayEpisode(null);
      playingEpisodeRef.current = ep;
      setPlayingEpisode(ep);
      if (!alreadyPlaying) {
        pushSyntheticNavHistory('player', ep.id || 'stream');
      }
    },
    [pushSyntheticNavHistory, saveTabScrollPosition]
  );

  const normalizeAnimeSelection = useCallback((anime: Anime): Anime => {
    const rawId = String(anime.id || (anime as any)._id || (anime as any).docId || '').trim();
    const safeId = rawId || `title-${Date.now()}`;
    const rawIdLower = safeId.toLowerCase();
    const rawTypeLower = String(anime.type || '').trim().toLowerCase();
    const isExplicitTvId = rawIdLower.startsWith('tmdb-tv-') || rawIdLower.startsWith('series-');
    const isExplicitMovieId =
      rawIdLower.startsWith('tmdb-movie-') ||
      rawIdLower.startsWith('tmdb-spotlight-') ||
      rawIdLower.startsWith('tmdb-crowd-') ||
      rawIdLower.startsWith('tmdb-auto-') ||
      rawIdLower.startsWith('tmdb-featured-') ||
      rawIdLower.startsWith('tmdb-anime-movie-') ||
      rawIdLower.startsWith('tmdb-srk-');

    const extractedIdMatch = safeId.match(
      /^tmdb[-_](?:(?:tv|movie|spotlight|auto|featured|anime-movie|srk|crowd(?:-[a-z0-9]+)*|ep)[-_])?(\d+)$/i
    );
    const resolvedTmdbId =
      Number(anime.tmdbId) > 0
        ? Number(anime.tmdbId)
        : extractedIdMatch?.[1]
          ? Number(extractedIdMatch[1])
          : undefined;

    const isExplicitMovieType =
      rawTypeLower === 'movie' ||
      rawTypeLower === 'film' ||
      rawTypeLower === 'feature film' ||
      rawTypeLower === 'anime movie' ||
      rawTypeLower === 'anime film' ||
      rawTypeLower === 'animated movie';

    const normalizedType: Anime['type'] = isExplicitTvId
      ? 'TV Series'
      : isExplicitMovieId || isExplicitMovieType
        ? 'Movie'
        : anime.type || 'Movie';

    const isMovieSelection = normalizedType === 'Movie';

    return {
      ...anime,
      id: safeId,
      ...(resolvedTmdbId && resolvedTmdbId > 0 ? { tmdbId: resolvedTmdbId } : {}),
      type: normalizedType,
      ...(isMovieSelection ? { totalSeasons: 1, totalEpisodes: 1 } : {}),
      title: anime.title || anime.originalTitle || 'AniVora',
    };
  }, []);

  const lastNavTapRef = useRef<{ key: string; at: number }>({ key: '', at: 0 });
  const isDuplicateNavTap = useCallback((key: string, windowMs = 150): boolean => {
    const now = Date.now();
    if (lastNavTapRef.current.key === key && now - lastNavTapRef.current.at < windowMs) {
      return true;
    }
    lastNavTapRef.current = { key, at: now };
    return false;
  }, []);

  const handleSelectAnime = useCallback(
    (anime: Anime) => {
      if (!anime || typeof anime !== 'object') return;
      const safeAnime = normalizeAnimeSelection(anime);
      if (isDuplicateNavTap(`select:${safeAnime.id}`, 140)) return;
      const current = selectedAnimeRef.current;
      if (current && current.id === safeAnime.id) {
        return;
      }

      // Pre-warm active stream host if a direct URL is configured
      const candidateStream = (safeAnime.videoUrl || (safeAnime as any).streamUrl || '').trim();
      if (candidateStream) {
        pingRenderKeepAlive(candidateStream);
      }

      // Zero extra ad modals/popups on home page movie click once 24-hour pass is unlocked
      openSelectedAnimeNow(safeAnime);
    },
    [normalizeAnimeSelection, openSelectedAnimeNow, isDuplicateNavTap]
  );

  const handleCloseDetails = useCallback(() => {
    if (isDuplicateNavTap('close-details', 140)) return;
    playingEpisodeRef.current = null;
    setPlayingEpisode(null);
    setPendingClickAdEpisode(null);
    if (typeof document !== 'undefined') {
      delete document.documentElement.dataset.anivoraPlayerOpen;
      document.body.style.overflow = '';
      window.dispatchEvent(
        new CustomEvent('anivora-player-visibility-change', { detail: { open: false } })
      );
    }
    void exitFullscreenAndUnlock();
    const prevEntry = detailsHistoryRef.current.pop();
    if (prevEntry) {
      selectedAnimeRef.current = prevEntry.anime;
      setModalScrollRestore({ animeId: prevEntry.anime.id, top: prevEntry.scrollTop });
      setSelectedAnime(prevEntry.anime);
    } else {
      selectedAnimeRef.current = null;
      setSelectedAnime(null);
      restoreTabScrollPosition(currentTabRef.current);
    }
    popSyntheticNavHistoryEntry();
  }, [popSyntheticNavHistoryEntry, restoreTabScrollPosition, isDuplicateNavTap]);

  const handlePlayEpisode = useCallback(
    (ep: Episode) => {
      if (!ep) return;
      if (isDuplicateNavTap(`play-ep:${ep.id || ep.videoUrl || 'ep'}`, 160)) return;

      // Sync exact verified TMDB ID & mediaType from DetailView onto selectedAnime so VideoPlayer always plays the exact clicked title
      const curSelected = selectedAnimeRef.current;
      const epResolvedTmdb = Number((ep as any)?.resolvedTmdbId) || 0;
      const epResolvedType = (ep as any)?.resolvedMediaType as 'movie' | 'tv' | undefined;
      if (curSelected && (!ep.animeId || ep.animeId === curSelected.id)) {
        const needsTmdbSync = epResolvedTmdb > 0 && Number(curSelected.tmdbId) !== epResolvedTmdb;
        const desiredType: Anime['type'] | undefined =
          epResolvedType === 'movie' ? 'Movie' : epResolvedType === 'tv' ? 'TV Series' : undefined;
        const needsTypeSync = Boolean(desiredType && curSelected.type !== desiredType);
        if (needsTmdbSync || needsTypeSync) {
          const syncedAnime: Anime = {
            ...curSelected,
            ...(needsTmdbSync ? { tmdbId: epResolvedTmdb } : {}),
            ...(needsTypeSync && desiredType
              ? {
                  type: desiredType,
                  ...(desiredType === 'Movie' ? { totalSeasons: 1, totalEpisodes: 1 } : {}),
                }
              : {}),
          };
          selectedAnimeRef.current = syncedAnime;
          setSelectedAnime(syncedAnime);
        }
      }

      const currentOwner = Boolean(
        isMasterAdminBypassActive({
          isMasterAdmin,
          firebaseUser,
          userProfile,
          firebaseAuthReady,
        }) ||
          (isMasterAdmin &&
            Boolean(firebaseUser || auth.currentUser) &&
            isCurrentUserVerifiedAdmin(firebaseUser || auth.currentUser))
      );
      const isGateEnabledNow = getVerificationGateEnabled(cmsConfig);
      if (
        !currentOwner &&
        cmsConfigLoaded &&
        isGateEnabledNow &&
        !getTimedAdGateUnlockStatus(activeVerificationUserKey).isUnlocked
      ) {
        setAdGateUnlocked(false);
        setPendingPlayEpisode(ep);
        setPlaybackGateRequested(true);
        return;
      }

      // Click-on-Click Ad -> Then Play Movie flow (strictly bypassed for Master Admin & disabled when Master Monetization Switch is OFF)
      if (!currentOwner && cmsConfig.monetization.enabled) {
        const curTitle = String(
          selectedAnimeRef.current?.title || ep.title || 'Selected Movie'
        ).trim();
        const isMovieClick =
          epResolvedType === 'movie' ||
          String(selectedAnimeRef.current?.type || '').toLowerCase() === 'movie';
        const adDecision = evaluateInterstitialAdTrigger(
          isMovieClick ? 'movie' : 'episode',
          cmsConfig.monetization,
          curTitle,
          false,
          activeVerificationUserKey
        );
        if (adDecision.shouldTrigger) {
          openExternalAdTab(adDecision.sponsorUrl);
          setPendingClickAdEpisode({
            episode: ep,
            title: curTitle,
            sponsorUrl: adDecision.sponsorUrl,
          });
          return;
        }
      }

      launchEpisodePlayerNow(ep);
    },
    [
      isMasterAdmin,
      activeVerificationUserKey,
      firebaseUser,
      userProfile,
      firebaseAuthReady,
      cmsConfigLoaded,
      cmsConfig,
      launchEpisodePlayerNow,
      isDuplicateNavTap,
    ]
  );

  const handlePlayAnimeEpisode = useCallback(
    (targetAnime: Anime, targetEp: Episode) => {
      if (!targetAnime || typeof targetAnime !== 'object') return;
      const baseNormalized = normalizeAnimeSelection(targetAnime);
      const epTmdb = Number((targetEp as any)?.resolvedTmdbId) || 0;
      const epType = (targetEp as any)?.resolvedMediaType as 'movie' | 'tv' | undefined;
      const safeAnime: Anime = {
        ...baseNormalized,
        ...(epTmdb > 0 && !baseNormalized.tmdbId ? { tmdbId: epTmdb } : {}),
        ...(epType === 'movie'
          ? { type: 'Movie', totalSeasons: 1, totalEpisodes: 1 }
          : epType === 'tv' && baseNormalized.type === 'Movie'
            ? { type: 'TV Series' }
            : {}),
      };
      const normalizedEp: Episode = {
        ...targetEp,
        animeId: safeAnime.id,
        ...(Number(epTmdb || safeAnime.tmdbId) > 0
          ? { resolvedTmdbId: Number(epTmdb || safeAnime.tmdbId) }
          : {}),
        resolvedMediaType:
          epType || (String(safeAnime.type || '').toLowerCase().includes('series') ? 'tv' : 'movie'),
      } as Episode;
      if (isDuplicateNavTap(`play-anime:${safeAnime.id}:${normalizedEp?.id || ''}`, 160)) return;
      const currentOwner = Boolean(
        isMasterAdminBypassActive({
          isMasterAdmin,
          firebaseUser,
          userProfile,
          firebaseAuthReady,
        }) ||
          (isMasterAdmin &&
            Boolean(firebaseUser || auth.currentUser) &&
            isCurrentUserVerifiedAdmin(firebaseUser || auth.currentUser))
      );

      const isGateEnabledNow = getVerificationGateEnabled(cmsConfig);
      if (
        !currentOwner &&
        cmsConfigLoaded &&
        isGateEnabledNow &&
        !getTimedAdGateUnlockStatus(activeVerificationUserKey).isUnlocked
      ) {
        if (selectedAnimeRef.current?.id === safeAnime.id) {
          selectedAnimeRef.current = safeAnime;
          setSelectedAnime(safeAnime);
        } else {
          openSelectedAnimeNow(safeAnime);
        }
        setAdGateUnlocked(false);
        setPendingPlayEpisode(normalizedEp);
        setPlaybackGateRequested(true);
        return;
      }

      if (selectedAnimeRef.current?.id === safeAnime.id) {
        selectedAnimeRef.current = safeAnime;
        setSelectedAnime(safeAnime);
      } else {
        openSelectedAnimeNow(safeAnime);
      }

      // Click-on-Click Ad -> Then Play Movie flow (strictly bypassed for Master Admin & disabled when Master Monetization Switch is OFF)
      if (!currentOwner && cmsConfig.monetization.enabled) {
        const curTitle = String(safeAnime.title || normalizedEp.title || 'Selected Movie').trim();
        const isMovieClick =
          epType === 'movie' ||
          String(safeAnime.type || '').toLowerCase() === 'movie';
        const adDecision = evaluateInterstitialAdTrigger(
          isMovieClick ? 'movie' : 'episode',
          cmsConfig.monetization,
          curTitle,
          false,
          activeVerificationUserKey
        );
        if (adDecision.shouldTrigger) {
          openExternalAdTab(adDecision.sponsorUrl);
          setPendingClickAdEpisode({
            episode: normalizedEp,
            title: curTitle,
            sponsorUrl: adDecision.sponsorUrl,
          });
          return;
        }
      }

      launchEpisodePlayerNow(normalizedEp);
    },
    [
      normalizeAnimeSelection,
      isMasterAdmin,
      activeAuthEmail,
      firebaseUser,
      userProfile,
      firebaseAuthReady,
      activeVerificationUserKey,
      cmsConfigLoaded,
      cmsConfig,
      openSelectedAnimeNow,
      launchEpisodePlayerNow,
      isDuplicateNavTap,
    ]
  );

  const handleClosePlayer = useCallback(() => {
    playingEpisodeRef.current = null;
    setPlayingEpisode(null);
    setPendingPlayEpisode(null);
    setPendingClickAdEpisode(null);
    if (typeof document !== 'undefined') {
      delete document.documentElement.dataset.anivoraPlayerOpen;
      document.body.style.overflow = '';
      window.dispatchEvent(
        new CustomEvent('anivora-player-visibility-change', { detail: { open: false } })
      );
    }
    void exitFullscreenAndUnlock();
    if (!selectedAnimeRef.current) {
      restoreTabScrollPosition(currentTabRef.current);
    }
    popSyntheticNavHistoryEntry();
  }, [popSyntheticNavHistoryEntry, restoreTabScrollPosition]);

  const handleRecoverToHome = useCallback(() => {
    detailsHistoryRef.current = [];
    playingEpisodeRef.current = null;
    selectedAnimeRef.current = null;
    currentTabRef.current = 'home';
    setPlayingEpisode(null);
    setSelectedAnime(null);
    setPendingPlayEpisode(null);
    setPendingClickAdEpisode(null);
    setPlaybackGateRequested(false);
    setShowAdmin(false);
    setShowOwnerSetup(false);
    setRouteMode('none');
    clearProtectedRouteUrl();
    setCurrentTab('home');
    setRenderedTab('home');
    if (typeof document !== 'undefined') {
      delete document.documentElement.dataset.anivoraPlayerOpen;
      delete document.documentElement.dataset.anivoraLivePlayerOpen;
      delete document.documentElement.dataset.anivoraNotifDrawerOpen;
      document.body.style.overflow = '';
      window.dispatchEvent(
        new CustomEvent('anivora-player-visibility-change', { detail: { open: false } })
      );
    }
    void exitFullscreenAndUnlock();
  }, []);

  const isStrictActiveOwnerAccount = useCallback(
    (authUser: FirebaseUser | null | undefined, profile: UserProfile | null | undefined): boolean => {
      const liveEmail = resolveFirebaseUserEmail(authUser);
      const profileEmail = String(profile?.email || '').trim().toLowerCase();
      const profileUid = String(profile?.uid || '').trim();
      const hasSession = Boolean(authUser || profile);

      // Hard active-account owner lock: strictly reject signed-out, anonymous, guest, or any non-taniyaop29@gmail.com email
      if (
        !hasSession ||
        authUser?.isAnonymous ||
        profileUid.startsWith('guest_') ||
        isGuestEmail(profileEmail) ||
        isGuestEmail(liveEmail)
      ) {
        return false;
      }

      if (liveEmail && !isVerifiedOwnerEmail(liveEmail)) {
        return false;
      }

      if (profileEmail && !isVerifiedOwnerEmail(profileEmail)) {
        return false;
      }

      if (isVerifiedOwnerEmail(liveEmail)) {
        return true;
      }

      if (authUser && !authUser.isAnonymous && authUser.uid === VERIFIED_OWNER_UID) {
        return true;
      }

      return Boolean(
        profile &&
          isVerifiedOwnerEmail(profileEmail) &&
          !profileUid.startsWith('guest_')
      );
    },
    []
  );

  const handleOpenAdmin = useCallback(() => {
    const activeAuthUser = auth.currentUser || firebaseUser;
    if (!isStrictActiveOwnerAccount(activeAuthUser, userProfile)) {
      clearAdminSessionState(true);
      setIsMasterAdmin(false);
      setShowAdmin(false);
      setShowAdminReauth(false);
      return;
    }

    // Immediately open Admin Panel synchronously for active signed-in taniyaop29@gmail.com (zero dead-click wait)
    persistVerifiedAdminSession({
      email: VERIFIED_OWNER_EMAIL,
      uid: activeAuthUser?.uid || userProfile?.uid || VERIFIED_OWNER_UID,
      displayName: activeAuthUser?.displayName || userProfile?.username || 'Taniya Op',
    });
    setIsMasterAdmin(true);
    setAdminAccessReason(undefined);
    setAdminVerifyChecking(false);
    setShowAdminReauth(false);
    setShowAdmin(true);

    if (activeAuthUser && !activeAuthUser.isAnonymous) {
      void verifyMasterAdminSession(false, activeAuthUser).catch(() => {});
      return;
    }

    // Silently hydrate Firebase Auth in the background if WebView restored profile before auth finished
    void (async () => {
      try {
        await Promise.race([
          auth.authStateReady(),
          new Promise<void>((resolve) => setTimeout(resolve, 1500)),
        ]);
      } catch {
        // ignore hydration wait errors
      }
      const hydratedUser = auth.currentUser;
      if (!hydratedUser) return;
      if (
        hydratedUser.isAnonymous ||
        !isStrictActiveOwnerAccount(hydratedUser, userProfile)
      ) {
        clearAdminSessionState(true);
        setIsMasterAdmin(false);
        setShowAdmin(false);
        setShowAdminReauth(false);
        return;
      }
      setFirebaseUser(hydratedUser);
      void verifyMasterAdminSession(false, hydratedUser).catch(() => {});
    })();
  }, [firebaseUser, isStrictActiveOwnerAccount, userProfile]);

  const handleCloseAdmin = useCallback(() => {
    clearAdminSessionState(true);
    setIsMasterAdmin(false);
    setShowAdmin(false);
    setShowAdminReauth(false);
    setShowOwnerSetup(false);
    setShowLockOwnerGate(false);
    setRouteMode('none');
    clearProtectedRouteUrl();
  }, []);

  const handleCloseOwnerSetup = useCallback(() => {
    clearAdminSessionState(true);
    setIsMasterAdmin(false);
    setShowOwnerSetup(false);
    setShowAdmin(false);
    setShowAdminReauth(false);
    setShowLockOwnerGate(false);
    setRouteMode('none');
    clearProtectedRouteUrl();
  }, []);

  const handleOwnerSetupSuccess = useCallback(async () => {
    setShowOwnerSetup(false);
    const verified = await refreshMasterAdminVerification(true);
    if (verified) {
      setShowAdmin(true);
    }
    setRouteMode('none');
    clearProtectedRouteUrl();
  }, [refreshMasterAdminVerification]);

  const handleDismissTimedAdGate = useCallback(() => {
    setPendingPlayEpisode(null);
    setPlaybackGateRequested(false);
    if (typeof document !== 'undefined') {
      document.body.style.overflow = '';
    }
  }, []);

  // Single authoritative Android Hardware Back Button & Browser Popstate handler:
  // Strict hierarchy:
  //   1) Exit fullscreen / close active VideoPlayer or Live TV Player or Notification Drawer
  //   2) Close open modal (TimedAdGate, Admin/Owner screens, AnimeDetailsModal)
  //   3) Return to Home tab if currently on another tab
  //   4) Show custom Exit Confirmation Modal only when already on root Home with zero overlays/players open
  const isAuthenticatedNow = Boolean(firebaseUser || userProfile);
  const activeAuthUserNow = auth.currentUser || firebaseUser;
  const activeAuthEmailNow = resolveFirebaseUserEmail(activeAuthUserNow);
  const activeProfileEmailNow = String(userProfile?.email || '').trim().toLowerCase();
  const activeProfileUidNow = String(userProfile?.uid || '').trim();
  const effectiveActiveEmailNow = activeAuthEmailNow || activeProfileEmailNow;
  const isGuestOrNonOwnerActiveNow = Boolean(
    activeProfileUidNow.startsWith('guest_') ||
      isGuestEmail(effectiveActiveEmailNow) ||
      !effectiveActiveEmailNow ||
      !isVerifiedOwnerEmail(effectiveActiveEmailNow)
  );
  const isVerifiedOwnerNow = isStrictActiveOwnerAccount(activeAuthUserNow, userProfile);
  // Permanent Master Admin bypass (strictly active taniyaop29@gmail.com only)
  const isMasterAdminBypass =
    !isGuestOrNonOwnerActiveNow &&
    isMasterAdminBypassActive({
      isMasterAdmin,
      firebaseUser,
      userProfile,
      firebaseAuthReady,
    });
  const isAuthLoadingNow = !firebaseAuthReady || authChecking || adminVerifyChecking;
  const isConfigLoadingNow = !maintenanceState.loaded || !cmsConfigLoaded;
  const isStrictOwnerBypassNow = Boolean(
    !isGuestOrNonOwnerActiveNow &&
      (isVerifiedOwnerNow || isMasterAdminBypass)
  );
  const isFullAppLockedNow = Boolean(
    !isAuthLoadingNow &&
      appLockState.loaded &&
      appLockState.enabled === true &&
      !isStrictOwnerBypassNow
  );
  const isMaintenanceModeEnabled = Boolean(
    !isConfigLoadingNow && maintenanceState.loaded && maintenanceState.enabled === true
  );
  const isMaintenanceBlockedNow = Boolean(
    !isAuthLoadingNow &&
      !isConfigLoadingNow &&
      isMaintenanceModeEnabled &&
      !isMasterAdminBypass &&
      !isVerifiedOwnerNow
  );
  const isAccountBlockedNow = Boolean(
    !isAuthLoadingNow &&
      activeUserBlocked.blocked &&
      !isStrictOwnerBypassNow
  );
  const isAnyHardLockBlockedNow = isFullAppLockedNow || isMaintenanceBlockedNow || isAccountBlockedNow;
  const isUpdateGateBlockedNow = Boolean(
    !isAuthLoadingNow &&
      appControlLoaded &&
      !isMasterAdminBypass &&
      !isVerifiedOwnerNow &&
      appControlStatus.forceUpdate === true &&
      appControlStatus.minVersionCode > installedVersion.versionCode
  );
  const isAnyAdminGateEnabledNow = getVerificationGateEnabled(cmsConfig);
  const isOuterGateBlockedNow = Boolean(
    isAnyHardLockBlockedNow ||
      isUpdateGateBlockedNow ||
      (!isAuthLoadingNow &&
        cmsConfigLoaded &&
        isAuthenticatedNow &&
        !isMasterAdminBypass &&
        !isVerifiedOwnerNow &&
        isAnyAdminGateEnabledNow &&
        !adGateUnlocked)
  );

  // Hard reactive admin isolation: immediately reset all admin/OWNER state and storage for any non-owner, guest, or signed-out account
  useEffect(() => {
    if (!firebaseAuthReady || authChecking) return;
    if (isVerifiedOwnerNow) {
      return;
    }
    clearAdminSessionState(true);
    if (isMasterAdmin) setIsMasterAdmin(false);
    if (showAdmin) setShowAdmin(false);
    if (showOwnerSetup) setShowOwnerSetup(false);
    if (showLockOwnerGate) setShowLockOwnerGate(false);
    if (showAdminReauth && (isGuestOrNonOwnerActiveNow || !isAuthenticatedNow)) {
      setShowAdminReauth(false);
    }
    if (routeMode === 'admin' || routeMode === 'owner-setup') {
      setRouteMode('none');
      clearProtectedRouteUrl();
    }
  }, [
    firebaseAuthReady,
    authChecking,
    isVerifiedOwnerNow,
    isGuestOrNonOwnerActiveNow,
    isAuthenticatedNow,
    isMasterAdmin,
    showAdmin,
    showAdminReauth,
    showOwnerSetup,
    showLockOwnerGate,
    routeMode,
  ]);

  // Reset hidden 20-tap lock counter whenever lock/update screens close or unmount
  useEffect(() => {
    if (!isFullAppLockedNow && !isUpdateGateBlockedNow) {
      resetLockSecretTaps();
      setShowLockOwnerGate(false);
    }
  }, [isFullAppLockedNow, isUpdateGateBlockedNow, resetLockSecretTaps]);

  useEffect(() => {
    return () => {
      resetLockSecretTaps();
    };
  }, [resetLockSecretTaps]);

  // Instantly enforce Admin Panel 24-hour gate across ALL non-admin users (both signed-in accounts and guests)
  useEffect(() => {
    if (
      isAuthLoadingNow ||
      !cmsConfigLoaded ||
      !isAuthenticatedNow ||
      isMasterAdminBypass ||
      isVerifiedOwnerNow ||
      !isAnyAdminGateEnabledNow
    ) {
      return;
    }
    const freshUnlocked = getTimedAdGateUnlockStatus(activeVerificationUserKey).isUnlocked;
    if (freshUnlocked) {
      if (!adGateUnlocked) setAdGateUnlocked(true);
      return;
    }
    if (adGateUnlocked) {
      setAdGateUnlocked(false);
    }
    setPendingClickAdEpisode(null);
    if (playingEpisodeRef.current) {
      playingEpisodeRef.current = null;
      setPlayingEpisode(null);
      if (typeof document !== 'undefined') {
        delete document.documentElement.dataset.anivoraPlayerOpen;
      }
      void exitFullscreenAndUnlock();
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('anivora-close-live-player'));
    }
    const now = Date.now();
    if (now - lastGateBlockedLogAtRef.current > 20_000) {
      lastGateBlockedLogAtRef.current = now;
      void recordUserActivityLog({
        eventType: 'gate_blocked',
        uid: activeAuthUid || undefined,
        email: activeAuthEmail || undefined,
        accountType: isGuestSessionUser ? 'guest' : 'registered',
        loginMethod: isGuestSessionUser ? 'Guest Pass' : 'Signed-In Account',
        screen: currentTabRef.current || 'Home Hub',
        details: 'Admin 24h gate enforced immediately',
      });
    }
  }, [
    isAuthLoadingNow,
    cmsConfigLoaded,
    isAuthenticatedNow,
    isMasterAdminBypass,
    isVerifiedOwnerNow,
    isAnyAdminGateEnabledNow,
    activeVerificationUserKey,
    adGateUnlocked,
    activeAuthUid,
    activeAuthEmail,
    isGuestSessionUser,
  ]);

  // Immediately stop & close any playing movie, kill background audio/PiP/iframes, and lock navigation when Full App Lock or Maintenance Mode activates
  useEffect(() => {
    if (!isAnyHardLockBlockedNow) return;

    const killAllActivePlayback = () => {
      try {
        if (typeof document !== 'undefined') {
          if (document.pictureInPictureElement) {
            void document.exitPictureInPicture?.().catch(() => {});
          }
          document.querySelectorAll('video, audio').forEach((node) => {
            try {
              const media = node as HTMLMediaElement;
              media.pause();
              media.muted = true;
              media.volume = 0;
              media.removeAttribute('src');
              media.srcObject = null;
              media.load();
            } catch {
              // ignore
            }
          });
          document.querySelectorAll('iframe').forEach((node) => {
            try {
              const frame = node as HTMLIFrameElement;
              frame.src = 'about:blank';
            } catch {
              // ignore
            }
          });
          delete document.documentElement.dataset.anivoraPlayerOpen;
          delete document.documentElement.dataset.anivoraLivePlayerOpen;
          delete document.documentElement.dataset.anivoraCastModalOpen;
          delete document.documentElement.dataset.anivoraNotifDrawerOpen;
          document.body.style.overflow = 'hidden';
        }
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('anivora-force-kill-playback'));
          window.dispatchEvent(new CustomEvent('anivora-close-live-player'));
          window.dispatchEvent(new CustomEvent('anivora-close-cast-modal'));
          window.dispatchEvent(new CustomEvent('anivora-close-notification-drawer'));
          const nativeBridge = (
            window as unknown as { AniVoraNative?: { clearMediaPlaybackState?: () => void } }
          ).AniVoraNative;
          nativeBridge?.clearMediaPlaybackState?.();
        }
        if (isFullscreenActive()) {
          void exitFullscreenAndUnlock();
        }
      } catch {
        // ignore
      }
    };

    killAllActivePlayback();
    setPlayingEpisode(null);
    setSelectedAnime(null);
    setPendingPlayEpisode(null);
    setPlaybackGateRequested(false);
    setShowExitConfirmModal(false);

    // Prevent any delayed media element or Picture-in-Picture or TV remote key bypass while locked
    const handleCaptureMediaPlay = (e: Event) => {
      const target = e.target as HTMLMediaElement | null;
      if (target && typeof target.pause === 'function') {
        try {
          target.pause();
          target.muted = true;
          target.volume = 0;
          target.removeAttribute('src');
          target.load();
        } catch {
          // ignore
        }
      }
    };

    const handleCapturePiP = (e: Event) => {
      e.preventDefault();
      if (typeof document !== 'undefined' && document.pictureInPictureElement) {
        void document.exitPictureInPicture?.().catch(() => {});
      }
    };

    const handleCaptureKeyDown = (e: KeyboardEvent) => {
      if (
        showAdmin ||
        routeMode === 'admin' ||
        showOwnerSetup ||
        routeMode === 'owner-setup' ||
        showLockOwnerGate
      ) {
        return;
      }
      if (
        e.key === 'Escape' ||
        e.key === 'Backspace' ||
        e.key === 'BrowserBack' ||
        e.key === 'GoBack' ||
        e.key === 'MediaPlayPause' ||
        e.key === 'MediaPlay'
      ) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    document.addEventListener('play', handleCaptureMediaPlay, true);
    document.addEventListener('playing', handleCaptureMediaPlay, true);
    document.addEventListener('enterpictureinpicture', handleCapturePiP, true);
    window.addEventListener('keydown', handleCaptureKeyDown, true);

    return () => {
      document.removeEventListener('play', handleCaptureMediaPlay, true);
      document.removeEventListener('playing', handleCaptureMediaPlay, true);
      document.removeEventListener('enterpictureinpicture', handleCapturePiP, true);
      window.removeEventListener('keydown', handleCaptureKeyDown, true);
      if (typeof document !== 'undefined') {
        document.body.style.overflow = '';
      }
    };
  }, [isAnyHardLockBlockedNow, showAdmin, routeMode, showOwnerSetup, showLockOwnerGate]);

  const backStateRef = useRef({
    showSplash,
    showAdmin,
    showOwnerSetup,
    showLockOwnerGate,
    routeMode,
    playbackGateRequested,
    hasPendingPlay: Boolean(pendingPlayEpisode),
    showExitConfirmModal,
    isAuthenticated: isAuthenticatedNow,
    isOuterCompulsoryBlocked: isOuterGateBlockedNow,
    isMaintenanceBlocked: isAnyHardLockBlockedNow,
  });
  backStateRef.current = {
    showSplash,
    showAdmin,
    showOwnerSetup,
    showLockOwnerGate,
    routeMode,
    playbackGateRequested,
    hasPendingPlay: Boolean(pendingPlayEpisode),
    showExitConfirmModal,
    isAuthenticated: isAuthenticatedNow,
    isOuterCompulsoryBlocked: isOuterGateBlockedNow,
    isMaintenanceBlocked: isAnyHardLockBlockedNow,
  };

  const handleStayAndWatch = useCallback(() => {
    setShowExitConfirmModal(false);
  }, []);

  const handleConfirmExitApp = useCallback(() => {
    setShowExitConfirmModal(false);
    try {
      const nativeBridge = (
        window as unknown as { AniVoraNative?: { exitApp?: () => void } }
      ).AniVoraNative;
      if (Capacitor.isNativePlatform()) {
        void CapacitorApp.exitApp().catch(() => {
          nativeBridge?.exitApp?.();
        });
        return;
      }
      if (nativeBridge && typeof nativeBridge.exitApp === 'function') {
        nativeBridge.exitApp();
      }
    } catch {
      // ignore on non-native preview
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleHardwareBack = (): 'handled' | 'exit' => {
      try {
        if (backStateRef.current.showLockOwnerGate) {
          resetLockSecretTaps();
          setShowLockOwnerGate(false);
          return 'handled';
        }

        // Strict Maintenance Full-Lock: block Android hardware back button & TV remote Back bypass
        if (backStateRef.current.isMaintenanceBlocked) {
          if (backStateRef.current.showAdmin || backStateRef.current.routeMode === 'admin') {
            handleCloseAdmin();
          } else if (backStateRef.current.showOwnerSetup || backStateRef.current.routeMode === 'owner-setup') {
            handleCloseOwnerSetup();
          }
          return 'handled';
        }

        // 0. If Exit Confirmation Modal is already open, pressing back again cleanly closes it
        if (backStateRef.current.showExitConfirmModal) {
          setShowExitConfirmModal(false);
          return 'handled';
        }

        // Ignore back presses while cold-boot splash is still visible
        if (backStateRef.current.showSplash) {
          return 'handled';
        }

        // 1a. Close active main VideoPlayer (and restore fullscreen/orientation cleanly)
        if (
          playingEpisodeRef.current ||
          (typeof document !== 'undefined' &&
            document.documentElement.dataset.anivoraPlayerOpen === 'true')
        ) {
          handleClosePlayer();
          return 'handled';
        }

        // 1b. Close Live TV player / PIN modal inside HubView if open
        if (typeof document !== 'undefined' && document.documentElement.dataset.anivoraLivePlayerOpen === 'true') {
          window.dispatchEvent(new CustomEvent('anivora-close-live-player'));
          return 'handled';
        }

        // 1c. Exit fullscreen if still active anywhere else
        if (isFullscreenActive()) {
          void exitFullscreenAndUnlock();
          return 'handled';
        }

        // 1d. Close Cast to TV modal or notification drawer if open
        if (typeof document !== 'undefined' && document.documentElement.dataset.anivoraCastModalOpen === 'true') {
          window.dispatchEvent(new CustomEvent('anivora-close-cast-modal'));
          return 'handled';
        }
        if (typeof document !== 'undefined' && document.documentElement.dataset.anivoraNotifDrawerOpen === 'true') {
          window.dispatchEvent(new CustomEvent('anivora-close-notification-drawer'));
          return 'handled';
        }

        // 2a. Dismiss playback verification gate overlay if open
        if (backStateRef.current.playbackGateRequested || backStateRef.current.hasPendingPlay) {
          handleDismissTimedAdGate();
          return 'handled';
        }

        // 2b. Close Download Portal preview first (so previewing from Admin returns cleanly to Admin Panel),
        // then Admin / Owner Setup screens
        if (backStateRef.current.routeMode === 'download') {
          setRouteMode('none');
          clearProtectedRouteUrl();
          return 'handled';
        }
        if (backStateRef.current.showAdmin || backStateRef.current.routeMode === 'admin') {
          handleCloseAdmin();
          return 'handled';
        }
        if (backStateRef.current.showOwnerSetup || backStateRef.current.routeMode === 'owner-setup') {
          handleCloseOwnerSetup();
          return 'handled';
        }

        // If user is on Login or Compulsory Outer Gate (not yet on Home), exit cleanly
        if (!backStateRef.current.isAuthenticated || backStateRef.current.isOuterCompulsoryBlocked) {
          return 'exit';
        }

        // 2c. Close open Anime/Movie Details sub-sheet/trailer first, then the Details modal itself
        if (
          selectedAnimeRef.current ||
          detailsHistoryRef.current.length > 0 ||
          (typeof document !== 'undefined' &&
            Boolean(document.querySelector('[data-anivora-details-scroll="true"]')))
        ) {
          if (typeof window !== 'undefined') {
            const subModalEvt = new CustomEvent('anivora-details-hardware-back', { cancelable: true });
            const notHandledBySubModal = window.dispatchEvent(subModalEvt);
            if (!notHandledBySubModal) {
              return 'handled';
            }
          }
          handleCloseDetails();
          return 'handled';
        }

        // 2d. Close open Dedicated OTT Platform full-screen view before returning to Home
        if (activePlatformIdRef.current) {
          handleClosePlatform(false);
          return 'handled';
        }

        // 3. Return to Home tab from any secondary tab (Search, Hub, Watchlist, Profile)
        if (currentTabRef.current !== 'home') {
          handleTabChange('home');
          return 'handled';
        }

        // 4. Only open Exit Confirmation Modal when strictly on root Home with zero open modals/routes/players
        if (detectProtectedRoute() !== 'none') {
          clearProtectedRouteUrl();
          setRouteMode('none');
          return 'handled';
        }

        setShowExitConfirmModal(true);
        return 'handled';
      } catch {
        return 'handled';
      }
    };

    const handlePopState = () => {
      if (backStateRef.current.isMaintenanceBlocked) {
        if (backStateRef.current.showAdmin || backStateRef.current.routeMode === 'admin') {
          handleCloseAdmin();
        }
        return;
      }
      const nextProtectedRoute = detectProtectedRoute();
      setRouteMode(nextProtectedRoute);
      if (nextProtectedRoute === 'download') {
        return;
      }
      if (suppressNextPopRef.current) {
        suppressNextPopRef.current = false;
        return;
      }
      if (pushedHistoryDepthRef.current > 0) {
        pushedHistoryDepthRef.current = Math.max(0, pushedHistoryDepthRef.current - 1);
      }
      // Browser popstate navigates back through active overlays/details/tabs only —
      // never open the Android hardware-back Exit Confirmation Modal from popstate events.
      if (playingEpisodeRef.current) {
        handleClosePlayer();
        return;
      }
      if (typeof document !== 'undefined' && document.documentElement.dataset.anivoraLivePlayerOpen === 'true') {
        window.dispatchEvent(new CustomEvent('anivora-close-live-player'));
        return;
      }
      if (typeof document !== 'undefined' && document.documentElement.dataset.anivoraNotifDrawerOpen === 'true') {
        window.dispatchEvent(new CustomEvent('anivora-close-notification-drawer'));
        return;
      }
      if (backStateRef.current.playbackGateRequested || backStateRef.current.hasPendingPlay) {
        handleDismissTimedAdGate();
        return;
      }
      if (selectedAnimeRef.current) {
        handleCloseDetails();
        return;
      }
      if (activePlatformIdRef.current) {
        handleClosePlatform(true);
        return;
      }
      if (currentTabRef.current !== 'home') {
        handleTabChange('home');
      }
    };

    const handleTvRemoteBack = () => {
      handleHardwareBack();
    };

    (window as unknown as { __anivoraHandleHardwareBack?: () => 'handled' | 'exit' }).__anivoraHandleHardwareBack =
      handleHardwareBack;
    window.addEventListener('popstate', handlePopState);
    window.addEventListener('anivora-tv-back', handleTvRemoteBack);

    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('anivora-tv-back', handleTvRemoteBack);
      const win = window as unknown as { __anivoraHandleHardwareBack?: () => 'handled' | 'exit' };
      if (win.__anivoraHandleHardwareBack === handleHardwareBack) {
        delete win.__anivoraHandleHardwareBack;
      }
    };
  }, [
    handleClosePlayer,
    handleDismissTimedAdGate,
    handleCloseAdmin,
    handleCloseOwnerSetup,
    handleCloseDetails,
    handleClosePlatform,
    handleTabChange,
  ]);

  const handleLogout = useCallback(() => {
    const leavingUid = auth.currentUser?.uid || firebaseUser?.uid || '';
    const leavingGuestUid =
      userProfile?.uid?.startsWith('guest_') || isGuestEmail(userProfile?.email)
        ? userProfile?.uid || ''
        : '';
    if (leavingUid && !leavingUid.startsWith('guest_')) {
      void updateUserActivity(leavingUid, 'Signed Out', { isOnline: false, forceWrite: true }).catch(() => {});
    }
    if (leavingGuestUid) {
      void registerOrHeartbeatGuestUser({
        currentScreen: 'Signed Out',
        isOnline: false,
        forceGuest: true,
      }).catch(() => {});
    }
    explicitLogoutRef.current = true;
    authSessionEpochRef.current += 1;
    passHydrationSeqRef.current += 1;
    setAuthModalEpoch((prev) => prev + 1);
    revokeGuestSessionPass();
    resetInterstitialSessionCounters({ resetPersistent: false });
    clearUserSessionBackup();
    try {
      if (activeVerificationUserKey) {
        sessionStorage.removeItem(`anivora_verification_started_at_v2:${activeVerificationUserKey}`);
      }
      sessionStorage.removeItem('anivora_verification_started_at_v1');
      if (typeof document !== 'undefined') {
        document.body.style.overflow = '';
      }
    } catch {
      // ignore storage errors
    }
    // Strictly wipe all admin/owner session storage & React state on logout so it can never leak into another account or guest
    clearAdminSessionState(true);
    // Require unlock verification for any subsequent account switch or fresh guest entry
    setAdGateUnlocked(false);
    setPassHydrationPending(false);
    setPlayingEpisode(null);
    setSelectedAnime(null);
    setPendingPlayEpisode(null);
    setPlaybackGateRequested(false);
    setShowExitConfirmModal(false);
    void exitFullscreenAndUnlock();
    resetAllGoogleAuthState();
    void signOut(auth).catch(() => {});
    void signOutGoogleNativeIfNeeded().catch(() => {});
    profilePickerSessionDoneRef.current = false;
    setShowPostLoginProfilePicker(false);
    setFirebaseUser(null);
    setUserProfile(null);
    setIsMasterAdmin(false);
    setActiveUserBlocked({ blocked: false, reason: '' });
    setShowAdmin(false);
    setShowAdminReauth(false);
    setShowOwnerSetup(false);
    setRouteMode('none');
    clearProtectedRouteUrl();
  }, [activeVerificationUserKey, firebaseUser?.uid]);

  // Real-time Master Admin user block, remote session revocation & live membershipTier sync (never blocks Master Owner)
  useEffect(() => {
    const cleanUid = String(effectiveUid || '').trim();
    const isOwnerProtected = Boolean(isStrictOwnerBypassNow || isVerifiedOwnerNow);
    if (isOwnerProtected) {
      setActiveUserBlocked({ blocked: false, reason: '' });
    }
    if (!cleanUid) {
      setActiveUserBlocked({ blocked: false, reason: '' });
      return;
    }
    sessionActivatedAtRef.current = Date.now();
    let unsub = () => {};
    try {
      unsub = onSnapshot(
        doc(db, 'users', cleanUid),
        (snap) => {
          if (!snap.exists()) {
            setActiveUserBlocked({ blocked: false, reason: '' });
            return;
          }
          const data = snap.data() as Record<string, any>;
          if (data.membershipTier !== undefined) {
            const liveTier = normalizeMembershipTier(data.membershipTier);
            setUserProfile((prev) => {
              if (!prev || prev.membershipTier === liveTier) return prev;
              const next = {
                ...prev,
                membershipTier: liveTier,
                membershipUpdatedAt: Number(data.membershipUpdatedAt || Date.now()),
              };
              persistUserSessionBackup(next);
              return next;
            });
          }
          if (isOwnerProtected) {
            return;
          }
          if (data.isBlocked === true) {
            setActiveUserBlocked({
              blocked: true,
              reason:
                String(data.blockedReason || '').trim() ||
                'Your access to AniVora has been restricted by the administrator.',
            });
            return;
          }
          setActiveUserBlocked({ blocked: false, reason: '' });
          const revokedAt = Number(data.sessionRevokedAt || 0);
          if (
            Number.isFinite(revokedAt) &&
            revokedAt > sessionActivatedAtRef.current + 1500
          ) {
            sessionActivatedAtRef.current = Date.now();
            handleLogout();
          }
        },
        () => {
          // Non-blocking fallback on transient Firestore read issues
        }
      );
    } catch {
      // ignore
    }
    return () => {
      unsub();
    };
  }, [effectiveUid, isStrictOwnerBypassNow, isVerifiedOwnerNow, handleLogout]);

  const handleUpdateProfile = useCallback(
    (partial: Partial<UserProfile>) => {
      const targetUid = firebaseUser?.uid || userProfile?.uid || '';
      const targetEmail = (userProfile?.email || firebaseUser?.email || '').trim().toLowerCase();
      saveAccountProfileOverride(targetUid, targetEmail, {
        ...(partial.username !== undefined ? { username: partial.username } : {}),
        ...(partial.avatarId !== undefined ? { avatarId: partial.avatarId } : {}),
        ...(partial.avatar !== undefined ? { avatar: partial.avatar } : {}),
        ...(partial.avatarUrl !== undefined ? { avatarUrl: partial.avatarUrl } : {}),
        ...(partial.profilePickerCompleted !== undefined
          ? { profilePickerCompleted: partial.profilePickerCompleted }
          : {}),
      });

      setUserProfile((prev) => {
        if (!prev) return null;
        const next = { ...prev, ...partial };
        persistUserSessionBackup(next);
        return next;
      });

      const isGuest =
        targetUid.startsWith('guest_') || (targetEmail ? isGuestEmail(targetEmail) : false);
      if (targetUid && !isGuest && auth.currentUser?.uid === targetUid) {
        const firestoreUpdate: Record<string, unknown> = {
          lastActiveAt: Date.now(),
        };
        if (partial.username !== undefined) {
          firestoreUpdate.username = partial.username;
          firestoreUpdate.displayName = partial.username;
        }
        if (partial.avatar !== undefined) {
          firestoreUpdate.avatar = partial.avatar;
        }
        if (partial.avatarUrl !== undefined) {
          firestoreUpdate.avatarUrl = partial.avatarUrl;
        }
        if (partial.avatarId !== undefined) {
          firestoreUpdate.avatarId = partial.avatarId;
        }
        if (partial.profilePickerCompleted !== undefined) {
          firestoreUpdate.profilePickerCompleted = partial.profilePickerCompleted;
        }
        if (!isFirestoreUsersQuotaPaused()) {
          setDoc(doc(db, 'users', targetUid), firestoreUpdate, { merge: true })
            .then(() => {
              invalidateUserDocCache(targetUid);
            })
            .catch((err) => {
              if (isFirestoreQuotaError(err)) {
                markFirestoreUsersQuotaExceeded('Firestore quota exceeded updating user profile');
              } else if (isFirestorePermissionError(err)) {
                return;
              }
            });
        }
        void syncRegisteredUserSession({
          uid: targetUid,
          email: targetEmail || userProfile?.email || '',
          username: partial.username ?? userProfile?.username ?? 'User',
          avatar: partial.avatar ?? userProfile?.avatar ?? '/anivora-logo.png',
          loginMethod: detectCurrentUserLoginMethod(null, targetEmail),
          isOnline: true,
        });
      }
    },
    [firebaseUser?.uid, firebaseUser?.email, userProfile?.uid, userProfile?.email, userProfile?.username, userProfile?.avatar]
  );

  // Stable refs & memoized callbacks for Splash / Who's Watching so React.memo(Splash) never re-renders or loops mid-tap
  const activeAuthUidRef = useRef(activeAuthUid);
  activeAuthUidRef.current = activeAuthUid;
  const activeAuthEmailRef = useRef(activeAuthEmail);
  activeAuthEmailRef.current = activeAuthEmail;
  const userProfileRef = useRef(userProfile);
  userProfileRef.current = userProfile;
  const handleUpdateProfileRef = useRef(handleUpdateProfile);
  handleUpdateProfileRef.current = handleUpdateProfile;

  const handleSplashSelectAvatar = useCallback(
    (selected: { avatarId: string; avatarUrl: string }) => {
      if (!userProfileRef.current) return;
      startTransition(() => {
        handleUpdateProfileRef.current({
          avatarId: selected.avatarId,
          avatar: selected.avatarUrl,
          avatarUrl: selected.avatarUrl,
        });
      });
    },
    []
  );

  const persistProfilePickerCompleted = useCallback(() => {
    profilePickerSessionDoneRef.current = true;
    const uidA = activeAuthUidRef.current;
    const emailA = activeAuthEmailRef.current;
    const uidB = userProfileRef.current?.uid;
    const emailB = userProfileRef.current?.email;
    if (uidA || emailA) {
      markProfilePickerCompletedForUser(uidA, emailA);
    }
    if (uidB || emailB) {
      markProfilePickerCompletedForUser(uidB, emailB);
    }
    if (userProfileRef.current && !userProfileRef.current.profilePickerCompleted) {
      startTransition(() => {
        handleUpdateProfileRef.current({ profilePickerCompleted: true });
      });
    }
  }, []);

  const handleSplashPickerCompleted = useCallback(() => {
    persistProfilePickerCompleted();
  }, [persistProfilePickerCompleted]);

  const handlePostLoginPickerFinish = useCallback(() => {
    persistProfilePickerCompleted();
    setShowPostLoginProfilePicker(false);
  }, [persistProfilePickerCompleted]);

  const liveVerificationGateRef = useRef({
    isStrictOwnerBypass: false,
    verificationGateActive: false,
    userKey: activeVerificationUserKey,
  });

  const handleRequireLiveVerificationGate = useCallback(() => {
    const { isStrictOwnerBypass: strictOwner, verificationGateActive: gateActive, userKey } =
      liveVerificationGateRef.current;
    if (
      !strictOwner &&
      gateActive &&
      !getTimedAdGateUnlockStatus(userKey).isUnlocked
    ) {
      setAdGateUnlocked(false);
      setPlaybackGateRequested(true);
      return true;
    }
    return false;
  }, []);

  const isSplashVisibleNow = Boolean(
    showSplash && !hasShownSplashRef.current && !isAnyHardLockBlockedNow
  );
  const initialSplashCatalogReady =
    animeList.length > 0 || getCachedExpandedMoviesCatalog().length > 0;
  const splashWarmupPosters: string[] = useMemo(() => {
    if (!isSplashVisibleNow) return [];
    const seen = new Set<string>();
    const urls: string[] = [];
    const sources = [...animeList.slice(0, 8), ...getCachedExpandedMoviesCatalog().slice(0, 8)];
    for (const item of sources) {
      if (urls.length >= 4) break;
      const raw = String(item?.posterUrl || item?.bannerUrl || '').trim();
      if (!raw) continue;
      let normalized = raw.startsWith('//')
        ? `https:${raw}`
        : raw.startsWith('/')
          ? `https://image.tmdb.org/t/p/w342${raw}`
          : raw.replace(/^http:\/\//i, 'https://');
      if (normalized.includes('image.tmdb.org/t/p/')) {
        normalized = normalized.replace(/\/t\/p\/(?:w185|w300|w500|w780|w1280|original)\//i, '/t/p/w342/');
      }
      if (/^https:\/\//i.test(normalized) && !seen.has(normalized)) {
        seen.add(normalized);
        urls.push(normalized);
      }
    }
    return urls;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSplashVisibleNow]);

  void adminSessionTick;
  const activeOwnerUser = auth.currentUser || firebaseUser;
  const activeOwnerLiveEmail = resolveFirebaseUserEmail(activeOwnerUser);
  const activeOwnerProfileEmail = String(userProfile?.email || '').trim().toLowerCase();
  const activeOwnerEmail = activeOwnerLiveEmail || activeOwnerProfileEmail;
  const isActiveGuestAccount = Boolean(
    String(userProfile?.uid || '').trim().startsWith('guest_') || isGuestEmail(activeOwnerEmail)
  );
  const activeOwnerProfileUid = String(userProfile?.uid || '').trim();
  const isVerifiedOwner = isStrictActiveOwnerAccount(activeOwnerUser, userProfile);
  const isDifferentNonOwnerSignedIn = Boolean(
    !isVerifiedOwner && activeOwnerEmail && !isVerifiedOwnerEmail(activeOwnerEmail)
  );

  // Standalone Play-Store Style App Download Page (?page=download) — locked during Maintenance Mode for non-admins, always previewable by verified Master Admin
  if (routeMode === 'download' && (!isMaintenanceBlockedNow || isVerifiedOwner)) {
    const handleExitDownloadPortal = () => {
      setRouteMode('none');
      clearProtectedRouteUrl();
    };
    return (
      <ErrorBoundary
        key="anivora-download-portal-eb"
        fallbackTitle="AniVora Download Portal"
        onBack={handleExitDownloadPortal}
        onReset={handleExitDownloadPortal}
      >
        <Suspense fallback={<ModalSuspenseFallback />}>
          <AppDownloadPage
            onOpenWebApp={handleExitDownloadPortal}
            isAdminPreview={Boolean(showAdmin && isVerifiedOwner)}
            deferredInstallPrompt={deferredInstallPrompt}
            onTriggerPwaInstall={handleInstallPwaApp}
          />
        </Suspense>
      </ErrorBoundary>
    );
  }

  // Protected Owner Verification Setup Route (/owner-setup or ?setup=owner)
  // Hard active-account guard: ONLY currently signed-in taniyaop29@gmail.com may open AdminPanel.
  if (IS_ADMIN_BUILD && (routeMode === 'owner-setup' || showOwnerSetup)) {
    if (isVerifiedOwner) {
      return (
        <ErrorBoundary
          key="admin-owner-setup-eb"
          fallbackTitle="Admin Panel Recovery"
          onBack={handleCloseOwnerSetup}
          onReset={handleCloseOwnerSetup}
        >
          <Suspense fallback={<ModalSuspenseFallback />}>
            <AdminPanel
              onClose={handleCloseOwnerSetup}
              animeList={animeList}
              onRefreshAnime={() => void fetchAnime(true)}
              isDarkMode={isDarkMode}
              onToggleTheme={toggleThemeMode}
              activeUserEmail={activeOwnerEmail}
              activeUserUid={activeOwnerUser?.uid || activeOwnerProfileUid || null}
            />
          </Suspense>
        </ErrorBoundary>
      );
    }
    if (!firebaseAuthReady || authChecking || adminVerifyChecking) {
      return <ModalSuspenseFallback />;
    }
    queueMicrotask(() => {
      clearAdminSessionState(true);
      setIsMasterAdmin(false);
      setShowOwnerSetup(false);
      setShowAdmin(false);
      setRouteMode('none');
      clearProtectedRouteUrl();
    });
  }

  // Owner-only Firebase re-verification modal if explicitly triggered for taniyaop29@gmail.com
  if (
    showAdminReauth &&
    !isActiveGuestAccount &&
    isVerifiedOwnerEmail(activeOwnerEmail) &&
    !isDifferentNonOwnerSignedIn
  ) {
    return (
      <Suspense fallback={<ModalSuspenseFallback />}>
        <AdminLogin
          onClose={handleCloseAdmin}
          onLoginSuccess={() => {
            const active = auth.currentUser;
            if (active && !active.isAnonymous && isCurrentUserVerifiedAdmin(active)) {
              setFirebaseUser(active);
              setIsMasterAdmin(true);
              setShowAdminReauth(false);
              setShowAdmin(true);
            } else {
              handleCloseAdmin();
            }
          }}
        />
      </Suspense>
    );
  }

  // Protected Admin Route (/admin, #admin, ?admin=..., or ProfileView Admin Panel)
  // Hard active-account guard: ONLY currently signed-in taniyaop29@gmail.com may open AdminPanel.
  if (IS_ADMIN_BUILD && (routeMode === 'admin' || showAdmin)) {
    if (isVerifiedOwner) {
      return (
        <ErrorBoundary
          key="admin-panel-eb"
          fallbackTitle="Admin Panel Recovery"
          onBack={handleCloseAdmin}
          onReset={handleCloseAdmin}
        >
          <Suspense fallback={<ModalSuspenseFallback />}>
            <AdminPanel
              onClose={handleCloseAdmin}
              animeList={animeList}
              onRefreshAnime={() => void fetchAnime(true)}
              isDarkMode={isDarkMode}
              onToggleTheme={toggleThemeMode}
              activeUserEmail={activeOwnerEmail}
              activeUserUid={activeOwnerUser?.uid || activeOwnerProfileUid || null}
            />
          </Suspense>
        </ErrorBoundary>
      );
    }
    if (!firebaseAuthReady || authChecking || adminVerifyChecking) {
      return <ModalSuspenseFallback />;
    }
    // Block direct state/route access for guests, signed-out users, or any email other than taniyaop29@gmail.com
    if (showAdmin || routeMode === 'admin') {
      queueMicrotask(() => {
        clearAdminSessionState(true);
        setIsMasterAdmin(false);
        setShowAdmin(false);
        setShowAdminReauth(false);
        setRouteMode('none');
        clearProtectedRouteUrl();
      });
    }
  }

  // Unclosable Real-Time Account Access Restricted Overlay (Firestore users/{uid}.isBlocked)
  if (isAccountBlockedNow && !isStrictOwnerBypassNow) {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Account Access Restricted"
        style={{ position: 'fixed', inset: 0, zIndex: 100001 }}
        className="fixed inset-0 z-[100001] w-screen h-[100dvh] bg-[#04040a] text-white flex items-center justify-center p-5 sm:p-6 overflow-hidden select-none"
      >
        <div className="relative z-10 w-full max-w-md bg-[#0b0b12]/95 border border-rose-500/35 rounded-3xl p-6 sm:p-7 text-center shadow-2xl space-y-5">
          <div className="flex justify-center">
            <AniVoraEmblem size="xl" />
          </div>
          <div className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-rose-500/15 border border-rose-400/40 text-[10px] font-black uppercase tracking-widest text-rose-300">
            <Lock className="w-3 h-3" /> Access Restricted
          </div>
          <div className="space-y-2">
            <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">
              Account Access Restricted
            </h1>
            <p className="text-xs sm:text-sm text-neutral-300 leading-relaxed">
              {activeUserBlocked.reason ||
                'Your access to AniVora has been restricted by the administrator.'}
            </p>
          </div>
          <div className="flex flex-col gap-2.5 pt-1">
            <button
              type="button"
              onClick={handleLogout}
              className="touch-manipulation min-h-[48px] w-full py-3.5 px-4 rounded-2xl bg-white/10 hover:bg-white/15 border border-white/15 text-white font-black text-xs sm:text-sm uppercase tracking-wider flex items-center justify-center gap-2 transition cursor-pointer"
            >
              <span>Sign Out / Switch Account</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Unclosable Real-Time Full App Lock / Force Telegram Update Overlay (Firestore config/appLock)
  if (isFullAppLockedNow && !isStrictOwnerBypassNow) {
    const activeAppLockTitle =
      (appLockState.title && appLockState.title.trim()) || DEFAULT_APP_LOCK_TITLE;
    const activeAppLockMessage =
      (appLockState.message && appLockState.message.trim()) || DEFAULT_APP_LOCK_MESSAGE;
    const activeAppLockTelegramUrl =
      (appLockState.telegramUrl && appLockState.telegramUrl.trim()) ||
      DEFAULT_APP_LOCK_TELEGRAM_URL;

    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Update Available — AniVora Locked"
        style={{ position: 'fixed', inset: 0, zIndex: 100000 }}
        className="fixed inset-0 z-[100000] w-screen h-[100dvh] bg-[#04040a] text-white flex items-center justify-center p-5 sm:p-6 overflow-hidden select-none"
      >
        <div
          aria-hidden="true"
          onClick={handleLockTopSecretTap}
          style={{ WebkitTapHighlightColor: 'transparent', touchAction: 'manipulation' }}
          className="fixed top-[calc(env(safe-area-inset-top,0px)+14px)] left-1/2 -translate-x-1/2 z-20 w-36 h-24 bg-transparent select-none cursor-default"
        />
        <div className="relative z-10 w-full max-w-md bg-[#0b0b12]/95 border border-sky-400/25 rounded-3xl p-6 sm:p-7 text-center shadow-2xl space-y-5">
          <div className="flex justify-center">
            <AniVoraEmblem size="xl" />
          </div>
          <div className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-sky-500/15 border border-sky-400/40 text-[10px] font-black uppercase tracking-widest text-sky-300">
            <Lock className="w-3 h-3" /> Update Required
          </div>
          <div className="space-y-2">
            <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">
              {activeAppLockTitle}
            </h1>
            <p className="text-xs sm:text-sm text-neutral-300 leading-relaxed">
              {activeAppLockMessage}
            </p>
          </div>
          <div className="flex flex-col gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => openExternalTelegramLink(activeAppLockTelegramUrl)}
              className="touch-manipulation min-h-[48px] w-full py-3.5 px-4 rounded-2xl bg-gradient-to-r from-[#2AABEE] to-[#229ED9] text-white font-black text-xs sm:text-sm uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg active:scale-[0.98] transition-transform duration-150 cursor-pointer"
            >
              <Send className="w-4 h-4 shrink-0" />
              <span>Join Telegram &amp; Get Update</span>
            </button>
          </div>
        </div>
        {showLockOwnerGate && (
          <AuthModal
            key={`anivora-lock-auth-${authModalEpoch}`}
            isRevealed={true}
            onClose={() => {
              resetLockSecretTaps();
              setShowLockOwnerGate(false);
            }}
            onSuccess={(profile) => {
              resetLockSecretTaps();
              setShowLockOwnerGate(false);
              explicitLogoutRef.current = false;
              authSessionEpochRef.current += 1;
              if (typeof document !== 'undefined') {
                document.body.style.overflow = '';
              }
              if (profile) {
                const emailNorm = (profile.email || '').trim().toLowerCase();
                const uidNorm = (profile.uid || '').trim();
                const isGuest = isGuestEmail(emailNorm) || uidNorm.startsWith('guest_');
                setUserProfile(profile);
                if (isGuest) {
                  setFirebaseUser(null);
                } else if (auth.currentUser) {
                  setFirebaseUser(auth.currentUser);
                }
                const ownerVerified = Boolean(
                  !isGuest &&
                    emailNorm === VERIFIED_OWNER_EMAIL &&
                    auth.currentUser &&
                    !auth.currentUser.isAnonymous
                );
                if (ownerVerified) {
                  setIsMasterAdmin(true);
                  setAdGateUnlocked(true);
                  setPassHydrationPending(false);
                } else {
                  clearAdminSessionState(true);
                  setIsMasterAdmin(false);
                  setShowAdmin(false);
                }
              } else if (auth.currentUser) {
                setFirebaseUser(auth.currentUser);
              }
            }}
            onOpenAdminLogin={handleOpenAdmin}
          />
        )}
      </div>
    );
  }

  // Unclosable Real-Time Full-Screen Maintenance & Update Lock Overlay (Master Admin Bypass Only)
  if (isMaintenanceBlockedNow && !isVerifiedOwner) {
    const handleMaintenanceEmblemTap = () => {
      maintenanceTapCountRef.current += 1;
      if (maintenanceTapTimerRef.current) clearTimeout(maintenanceTapTimerRef.current);
      if (maintenanceTapCountRef.current >= 7) {
        maintenanceTapCountRef.current = 0;
        handleOpenAdmin();
        return;
      }
      maintenanceTapTimerRef.current = setTimeout(() => {
        maintenanceTapCountRef.current = 0;
      }, 3000);
    };

    const activeMaintenanceMessage =
      (maintenanceState.message && maintenanceState.message.trim()) ||
      DEFAULT_MAINTENANCE_MESSAGE;

    const activeTelegramUrl =
      (maintenanceState.telegramUrl && maintenanceState.telegramUrl.trim()) ||
      OFFICIAL_TELEGRAM_LINK;

    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Updating AniVora Maintenance Lock"
        style={{ position: 'fixed', inset: 0, zIndex: 99999 }}
        className="fixed inset-0 z-[99999] w-screen h-[100dvh] bg-[#04040a] text-white flex items-center justify-center p-6 overflow-hidden select-none"
      >
        <div className="relative z-10 w-full max-w-md bg-[#0b0b12]/95 backdrop-blur-[20px] border border-white/15 rounded-3xl p-7 text-center shadow-2xl space-y-5">
          <div
            onClick={handleMaintenanceEmblemTap}
            className="flex justify-center touch-manipulation cursor-pointer"
          >
            <AniVoraEmblem size="xl" />
          </div>
          <div className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-rose-500/15 border border-rose-500/40 text-[10px] font-black uppercase tracking-widest text-rose-300">
            <Wrench className="w-3 h-3 animate-spin" style={{ animationDuration: '6s' }} /> Updating AniVora • Maintenance
          </div>
          <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight">
            {(maintenanceState.title && maintenanceState.title.trim()) || 'Updating AniVora'}
          </h1>
          <p className="text-xs sm:text-sm text-neutral-300 leading-relaxed">
            {activeMaintenanceMessage}
          </p>
          <div className="flex flex-col gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => openExternalTelegramLink(activeTelegramUrl)}
              className="touch-manipulation ios-spring-press w-full py-3.5 px-4 rounded-2xl bg-gradient-to-r from-sky-500 to-cyan-500 text-black font-black text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg hover:brightness-110 transition-[transform,opacity,filter] duration-150 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" /> JOIN OFFICIAL TELEGRAM UPDATES
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Minimum Version / Force Update Gate (Firestore appConfig/status; active ONLY when Force Update is turned ON)
  const needsAppUpdate =
    !isAuthLoadingNow &&
    appControlLoaded &&
    !isMasterAdminBypass &&
    !isVerifiedOwner &&
    appControlStatus.forceUpdate === true &&
    appControlStatus.minVersionCode > installedVersion.versionCode;

  const isAuthenticated = Boolean(firebaseUser || userProfile);
  const verificationGateActive = Boolean(
    cmsConfigLoaded && getVerificationGateEnabled(cmsConfig)
  );
  // Permanent Master Admin bypass (taniyaop29@gmail.com / 03GWUhMW1pOwB1vEJQrxOBrbtNu2)
  const isStrictOwnerBypass = Boolean(isVerifiedOwner || isMasterAdminBypass);
  liveVerificationGateRef.current = {
    isStrictOwnerBypass,
    verificationGateActive,
    userKey: activeVerificationUserKey,
  };
  // Silent verification check ONLY when the admin verification gate is actually enabled and pass hydration is still in flight
  const isCheckingAccountPassNow = Boolean(
    isAuthenticated &&
      !isAuthLoadingNow &&
      !isStrictOwnerBypass &&
      !isGuestSessionUser &&
      !adGateUnlocked &&
      verificationGateActive &&
      passHydrationPending
  );
  // Immediately block ALL non-admin users (both signed-in accounts and guests) whenever Admin turns the gate ON
  const isOuterCompulsoryBlocked =
    isAuthenticated &&
    !isAuthLoadingNow &&
    cmsConfigLoaded &&
    !isStrictOwnerBypass &&
    verificationGateActive &&
    (!passHydrationPending || isGuestSessionUser) &&
    !adGateUnlocked;
  backStateRef.current.isOuterCompulsoryBlocked = isOuterCompulsoryBlocked;
  const isPlaybackGateOpen =
    isAuthenticated &&
    !isAuthLoadingNow &&
    cmsConfigLoaded &&
    !isStrictOwnerBypass &&
    verificationGateActive &&
    !adGateUnlocked &&
    Boolean(pendingPlayEpisode || playbackGateRequested);
  const isVerificationBlocked = isOuterCompulsoryBlocked || isPlaybackGateOpen || isCheckingAccountPassNow;

  const isPlayerOpen = Boolean(selectedAnime && playingEpisode && !isVerificationBlocked);
  const showArtAmbientAura = false;

  let nonMainScreenContent: React.ReactNode = null;

  if (needsAppUpdate) {
    const hasUpdateUrl = Boolean(appControlStatus.updateUrl && /^https?:\/\//i.test(appControlStatus.updateUrl));

    nonMainScreenContent = (
      <div className="min-h-[100dvh] w-full bg-[#04040a] text-white flex items-center justify-center p-6 relative overflow-hidden">
        <div
          aria-hidden="true"
          onClick={handleLockTopSecretTap}
          style={{ WebkitTapHighlightColor: 'transparent', touchAction: 'manipulation' }}
          className="fixed top-[calc(env(safe-area-inset-top,0px)+14px)] left-1/2 -translate-x-1/2 z-20 w-36 h-24 bg-transparent select-none cursor-default"
        />
        <div className="relative z-10 w-full max-w-md bg-[#0b0b12]/92 backdrop-blur-[20px] border border-amber-400/25 rounded-3xl p-7 text-center shadow-2xl space-y-5">
          <div className="flex justify-center">
            <AniVoraEmblem size="xl" />
          </div>
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/15 border border-amber-400/40 text-[10px] font-black uppercase tracking-widest text-amber-200">
            <Sparkles className="w-3 h-3" />
            {appControlStatus.forceUpdate ? 'Required App Update' : 'New Version Available'}
          </div>
          <div className="space-y-1.5">
            <h1 className="text-xl font-black text-white tracking-tight">
              New Version Available
            </h1>
            <p className="text-xs text-neutral-300 leading-relaxed">
              A newer release of AniVora is ready with improved streaming, stability fixes, and the latest catalog experience.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2.5 text-left">
            <div className="rounded-2xl bg-white/5 border border-white/10 p-3">
              <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">
                Installed Build
              </p>
              <p className="text-xs font-black text-neutral-200 mt-1 font-mono tabular-nums">
                v{installedVersion.versionName} (#{installedVersion.versionCode})
              </p>
            </div>
            <div className="rounded-2xl bg-amber-500/10 border border-amber-400/30 p-3">
              <p className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
                Latest Release
              </p>
              <p className="text-xs font-black text-white mt-1 font-mono tabular-nums">
                v{appControlStatus.latestVersion} (#{appControlStatus.minVersionCode}+)
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-2.5 pt-1">
            {hasUpdateUrl ? (
              <>
                <button
                  type="button"
                  disabled={apkUpdateState.status === 'downloading'}
                  onClick={() => {
                    const targetUrl = appControlStatus.updateUrl.trim();
                    void recordApkDownloadClick('update_gate', targetUrl);
                    const nativeBridge = (window as Window & {
                      AniVoraNative?: {
                        installApkUpdate?: (url: string) => boolean;
                        openExternalUrl?: (url: string) => boolean;
                      };
                    }).AniVoraNative;
                    if (nativeBridge && typeof nativeBridge.installApkUpdate === 'function') {
                      const started = nativeBridge.installApkUpdate(targetUrl);
                      if (started) {
                        setApkUpdateState({
                          status: 'downloading',
                          progress: 2,
                          message: 'Preparing direct in-place update...',
                        });
                        return;
                      }
                      if (typeof nativeBridge.openExternalUrl === 'function') {
                        nativeBridge.openExternalUrl(targetUrl);
                        return;
                      }
                    }
                    triggerDirectApkDownload(targetUrl, 'AniVora-latest.apk');
                  }}
                  className="ios-spring-press relative overflow-hidden w-full py-3.5 px-4 rounded-2xl bg-gradient-to-r from-amber-400 via-amber-500 to-orange-500 text-black font-black text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-[0_10px_28px_rgba(245,158,11,0.35)] hover:brightness-110 disabled:opacity-90 transition-[transform,opacity,filter] duration-150 cursor-pointer"
                >
                  {apkUpdateState.status === 'downloading' && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-y-0 left-0 bg-white/30 transition-[width] duration-200"
                      style={{ width: `${Math.max(4, Math.min(100, apkUpdateState.progress))}%` }}
                    />
                  )}
                  <Download className="w-4 h-4 relative z-10" />
                  <span className="relative z-10">
                    {apkUpdateState.status === 'downloading'
                      ? `Downloading Update ${apkUpdateState.progress}%`
                      : apkUpdateState.status === 'installing'
                        ? 'Opening Installer...'
                        : apkUpdateState.status === 'permission_required'
                          ? 'Allow & Install Update'
                          : 'Update Now'}
                  </span>
                </button>
                {apkUpdateState.message && (
                  <p
                    className={`text-[11px] font-medium leading-snug ${
                      apkUpdateState.status === 'error' ? 'text-rose-300' : 'text-amber-200/90'
                    }`}
                  >
                    {apkUpdateState.message}
                  </p>
                )}
                {apkUpdateState.status === 'error' && (
                  <button
                    type="button"
                    onClick={() => {
                      const targetUrl = appControlStatus.updateUrl.trim();
                      const nativeBridge = (window as Window & {
                        AniVoraNative?: { openExternalUrl?: (url: string) => boolean };
                      }).AniVoraNative;
                      if (nativeBridge && typeof nativeBridge.openExternalUrl === 'function') {
                        nativeBridge.openExternalUrl(targetUrl);
                        return;
                      }
                      triggerDirectApkDownload(targetUrl, 'AniVora-latest.apk');
                    }}
                    className="ios-spring-press w-full py-2.5 px-4 rounded-2xl bg-white/10 hover:bg-white/15 border border-white/15 text-white font-bold text-xs transition-[transform,opacity,background-color] duration-150 cursor-pointer"
                  >
                    Open Direct APK Link in Browser
                  </button>
                )}
              </>
            ) : (
              <div className="w-full py-3 px-4 rounded-2xl bg-white/5 border border-white/10 text-neutral-300 text-xs font-semibold">
                Update link is being published. Please check back shortly.
              </div>
            )}

          </div>
        </div>
        {showLockOwnerGate && (
          <AuthModal
            key={`anivora-update-auth-${authModalEpoch}`}
            isRevealed={true}
            onClose={() => {
              resetLockSecretTaps();
              setShowLockOwnerGate(false);
            }}
            onSuccess={(profile) => {
              resetLockSecretTaps();
              setShowLockOwnerGate(false);
              explicitLogoutRef.current = false;
              authSessionEpochRef.current += 1;
              if (typeof document !== 'undefined') {
                document.body.style.overflow = '';
              }
              if (profile) {
                const emailNorm = (profile.email || '').trim().toLowerCase();
                const uidNorm = (profile.uid || '').trim();
                const isGuest = isGuestEmail(emailNorm) || uidNorm.startsWith('guest_');
                setUserProfile(profile);
                if (isGuest) {
                  setFirebaseUser(null);
                  void registerOrHeartbeatGuestUser({
                    currentScreen: 'Home Hub • Guest',
                    isOnline: true,
                    forceGuest: true,
                  });
                } else if (auth.currentUser) {
                  setFirebaseUser(auth.currentUser);
                }
                const ownerVerified = Boolean(
                  !isGuest &&
                    emailNorm === VERIFIED_OWNER_EMAIL &&
                    auth.currentUser &&
                    !auth.currentUser.isAnonymous
                );
                if (ownerVerified) {
                  setIsMasterAdmin(true);
                  setAdGateUnlocked(true);
                  setPassHydrationPending(false);
                } else {
                  clearAdminSessionState(true);
                  setIsMasterAdmin(false);
                  setShowAdmin(false);
                }
              } else if (auth.currentUser) {
                setFirebaseUser(auth.currentUser);
              }
            }}
            onOpenAdminLogin={handleOpenAdmin}
          />
        )}
      </div>
    );
  } else if (!isAuthenticated) {
    if (!firebaseAuthReady && !explicitLogoutRef.current) {
      nonMainScreenContent = <div className="min-h-[100dvh] w-full bg-[#000000]" aria-hidden="true" />;
    } else {
    nonMainScreenContent = (
      <AuthModal
        key={`anivora-auth-${authModalEpoch}`}
        isRevealed={!isSplashVisibleNow || splashExiting}
        onSuccess={(profile) => {
          explicitLogoutRef.current = false;
          authSessionEpochRef.current += 1;
          const loginHydrationSeq = ++passHydrationSeqRef.current;
          resetInterstitialSessionCounters({ resetPersistent: false });
          setPendingPlayEpisode(null);
          setPlaybackGateRequested(false);
          setPlayingEpisode(null);
          setSelectedAnime(null);
          setCurrentTab('home');
          setRenderedTab('home');
          if (typeof document !== 'undefined') {
            document.body.style.overflow = '';
          }
          if (profile) {
            const emailNorm = (profile.email || '').trim().toLowerCase();
            const uidNorm = (profile.uid || '').trim();
            const isGuest = isGuestEmail(emailNorm) || uidNorm.startsWith('guest_');
            if (!isGuest && emailNorm) {
              recordEmailAccountSeenOnDevice(emailNorm, uidNorm);
              if (emailNorm !== VERIFIED_OWNER_EMAIL) {
                void bindEmailToDevice(emailNorm, uidNorm).catch(() => {});
              }
            }
            consumePendingLoginAvatarSelection();
            const savedAccountForLogin = getSavedAccountProfileOverride(uidNorm, emailNorm);
            const alreadyCompletedPicker = Boolean(
              hasCompletedProfilePickerForUser(uidNorm, emailNorm) ||
                profile.profilePickerCompleted ||
                savedAccountForLogin?.profilePickerCompleted
            );
            profilePickerSessionDoneRef.current = alreadyCompletedPicker;
            setShowPostLoginProfilePicker(!alreadyCompletedPicker && !showSplashRef.current);
            setUserProfile({
              ...profile,
              ...(alreadyCompletedPicker ? { profilePickerCompleted: true } : {}),
            });
            if (isGuest) {
              setFirebaseUser(null);
              void registerOrHeartbeatGuestUser({
                currentScreen: 'Home Hub • Guest',
                isOnline: true,
                forceGuest: true,
              });
            } else if (auth.currentUser) {
              setFirebaseUser(auth.currentUser);
            }
            const detectedMethod = isGuest
              ? 'Guest Pass'
              : detectCurrentUserLoginMethod(null, emailNorm);
            void recordUserActivityLog({
              eventType: isGuest
                ? 'guest_enter'
                : detectedMethod === 'Google'
                  ? 'login_google'
                  : 'login_email',
              uid: uidNorm || auth.currentUser?.uid,
              email: emailNorm,
              username: profile.username,
              accountType:
                emailNorm === VERIFIED_OWNER_EMAIL
                  ? 'admin'
                  : isGuest
                    ? 'guest'
                    : 'registered',
              loginMethod: detectedMethod,
              screen: 'Login Screen',
              details: isGuest
                ? 'Entered app with unique per-device guest ID'
                : `Authenticated via ${detectedMethod}`,
            });
            const ownerVerified = Boolean(
              !isGuest &&
                emailNorm === VERIFIED_OWNER_EMAIL &&
                auth.currentUser &&
                !auth.currentUser.isAnonymous
            );
            if (!ownerVerified) {
              clearAdminSessionState(true);
              setShowAdmin(false);
              setShowOwnerSetup(false);
              setRouteMode('none');
              clearProtectedRouteUrl();
            }
            setIsMasterAdmin(ownerVerified);
            if (ownerVerified) {
              setAdGateUnlocked(true);
              setPassHydrationPending(false);
            } else {
              const userScopeKey = isGuest
                ? uidNorm.startsWith('guest_')
                  ? getVerificationStorageScopeKey(`guest:${uidNorm}`)
                  : getVerificationStorageScopeKey(
                      `guest:${getOrCreateDeviceGuestIdentity().guestUid}`
                    )
                : emailNorm && uidNorm
                  ? getVerificationStorageScopeKey(`acct:${emailNorm}__${uidNorm}`)
                  : uidNorm
                    ? getVerificationStorageScopeKey(`uid:${uidNorm}`)
                    : emailNorm
                      ? getVerificationStorageScopeKey(emailNorm)
                      : 'anonymous';
              if (userScopeKey !== 'anonymous') {
                const alreadyLocal = getTimedAdGateUnlockStatus(userScopeKey).isUnlocked;
                setAdGateUnlocked(alreadyLocal);
                if (!alreadyLocal && !isGuest) {
                  setPassHydrationPending(true);
                  const guardTimer = window.setTimeout(() => {
                    if (passHydrationSeqRef.current === loginHydrationSeq) {
                      setPassHydrationPending(false);
                    }
                  }, 2800);
                  void hydrateDevicePassFromFirestore(userScopeKey)
                    .then((hydrated) => {
                      window.clearTimeout(guardTimer);
                      if (passHydrationSeqRef.current === loginHydrationSeq) {
                        setAdGateUnlocked(
                          hydrated || getTimedAdGateUnlockStatus(userScopeKey).isUnlocked
                        );
                        setPassHydrationPending(false);
                      }
                    })
                    .catch(() => {
                      window.clearTimeout(guardTimer);
                      if (passHydrationSeqRef.current === loginHydrationSeq) {
                        setPassHydrationPending(false);
                      }
                    });
                } else {
                  setPassHydrationPending(false);
                  void hydrateDevicePassFromFirestore(userScopeKey).then((hydrated) => {
                    if (passHydrationSeqRef.current === loginHydrationSeq) {
                      setAdGateUnlocked(
                        hydrated || getTimedAdGateUnlockStatus(userScopeKey).isUnlocked
                      );
                    }
                  });
                }
              } else {
                setAdGateUnlocked(false);
                setPassHydrationPending(false);
              }
            }
          } else if (auth.currentUser) {
            setFirebaseUser(auth.currentUser);
          }
        }}
        onOpenAdminLogin={handleOpenAdmin}
      />
    );
    }
  } else if (isCheckingAccountPassNow) {
    nonMainScreenContent = <div className="min-h-[100dvh] w-full bg-[#000000]" aria-hidden="true" />;
  } else if (isOuterCompulsoryBlocked) {
    // Compulsory Outer 24-Hour Unlock Pass Page (for signed-in non-owner accounts before entering Home)
    nonMainScreenContent = (
      <div className={isDarkMode ? 'dark bg-black text-white min-h-[100dvh] w-full font-sans selection:bg-purple-600 selection:text-white antialiased overflow-hidden' : 'light bg-white text-gray-950 min-h-[100dvh] w-full font-sans selection:bg-purple-600 selection:text-gray-900 antialiased overflow-hidden'}>
        <TimedAdGateModal
          key={activeVerificationUserKey || 'locked'}
          userIdentity={activeVerificationUserKey}
          isAdminBypass={false}
          forceCompulsoryGate={true}
          onUnlocked={(passInfo) => {
            passHydrationSeqRef.current += 1;
            lastLocalUnlockAtRef.current = Date.now();
            setAdGateUnlocked(true);
            setPassHydrationPending(false);
            setPlaybackGateRequested(false);
            if (passInfo?.expiresAt) {
              setUserProfile((prev) =>
                prev
                  ? {
                      ...prev,
                      passVerifiedAt: passInfo.verifiedAt,
                      passExpiresAt: passInfo.expiresAt,
                    }
                  : prev
              );
            }
            if (pendingPlayEpisode) {
              const epToLaunch = pendingPlayEpisode;
              setPendingPlayEpisode(null);
              launchEpisodePlayerNow(epToLaunch);
            }
          }}
          onSwitchToAccountLogin={handleLogout}
        />
      </div>
    );
  }

  // Mount the app DOM silently behind the Splash after the first ~1s of slow ANIVORA reveal finishes
  // so the opening wordmark animates at locked 60/120fps with zero stutter AND Home is 100% painted before Splash exits
  const canRenderAppBehindSplash = !isSplashVisibleNow || splashMountBehindReady;
  const hasCompletedPickerNow = Boolean(
    profilePickerSessionDoneRef.current ||
      userProfile?.profilePickerCompleted ||
      hasCompletedProfilePickerForUser(activeAuthUid, activeAuthEmail) ||
      hasCompletedProfilePickerForUser(userProfile?.uid, userProfile?.email) ||
      getSavedAccountProfileOverride(activeAuthUid, activeAuthEmail)?.profilePickerCompleted
  );
  const shouldShowPickerAfterOpeningLogo = Boolean(
    isAuthenticated &&
      !isOuterGateBlockedNow &&
      !hasCompletedPickerNow
  );
  const isPostLoginPickerOverlayOpen = Boolean(
    !isSplashVisibleNow &&
      showPostLoginProfilePicker &&
      isAuthenticated &&
      !isMaintenanceBlockedNow &&
      !needsAppUpdate
  );

  fetchAnimeRef.current = fetchAnime;

  return (
    <>
      {!canRenderAppBehindSplash ? (
        <div className="fixed inset-0 bg-[#000000]" aria-hidden="true" />
      ) : (
        nonMainScreenContent ?? (
        <div
          translate="no"
          onContextMenu={(e) => {
            const tag = (e.target as HTMLElement | null)?.tagName;
            if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
              e.preventDefault();
            }
          }}
          className={isDarkMode ? 'notranslate dark bg-black text-white min-h-[100dvh] w-full max-w-[100vw] font-sans antialiased overflow-x-clip pt-[env(safe-area-inset-top,0px)] pb-[env(safe-area-inset-bottom,0px)] pl-[env(safe-area-inset-left,0px)] pr-[env(safe-area-inset-right,0px)]' : 'notranslate light bg-white text-gray-950 min-h-[100dvh] w-full max-w-[100vw] font-sans antialiased overflow-x-clip pt-[env(safe-area-inset-top,0px)] pb-[env(safe-area-inset-bottom,0px)] pl-[env(safe-area-inset-left,0px)] pr-[env(safe-area-inset-right,0px)]'}
        >

      {/* Zero-Lag GPU Multi-Color Ambient Glow Layer (Active only when Admin Art Mode is ON and VideoPlayer is closed) */}
      {showArtAmbientAura && (
        <div className="anivora-art-ambient-layer" aria-hidden="true">
          <div className="anivora-art-orb-a" />
          <div className="anivora-art-orb-b" />
          <div className="anivora-art-orb-c" />
        </div>
      )}

      {/* Network-adaptive frosted offline / back-online overlay (non-blocking, hidden during fullscreen video playback) */}
      {!isPlayerOpen && !isLivePlayerOpen && <NetworkStatusOverlay onRetry={handleNetworkRetry} />}

      {/* Non-intrusive offline / catalog retry banner */}
      {catalogNotice && (
        <div className="w-full max-w-[1680px] mx-auto px-3 lg:px-8 pt-2">
          <div className="px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200 flex items-center justify-between gap-2">
            <span className="truncate">{catalogNotice}</span>
            <button
              onClick={() => void fetchAnime(true)}
              className="flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-100 font-bold shrink-0 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" /> {t('common.retry')}
            </button>
          </div>
        </div>
      )}

      {/* Main View Router */}
      <ErrorBoundary
        fallbackTitle="AniVora Screen Recovery"
        onBack={handleRecoverToHome}
        onReset={handleRecoverToHome}
      >
        <main
          aria-hidden={isVerificationBlocked || isPlayerOpen}
          className={`w-full max-w-[min(100vw,1680px)] mx-auto min-h-[100dvh] relative overflow-x-clip overflow-y-visible ${
            isVerificationBlocked ? 'pointer-events-none select-none overflow-hidden max-h-[100dvh]' : ''
          }`}
        >
          <div
            className={renderedTab === 'home' ? 'block w-full max-w-full overflow-x-clip ios-tab-enter' : 'hidden'}
            aria-hidden={renderedTab !== 'home'}
          >
            <HomeView
              animeList={animeList}
              onSelectAnime={handleSelectAnime}
              onPlayAnimeEpisode={handlePlayAnimeEpisode}
              onNavigateTab={handleTabChange}
              onOpenPlatform={handleOpenPlatform}
              watchlistIds={watchlistIds}
              onToggleWatchlist={handleToggleWatchlist}
              userId={effectiveUid}
              isSliderPaused={Boolean(
                renderedTab !== 'home' ||
                  activePlatformId ||
                  selectedAnime ||
                  isPlayerOpen ||
                  showAdmin ||
                  isVerificationBlocked ||
                  isSplashVisibleNow
              )}
              showTopHeader={Boolean(
                renderedTab === 'home' &&
                  !activePlatformId &&
                  !selectedAnime &&
                  !isPlayerOpen &&
                  !showAdmin &&
                  !isVerificationBlocked
              )}
            />
          </div>

          {mountedTabs.search && (
            <div
              className={renderedTab === 'search' ? 'block w-full max-w-full overflow-x-clip ios-tab-enter' : 'hidden'}
              aria-hidden={renderedTab !== 'search'}
            >
              <Suspense fallback={isSplashVisibleNow ? null : <AdaptiveSuspenseFallback mode="tab" />}>
                <SearchView
                  animeList={animeList}
                  onSelectAnime={handleSelectAnime}
                  onPlayAnimeEpisode={handlePlayAnimeEpisode}
                  isActive={renderedTab === 'search'}
                />
              </Suspense>
            </div>
          )}

          {mountedTabs.hub && (
            <div
              className={renderedTab === 'hub' ? 'block w-full max-w-full overflow-x-clip ios-tab-enter' : 'hidden'}
              aria-hidden={renderedTab !== 'hub'}
            >
              <Suspense fallback={isSplashVisibleNow ? null : <AdaptiveSuspenseFallback mode="tab" />}>
                <HubView
                  animeList={animeList}
                  onSelectAnime={handleSelectAnime}
                  onRequireVerificationGate={handleRequireLiveVerificationGate}
                  verificationUserKey={activeVerificationUserKey}
                  isActive={renderedTab === 'hub'}
                />
              </Suspense>
            </div>
          )}

          {mountedTabs.watchlist && (
            <div
              className={renderedTab === 'watchlist' ? 'block w-full max-w-full overflow-x-clip ios-tab-enter' : 'hidden'}
              aria-hidden={renderedTab !== 'watchlist'}
            >
              <Suspense fallback={isSplashVisibleNow ? null : <AdaptiveSuspenseFallback mode="tab" />}>
                <WatchlistView
                  animeList={animeList}
                  watchlistIds={watchlistIds}
                  userId={effectiveUid}
                  onToggleWatchlist={handleToggleWatchlist}
                  onSelectAnime={handleSelectAnime}
                  isActive={renderedTab === 'watchlist'}
                />
              </Suspense>
            </div>
          )}

          {mountedTabs.profile && (
            <div
              className={renderedTab === 'profile' ? 'block w-full max-w-full overflow-x-clip ios-tab-enter' : 'hidden'}
              aria-hidden={renderedTab !== 'profile'}
            >
              <Suspense fallback={isSplashVisibleNow ? null : <AdaptiveSuspenseFallback mode="tab" />}>
                <ProfileView
                  userProfile={userProfile}
                  firebaseUser={firebaseUser}
                  isMasterAdmin={isVerifiedOwner}
                  onOpenAdmin={handleOpenAdmin}
                  onLogout={handleLogout}
                  onUpdateProfile={handleUpdateProfile}
                  animeList={animeList}
                  watchlistIds={watchlistIds}
                  userId={effectiveUid}
                  onToggleWatchlist={handleToggleWatchlist}
                  onSelectAnime={handleSelectAnime}
                  onNavigateTab={handleTabChange}
                  isActive={renderedTab === 'profile'}
                />
              </Suspense>
            </div>
          )}
        </main>
      </ErrorBoundary>

      {/* Bottom Navigation (hidden whenever a full-screen player or Live TV channel view is active) */}
      {!activePlatformId && !selectedAnime && !isPlayerOpen && !isLivePlayerOpen && (
        <BottomNav
          currentTab={currentTab}
          onTabChange={handleTabChange}
          userProfile={userProfile}
          userId={effectiveUid}
        />
      )}

      {/* Dedicated Full-Screen OTT Platform Page (stays mounted underneath AnimeDetailsModal/VideoPlayer so scroll position is preserved on Back) */}
      {activePlatformId && (
        <div
          className={selectedAnime || isPlayerOpen ? 'hidden pointer-events-none' : undefined}
          aria-hidden={Boolean(selectedAnime || isPlayerOpen)}
        >
          <ErrorBoundary
            key={`platform-eb-${activePlatformId}`}
            fallbackTitle={activePlatformId === 'spotify' ? 'Spotify Player Recovery' : 'Platform Catalog Recovery'}
            onBack={() => handleClosePlatform(false)}
          >
            <Suspense fallback={<AdaptiveSuspenseFallback mode="modal" />}>
              {activePlatformId === 'spotify' ? (
                <SpotifyMusicView onClose={() => handleClosePlatform(false)} />
              ) : (
                <PlatformFullScreenView
                  platformId={activePlatformId}
                  allCatalog={animeList}
                  userId={effectiveUid}
                  onClose={() => handleClosePlatform(false)}
                  onSelectAnime={handleSelectAnime}
                  onPlayAnimeEpisode={handlePlayAnimeEpisode}
                />
              )}
            </Suspense>
          </ErrorBoundary>
        </div>
      )}

      {/* Anime Details Modal (Stays mounted underneath VideoPlayer so scroll/episodes/cast are 100% preserved on Back) */}
      {selectedAnime && (
        <div className={isPlayerOpen ? 'hidden pointer-events-none' : undefined} aria-hidden={isPlayerOpen}>
          <ErrorBoundary
            key={`details-eb-${selectedAnime.id || 'current'}`}
            fallbackTitle="Movie Details Recovery"
            onBack={handleCloseDetails}
          >
            <Suspense fallback={<AdaptiveSuspenseFallback mode="modal" />}>
              <AnimeDetailsModal
                key={selectedAnime.id}
                anime={selectedAnime}
                allCatalog={animeList}
                onSelectAnime={handleSelectAnime}
                onClose={handleCloseDetails}
                onPlayEpisode={handlePlayEpisode}
                isWatchlisted={watchlistIds.indexOf(selectedAnime.id || '') !== -1}
                onToggleWatchlist={handleToggleWatchlist}
                initialScrollTop={
                  modalScrollRestore && modalScrollRestore.animeId === (selectedAnime.id || '')
                    ? modalScrollRestore.top
                    : 0
                }
              />
            </Suspense>
          </ErrorBoundary>
        </div>
      )}

      {/* Full-Screen Video Player Overlay (strictly unmounted when Splash is active or player closed) */}
      {!showSplash && isPlayerOpen && selectedAnime && playingEpisode && (
        <ErrorBoundary
          key={`player-eb-${selectedAnime.id}-${playingEpisode.id}-s${Math.max(1, Number(playingEpisode.seasonNumber) || 1)}e${Math.max(1, Number(playingEpisode.episodeNumber) || 1)}`}
          fallbackTitle="Player Recovery"
          onBack={handleClosePlayer}
          onReset={() => {}}
        >
          <Suspense fallback={<div className="fixed inset-0 z-[100010] bg-black" />}>
            <VideoPlayer
              key={`${selectedAnime.id}__${playingEpisode.id}__s${Math.max(1, Number(playingEpisode.seasonNumber) || 1)}e${Math.max(1, Number(playingEpisode.episodeNumber) || 1)}`}
              anime={selectedAnime}
              episode={playingEpisode}
              userId={effectiveUid}
              onClose={handleClosePlayer}
              onSelectEpisode={handlePlayEpisode}
            />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* Dismissible 24-Hour Verification / Guest Pass Prompt Overlay on Playback */}
      {isPlaybackGateOpen && (
        <TimedAdGateModal
          key={`playback-gate-${activeVerificationUserKey || 'locked'}`}
          userIdentity={activeVerificationUserKey}
          isAdminBypass={false}
          forceOpenForPlayback={true}
          forceCompulsoryGate={false}
          onUnlocked={(passInfo) => {
            passHydrationSeqRef.current += 1;
            lastLocalUnlockAtRef.current = Date.now();
            setAdGateUnlocked(true);
            setPassHydrationPending(false);
            setPlaybackGateRequested(false);
            if (passInfo?.expiresAt) {
              setUserProfile((prev) =>
                prev
                  ? {
                      ...prev,
                      passVerifiedAt: passInfo.verifiedAt,
                      passExpiresAt: passInfo.expiresAt,
                    }
                  : prev
              );
            }
            if (pendingPlayEpisode) {
              const epToLaunch = pendingPlayEpisode;
              setPendingPlayEpisode(null);
              launchEpisodePlayerNow(epToLaunch);
            }
          }}
          onSwitchToAccountLogin={handleLogout}
          onDismiss={handleDismissTimedAdGate}
        />
      )}

      {/* Click Ad -> Play Movie Transition Overlay (auto-plays on return or timer completion) */}
      {!showSplash && pendingClickAdEpisode && !isVerificationBlocked && (
        <InterstitialAdModal
          episode={pendingClickAdEpisode.episode}
          title={pendingClickAdEpisode.title}
          sponsorUrl={pendingClickAdEpisode.sponsorUrl}
          onAdFinished={() => {
            const epToPlay = pendingClickAdEpisode.episode;
            setPendingClickAdEpisode(null);
            launchEpisodePlayerNow(epToPlay);
          }}
          onCancel={() => {
            setPendingClickAdEpisode(null);
          }}
        />
      )}

      {/* Global Cast / Connect to TV Modal */}
      <CastToTvModal />

      {/* Custom Home Exit Confirmation Modal */}
      <ExitConfirmModal
        isOpen={showExitConfirmModal}
        onStay={handleStayAndWatch}
        onExit={handleConfirmExitApp}
      />

      </div>
      ))}

      {/* Cold-Boot Pure-Black Slow-Motion Splash Overlay (zero white flash, zero lag; Who's Watching appears only once per login) */}
      {isSplashVisibleNow && (
        <Splash
          key="anivora-cold-boot-splash"
          mode="opening"
          showProfilePickerAfterLogo={shouldShowPickerAfterOpeningLogo}
          onFinish={handleFinishSplash}
          onExitStart={handleSplashExitStart}
          onNetworkConfirmed={handleSplashNetworkConfirmed}
          onReadyToMountBehind={handleSplashReadyToMountBehind}
          isDataReady={Boolean(
            initialSplashCatalogReady &&
              firebaseAuthReady &&
              (!isAuthenticated || isStrictOwnerBypass || isGuestSessionUser || (!isConfigLoadingNow && !passHydrationPending))
          )}
          preloadPosters={splashWarmupPosters}
          userProfile={userProfile}
          onSelectProfileAvatar={handleSplashSelectAvatar}
          onProfilePickerCompleted={handleSplashPickerCompleted}
          appVersion={installedVersion?.versionName || '3.6.0'}
        />
      )}

      {/* Once-Per-Login Character Picker shown immediately after any fresh login (stable key prevents remount loops) */}
      {isPostLoginPickerOverlayOpen && (
        <Splash
          key="anivora-post-login-picker"
          mode="profile-picker-only"
          onFinish={handlePostLoginPickerFinish}
          isDataReady={true}
          userProfile={userProfile}
          onSelectProfileAvatar={handleSplashSelectAvatar}
          onProfilePickerCompleted={handleSplashPickerCompleted}
          appVersion={installedVersion?.versionName || '3.6.0'}
        />
      )}
    </>
  );
}

export default function App() {
  return (
    <I18nProvider>
      <AppContent />
    </I18nProvider>
  );
}
