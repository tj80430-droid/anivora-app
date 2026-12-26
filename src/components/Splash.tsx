import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { RefreshCw, WifiOff } from 'lucide-react';
import { UserProfile } from '../types';
import { reportNetworkSample } from '../hooks/useNetworkStatus';
import { rememberExternalLoadedArtworkUrl } from './PosterArtwork';
import {
  ANIME_CHARACTER_AVATARS,
  getCharacterAvatarUrl,
  getDefaultCharacterAvatarForUser,
  inferCharacterAvatarId,
  isDefaultAnivoraAvatarUrl,
  setPendingLoginAvatarSelection,
  useCharacterAvatars,
} from '../utils/avatar';
import {
  hasPlayedOpeningSound,
  playProfileSelectionFeedbackSound,
  resetOpeningSoundPlayedFlag,
  tryPlayAnivoraOpeningSound,
} from '../utils/openingSound';

const PROFILE_PICKER_COMPLETED_STORAGE_KEY = 'anivora_profile_picker_done_v1';

function buildProfilePickerKeys(uid?: string | null, email?: string | null): string[] {
  const keys: string[] = [];
  const cleanUid = String(uid || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const isGuest =
    cleanUid.startsWith('guest_') ||
    cleanEmail.startsWith('guest_') ||
    cleanEmail.endsWith('@anivora.guest') ||
    cleanEmail === 'guest@anivora.stream';

  if (cleanUid) keys.push(`uid:${cleanUid}`);
  if (cleanEmail && !isGuest) keys.push(`email:${cleanEmail}`);
  return keys;
}

function readProfilePickerDoneMap(): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(PROFILE_PICKER_COMPLETED_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, number>) : {};
  } catch {
    return {};
  }
}

export function hasCompletedProfilePickerForUser(
  uid?: string | null,
  email?: string | null
): boolean {
  const keys = buildProfilePickerKeys(uid, email);
  if (keys.length === 0) return false;
  const map = readProfilePickerDoneMap();
  return keys.some((k) => Boolean(map[k]));
}

export function markProfilePickerCompletedForUser(
  uid?: string | null,
  email?: string | null
): void {
  if (typeof window === 'undefined') return;
  const keys = buildProfilePickerKeys(uid, email);
  if (keys.length === 0) return;
  try {
    const map = readProfilePickerDoneMap();
    const now = Date.now();
    for (const k of keys) {
      map[k] = now;
    }
    localStorage.setItem(PROFILE_PICKER_COMPLETED_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function clearProfilePickerCompletedForUser(
  uid?: string | null,
  email?: string | null
): void {
  if (typeof window === 'undefined') return;
  const keys = buildProfilePickerKeys(uid, email);
  if (keys.length === 0) return;
  try {
    const map = readProfilePickerDoneMap();
    let changed = false;
    for (const k of keys) {
      if (k in map) {
        delete map[k];
        changed = true;
      }
    }
    if (changed) {
      localStorage.setItem(PROFILE_PICKER_COMPLETED_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // ignore storage errors
  }
}

interface SplashProps {
  onFinish: () => void;
  onExitStart?: () => void;
  onNetworkConfirmed?: () => void;
  onReadyToMountBehind?: () => void;
  isDataReady?: boolean;
  preloadPosters?: string[];
  userProfile?: UserProfile | null;
  mode?: 'opening' | 'profile-picker-only';
  showProfilePickerAfterLogo?: boolean;
  onSelectProfileAvatar?: (selected: { avatarId: string; avatarUrl: string }) => void;
  onProfilePickerCompleted?: () => void;
  appVersion?: string;
}

type NetworkState = 'checking' | 'online' | 'offline';
type StartupSpeedTier = 'fast' | 'slow' | 'offline';
type OpeningStage = 'logo' | 'logo-out' | 'profiles' | 'entering';

interface SplashProfileCard {
  id: string;
  avatarId: string;
  name: string;
  imageUrl: string;
  backupUrl?: string;
  accentGradient: string;
  monogram: string;
  isPrimaryUser?: boolean;
}

interface NavigatorConnectionLike {
  effectiveType?: string;
  rtt?: number;
  downlink?: number;
  saveData?: boolean;
  addEventListener?: (type: string, listener: EventListenerOrEventListenerObject) => void;
  removeEventListener?: (type: string, listener: EventListenerOrEventListenerObject) => void;
}

interface ProbeNetworkResult {
  online: boolean;
  speedTier: StartupSpeedTier;
  probeRttMs: number | null;
}

// Unhurried, extra-slow cinematic GPU-composited pure-black (#000000) reveal tuned for Android APK, iOS & Web:
// - Curved ANIVORA letters glide in slowly over ~2.6s with smooth ease-in-out transform/opacity (zero SVG mask CPU stalls)
// - Underlying screen mounts silently behind Splash at ~2650ms (after letters finish) so zero frame drops or black flash occur
// - Smooth 1150ms ease-in-out fade + subtle scale dissolve directly into Login or Home
const MOUNT_BEHIND_DELAY_MS = 2650;
const LOGO_HOLD_MS = 2900;
const LOGO_EXIT_MS = 900;
const LOGO_DATA_GRACE_MS = 950;
const ENTERING_HOLD_MS = 420;
const MAX_SPLASH_FAILSAFE_MS = 5200;

const EXIT_ANIMATION_MS = 1150;
const EXIT_SAFETY_BUFFER_MS = 60;

const REDUCED_LOGO_HOLD_MS = 420;
const REDUCED_ENTERING_HOLD_MS = 120;
const REDUCED_EXIT_MS = 220;

const NETWORK_CONFIRM_MOUNT_DELAY_MS = 60;
const NETWORK_PROBE_TIMEOUT_MS = 1000;
const RETRY_VISUAL_MIN_MS = 220;

const TMDB_PROBE_API_KEY = '3a9faa0be96dc0e751bac7f6be5c4732';

// Custom geometric curved-bottom bold condensed vector glyphs for ANIVORA (zero font drift across APK/iOS/Web)
const ANIVORA_WORDMARK_GLYPHS: Array<{
  key: string;
  x: number;
  sy: number;
  delayMs: number;
  d: string;
  evenOdd?: boolean;
}> = [
  {
    key: 'A1',
    x: 12,
    sy: 1.0,
    delayMs: 160,
    evenOdd: true,
    d: 'M16 0 H28 L44 84 H31.5 L28.2 65 H15.8 L12.5 84 H0 Z M17.5 54 H26.5 L22 22 Z',
  },
  {
    key: 'N',
    x: 67,
    sy: 0.955,
    delayMs: 330,
    d: 'M0 0 H11.5 L30.5 53.5 V0 H42 V84 H30.5 L11.5 30.5 V84 H0 Z',
  },
  {
    key: 'I',
    x: 120,
    sy: 0.922,
    delayMs: 500,
    d: 'M1.5 0 H13.5 V84 H1.5 Z',
  },
  {
    key: 'V',
    x: 146,
    sy: 0.905,
    delayMs: 670,
    d: 'M0 0 H12.5 L22 62 L31.5 0 H44 L28 84 H16 Z',
  },
  {
    key: 'O',
    x: 201,
    sy: 0.922,
    delayMs: 840,
    evenOdd: true,
    d: 'M22 0 C35.5 0 43 9.5 43 24 V60 C43 74.5 35.5 84 22 84 C8.5 84 1 74.5 1 60 V24 C1 9.5 8.5 0 22 0 Z M22 11.5 C15.2 11.5 12.5 16.5 12.5 24.5 V59.5 C12.5 67.5 15.2 72.5 22 72.5 C28.8 72.5 31.5 67.5 31.5 59.5 V24.5 C31.5 16.5 28.8 11.5 22 11.5 Z',
  },
  {
    key: 'R',
    x: 256,
    sy: 0.955,
    delayMs: 1010,
    evenOdd: true,
    d: 'M0 0 H23.5 C35 0 42 7.5 42 22.5 C42 34.5 37 42 28.5 45 L43 84 H30 L17.5 47 H11.5 V84 H0 Z M11.5 11.5 V36 H22.5 C27.8 36 30.5 32.2 30.5 23.5 C30.5 15 27.8 11.5 22.5 11.5 Z',
  },
  {
    key: 'A2',
    x: 310,
    sy: 1.0,
    delayMs: 1180,
    evenOdd: true,
    d: 'M16 0 H28 L44 84 H31.5 L28.2 65 H15.8 L12.5 84 H0 Z M17.5 54 H26.5 L22 22 Z',
  },
];

function getNavigatorConnection(): NavigatorConnectionLike | null {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as Navigator & {
    connection?: NavigatorConnectionLike;
    mozConnection?: NavigatorConnectionLike;
    webkitConnection?: NavigatorConnectionLike;
  };
  return nav.connection || nav.mozConnection || nav.webkitConnection || null;
}

function classifyConnectionSpeed(probeRttMs: number | null): StartupSpeedTier {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return 'offline';
  }
  const conn = getNavigatorConnection();
  const effectiveType = String(conn?.effectiveType || '').toLowerCase();
  const saveData = Boolean(conn?.saveData);
  const connRtt = typeof conn?.rtt === 'number' && Number.isFinite(conn.rtt) ? conn.rtt : null;
  const downlink =
    typeof conn?.downlink === 'number' && Number.isFinite(conn.downlink) ? conn.downlink : null;

  if (
    saveData ||
    effectiveType === 'slow-2g' ||
    effectiveType === '2g' ||
    effectiveType === '3g'
  ) {
    return 'slow';
  }
  if (connRtt !== null && connRtt >= 400) return 'slow';
  if (downlink !== null && downlink > 0 && downlink < 1.6) return 'slow';
  if (probeRttMs !== null && probeRttMs >= 950) return 'slow';
  return 'fast';
}

async function verifyNetworkConnectivity(parentSignal: AbortSignal): Promise<ProbeNetworkResult> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { online: false, speedTier: 'offline', probeRttMs: null };
  }
  if (parentSignal.aborted) {
    return { online: false, speedTier: 'offline', probeRttMs: null };
  }

  const probeController = new AbortController();
  const abortProbe = () => probeController.abort();
  parentSignal.addEventListener('abort', abortProbe, { once: true });

  const timeoutId = window.setTimeout(() => {
    probeController.abort();
  }, NETWORK_PROBE_TIMEOUT_MS);

  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const nonce = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const probeTmdb = async (): Promise<number> => {
    const res = await fetch(
      `https://api.themoviedb.org/3/configuration?api_key=${TMDB_PROBE_API_KEY}&_nc=${nonce}`,
      {
        method: 'GET',
        cache: 'no-store',
        signal: probeController.signal,
      }
    );
    if (!res.ok) {
      throw new Error(`TMDB probe HTTP ${res.status}`);
    }
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return Math.max(20, Math.round(now - startedAt));
  };

  const probeNoCors = async (url: string): Promise<number> => {
    await fetch(url, {
      method: 'GET',
      mode: 'no-cors',
      cache: 'no-store',
      signal: probeController.signal,
    });
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return Math.max(20, Math.round(now - startedAt));
  };

  try {
    const probeRttMs = await Promise.any([
      probeTmdb(),
      probeNoCors(`https://www.gstatic.com/generate_204?_nc=${nonce}`),
      probeNoCors(`https://1.1.1.1/cdn-cgi/trace?_nc=${nonce}`),
    ]);

    if (parentSignal.aborted || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return { online: false, speedTier: 'offline', probeRttMs: null };
    }

    reportNetworkSample(probeRttMs, true);
    const speedTier = classifyConnectionSpeed(probeRttMs);
    return { online: true, speedTier, probeRttMs };
  } catch {
    reportNetworkSample(NETWORK_PROBE_TIMEOUT_MS, false);
    return { online: false, speedTier: 'offline', probeRttMs: null };
  } finally {
    window.clearTimeout(timeoutId);
    parentSignal.removeEventListener('abort', abortProbe);
    probeController.abort();
  }
}

const SplashAvatarTile: React.FC<{
  card: SplashProfileCard;
  sizeClass: string;
  radiusClass: string;
}> = React.memo(({ card, sizeClass, radiusClass }) => {
  const [srcStage, setSrcStage] = useState<0 | 1 | 2>(0);

  useEffect(() => {
    setSrcStage(0);
  }, [card.imageUrl, card.backupUrl]);

  const activeUrl =
    srcStage === 0 ? card.imageUrl : srcStage === 1 ? card.backupUrl || '' : '';

  const handleError = () => {
    setSrcStage((prev) => {
      if (prev === 0 && card.backupUrl && card.backupUrl !== card.imageUrl) {
        return 1;
      }
      return 2;
    });
  };

  return (
    <div
      className={`relative overflow-hidden ${sizeClass} ${radiusClass} bg-gradient-to-br ${card.accentGradient} border border-white/15 shadow-[0_14px_34px_rgba(0,0,0,0.72)] flex items-center justify-center`}
    >
      {activeUrl ? (
        <img
          src={activeUrl}
          alt={card.name}
          referrerPolicy="no-referrer"
          decoding="async"
          loading="eager"
          onError={handleError}
          className="w-full h-full object-cover object-top block select-none"
        />
      ) : (
        <span className="text-[28px] font-extrabold tracking-tight text-white/95 drop-shadow">
          {card.monogram}
        </span>
      )}
      <div
        className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-white/15"
        aria-hidden="true"
      />
    </div>
  );
});
SplashAvatarTile.displayName = 'SplashAvatarTile';

export const Splash: React.FC<SplashProps> = React.memo(({
  onFinish,
  onExitStart,
  onNetworkConfirmed,
  onReadyToMountBehind,
  isDataReady = false,
  preloadPosters = [],
  userProfile = null,
  mode = 'opening',
  showProfilePickerAfterLogo = false,
  onSelectProfileAvatar,
  onProfilePickerCompleted,
  appVersion = '3.6.0',
}) => {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const hydratedCharUrls = useCharacterAvatars(false);
  const isPickerOnlyMode = mode === 'profile-picker-only';

  const displayVersion = useMemo(() => {
    const raw = String(appVersion || '3.6.0').trim().replace(/^v/i, '');
    return `Version ${raw}`;
  }, [appVersion]);

  const [stage, setStage] = useState<OpeningStage>(() => (isPickerOnlyMode ? 'profiles' : 'logo'));
  const [selectedCardId, setSelectedCardId] = useState<string>('primary_you');
  const [isExiting, setIsExiting] = useState<boolean>(false);
  const [networkState, setNetworkState] = useState<NetworkState>(() => {
    if (isPickerOnlyMode) return 'online';
    return typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'online';
  });
  const [speedTier, setSpeedTier] = useState<StartupSpeedTier>(() => classifyConnectionSpeed(null));
  const [isRetrying, setIsRetrying] = useState<boolean>(false);

  const isMountedRef = useRef<boolean>(true);
  const stageRef = useRef<OpeningStage>(stage);
  stageRef.current = stage;
  const visibleStartedAtRef = useRef<number>(0);
  const logoHoldDoneRef = useRef<boolean>(false);
  const enteringStartedAtRef = useRef<number>(0);
  const enteringMinElapsedRef = useRef<boolean>(false);
  const dataGraceElapsedRef = useRef<boolean>(false);
  const warmupSettledRef = useRef<boolean>(false);
  const networkStateRef = useRef<NetworkState>(networkState);
  const speedTierRef = useRef<StartupSpeedTier>(speedTier);
  const lastProbeRttRef = useRef<number | null>(null);
  const networkNotifiedRef = useRef<boolean>(isPickerOnlyMode);
  const mountBehindNotifiedRef = useRef<boolean>(isPickerOnlyMode);
  const profileSelectionLockedRef = useRef<boolean>(false);
  const exitStartedRef = useRef<boolean>(false);
  const finishCalledRef = useRef<boolean>(false);
  const warmupExecutedRef = useRef<boolean>(false);

  const mountBehindTimerRef = useRef<number | null>(null);
  const logoHoldTimerRef = useRef<number | null>(null);
  const logoExitTimerRef = useRef<number | null>(null);
  const enteringHoldTimerRef = useRef<number | null>(null);
  const exitFallbackTimerRef = useRef<number | null>(null);
  const networkConfirmTimerRef = useRef<number | null>(null);
  const dataGraceTimerRef = useRef<number | null>(null);
  const retryVisualTimerRef = useRef<number | null>(null);
  const probeAbortRef = useRef<AbortController | null>(null);
  const probeSeqRef = useRef<number>(0);

  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;
  const onExitStartRef = useRef(onExitStart);
  onExitStartRef.current = onExitStart;
  const onNetworkConfirmedRef = useRef(onNetworkConfirmed);
  onNetworkConfirmedRef.current = onNetworkConfirmed;
  const onReadyToMountBehindRef = useRef(onReadyToMountBehind);
  onReadyToMountBehindRef.current = onReadyToMountBehind;
  const onSelectProfileAvatarRef = useRef(onSelectProfileAvatar);
  onSelectProfileAvatarRef.current = onSelectProfileAvatar;
  const onProfilePickerCompletedRef = useRef(onProfilePickerCompleted);
  onProfilePickerCompletedRef.current = onProfilePickerCompleted;
  const isDataReadyRef = useRef(isDataReady);
  isDataReadyRef.current = isDataReady;
  const showProfilePickerAfterLogoRef = useRef(showProfilePickerAfterLogo);
  showProfilePickerAfterLogoRef.current = showProfilePickerAfterLogo;
  const preloadPostersRef = useRef(preloadPosters);
  preloadPostersRef.current = preloadPosters;
  const userProfileRef = useRef(userProfile);
  userProfileRef.current = userProfile;

  const prefersReducedMotionRef = useRef<boolean>(
    typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );

  // Build full clean AniVora profile picker: active user ("You") + Anya, Gojo, Tanjiro, Sukuna & all character avatars
  const profileCards = useMemo<SplashProfileCard[]>(() => {
    const rawUserAvatar = (userProfile?.avatarUrl || userProfile?.avatar || '').trim();
    const userCharId = inferCharacterAvatarId(userProfile?.avatarId, rawUserAvatar);
    const hasCustomUserAvatar = Boolean(rawUserAvatar && !isDefaultAnivoraAvatarUrl(rawUserAvatar));
    const fallbackDefault = getDefaultCharacterAvatarForUser(
      userProfile?.email || userProfile?.uid || 'anivora_you'
    );
    const primaryAvatarUrl = hasCustomUserAvatar ? rawUserAvatar : fallbackDefault.avatarUrl;
    const primaryCharId = userCharId && userCharId !== 'default' ? userCharId : fallbackDefault.avatarId;

    const rawName = String(userProfile?.username || '').trim();
    const isGenericGuest = !rawName || /^guest\b/i.test(rawName);
    const primaryName = isGenericGuest ? 'You' : rawName.split(/\s+/)[0].slice(0, 14) || 'You';
    const primaryMonogram = primaryName.slice(0, 2).toUpperCase();

    const primaryCard: SplashProfileCard = {
      id: 'primary_you',
      avatarId: primaryCharId,
      name: primaryName,
      imageUrl: primaryAvatarUrl,
      backupUrl: fallbackDefault.avatarUrl,
      accentGradient: 'from-[#E50914] via-rose-700 to-zinc-900',
      monogram: primaryMonogram,
      isPrimaryUser: true,
    };

    const orderedCharacterIds = [
      'anya',
      'gojo',
      'tanjiro',
      'sukuna',
      'monkey',
      'mitsuri',
      'denji',
      'makima',
      'toji',
      'naruto',
      'zoro',
      'levi',
    ];

    const companionCards: SplashProfileCard[] = [];
    for (const charId of orderedCharacterIds) {
      const opt = ANIME_CHARACTER_AVATARS.find((c) => c.id === charId);
      if (!opt) continue;
      companionCards.push({
        id: opt.id,
        avatarId: opt.id,
        name: opt.label === 'Monkey' ? 'Luffy' : opt.label,
        imageUrl: getCharacterAvatarUrl(opt.id, hydratedCharUrls),
        backupUrl: opt.backupUrl || opt.fallbackUrl,
        accentGradient: opt.accentGradient,
        monogram: opt.monogram,
      });
    }

    return [primaryCard, ...companionCards];
  }, [
    userProfile?.avatar,
    userProfile?.avatarId,
    userProfile?.avatarUrl,
    userProfile?.email,
    userProfile?.uid,
    userProfile?.username,
    hydratedCharUrls,
  ]);

  const selectedCard = useMemo<SplashProfileCard>(() => {
    return profileCards.find((c) => c.id === selectedCardId) || profileCards[0];
  }, [profileCards, selectedCardId]);

  const clearTimer = (ref: React.MutableRefObject<number | null>) => {
    if (ref.current !== null) {
      window.clearTimeout(ref.current);
      ref.current = null;
    }
  };

  // Opening Signature Sound synced with the slow ANIVORA reveal + safe first-tap/click unlock fallback
  useEffect(() => {
    if (isPickerOnlyMode) return;
    resetOpeningSoundPlayedFlag();
    let unlocked = false;

    const removeUnlockListeners = () => {
      if (typeof window === 'undefined') return;
      window.removeEventListener('pointerdown', handleFirstUserGesture, true);
      window.removeEventListener('touchstart', handleFirstUserGesture, true);
      window.removeEventListener('click', handleFirstUserGesture, true);
      window.removeEventListener('keydown', handleFirstUserGesture, true);
    };

    const handleFirstUserGesture = () => {
      if (unlocked || !isMountedRef.current) {
        removeUnlockListeners();
        return;
      }
      unlocked = true;
      removeUnlockListeners();
      if (!hasPlayedOpeningSound()) {
        void tryPlayAnivoraOpeningSound();
      }
    };

    // Trigger gently right ahead of the slow-motion ANIVORA letter reveal (110ms)
    const startAudioTimer = window.setTimeout(() => {
      if (!isMountedRef.current) return;
      void tryPlayAnivoraOpeningSound().then((played) => {
        if (!isMountedRef.current) return;
        if (played) {
          unlocked = true;
          removeUnlockListeners();
        } else {
          window.addEventListener('pointerdown', handleFirstUserGesture, { capture: true, passive: true });
          window.addEventListener('touchstart', handleFirstUserGesture, { capture: true, passive: true });
          window.addEventListener('click', handleFirstUserGesture, { capture: true, passive: true });
          window.addEventListener('keydown', handleFirstUserGesture, { capture: true, passive: true });
        }
      });
    }, 110);

    return () => {
      window.clearTimeout(startAudioTimer);
      removeUnlockListeners();
    };
  }, [isPickerOnlyMode]);

  const notifyMountBehindOnce = useCallback(() => {
    if (mountBehindNotifiedRef.current || !isMountedRef.current) return;
    mountBehindNotifiedRef.current = true;
    onReadyToMountBehindRef.current?.();
  }, []);

  const notifyNetworkConfirmedOnce = useCallback(() => {
    if (networkNotifiedRef.current || !isMountedRef.current) return;
    if (networkStateRef.current !== 'online') return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const elapsedSincePaint = visibleStartedAtRef.current > 0 ? now - visibleStartedAtRef.current : 0;
    const waitMs = Math.max(0, NETWORK_CONFIRM_MOUNT_DELAY_MS - elapsedSincePaint);

    if (waitMs > 0) {
      if (networkConfirmTimerRef.current === null) {
        networkConfirmTimerRef.current = window.setTimeout(() => {
          networkConfirmTimerRef.current = null;
          if (!isMountedRef.current || networkStateRef.current !== 'online' || networkNotifiedRef.current) return;
          networkNotifiedRef.current = true;
          onNetworkConfirmedRef.current?.();
        }, waitMs);
      }
      return;
    }

    networkNotifiedRef.current = true;
    onNetworkConfirmedRef.current?.();
  }, []);

  const completeSplashOnce = useCallback(() => {
    if (finishCalledRef.current) return;
    finishCalledRef.current = true;
    if (probeAbortRef.current) {
      probeAbortRef.current.abort();
      probeAbortRef.current = null;
    }
    clearTimer(mountBehindTimerRef);
    clearTimer(logoHoldTimerRef);
    clearTimer(logoExitTimerRef);
    clearTimer(enteringHoldTimerRef);
    clearTimer(exitFallbackTimerRef);
    clearTimer(networkConfirmTimerRef);
    clearTimer(dataGraceTimerRef);
    clearTimer(retryVisualTimerRef);
    onFinishRef.current();
  }, []);

  const triggerSmoothExit = useCallback(() => {
    if (!isMountedRef.current || exitStartedRef.current) return;
    const isPastLogoStage =
      isPickerOnlyMode || stageRef.current === 'profiles' || stageRef.current === 'entering';

    if (!isPastLogoStage && networkStateRef.current !== 'online') return;
    if (!isPastLogoStage && typeof navigator !== 'undefined' && navigator.onLine === false) {
      networkStateRef.current = 'offline';
      speedTierRef.current = 'offline';
      setNetworkState('offline');
      setSpeedTier('offline');
      return;
    }

    if (probeAbortRef.current) {
      probeAbortRef.current.abort();
      probeAbortRef.current = null;
    }

    notifyMountBehindOnce();
    if (!networkNotifiedRef.current) {
      networkNotifiedRef.current = true;
      onNetworkConfirmedRef.current?.();
    }

    exitStartedRef.current = true;
    clearTimer(mountBehindTimerRef);
    clearTimer(logoHoldTimerRef);
    clearTimer(logoExitTimerRef);
    clearTimer(enteringHoldTimerRef);
    clearTimer(dataGraceTimerRef);
    onExitStartRef.current?.();

    const startExitAnimation = () => {
      if (!isMountedRef.current) return;
      setIsExiting(true);
      const exitMs = prefersReducedMotionRef.current ? REDUCED_EXIT_MS : EXIT_ANIMATION_MS;
      exitFallbackTimerRef.current = window.setTimeout(() => {
        exitFallbackTimerRef.current = null;
        completeSplashOnce();
      }, exitMs + EXIT_SAFETY_BUFFER_MS);
    };

    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        startExitAnimation();
      });
    } else {
      startExitAnimation();
    }
  }, [completeSplashOnce, isPickerOnlyMode, notifyMountBehindOnce]);

  const finishOrAdvanceAfterLogo = useCallback(() => {
    if (!isMountedRef.current || exitStartedRef.current) return;
    if (stageRef.current !== 'logo') return;
    if (networkStateRef.current !== 'online') return;

    if (showProfilePickerAfterLogoRef.current) {
      if (probeAbortRef.current) {
        probeAbortRef.current.abort();
        probeAbortRef.current = null;
      }
      stageRef.current = 'logo-out';
      setStage('logo-out');
      const logoExitMs = prefersReducedMotionRef.current ? 140 : LOGO_EXIT_MS;
      logoExitTimerRef.current = window.setTimeout(() => {
        logoExitTimerRef.current = null;
        if (!isMountedRef.current || exitStartedRef.current) return;
        stageRef.current = 'profiles';
        setStage('profiles');
        // Mount Home silently in the background while the user chooses an avatar (0 stutter during logo reveal)
        window.requestAnimationFrame(() => {
          notifyMountBehindOnce();
        });
      }, logoExitMs);
      return;
    }

    notifyMountBehindOnce();

    // Normal subsequent app open or signed-out cold boot: dissolve straight into the live app!
    if (isDataReadyRef.current || dataGraceElapsedRef.current) {
      triggerSmoothExit();
      return;
    }

    if (dataGraceTimerRef.current === null) {
      dataGraceTimerRef.current = window.setTimeout(() => {
        dataGraceTimerRef.current = null;
        if (!isMountedRef.current || exitStartedRef.current) return;
        dataGraceElapsedRef.current = true;
        if (networkStateRef.current === 'online') {
          triggerSmoothExit();
        }
      }, LOGO_DATA_GRACE_MS);
    }
  }, [notifyMountBehindOnce, triggerSmoothExit]);

  const attemptFinishEnteringStage = useCallback(() => {
    if (!isMountedRef.current || exitStartedRef.current) return;
    if (stageRef.current !== 'entering') return;

    const targetHoldMs = prefersReducedMotionRef.current
      ? REDUCED_ENTERING_HOLD_MS
      : ENTERING_HOLD_MS;

    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const elapsed = enteringStartedAtRef.current > 0 ? now - enteringStartedAtRef.current : 0;

    if (elapsed < targetHoldMs) {
      enteringMinElapsedRef.current = false;
      clearTimer(enteringHoldTimerRef);
      enteringHoldTimerRef.current = window.setTimeout(() => {
        enteringHoldTimerRef.current = null;
        if (!isMountedRef.current || exitStartedRef.current) return;
        enteringMinElapsedRef.current = true;
        triggerSmoothExit();
      }, Math.max(16, Math.ceil(targetHoldMs - elapsed)));
      return;
    }

    enteringMinElapsedRef.current = true;
    triggerSmoothExit();
  }, [triggerSmoothExit]);

  const enterSelectedProfile = useCallback(
    (card: SplashProfileCard) => {
      if (!isMountedRef.current || exitStartedRef.current || profileSelectionLockedRef.current) {
        return;
      }
      if (stageRef.current === 'entering') return;
      profileSelectionLockedRef.current = true;

      if (probeAbortRef.current) {
        probeAbortRef.current.abort();
        probeAbortRef.current = null;
      }

      notifyMountBehindOnce();
      void playProfileSelectionFeedbackSound();

      const activeProfile = userProfileRef.current;
      // Mark "Who's Watching?" completed immediately & synchronously so repeat opens never re-show it
      if (activeProfile?.uid || activeProfile?.email) {
        markProfilePickerCompletedForUser(activeProfile.uid, activeProfile.email);
      }
      onProfilePickerCompletedRef.current?.();

      setSelectedCardId(card.id);
      stageRef.current = 'entering';
      setStage('entering');
      enteringStartedAtRef.current =
        typeof performance !== 'undefined' ? performance.now() : Date.now();
      enteringMinElapsedRef.current = false;
      attemptFinishEnteringStage();

      // Defer avatar image update to next micro-frame so tap spotlight paints at 0ms
      window.setTimeout(() => {
        if (!isMountedRef.current) return;
        if (!card.isPrimaryUser && card.avatarId && card.imageUrl) {
          if (activeProfile) {
            onSelectProfileAvatarRef.current?.({
              avatarId: card.avatarId,
              avatarUrl: card.imageUrl,
            });
          } else {
            setPendingLoginAvatarSelection(card.avatarId);
          }
        }
      }, 0);
    },
    [attemptFinishEnteringStage, notifyMountBehindOnce]
  );

  const runWarmupOnce = useCallback(() => {
    if (isPickerOnlyMode) return;
    if (warmupExecutedRef.current || !isMountedRef.current || exitStartedRef.current) return;
    if (networkStateRef.current !== 'online') return;
    warmupExecutedRef.current = true;

    const tasks: Promise<unknown>[] = [];

    const list = preloadPostersRef.current || [];
    const maxWarmupPosters = speedTierRef.current === 'slow' ? 1 : 2;
    for (let i = 0; i < Math.min(list.length, maxWarmupPosters); i++) {
      const url = list[i];
      if (typeof url === 'string' && /^https?:\/\//i.test(url.trim())) {
        tasks.push(
          new Promise<void>((resolve) => {
            const img = new Image();
            img.decoding = 'async';
            img.referrerPolicy = 'no-referrer';
            img.onload = () => {
              rememberExternalLoadedArtworkUrl(url);
              resolve();
            };
            img.onerror = () => resolve();
            img.src = url;
          })
        );
      }
    }

    if (tasks.length === 0) {
      warmupSettledRef.current = true;
      return;
    }

    void Promise.allSettled(tasks).then(() => {
      if (!isMountedRef.current || exitStartedRef.current) return;
      warmupSettledRef.current = true;
    });
  }, [isPickerOnlyMode]);

  const runNetworkCheck = useCallback(
    (manualRetry = false) => {
      if (isPickerOnlyMode) return;
      if (!isMountedRef.current || exitStartedRef.current) return;
      // Once the user has moved past the logo stage into Who's Watching or entering, never bounce back
      if (stageRef.current === 'profiles' || stageRef.current === 'entering') return;

      if (probeAbortRef.current) {
        probeAbortRef.current.abort();
      }
      const controller = new AbortController();
      probeAbortRef.current = controller;
      const seq = ++probeSeqRef.current;

      clearTimer(retryVisualTimerRef);
      const startedAt = Date.now();

      if (manualRetry) {
        setIsRetrying(true);
      } else if (networkStateRef.current !== 'offline') {
        networkStateRef.current = 'checking';
        setNetworkState('checking');
      }

      void verifyNetworkConnectivity(controller.signal).then((result) => {
        if (!isMountedRef.current || exitStartedRef.current || seq !== probeSeqRef.current) {
          return;
        }
        if (stageRef.current === 'profiles' || stageRef.current === 'entering') {
          return;
        }

        const applyResult = () => {
          if (!isMountedRef.current || exitStartedRef.current || seq !== probeSeqRef.current) {
            return;
          }
          if (stageRef.current === 'profiles' || stageRef.current === 'entering') {
            return;
          }
          setIsRetrying(false);

          if (result.online) {
            lastProbeRttRef.current = result.probeRttMs;
            networkStateRef.current = 'online';
            speedTierRef.current = result.speedTier;
            setNetworkState('online');
            setSpeedTier(result.speedTier);
            notifyNetworkConfirmedOnce();

            if (stageRef.current === 'logo' && logoHoldDoneRef.current) {
              finishOrAdvanceAfterLogo();
            }
          } else {
            clearTimer(networkConfirmTimerRef);
            clearTimer(enteringHoldTimerRef);
            clearTimer(dataGraceTimerRef);
            networkStateRef.current = 'offline';
            speedTierRef.current = 'offline';
            setNetworkState('offline');
            setSpeedTier('offline');
          }
        };

        if (manualRetry && !result.online) {
          const elapsed = Date.now() - startedAt;
          const remaining = Math.max(0, RETRY_VISUAL_MIN_MS - elapsed);
          if (remaining > 0) {
            retryVisualTimerRef.current = window.setTimeout(() => {
              retryVisualTimerRef.current = null;
              applyResult();
            }, remaining);
            return;
          }
        }

        applyResult();
      });
    },
    [
      finishOrAdvanceAfterLogo,
      isPickerOnlyMode,
      notifyNetworkConfirmedOnce,
    ]
  );

  // Preload profile card avatar images ONLY when Who's Watching will actually be shown (zero wasted work on normal boot!)
  useEffect(() => {
    if (!isPickerOnlyMode && !showProfilePickerAfterLogo && stage !== 'profiles') return;
    const preloadTimer = window.setTimeout(() => {
      profileCards.forEach((card) => {
        if (card.imageUrl && /^https?:\/\//i.test(card.imageUrl)) {
          const img = new Image();
          img.decoding = 'async';
          img.referrerPolicy = 'no-referrer';
          img.src = card.imageUrl;
        }
      });
    }, isPickerOnlyMode ? 0 : 240);
    return () => window.clearTimeout(preloadTimer);
  }, [isPickerOnlyMode, profileCards, showProfilePickerAfterLogo, stage]);

  // Main opening sequence (skipped cleanly in profile-picker-only mode)
  useEffect(() => {
    isMountedRef.current = true;
    if (isPickerOnlyMode) {
      return () => {
        isMountedRef.current = false;
        clearTimer(enteringHoldTimerRef);
        clearTimer(dataGraceTimerRef);
        clearTimer(exitFallbackTimerRef);
      };
    }

    let warmupTimer: number | null = null;
    let hardFailsafeTimer: number | null = null;
    let raf1 = 0;
    let sequenceStarted = false;

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      runNetworkCheck(false);
    } else {
      networkStateRef.current = 'online';
      setNetworkState('online');
      notifyNetworkConfirmedOnce();
    }

    const startOpeningSequence = () => {
      if (!isMountedRef.current || sequenceStarted) return;
      sequenceStarted = true;
      visibleStartedAtRef.current =
        typeof performance !== 'undefined' ? performance.now() : Date.now();

      if (networkStateRef.current === 'online') {
        notifyNetworkConfirmedOnce();
      }

      // Mount Home strictly AFTER letter animation settles so Android WebView never drops splash frames
      const mountBehindMs = prefersReducedMotionRef.current ? 90 : MOUNT_BEHIND_DELAY_MS;
      mountBehindTimerRef.current = window.setTimeout(() => {
        mountBehindTimerRef.current = null;
        if (!isMountedRef.current || exitStartedRef.current) return;
        if (!showProfilePickerAfterLogoRef.current) {
          notifyMountBehindOnce();
        }
      }, mountBehindMs);

      const logoHoldMs = prefersReducedMotionRef.current ? REDUCED_LOGO_HOLD_MS : LOGO_HOLD_MS;
      logoHoldTimerRef.current = window.setTimeout(() => {
        logoHoldTimerRef.current = null;
        logoHoldDoneRef.current = true;
        if (!isMountedRef.current || exitStartedRef.current) return;
        if (networkStateRef.current === 'online') {
          finishOrAdvanceAfterLogo();
        }
      }, logoHoldMs);

      // Deterministic failsafe so an online user can NEVER hang on the ANIVORA logo screen
      hardFailsafeTimer = window.setTimeout(() => {
        hardFailsafeTimer = null;
        if (!isMountedRef.current || exitStartedRef.current) return;
        if (stageRef.current === 'logo' && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
          logoHoldDoneRef.current = true;
          dataGraceElapsedRef.current = true;
          networkStateRef.current = 'online';
          finishOrAdvanceAfterLogo();
        }
      }, MAX_SPLASH_FAILSAFE_MS);

      warmupTimer = window.setTimeout(() => {
        warmupTimer = null;
        if (!isMountedRef.current || exitStartedRef.current) return;
        if (networkStateRef.current === 'online' && stageRef.current !== 'logo') {
          runWarmupOnce();
        }
      }, 520);
    };

    const scheduleAfterPaint = () => {
      if (!isMountedRef.current || sequenceStarted) return;
      raf1 = window.requestAnimationFrame(() => {
        raf1 = 0;
        startOpeningSequence();
      });
    };

    const handleOnlineEvent = () => {
      if (!isMountedRef.current || exitStartedRef.current) return;
      if (stageRef.current === 'profiles' || stageRef.current === 'entering') return;
      runNetworkCheck(false);
    };

    const handleOfflineEvent = () => {
      if (!isMountedRef.current || exitStartedRef.current) return;
      if (stageRef.current === 'profiles' || stageRef.current === 'entering') return;
      if (probeAbortRef.current) {
        probeAbortRef.current.abort();
        probeAbortRef.current = null;
      }
      clearTimer(dataGraceTimerRef);
      clearTimer(enteringHoldTimerRef);
      clearTimer(networkConfirmTimerRef);
      clearTimer(retryVisualTimerRef);
      setIsRetrying(false);
      networkStateRef.current = 'offline';
      speedTierRef.current = 'offline';
      setNetworkState('offline');
      setSpeedTier('offline');
    };

    const handleConnectionChange = () => {
      if (!isMountedRef.current || exitStartedRef.current) return;
      if (stageRef.current === 'profiles' || stageRef.current === 'entering') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        handleOfflineEvent();
        return;
      }
      const nextTier = classifyConnectionSpeed(lastProbeRttRef.current);
      if (nextTier !== speedTierRef.current) {
        speedTierRef.current = nextTier;
        setSpeedTier(nextTier);
      }
    };

    const handleVisibilityChange = () => {
      if (typeof document === 'undefined' || document.hidden) return;
      if (!sequenceStarted) {
        scheduleAfterPaint();
      }
      if (
        !exitStartedRef.current &&
        stageRef.current === 'logo' &&
        networkStateRef.current !== 'online'
      ) {
        runNetworkCheck(false);
      }
    };

    window.addEventListener('online', handleOnlineEvent, { passive: true });
    window.addEventListener('offline', handleOfflineEvent, { passive: true });
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    const navConn = getNavigatorConnection();
    if (navConn && typeof navConn.addEventListener === 'function') {
      navConn.addEventListener('change', handleConnectionChange);
    }

    const safetyStartTimer = window.setTimeout(() => {
      if (!sequenceStarted) {
        startOpeningSequence();
      }
    }, 120);

    if (typeof document !== 'undefined' && !document.hidden) {
      scheduleAfterPaint();
    } else if (typeof document === 'undefined') {
      scheduleAfterPaint();
    }

    return () => {
      isMountedRef.current = false;
      window.clearTimeout(safetyStartTimer);
      window.removeEventListener('online', handleOnlineEvent);
      window.removeEventListener('offline', handleOfflineEvent);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      if (navConn && typeof navConn.removeEventListener === 'function') {
        navConn.removeEventListener('change', handleConnectionChange);
      }
      if (probeAbortRef.current) {
        probeAbortRef.current.abort();
        probeAbortRef.current = null;
      }
      if (raf1) window.cancelAnimationFrame(raf1);
      if (warmupTimer !== null) window.clearTimeout(warmupTimer);
      if (hardFailsafeTimer !== null) window.clearTimeout(hardFailsafeTimer);
      clearTimer(mountBehindTimerRef);
      clearTimer(logoHoldTimerRef);
      clearTimer(logoExitTimerRef);
      clearTimer(enteringHoldTimerRef);
      clearTimer(networkConfirmTimerRef);
      clearTimer(dataGraceTimerRef);
      clearTimer(retryVisualTimerRef);
      clearTimer(exitFallbackTimerRef);
    };
  }, [
    finishOrAdvanceAfterLogo,
    isPickerOnlyMode,
    notifyMountBehindOnce,
    notifyNetworkConfirmedOnce,
    runNetworkCheck,
    runWarmupOnce,
  ]);

  // Complete cleanly once app data finishes hydrating after logo hold
  useEffect(() => {
    if (!isDataReady || exitStartedRef.current) return;
    if (stage === 'logo' && logoHoldDoneRef.current && networkStateRef.current === 'online') {
      finishOrAdvanceAfterLogo();
    }
  }, [isDataReady, stage, finishOrAdvanceAfterLogo]);

  const handleRootAnimationEnd = useCallback(
    (e: React.AnimationEvent<HTMLDivElement>) => {
      if (!exitStartedRef.current) return;
      if (e.target !== e.currentTarget) return;
      if (e.animationName === 'anivoraSplashRootExit') {
        completeSplashOnce();
      }
    },
    [completeSplashOnce]
  );

  const handleRetryClick = useCallback(() => {
    if (isRetrying || exitStartedRef.current) return;
    runNetworkCheck(true);
  }, [isRetrying, runNetworkCheck]);

  const handleContinuePrimary = useCallback(() => {
    if (exitStartedRef.current || profileSelectionLockedRef.current) return;
    enterSelectedProfile(profileCards[0]);
  }, [enterSelectedProfile, profileCards]);

  const isOffline =
    !isPickerOnlyMode &&
    stage !== 'profiles' &&
    stage !== 'entering' &&
    networkState === 'offline';
  const primaryProfileName = profileCards[0]?.name || 'You';

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={isOffline ? 'No internet connection' : 'Opening AniVora'}
      onAnimationEnd={handleRootAnimationEnd}
      className={`anivora-splash-root fixed inset-0 z-[200000] flex flex-col items-center justify-center bg-[#000000] text-white overflow-hidden select-none touch-manipulation ${
        isExiting ? 'anivora-splash-root-exit' : 'opacity-100 pointer-events-auto'
      }`}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 200000,
        backgroundColor: '#000000',
        fontFamily:
          '-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
      }}
    >
      {/* Clean Full-Black Splash Screen with Smooth Crimson ANIVORA Wordmark */}
      {!isPickerOnlyMode && (stage === 'logo' || stage === 'logo-out' || isOffline) && (
        <div
          className={`relative z-10 flex flex-col items-center justify-center px-6 w-full max-w-[356px] sm:max-w-[404px] ${
            isExiting
              ? 'anivora-splash-content-exit'
              : stage === 'logo-out' && !isOffline
                ? 'anivora-wordmark-wrap-exit'
                : 'anivora-wordmark-wrap-enter'
          }`}
        >
          {/* Crisp Curved Crimson ANIVORA Wordmark on Pure Black — Only the Letters Themselves Shine */}
          <div className="relative z-10 w-full flex items-center justify-center">
            <svg
              viewBox="0 0 366 112"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              shapeRendering="geometricPrecision"
              className="relative z-10 w-full h-auto block"
              role="img"
              aria-label="AniVora"
            >
              <defs>
                <linearGradient
                  id={`avWordmarkRed_${uid}`}
                  x1="183"
                  y1="14"
                  x2="183"
                  y2="98"
                  gradientUnits="userSpaceOnUse"
                >
                  <stop offset="0%" stopColor="#FF3844" />
                  <stop offset="48%" stopColor="#E50914" />
                  <stop offset="100%" stopColor="#B0050E" />
                </linearGradient>

                {/* Medium, Refined Apple-Like Specular Light Band (Clipped Strictly Inside Letter Shapes) */}
                <linearGradient
                  id={`avWordmarkSheen_${uid}`}
                  x1="0%"
                  y1="0%"
                  x2="100%"
                  y2="24%"
                >
                  <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0" />
                  <stop offset="30%" stopColor="#FFE8EA" stopOpacity="0.16" />
                  <stop offset="50%" stopColor="#FFFFFF" stopOpacity="0.56" />
                  <stop offset="70%" stopColor="#FFE8EA" stopOpacity="0.16" />
                  <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
                </linearGradient>

                <clipPath id={`avWordmarkClip_${uid}`}>
                  {ANIVORA_WORDMARK_GLYPHS.map((glyph) => (
                    <path
                      key={`clip_${glyph.key}`}
                      d={glyph.d}
                      clipRule={glyph.evenOdd ? 'evenodd' : undefined}
                      transform={`translate(${glyph.x}, 14) scale(1, ${glyph.sy})`}
                    />
                  ))}
                </clipPath>
              </defs>

              {ANIVORA_WORDMARK_GLYPHS.map((glyph) => (
                <g key={glyph.key} transform={`translate(${glyph.x}, 14) scale(1, ${glyph.sy})`}>
                  <path
                    d={glyph.d}
                    fill={`url(#avWordmarkRed_${uid})`}
                    fillRule={glyph.evenOdd ? 'evenodd' : undefined}
                    className="anivora-wordmark-letter"
                    style={{ animationDelay: `${glyph.delayMs}ms` }}
                  />
                </g>
              ))}

              {/* Refined Metallic Shine Gliding Strictly Across the ANIVORA Letters (Zero Background Glow) */}
              <g clipPath={`url(#avWordmarkClip_${uid})`} pointerEvents="none">
                <rect
                  x="-120"
                  y="-12"
                  width="136"
                  height="136"
                  fill={`url(#avWordmarkSheen_${uid})`}
                  className="anivora-wordmark-sheen-sweep"
                />
              </g>
            </svg>
          </div>

          {/* Crisp San Francisco Typography Subtitle without Background Glow */}
          <div className="anivora-splash-tagline-enter relative z-10 mt-3 flex items-center gap-2.5 select-none">
            <span className="h-[1px] w-5 bg-gradient-to-r from-transparent via-white/25 to-white/35" />
            <span
              className="text-[9.5px] sm:text-[10.5px] font-semibold tracking-[0.26em] text-white/75 uppercase whitespace-nowrap"
              style={{
                fontFamily:
                  '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", system-ui, sans-serif',
              }}
            >
              Passion For Entertainment
            </span>
            <span className="h-[1px] w-5 bg-gradient-to-l from-transparent via-white/25 to-white/35" />
          </div>

          {/* Network-Gated Offline Notice & Retry Control */}
          {isOffline && (
            <div
              role="alert"
              className="anivora-splash-offline-enter mt-7 w-full max-w-[320px] rounded-2xl bg-[#0e1017]/95 border border-white/[0.14] px-5 py-5 flex flex-col items-center text-center shadow-[0_18px_48px_rgba(0,0,0,0.85)]"
            >
              <div className="w-10 h-10 rounded-full bg-[#E50914]/15 border border-[#E50914]/30 flex items-center justify-center mb-3 text-[#ff4d57]">
                <WifiOff className="w-[18px] h-[18px]" strokeWidth={2.1} aria-hidden="true" />
              </div>

              <p className="text-[15px] font-semibold tracking-[-0.015em] text-white leading-snug">
                No Internet Connection
              </p>
              <p className="mt-1.5 text-[13px] font-normal text-white/58 leading-relaxed max-w-[235px]">
                Waiting for network. Connect to Wi-Fi or mobile data to open AniVora.
              </p>

              <button
                type="button"
                onClick={handleRetryClick}
                disabled={isRetrying}
                className="ios-spring-press mt-4 w-full min-h-[44px] px-5 rounded-xl bg-white text-black font-semibold text-[14px] tracking-[-0.01em] flex items-center justify-center gap-2 hover:bg-white/92 disabled:opacity-75 cursor-pointer touch-manipulation"
              >
                <RefreshCw
                  className={`w-4 h-4 ${isRetrying ? 'anivora-gpu-spinner' : ''}`}
                  strokeWidth={2.2}
                  aria-hidden="true"
                />
                <span>{isRetrying ? 'Checking Connection...' : 'Retry'}</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* App Version Cleanly Displayed Near Bottom */}
      {!isPickerOnlyMode && (stage === 'logo' || stage === 'logo-out' || isOffline) && (
        <div
          className={`absolute bottom-[calc(env(safe-area-inset-bottom,0px)+1.6rem)] inset-x-0 flex flex-col items-center justify-center pointer-events-none select-none z-20 ${
            isExiting ? 'anivora-splash-footer-exit' : 'anivora-splash-version-enter'
          }`}
        >
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white/[0.07] border border-white/[0.14] shadow-[0_4px_14px_rgba(0,0,0,0.45)]">
            <span className="w-1.5 h-1.5 rounded-full bg-[#E50914] shrink-0" />
            <span
              className="text-[11px] sm:text-[11.5px] font-semibold text-white/75 tracking-wide tabular-nums"
              style={{
                fontFamily:
                  '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", system-ui, sans-serif',
              }}
            >
              {displayVersion}
            </span>
          </div>
        </div>
      )}

      {/* STAGE 2: Once-Per-Login Manual "Who's Watching?" Profile & Avatar Picker */}
      {!isOffline && stage === 'profiles' && (
        <div
          className={`relative z-10 w-full h-full flex flex-col items-center pt-[calc(env(safe-area-inset-top,0px)+14px)] pb-[calc(env(safe-area-inset-bottom,0px)+18px)] ${
            isExiting ? 'anivora-splash-content-exit' : ''
          }`}
        >
          {/* Minimal Top Header */}
          <div className="anivora-profiles-header-enter relative w-full max-w-[440px] px-6 flex items-center justify-center min-h-[44px] shrink-0">
            <h1 className="text-[17px] sm:text-[18px] font-semibold tracking-[-0.02em] text-white/95 leading-none">
              Who&apos;s Watching?
            </h1>
            <button
              type="button"
              onClick={handleContinuePrimary}
              className="absolute right-4 min-h-[44px] px-2.5 text-[14px] font-medium text-white/65 hover:text-white transition-colors cursor-pointer touch-manipulation whitespace-nowrap"
            >
              Skip
            </button>
          </div>

          <p className="anivora-profiles-header-enter mt-1 text-[12px] font-normal text-white/48 tracking-[-0.01em] shrink-0">
            Tap any profile or character avatar to enter
          </p>

          {/* Scrollable Avatar Grid — Keeps You, Anya, Gojo, Tanjiro, Sukuna & All Characters Ready */}
          <div
            className="flex-1 w-full overflow-y-auto overscroll-contain px-6 pt-6 pb-4 flex justify-center"
            style={{ WebkitOverflowScrolling: 'touch' }}
          >
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-6 sm:gap-x-7 sm:gap-y-7 w-full max-w-[300px] sm:max-w-[440px] h-fit justify-items-center pb-4">
              {profileCards.map((card, idx) => (
                <button
                  key={card.id}
                  type="button"
                  onClick={() => enterSelectedProfile(card)}
                  style={{ animationDelay: `${Math.min(idx, 8) * 55}ms` }}
                  className="anivora-profile-card-pop ios-spring-press group flex flex-col items-center focus:outline-none focus-visible:ring-2 focus-visible:ring-white/80 rounded-2xl p-1 cursor-pointer touch-manipulation"
                >
                  <SplashAvatarTile
                    card={card}
                    sizeClass="w-[106px] h-[106px] sm:w-[114px] sm:h-[114px]"
                    radiusClass="rounded-[14px]"
                  />
                  <span className="mt-2.5 text-[13.5px] font-medium tracking-[-0.01em] text-white/90 group-hover:text-white truncate max-w-[114px] leading-tight">
                    {card.name}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* Clean Bottom Continue Button */}
          <div className="w-full max-w-[320px] px-6 pt-2 shrink-0">
            <button
              type="button"
              onClick={handleContinuePrimary}
              className="ios-spring-press w-full min-h-[46px] px-5 rounded-2xl bg-white/[0.09] hover:bg-white/[0.14] border border-white/[0.14] text-[14px] font-semibold tracking-[-0.01em] text-white/95 flex items-center justify-center transition-colors cursor-pointer touch-manipulation whitespace-nowrap"
            >
              Continue as {primaryProfileName}
            </button>
          </div>
        </div>
      )}

      {/* STAGE 3: Selected Avatar Spotlight + Smooth Crimson Transition Ring */}
      {!isOffline && stage === 'entering' && selectedCard && (
        <div
          className={`relative z-10 flex flex-col items-center justify-center px-6 ${
            isExiting ? 'anivora-splash-content-exit' : ''
          }`}
        >
          <div className="anivora-profile-spotlight-enter">
            <SplashAvatarTile
              card={selectedCard}
              sizeClass="w-[138px] h-[138px] sm:w-[152px] sm:h-[152px]"
              radiusClass="rounded-[18px]"
            />
          </div>

          <div
            className="anivora-crimson-ring-fade mt-12 flex items-center justify-center"
            aria-hidden="true"
          >
            <svg
              viewBox="0 0 64 64"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              className="w-[56px] h-[56px] anivora-crimson-ring-spin block"
            >
              <defs>
                <linearGradient
                  id={`avRingGrad_${uid}`}
                  x1="32"
                  y1="4"
                  x2="58"
                  y2="46"
                  gradientUnits="userSpaceOnUse"
                >
                  <stop offset="0%" stopColor="#E50914" stopOpacity="0" />
                  <stop offset="35%" stopColor="#E50914" stopOpacity="0.45" />
                  <stop offset="100%" stopColor="#FF1A26" stopOpacity="1" />
                </linearGradient>
              </defs>
              <circle
                cx="32"
                cy="32"
                r="24"
                stroke={`url(#avRingGrad_${uid})`}
                strokeWidth="5.2"
                strokeLinecap="round"
                strokeDasharray="112 42"
              />
            </svg>
          </div>
        </div>
      )}
    </div>
  );
});

Splash.displayName = 'Splash';
