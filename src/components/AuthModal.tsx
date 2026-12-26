import React, { useState, useEffect, useRef } from 'react';
import {
  AtSign,
  Lock,
  Eye,
  EyeOff,
  Globe,
  ChevronDown,
  Check,
  User as UserIcon,
  AlertCircle,
  ShieldCheck,
  RefreshCw,
  X
} from 'lucide-react';
import { doc, increment, onSnapshot, serverTimestamp, setDoc } from 'firebase/firestore';
import { SmoothSpinner } from './SmoothSpinner';
import {
  AniVoraInlineLogoSvg,
  PERMANENT_ANIVORA_LOGO_ASSET,
} from './AniVoraEmblem';
import {
  getSavedAccountProfileOverride,
  persistUserSessionBackup,
  resolveEffectiveAccountAvatar,
  saveAccountProfileOverride,
} from '../utils/avatar';
import {
  createUserWithEmailAndPassword,
  inMemoryPersistence,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signOut,
  updateProfile,
  type User as FirebaseUser,
} from 'firebase/auth';
import {
  auth,
  db,
  defaultDb,
  invalidateUserDocCache,
  isFirestorePermissionError,
  isFirestoreQuotaError,
  isFirestoreUsersQuotaPaused,
  legacyDefaultDb,
  markFirestoreUsersQuotaExceeded,
} from '../firebase';
import {
  clearGoogleRedirectPendingMarkers,
  consumePendingGoogleRedirectResultOnce,
  formatGoogleSignInError,
  getPendingGoogleRedirectTimestamp,
  GOOGLE_REDIRECT_PENDING_KEY,
  isCapacitorNativePlatform,
  prewarmNativeGoogleAuth,
  resetAllGoogleAuthState,
  resetNativeGoogleSignInLock,
  signInWithGoogleSmart,
} from '../utils/nativeGoogleAuth';
import { UserProfile } from '../types';
import { recordServerPlaybackTelemetry } from '../services/visitorTelemetryService';
import {
  cacheVerifiedFirebaseEmail,
  clearAdminSessionState,
  isCurrentUserVerifiedAdmin,
  resolveAccountDisplayName,
  resolveFirebaseUserEmail,
  VERIFIED_OWNER_EMAIL,
} from '../services/adminAuthService';
import { SUPPORTED_LANGUAGES, useI18n } from '../i18n/I18nContext';
import {
  bindEmailToDevice,
  checkDeviceEmailBinding,
  getDeviceEmailBinding,
  getOrCreateDeviceGuestIdentity,
  getOrCreateDeviceId,
  getTimedAdGateUnlockStatus,
  hydrateDeviceEmailBinding,
  hydrateGuestDeviceClaim,
  isGuestEmail,
  recordEmailAccountSeenOnDevice,
  revokeGuestSessionPass,
} from '../services/cmsConfigService';
import {
  detectGuestDeviceDetails,
  registerOrHeartbeatGuestUser,
} from '../services/guestTrackingService';
import {
  recordUserActivityLog,
  syncRegisteredUserSession,
} from '../services/analyticsService';

interface AuthModalProps {
  onSuccess: (profile?: UserProfile) => void;
  onOpenAdminLogin?: () => void;
  onClose?: () => void;
  isRevealed?: boolean;
}

let activeLoginWelcomeAudio: HTMLAudioElement | null = null;

export const AuthModal: React.FC<AuthModalProps> = React.memo(({
  onSuccess,
  onOpenAdminLogin,
  onClose,
  isRevealed = true,
}) => {
  const isNativeApk = isCapacitorNativePlatform();
  const logoTapCountRef = useRef(0);
  const logoTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const welcomeAudioRef = useRef<HTMLAudioElement | null>(null);
  const [authLogoFailed, setAuthLogoFailed] = useState(false);
  const [newRegistrationEnabled, setNewRegistrationEnabled] = useState(true);

  useEffect(() => {
    prewarmNativeGoogleAuth();
    let unsubRegSetting = () => {};
    try {
      unsubRegSetting = onSnapshot(
        doc(db, 'app_settings', 'newRegistration'),
        (snap) => {
          if (!snap.exists()) {
            setNewRegistrationEnabled(true);
            return;
          }
          const val = snap.data()?.value;
          setNewRegistrationEnabled(val !== false);
        },
        () => {
          setNewRegistrationEnabled(true);
        }
      );
    } catch {
      // default enabled
    }
    return () => {
      unsubRegSetting();
      if (logoTapTimerRef.current) clearTimeout(logoTapTimerRef.current);
    };
  }, []);

  // Play /login-welcome.mp3 once when the Login screen is revealed; unlock cleanly on first user interaction if autoplay is blocked
  useEffect(() => {
    if (!isRevealed) return;
    if (typeof window === 'undefined' || typeof Audio === 'undefined') return;

    if (activeLoginWelcomeAudio) {
      try {
        activeLoginWelcomeAudio.pause();
        activeLoginWelcomeAudio.currentTime = 0;
      } catch {
        // Ignore cleanup errors
      }
      activeLoginWelcomeAudio = null;
    }

    const audio = new Audio('/login-welcome.mp3');
    audio.preload = 'auto';
    audio.loop = false;
    welcomeAudioRef.current = audio;
    activeLoginWelcomeAudio = audio;

    let disposed = false;
    let hasPlayed = false;
    let isStarting = false;
    let hasLoadError = false;
    let unlockListenersAttached = false;

    const unlockEvents: Array<keyof WindowEventMap> = [
      'pointerdown',
      'touchstart',
      'touchend',
      'click',
      'keydown',
    ];

    const detachUnlockListeners = () => {
      if (!unlockListenersAttached) return;
      unlockListenersAttached = false;
      unlockEvents.forEach((evt) => {
        window.removeEventListener(evt, handleFirstInteraction, true);
      });
    };

    const attachUnlockListeners = () => {
      if (disposed || hasPlayed || hasLoadError || unlockListenersAttached) return;
      unlockListenersAttached = true;
      unlockEvents.forEach((evt) => {
        window.addEventListener(evt, handleFirstInteraction, { capture: true, passive: true });
      });
    };

    const tryPlayWelcomeAudio = () => {
      if (disposed || hasPlayed || isStarting || hasLoadError) return;
      isStarting = true;
      try {
        const playResult = audio.play();
        if (playResult && typeof playResult.then === 'function') {
          playResult
            .then(() => {
              isStarting = false;
              if (disposed) {
                try {
                  audio.pause();
                  audio.currentTime = 0;
                } catch {
                  // Ignore cleanup errors
                }
                return;
              }
              hasPlayed = true;
              detachUnlockListeners();
            })
            .catch((err: unknown) => {
              isStarting = false;
              if (disposed) return;
              const errName =
                err && typeof err === 'object' && 'name' in err
                  ? String((err as { name?: string }).name)
                  : '';
              if (errName === 'NotSupportedError') {
                hasLoadError = true;
                detachUnlockListeners();
                return;
              }
              attachUnlockListeners();
            });
        } else {
          isStarting = false;
          hasPlayed = true;
          detachUnlockListeners();
        }
      } catch {
        isStarting = false;
        attachUnlockListeners();
      }
    };

    function handleFirstInteraction() {
      if (disposed || hasPlayed || hasLoadError) {
        detachUnlockListeners();
        return;
      }
      tryPlayWelcomeAudio();
    }

    const handleAudioError = () => {
      hasLoadError = true;
      isStarting = false;
      detachUnlockListeners();
    };

    const handleAudioEnded = () => {
      hasPlayed = true;
      isStarting = false;
      detachUnlockListeners();
    };

    audio.addEventListener('error', handleAudioError);
    audio.addEventListener('ended', handleAudioEnded);

    tryPlayWelcomeAudio();

    return () => {
      disposed = true;
      detachUnlockListeners();
      audio.removeEventListener('error', handleAudioError);
      audio.removeEventListener('ended', handleAudioEnded);
      try {
        audio.pause();
        audio.currentTime = 0;
        audio.src = '';
      } catch {
        // Ignore cleanup errors
      }
      if (welcomeAudioRef.current === audio) {
        welcomeAudioRef.current = null;
      }
      if (activeLoginWelcomeAudio === audio) {
        activeLoginWelcomeAudio = null;
      }
    };
  }, [isRevealed]);

  // Login logo does not expose hidden admin triggers; admin access is strictly restricted to active taniyaop29@gmail.com sessions.

  const [authMode, setAuthMode] = useState<'signin' | 'signup' | 'forgot'>('signin');
  // 3-Step Password Reset Sub-States: 'email' -> 'otp' -> 'new_password'
  const [forgotStep, setForgotStep] = useState<'email' | 'otp' | 'new_password'>('email');
  const [isScreenVisible, setIsScreenVisible] = useState<boolean>(() =>
    typeof document === 'undefined' ? true : !document.hidden
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const handleVisibility = () => {
      setIsScreenVisible(!document.hidden);
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, []);

  // Common credentials state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [username, setUsername] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const selectedAvatarId = 'auto';

  // 6-Digit In-App OTP & New Password State
  const [otpDigits, setOtpDigits] = useState(['', '', '', '', '', '']);
  const [otpTimer, setOtpTimer] = useState(60);
  const [verifiedResetToken, setVerifiedResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmNewPassword, setShowConfirmNewPassword] = useState(false);

  // Status and feedback
  const [error, setError] = useState<string | null>(null);
  const [errorAction, setErrorAction] = useState<{
    label: string;
    href?: string;
    onClick?: () => void;
    secondaryLabel?: string;
    onSecondaryClick?: () => void;
  } | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(() => Boolean(getPendingGoogleRedirectTimestamp()));
  const [activeAuthAction, setActiveAuthAction] = useState<'email' | 'google' | 'guest' | 'reset' | null>(() => (getPendingGoogleRedirectTimestamp() ? 'google' : null));

  const [boundDeviceEmail, setBoundDeviceEmail] = useState<string | null>(() => {
    return getDeviceEmailBinding()?.maskedEmail || null;
  });

  useEffect(() => {
    let active = true;
    const syncDeviceStatus = () => {
      if (!active) return;
      setBoundDeviceEmail(getDeviceEmailBinding()?.maskedEmail || null);
    };
    try {
      sessionStorage.removeItem('anivora_device_binding_notice');
    } catch {
      // ignore storage errors
    }
    void hydrateDeviceEmailBinding().then((binding) => {
      if (active && binding?.maskedEmail) {
        setBoundDeviceEmail(binding.maskedEmail);
      }
    });
    void hydrateGuestDeviceClaim().catch(() => {});
    window.addEventListener('anivora-device-binding-updated', syncDeviceStatus);
    return () => {
      active = false;
      window.removeEventListener('anivora-device-binding-updated', syncDeviceStatus);
    };
  }, []);

  // iOS Toast Notification State
  const [toast, setToast] = useState<{
    show: boolean;
    title: string;
    message: string;
    tone?: 'success' | 'info' | 'warning';
    otpCode?: string;
  } | null>(null);

  // Refs for 6 separate OTP input boxes, email input focus & language dropdown outside-click close
  const otpInputRefs = useRef<(HTMLInputElement | null)[]>([]);
  const emailInputRef = useRef<HTMLInputElement | null>(null);
  const langDropdownRef = useRef<HTMLDivElement | null>(null);
  const initialAuthUidRef = useRef<string | null>(
    auth.currentUser && !auth.currentUser.isAnonymous ? auth.currentUser.uid : null
  );

  // 30-Second Countdown Timer for OTP
  useEffect(() => {
    let interval: NodeJS.Timeout | null = null;
    if (authMode === 'forgot' && forgotStep === 'otp' && otpTimer > 0) {
      interval = setInterval(() => {
        setOtpTimer((prev) => (prev > 0 ? prev - 1 : 0));
      }, 1000);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [authMode, forgotStep, otpTimer]);

  // Toast Auto-Dismiss (brief 4.2s for info notices, 8.5s for OTP/success)
  useEffect(() => {
    if (toast?.show) {
      const dismissMs = toast.tone === 'info' && !toast.otpCode ? 4200 : 8500;
      const timer = setTimeout(() => {
        setToast(null);
      }, dismissMs);
      return () => clearTimeout(timer);
    }
  }, [toast]);

  // Global multi-language switcher state
  const { language, languageMeta, setLanguage, t } = useI18n();
  const [isLangDropdownOpen, setIsLangDropdownOpen] = useState(false);
  const isMountedRef = useRef(true);
  const googleSuccessTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadingWatchdogTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const authAttemptEpochRef = useRef(0);
  const activeAuthActionRef = useRef<'email' | 'google' | 'guest' | 'reset' | null>(
    getPendingGoogleRedirectTimestamp() ? 'google' : null
  );
  const completedGoogleUidRef = useRef<string | null>(null);
  const completeFirebaseGoogleUserRef = useRef<
    ((user: FirebaseUser, detailsLabel?: string) => Promise<boolean>) | null
  >(null);

  const syncAuthActionState = (
    nextLoading: boolean,
    nextAction: 'email' | 'google' | 'guest' | 'reset' | null
  ) => {
    activeAuthActionRef.current = nextLoading ? nextAction : null;
    if (isMountedRef.current) {
      setLoading(nextLoading);
      setActiveAuthAction(nextLoading ? nextAction : null);
    }
  };

  // Close language dropdown cleanly on outside click or Escape key
  useEffect(() => {
    if (!isLangDropdownOpen) return;
    const handlePointerDown = (evt: MouseEvent | TouchEvent) => {
      if (langDropdownRef.current && !langDropdownRef.current.contains(evt.target as Node)) {
        setIsLangDropdownOpen(false);
      }
    };
    const handleKeyDown = (evt: KeyboardEvent) => {
      if (evt.key === 'Escape') {
        setIsLangDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown, { passive: true });
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isLangDropdownOpen]);

  const clearAllAuthTimers = () => {
    if (googleSuccessTimerRef.current) {
      clearTimeout(googleSuccessTimerRef.current);
      googleSuccessTimerRef.current = null;
    }
    if (loadingWatchdogTimerRef.current) {
      clearTimeout(loadingWatchdogTimerRef.current);
      loadingWatchdogTimerRef.current = null;
    }
  };

  const cancelInFlightAuth = (feedbackMsg?: string) => {
    authAttemptEpochRef.current += 1;
    clearAllAuthTimers();
    resetNativeGoogleSignInLock();
    activeAuthActionRef.current = null;
    if (!isMountedRef.current) return;
    setLoading(false);
    setActiveAuthAction(null);
    if (feedbackMsg) {
      setError(feedbackMsg);
      setErrorAction(null);
    }
  };

  const withAuthTimeout = <T,>(promise: Promise<T>, ms: number, timeoutMessage: string): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        const err = new Error(timeoutMessage) as Error & { code?: string };
        err.code = 'auth/timeout';
        reject(err);
      }, ms);
      promise.then(
        (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        }
      );
    });

  const fetchWithTimeout = async (url: string, init: RequestInit, ms = 12000): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  };

  useEffect(() => {
    isMountedRef.current = true;
    const redirectTs = getPendingGoogleRedirectTimestamp();
    const hasPendingGoogleRedirect = Boolean(redirectTs);

    // Only check legacy redirect state if an actual redirect marker was pending; never interfere with active popup clicks
    if (hasPendingGoogleRedirect) {
      void consumePendingGoogleRedirectResultOnce()
        .then(async (redirectCred) => {
          if (!isMountedRef.current) return;
          const redirectUser = redirectCred?.user || auth.currentUser;
          clearGoogleRedirectPendingMarkers();
          if (redirectUser && !redirectUser.isAnonymous) {
            await completeFirebaseGoogleUserRef.current?.(
              redirectUser,
              'Signed in with Google'
            );
          }
        })
        .catch(() => {
          clearGoogleRedirectPendingMarkers();
        })
        .finally(() => {
          if (
            isMountedRef.current &&
            authAttemptEpochRef.current === 0 &&
            activeAuthActionRef.current === 'google'
          ) {
            syncAuthActionState(false, null);
          }
        });
    }

    // Complete Google sign-in immediately when Firebase Auth emits a signed-in Google user
    let firstAuthEvent = true;
    const unsubAuth = onAuthStateChanged(auth, (signedInUser) => {
      const isInitialEvent = firstAuthEvent;
      if (firstAuthEvent) {
        firstAuthEvent = false;
      }
      if (!signedInUser || signedInUser.isAnonymous) {
        // Clear any pre-logout UID snapshot as soon as signOut(auth) finishes
        initialAuthUidRef.current = null;
        return;
      }
      if (!isMountedRef.current) return;
      if (initialAuthUidRef.current && signedInUser.uid === initialAuthUidRef.current) return;
      if (isInitialEvent && !hasPendingGoogleRedirect && activeAuthActionRef.current !== 'google') {
        const isGoogleInitial = Boolean(
          signedInUser.providerData?.some((p) => p?.providerId === 'google.com')
        );
        if (!isGoogleInitial) return;
      }
      clearGoogleRedirectPendingMarkers();
      setError(null);
      setErrorAction(null);
      const isGoogleProviderUser =
        activeAuthActionRef.current === 'google' ||
        Boolean(signedInUser.providerData?.some((p) => p?.providerId === 'google.com'));
      if (activeAuthActionRef.current !== 'email' && isGoogleProviderUser) {
        void completeFirebaseGoogleUserRef.current?.(signedInUser, 'Signed in with Google');
      }
    });

    // When returning to the visible app/WebView after choosing a Google account, complete login immediately if auth finished
    const resumeCheckTimers: Array<ReturnType<typeof setTimeout>> = [];
    const clearResumeCheckTimers = () => {
      while (resumeCheckTimers.length > 0) {
        const id = resumeCheckTimers.pop();
        if (id) clearTimeout(id);
      }
    };
    const checkGoogleCompletionOnReturn = () => {
      if (!isMountedRef.current || activeAuthActionRef.current !== 'google') return;
      const tryCompleteCurrent = () => {
        if (!isMountedRef.current) return false;
        const current = auth.currentUser;
        if (
          current &&
          !current.isAnonymous &&
          (!initialAuthUidRef.current || current.uid !== initialAuthUidRef.current)
        ) {
          void completeFirebaseGoogleUserRef.current?.(current, 'Signed in with Google (resume)');
          return true;
        }
        return false;
      };
      if (tryCompleteCurrent()) return;
      clearResumeCheckTimers();
      for (const delay of [250, 750, 1500, 2500]) {
        resumeCheckTimers.push(
          setTimeout(() => {
            tryCompleteCurrent();
          }, delay)
        );
      }
    };

    const handleVisibilityReturn = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        checkGoogleCompletionOnReturn();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityReturn);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', checkGoogleCompletionOnReturn);
    }

    return () => {
      isMountedRef.current = false;
      authAttemptEpochRef.current += 1;
      activeAuthActionRef.current = null;
      clearResumeCheckTimers();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityReturn);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', checkGoogleCompletionOnReturn);
      }
      clearAllAuthTimers();
      unsubAuth();
    };
  }, []);

  // Real high-resolution cinematic movie, series and anime poster URLs from verified TMDB and catalog assets
  const posterColumns = [
    [
      { title: 'Inception', url: 'https://image.tmdb.org/t/p/w500/oYuLEt3zVCKq57qu2F8dT7NIa6f.jpg' },
      { title: 'Breaking Bad', url: 'https://image.tmdb.org/t/p/w500/ggFHVNu6YYI5L9pCfOacjizRGt.jpg' },
      { title: 'Attack on Titan', url: 'https://image.tmdb.org/t/p/w500/hTP1DtLGFamjfu8WqjnuQdP1n4i.jpg' },
      { title: 'The Dark Knight', url: 'https://image.tmdb.org/t/p/w500/qJ2tW6WMUDux911r6m7haRef0WH.jpg' },
    ],
    [
      { title: 'Interstellar', url: 'https://image.tmdb.org/t/p/w500/gEU2QniE6E77NI6lCU6MxlNBvIx.jpg' },
      { title: 'Stranger Things', url: 'https://image.tmdb.org/t/p/w500/49WJfeN0moxb9IPfGn8AIqMGskD.jpg' },
      { title: 'Dune: Part Two', url: 'https://image.tmdb.org/t/p/w500/1pdfLvkbY9ohJlCjQH2CZjjYVvJ.jpg' },
      { title: 'Fight Club', url: 'https://image.tmdb.org/t/p/w500/pB8BM7pdSp6B6Ih7QZ4DrQ3PmJK.jpg' },
    ],
    [
      { title: 'Spider-Man: Across the Spider-Verse', url: 'https://image.tmdb.org/t/p/w500/8Vt6mWEReuy4Of61Lnj5Xj704m8.jpg' },
      { title: 'Game of Thrones', url: 'https://image.tmdb.org/t/p/w500/1XS1oqL89opfnbLl8WnZY1O1uJx.jpg' },
      { title: 'The Matrix', url: 'https://image.tmdb.org/t/p/w500/f89U3ADr1oiB1s9GkdPOEpXUk5H.jpg' },
      { title: 'Avatar: The Way of Water', url: 'https://image.tmdb.org/t/p/w500/t6HIqrRAclMCA60NsSmeqe9RmNV.jpg' },
    ],
    [
      { title: 'Oppenheimer', url: 'https://image.tmdb.org/t/p/w500/8Gxv8gSFCU0XGDykEGv7zR1n2ua.jpg' },
      { title: 'The Batman', url: 'https://image.tmdb.org/t/p/w500/74xTEgt7R36Fpooo50r9T25onhq.jpg' },
      { title: 'Avengers: Endgame', url: 'https://image.tmdb.org/t/p/w500/or06FN3Dka5tukK1e9sl16pB3iy.jpg' },
      { title: 'Pulp Fiction', url: 'https://image.tmdb.org/t/p/w500/d5iIlFn5s0ImszYzBPb8JPIfbXD.jpg' },
    ],
    [
      { title: 'Top Gun: Maverick', url: 'https://image.tmdb.org/t/p/w500/62HCnUTziyWcpDaBO2i1DX17ljH.jpg' },
      { title: 'Avengers: Infinity War', url: 'https://image.tmdb.org/t/p/w500/7WsyChQLEftFiDOVTGkv3hFpyyt.jpg' },
      { title: 'Joker', url: 'https://image.tmdb.org/t/p/w500/udDclJoHjfjb8Ekgsd4FDteOkCU.jpg' },
      { title: 'Parasite', url: 'https://image.tmdb.org/t/p/w500/7IiTTgloJzvGI1TAYymCfbfl3vT.jpg' },
    ]
  ];

  // OTP Input & Navigation Handlers
  const handleOtpChange = (index: number, val: string) => {
    const cleaned = val.replace(/\D/g, '');
    const digit = cleaned.slice(-1);
    const updated = [...otpDigits];
    updated[index] = digit;
    setOtpDigits(updated);
    setError(null);

    // Auto-focus next box if digit entered
    if (digit && index < 5) {
      otpInputRefs.current[index + 1]?.focus();
    }
  };

  const handleOtpKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !otpDigits[index] && index > 0) {
      otpInputRefs.current[index - 1]?.focus();
    }
  };

  const handleOtpPaste = (e: React.ClipboardEvent) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (!pasted) return;

    const updated = [...otpDigits];
    for (let i = 0; i < 6; i++) {
      updated[i] = pasted[i] || '';
    }
    setOtpDigits(updated);
    setError(null);
    const targetIdx = Math.min(pasted.length, 5);
    otpInputRefs.current[targetIdx]?.focus();
  };

  // Safe JSON response parser helper to prevent Unexpected token '<' HTML error crashes
  const parseSafeJson = async (response: Response) => {
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      const text = await response.text().catch(() => '');
      if (text.trim().startsWith('<!doctype') || text.trim().startsWith('<html')) {
        throw new Error(`Server returned HTML error page (${response.status} ${response.statusText}). Please check backend connection.`);
      }
      throw new Error(text && text.length < 250 ? text : `Server error (${response.status} ${response.statusText})`);
    }
    return response.json();
  };

  // Step 1: Send Firebase Password Reset Link to user's email
  const handleSendOtp = async (isResend = false) => {
    if (loading) return;
    const cleanTargetEmail = email.trim().toLowerCase();
    if (!cleanTargetEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanTargetEmail)) {
      setError('Please enter a valid email address to receive your password reset link.');
      setErrorAction(null);
      return;
    }
    const attemptEpoch = ++authAttemptEpochRef.current;
    setError(null);
    setErrorAction(null);
    setSuccessMsg(null);
    setLoading(true);
    setActiveAuthAction('reset');

    try {
      await withAuthTimeout(
        sendPasswordResetEmail(auth, cleanTargetEmail),
        12000,
        'Password reset link request timed out. Please check your internet connection and try again.'
      );
      if (!isMountedRef.current || authAttemptEpochRef.current !== attemptEpoch) return;
      setToast({
        show: true,
        tone: 'success',
        title: isResend ? 'Reset Link Resent' : 'Reset Link Sent',
        message: `We sent a password reset link to ${cleanTargetEmail}. Check your inbox or spam folder.`,
      });
      setSuccessMsg(
        `Password reset link sent to ${cleanTargetEmail}. Open the link in your email to choose a new password.`
      );
      setAuthMode('signin');
      setForgotStep('email');
    } catch (fbErr: any) {
      if (!isMountedRef.current || authAttemptEpochRef.current !== attemptEpoch) return;
      const fbCode = fbErr?.code || '';
      if (fbCode === 'auth/user-not-found') {
        setError('No account found with this email address.');
        setErrorAction({
          label: 'Create Account',
          onClick: () => {
            setError(null);
            setErrorAction(null);
            setAuthMode('signup');
          },
        });
      } else if (fbCode === 'auth/invalid-email') {
        setError('Please enter a valid email address.');
      } else if (fbCode === 'auth/too-many-requests') {
        setError('Too many reset requests. Please wait a minute and try again.');
      } else if (fbCode === 'auth/timeout') {
        setError(fbErr.message);
      } else {
        setError('Could not send password reset link. Please check your email and internet connection.');
      }
    } finally {
      if (isMountedRef.current && authAttemptEpochRef.current === attemptEpoch) {
        setLoading(false);
        setActiveAuthAction(null);
      }
    }
  };

  // Step 2: Verify 6-digit OTP against server
  const handleVerifyOtp = async () => {
    if (loading) return;
    setError(null);
    setErrorAction(null);
    const code = otpDigits.join('');
    if (code.length < 6) {
      setError('Please enter all 6 digits of your verification code.');
      return;
    }

    const attemptEpoch = ++authAttemptEpochRef.current;
    setLoading(true);
    setActiveAuthAction('reset');
    try {
      const response = await fetchWithTimeout(
        '/api/auth/verify-otp',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: email.trim(), otp: code })
        },
        12000
      );
      if (!isMountedRef.current || authAttemptEpochRef.current !== attemptEpoch) return;
      const data = await parseSafeJson(response);
      if (!response.ok || !data.success || !data.resetToken) {
        throw new Error(data.error || 'Invalid or expired OTP.');
      }

      setVerifiedResetToken(String(data.resetToken));
      setForgotStep('new_password');
      setSuccessMsg('Code verified successfully! Please create your new password.');
    } catch (err: any) {
      if (!isMountedRef.current || authAttemptEpochRef.current !== attemptEpoch) return;
      setError(
        err?.name === 'AbortError'
          ? 'Verification timed out. Please check your connection and try again.'
          : err?.message || 'OTP verification failed. Please try again.'
      );
    } finally {
      if (isMountedRef.current && authAttemptEpochRef.current === attemptEpoch) {
        setLoading(false);
        setActiveAuthAction(null);
      }
    }
  };

  // Step 3: Set New Password & Secure Update
  const handleUpdatePassword = async () => {
    if (loading) return;
    setError(null);
    setErrorAction(null);
    if (!newPassword || newPassword.length < 6) {
      setError('Password must be at least 6 characters long.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (!verifiedResetToken) {
      setError('Your verification session expired. Please request a new reset code.');
      setForgotStep('email');
      return;
    }

    const attemptEpoch = ++authAttemptEpochRef.current;
    setLoading(true);
    setActiveAuthAction('reset');
    try {
      const response = await fetchWithTimeout(
        '/api/auth/update-password',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: email.trim(),
            newPassword,
            resetToken: verifiedResetToken
          })
        },
        12000
      );
      if (!isMountedRef.current || authAttemptEpochRef.current !== attemptEpoch) return;
      const data = await parseSafeJson(response);
      if (!response.ok || !data.success) {
        throw new Error(data.error || 'Failed to update password.');
      }

      setVerifiedResetToken('');
      setToast({
        show: true,
        tone: 'success',
        title: 'Password Successfully Updated!',
        message: 'Your account security has been updated. Please sign in with your new password.'
      });

      setTimeout(() => {
        if (!isMountedRef.current) return;
        setAuthMode('signin');
        setForgotStep('email');
        setNewPassword('');
        setConfirmNewPassword('');
        setOtpDigits(['', '', '', '', '', '']);
        setSuccessMsg('Password updated successfully! Please sign in.');
      }, 900);
    } catch (err: any) {
      if (!isMountedRef.current || authAttemptEpochRef.current !== attemptEpoch) return;
      setError(
        err?.name === 'AbortError'
          ? 'Request timed out. Please try again.'
          : err?.message || 'Failed to update password.'
      );
    } finally {
      if (isMountedRef.current && authAttemptEpochRef.current === attemptEpoch) {
        setLoading(false);
        setActiveAuthAction(null);
      }
    }
  };

  // Google Sign-In Success Popup State
  const [googleSuccessPopup, setGoogleSuccessPopup] = useState<{
    show: boolean;
    email: string;
    name: string;
    profile: UserProfile;
  } | null>(null);

  const persistAndCompleteLogin = (profile: UserProfile) => {
    const isGuest = profile.uid?.startsWith('guest_') || isGuestEmail(profile.email);
    const effectiveAvatar = resolveEffectiveAccountAvatar({
      uid: profile.uid,
      email: profile.email,
      localAvatar: profile.avatar,
      localAvatarUrl: profile.avatarUrl,
      localAvatarId: profile.avatarId,
    });
    let finalProfile: UserProfile = {
      ...profile,
      avatar: effectiveAvatar.avatar,
      avatarUrl: effectiveAvatar.avatarUrl,
      avatarId: effectiveAvatar.avatarId,
    };
    saveAccountProfileOverride(finalProfile.uid, finalProfile.email, {
      avatarId: effectiveAvatar.avatarId,
      avatar: effectiveAvatar.avatar,
      avatarUrl: effectiveAvatar.avatarUrl,
      username: finalProfile.username,
    });
    if (!isGuest) {
      revokeGuestSessionPass();
      if (profile.email) {
        recordEmailAccountSeenOnDevice(profile.email, profile.uid);
      }
      const acctKey =
        profile.email && profile.uid
          ? `acct:${profile.email.trim().toLowerCase()}__${profile.uid.trim()}`
          : profile.uid || profile.email || '';
      if (acctKey) {
        const activePass = getTimedAdGateUnlockStatus(acctKey);
        if (activePass.isUnlocked && activePass.unlockUntilMs > Date.now()) {
          finalProfile = {
            ...finalProfile,
            passExpiresAt: activePass.unlockUntilMs,
            passVerifiedAt: Math.max(0, activePass.unlockUntilMs - 24 * 60 * 60 * 1000),
          };
        }
      }
    }
    persistUserSessionBackup(finalProfile);
    onSuccess(finalProfile);
  };

  // Email/Password Submit Handler (Double-submit safe, preempts any in-flight Google popup, zero stuck spinners)
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) {
      if (activeAuthAction === 'google') {
        cancelInFlightAuth();
      } else {
        return;
      }
    }
    setError(null);
    setErrorAction(null);
    setSuccessMsg(null);
    setToast(null);

    // Multi-step Password Reset Routing
    if (authMode === 'forgot') {
      if (forgotStep === 'email') {
        await handleSendOtp(false);
      } else if (forgotStep === 'otp') {
        await handleVerifyOtp();
      } else if (forgotStep === 'new_password') {
        await handleUpdatePassword();
      }
      return;
    }

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
      setError('Please enter a valid email address (for example, name@gmail.com).');
      return;
    }

    if (!password || password.length < (authMode === 'signup' ? 6 : 1)) {
      setError(
        authMode === 'signup'
          ? 'Please choose a password with at least 6 characters.'
          : 'Please enter your password.'
      );
      return;
    }

    if (authMode === 'signup' && password !== confirmPassword) {
      setError('Passwords do not match. Please re-enter both fields.');
      return;
    }

    // Background one-email-per-device tracking runs silently after sign-in

    const attemptEpoch = ++authAttemptEpochRef.current;
    syncAuthActionState(true, 'email');

    const derivedName =
      username.trim() ||
      cleanEmail.split('@')[0]?.replace(/[._-]/g, ' ') || 'Anime Fan';

    if (authMode === 'signup') {
      if (!newRegistrationEnabled && cleanEmail !== VERIFIED_OWNER_EMAIL) {
        setError('New account registration is currently paused by the administrator. Please sign in with an existing account or continue as Guest.');
        syncAuthActionState(false, null);
        return;
      }
      try {
        sessionStorage.setItem(
          'anivora_pending_signup_profile',
          JSON.stringify({ email: cleanEmail, username: derivedName, at: Date.now() })
        );
      } catch {
        // ignore storage restrictions
      }
    }

    const executeEmailAuth = async () => {
      const timeoutMsg =
        authMode === 'signup'
          ? 'Sign-up timed out. Please check your internet connection and try again.'
          : 'Sign-in timed out. Please check your internet connection and try again.';

      const invokeFirebaseAuth = () =>
        authMode === 'signup'
          ? createUserWithEmailAndPassword(auth, cleanEmail, password)
          : signInWithEmailAndPassword(auth, cleanEmail, password);

      try {
        return await withAuthTimeout(invokeFirebaseAuth(), 15000, timeoutMsg);
      } catch (firstErr: any) {
        const firstCode = String(firstErr?.code || '');
        const firstMsg = String(firstErr?.message || '');
        const isStorageOrInternalError =
          firstCode === 'auth/web-storage-unsupported' ||
          firstCode === 'auth/internal-error' ||
          firstErr?.name === 'SecurityError' ||
          firstErr?.name === 'QuotaExceededError' ||
          /web storage|indexeddb|localstorage|storage/i.test(firstMsg);

        if (
          (isStorageOrInternalError || firstCode === 'auth/timeout') &&
          auth.currentUser &&
          (auth.currentUser.email || '').trim().toLowerCase() === cleanEmail
        ) {
          return { user: auth.currentUser };
        }

        if (isStorageOrInternalError) {
          try {
            await setPersistence(auth, inMemoryPersistence);
          } catch {
            // proceed with retry even if setPersistence is unsupported
          }
          return await withAuthTimeout(invokeFirebaseAuth(), 15000, timeoutMsg);
        }

        throw firstErr;
      }
    };

    try {
      let firebaseUid: string | null = null;
      let firebaseDisplayName: string | undefined = undefined;
      let signedInFirebaseUser = auth.currentUser;

      // Firebase Email/Password Authentication with resilient persistence fallback and 15s timeout guard
      try {
        const cred = await executeEmailAuth();
        signedInFirebaseUser = cred.user;
        firebaseUid = cred.user.uid;
        firebaseDisplayName =
          authMode === 'signup'
            ? derivedName
            : cred.user.displayName || derivedName;

        if (authMode === 'signup') {
          void updateProfile(cred.user, { displayName: derivedName }).catch(() => {});
          void sendEmailVerification(cred.user).catch(() => {});
          if (isMountedRef.current && authAttemptEpochRef.current === attemptEpoch) {
            setToast({
              show: true,
              tone: 'success',
              title: 'Account Created',
              message: `Welcome! Verification email sent to ${cleanEmail}.`,
            });
          }
        }
      } catch (authErr: any) {
        if (authMode === 'signup') {
          try {
            sessionStorage.removeItem('anivora_pending_signup_profile');
          } catch {
            // ignore
          }
        }
        if (!isMountedRef.current || authAttemptEpochRef.current !== attemptEpoch) return;
        const code = String(authErr?.code || '');
        const rawMessage = String(authErr?.message || '');
        recordServerPlaybackTelemetry({
          type: 'auth_error',
          mediaTitle: authMode === 'signup' ? 'Email Sign Up' : 'Email Sign In',
          episodeLabel: 'Auth',
          serverSlot: 'Firebase Auth',
          audioLang: 'HI',
          message: `${code || 'auth/error'}: ${rawMessage || 'Email authentication failed'}`.slice(0, 180),
        });

        if (code === 'auth/timeout') {
          if (auth.currentUser && (auth.currentUser.email || '').trim().toLowerCase() === cleanEmail) {
            signedInFirebaseUser = auth.currentUser;
            firebaseUid = auth.currentUser.uid;
            firebaseDisplayName = auth.currentUser.displayName || derivedName;
          } else {
            setError(rawMessage || 'Connection timed out. Please check your internet and try again.');
            return;
          }
        } else if (code === 'auth/email-already-in-use' || code === 'auth/email-already-exists') {
          setError('An account already exists with this email address.');
          setErrorAction({
            label: 'Switch to Sign In',
            onClick: () => {
              setError(null);
              setErrorAction(null);
              setAuthMode('signin');
            },
          });
          return;
        } else if (
          code === 'auth/weak-password' ||
          code === 'auth/password-does-not-meet-requirements'
        ) {
          setError('Please use a stronger password (at least 6 characters).');
          return;
        } else if (code === 'auth/invalid-email' || code === 'auth/missing-email') {
          setError('Please enter a valid email address.');
          return;
        } else if (code === 'auth/missing-password') {
          setError('Please enter a password.');
          return;
        } else if (code === 'auth/user-disabled') {
          setError('This account has been disabled. Please contact support or use another email.');
          return;
        } else if (code === 'auth/user-not-found') {
          setError('No account found for this email address yet.');
          setErrorAction({
            label: 'Create Account',
            onClick: () => {
              setError(null);
              setErrorAction(null);
              setAuthMode('signup');
            },
          });
          return;
        } else if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
          setError('Incorrect email or password. Double-check your details, reset your password, or use Continue with Google.');
          setErrorAction({
            label: 'Reset Password',
            onClick: () => {
              setError(null);
              setErrorAction(null);
              setForgotStep('email');
              setAuthMode('forgot');
            },
          });
          return;
        } else if (code === 'auth/too-many-requests') {
          setError('Too many attempts right now. Please wait a minute and try again.');
          setErrorAction({
            label: 'Reset Password',
            onClick: () => {
              setError(null);
              setErrorAction(null);
              setForgotStep('email');
              setAuthMode('forgot');
            },
          });
          return;
        } else if (
          code === 'auth/operation-not-allowed' ||
          code === 'auth/admin-restricted-operation'
        ) {
          setError(
            authMode === 'signup'
              ? 'Email sign-up is temporarily unavailable. Please use Continue with Google or Guest.'
              : 'Email sign-in is temporarily unavailable. Please use Continue with Google or Guest.'
          );
          return;
        } else if (code === 'auth/network-request-failed') {
          setError('No internet connection detected. Check your network and try again.');
          return;
        } else if (code === 'auth/quota-exceeded') {
          setError('Sign-up limit reached temporarily. Please try again in a few minutes or use Google.');
          return;
        } else if (code === 'auth/unauthorized-domain' || code === 'auth/app-not-authorized') {
          setError('This preview domain is not authorized for email auth. Please open the main app URL or use Google.');
          return;
        } else if (code === 'auth/web-storage-unsupported') {
          setError('Browser storage is blocked in this view. Enable cookies/storage or try Google sign-in.');
          return;
        } else if (code === 'auth/captcha-check-failed' || code === 'auth/invalid-app-credential') {
          setError('Security verification could not complete. Please refresh and try again.');
          return;
        } else {
          const cleanedDetail = rawMessage
            .replace(/^Firebase:\s*/i, '')
            .replace(/\s*\(auth\/[^)]+\)\.?\s*$/i, '')
            .trim();
          const shortCode = code ? code.replace(/^auth\//, '').replace(/-/g, ' ') : '';
          setError(
            authMode === 'signup'
              ? cleanedDetail
                ? `Could not create account: ${cleanedDetail}`
                : shortCode
                  ? `Could not create account (${shortCode}). Please try again.`
                  : 'Could not create account right now. Please check your details and try again.'
              : cleanedDetail
                ? `Could not sign in: ${cleanedDetail}`
                : shortCode
                  ? `Could not sign in (${shortCode}). Please try again.`
                  : 'Could not sign in right now. Please check your details and try again.'
          );
          return;
        }
      }

      if (!firebaseUid) {
        if (isMountedRef.current && authAttemptEpochRef.current === attemptEpoch) {
          setError(
            authMode === 'signup'
              ? 'Account creation did not complete properly. Please try again.'
              : 'Sign-in did not complete properly. Please try again.'
          );
        }
        return;
      }

      // IMPORTANT: Once Firebase Auth succeeds, onAuthStateChanged in App.tsx may immediately
      // unmount AuthModal. Always run user record persistence, device binding, telemetry sync,
      // and activity logging unconditionally — only guard React setState calls with isMountedRef.

      // Background one-email-per-device binding (Master Admin exempt)
      if (cleanEmail !== VERIFIED_OWNER_EMAIL) {
        void bindEmailToDevice(cleanEmail, firebaseUid)
          .then((bindResult) => {
            if (isMountedRef.current && bindResult?.boundMaskedEmail) {
              setBoundDeviceEmail(bindResult.boundMaskedEmail);
            }
          })
          .catch(() => {});
      }

      // Authorize active Master Admin identity strictly in memory for taniyaop29@gmail.com; never silently persist admin panel session on regular login
      let isAuthorizedMaster = false;
      if (
        cleanEmail === VERIFIED_OWNER_EMAIL ||
        isCurrentUserVerifiedAdmin(signedInFirebaseUser || auth.currentUser)
      ) {
        isAuthorizedMaster = true;
      } else {
        clearAdminSessionState(true);
      }

      const finalRole: 'user' | 'master_admin' = isAuthorizedMaster ? 'master_admin' : 'user';
      const finalUid = firebaseUid;
      const finalUsername = resolveAccountDisplayName(
        firebaseDisplayName || derivedName,
        cleanEmail
      );
      const nowIso = new Date().toISOString();
      const nowMs = Date.now();
      const hasExplicitAvatar = selectedAvatarId !== 'auto';
      const resolvedEmailAvatar = resolveEffectiveAccountAvatar({
        uid: finalUid,
        email: cleanEmail,
        explicitAvatarId: hasExplicitAvatar ? selectedAvatarId : null,
      });

      saveAccountProfileOverride(finalUid, cleanEmail, {
        avatarId: resolvedEmailAvatar.avatarId,
        avatar: resolvedEmailAvatar.avatar,
        avatarUrl: resolvedEmailAvatar.avatarUrl,
      });

      const profile: UserProfile = {
        uid: finalUid,
        email: cleanEmail,
        username: finalUsername,
        avatar: resolvedEmailAvatar.avatar,
        avatarUrl: resolvedEmailAvatar.avatarUrl,
        avatarId: resolvedEmailAvatar.avatarId,
        role: finalRole,
        createdAt: nowIso
      };

      if (!isAuthorizedMaster) {
        clearAdminSessionState(true);
      }

      // Non-blocking, read-free, strictly non-destructive Firestore merge so Email sign-in
      // reliably upserts users/{uid} with authProvider, deviceId, deviceInfo, isGuest, lastActive, and loginCount.
      const persistUserDocToFirestore = async () => {
        if (isFirestoreUsersQuotaPaused()) return;
        const deviceId = getOrCreateDeviceId();
        const { deviceInfo, deviceBadge } = detectGuestDeviceDetails();
        const resolvedCreatedAt =
          signedInFirebaseUser?.metadata?.creationTime
            ? new Date(signedInFirebaseUser.metadata.creationTime).toISOString()
            : nowIso;

        const firestorePayload: Record<string, unknown> = {
          uid: finalUid,
          email: cleanEmail,
          displayName: finalUsername,
          username: finalUsername,
          photoURL: signedInFirebaseUser?.photoURL || resolvedEmailAvatar.avatarUrl,
          authProvider: 'email',
          loginMethod: 'Email',
          isGuest: false,
          deviceId,
          deviceInfo,
          deviceBadge,
          role: isAuthorizedMaster ? 'master_admin' : 'user',
          createdAt: resolvedCreatedAt,
          lastActive: serverTimestamp(),
          lastActiveAt: nowMs,
          lastLoginAt: nowMs,
          loginCount: increment(1),
          isOnline: true,
          currentScreen: 'Home Hub • Signed In',
        };

        if (authMode === 'signup' || hasExplicitAvatar) {
          firestorePayload.avatar = resolvedEmailAvatar.avatar;
          firestorePayload.avatarUrl = resolvedEmailAvatar.avatarUrl;
          firestorePayload.avatarId = resolvedEmailAvatar.avatarId;
        }

        try {
          await setDoc(doc(db, 'users', finalUid), firestorePayload, { merge: true });
          invalidateUserDocCache(finalUid);
          if (defaultDb && defaultDb !== db && !isFirestoreUsersQuotaPaused()) {
            void setDoc(doc(defaultDb, 'users', finalUid), firestorePayload, { merge: true }).catch(
              (err) => {
                if (isFirestoreQuotaError(err)) {
                  markFirestoreUsersQuotaExceeded('Firestore quota exceeded writing default users/{uid}');
                }
              }
            );
          }
          if (legacyDefaultDb && legacyDefaultDb !== db && !isFirestoreUsersQuotaPaused()) {
            void setDoc(doc(legacyDefaultDb, 'users', finalUid), firestorePayload, { merge: true }).catch(
              () => {}
            );
          }
        } catch (err) {
          if (isFirestoreQuotaError(err)) {
            markFirestoreUsersQuotaExceeded('Firestore quota exceeded writing users/{uid} on login');
          } else if (isFirestorePermissionError(err)) {
            return;
          }
        }
      };

      // Non-blocking Firestore profile sync so high-traffic login never stalls or fails on quota limits
      void persistUserDocToFirestore();

      void syncRegisteredUserSession({
        uid: finalUid,
        email: cleanEmail,
        username: finalUsername,
        avatar: profile.avatar,
        loginMethod: 'Email',
        currentScreen: 'Home Hub • Signed In',
        isOnline: true,
        createdAt: profile.createdAt,
        isLoginEvent: true,
        skipFirestoreWrite: true,
      });

      void recordUserActivityLog({
        eventType: authMode === 'signup' ? 'signup_email' : 'login_email',
        uid: finalUid,
        email: cleanEmail,
        username: finalUsername,
        accountType: isAuthorizedMaster ? 'admin' : 'registered',
        loginMethod: 'Email',
        screen: 'Home Hub • Signed In',
        details:
          authMode === 'signup'
            ? 'Created account with Email/Password'
            : 'Signed in with Email/Password',
      });

      if (isMountedRef.current && authAttemptEpochRef.current === attemptEpoch) {
        setSuccessMsg(
          authMode === 'signup'
            ? 'Account created! Opening AniVora...'
            : 'Signed in! Opening AniVora...'
        );
        persistAndCompleteLogin(profile);
      } else {
        persistUserSessionBackup(profile);
      }
    } finally {
      if (isMountedRef.current && authAttemptEpochRef.current === attemptEpoch) {
        syncAuthActionState(false, null);
      }
    }
  };

  // Shared, deduplicated completion handler for Google Sign-In (popup, redirect, native APK, or async auth state restore)
  const completeFirebaseGoogleUser = async (
    user: FirebaseUser,
    detailsLabel = 'Signed in with Google'
  ): Promise<boolean> => {
    if (!user || user.isAnonymous) return false;
    if (completedGoogleUidRef.current === user.uid) {
      clearAllAuthTimers();
      resetNativeGoogleSignInLock();
      syncAuthActionState(false, null);
      return true;
    }

    completedGoogleUidRef.current = user.uid;
    clearAllAuthTimers();
    resetNativeGoogleSignInLock();
    try {
      sessionStorage.removeItem(GOOGLE_REDIRECT_PENDING_KEY);
    } catch {
      // ignore storage errors
    }

    let googleEmail = resolveFirebaseUserEmail(user);
    if (!googleEmail) {
      try {
        const tokenRes = await user.getIdTokenResult(false);
        googleEmail = String(tokenRes?.claims?.email || '').trim().toLowerCase();
        if (googleEmail) {
          cacheVerifiedFirebaseEmail(user.uid, googleEmail);
        }
      } catch {
        // ignore transient token lookup error
      }
    } else {
      cacheVerifiedFirebaseEmail(user.uid, googleEmail);
    }
    if (!googleEmail && isCurrentUserVerifiedAdmin(user)) {
      googleEmail = VERIFIED_OWNER_EMAIL;
    }

    if (!googleEmail) {
      completedGoogleUidRef.current = null;
      clearAdminSessionState(true);
      syncAuthActionState(false, null);
      if (isMountedRef.current) {
        setError('Google sign-in did not return an email address.');
      }
      return false;
    }

    // Background One-Email-Per-Device binding for Google Sign-In (Master Admin exempt)
    if (googleEmail !== VERIFIED_OWNER_EMAIL) {
      void bindEmailToDevice(googleEmail, user.uid)
        .then((bindResult) => {
          if (isMountedRef.current && bindResult?.boundMaskedEmail) {
            setBoundDeviceEmail(bindResult.boundMaskedEmail);
          }
        })
        .catch(() => {});
    }

    // Strictly authorize Master Admin identity ONLY for taniyaop29@gmail.com; clear for everyone else
    let isAuthorizedMaster = false;
    if (googleEmail === VERIFIED_OWNER_EMAIL || isCurrentUserVerifiedAdmin(user)) {
      isAuthorizedMaster = true;
    } else {
      clearAdminSessionState(true);
    }

    const existingLocalOverride = getSavedAccountProfileOverride(user.uid, googleEmail);
    const displayName = resolveAccountDisplayName(
      existingLocalOverride?.username ||
        user.displayName ||
        username.trim() ||
        googleEmail.split('@')[0] ||
        'Google User',
      googleEmail
    );

    const hasExplicitGoogleAvatar = selectedAvatarId !== 'auto';
    const resolvedGoogleAvatar = resolveEffectiveAccountAvatar({
      uid: user.uid,
      email: googleEmail,
      explicitAvatarId: hasExplicitGoogleAvatar ? selectedAvatarId : null,
    });
    saveAccountProfileOverride(user.uid, googleEmail, {
      avatarId: resolvedGoogleAvatar.avatarId,
      avatar: resolvedGoogleAvatar.avatar,
      avatarUrl: resolvedGoogleAvatar.avatarUrl,
    });

    const profile: UserProfile = {
      uid: user.uid,
      email: googleEmail,
      username: displayName,
      avatar: resolvedGoogleAvatar.avatar,
      avatarUrl: resolvedGoogleAvatar.avatarUrl,
      avatarId: resolvedGoogleAvatar.avatarId,
      role: isAuthorizedMaster ? 'master_admin' : 'user',
      createdAt: new Date().toISOString(),
    };

    if (!isAuthorizedMaster) {
      clearAdminSessionState(true);
    }

    const resolvedPhotoUrl = String(user.photoURL || resolvedGoogleAvatar.avatarUrl || '').trim();

    // Non-blocking Firestore upsert so every Google user is persisted to users/{uid}
    void (async () => {
      if (isFirestoreUsersQuotaPaused()) return;
      const nowMs = Date.now();
      const deviceId = getOrCreateDeviceId();
      const { deviceInfo, deviceBadge } = detectGuestDeviceDetails();
      const isFirstSeenLocally = !existingLocalOverride;
      const resolvedCreatedAt = user.metadata?.creationTime
        ? new Date(user.metadata.creationTime).toISOString()
        : profile.createdAt;
      const mergedPayload: Record<string, unknown> = {
        uid: user.uid,
        email: googleEmail,
        displayName,
        username: displayName,
        photoURL: resolvedPhotoUrl,
        authProvider: 'google',
        loginMethod: 'Google',
        isGuest: false,
        deviceId,
        deviceInfo,
        deviceBadge,
        role: isAuthorizedMaster ? 'master_admin' : 'user',
        createdAt: resolvedCreatedAt,
        lastActive: serverTimestamp(),
        lastLoginAt: nowMs,
        lastActiveAt: nowMs,
        loginCount: increment(1),
        isOnline: true,
        currentScreen: 'Home Hub • Signed In',
      };
      if (hasExplicitGoogleAvatar || isFirstSeenLocally) {
        mergedPayload.avatar = resolvedGoogleAvatar.avatar;
        mergedPayload.avatarUrl = resolvedGoogleAvatar.avatarUrl;
        mergedPayload.avatarId = resolvedGoogleAvatar.avatarId;
      }

      try {
        await setDoc(doc(db, 'users', user.uid), mergedPayload, { merge: true });
        invalidateUserDocCache(user.uid);
        if (defaultDb && defaultDb !== db && !isFirestoreUsersQuotaPaused()) {
          void setDoc(doc(defaultDb, 'users', user.uid), mergedPayload, { merge: true }).catch(
            (err) => {
              if (isFirestoreQuotaError(err)) {
                markFirestoreUsersQuotaExceeded('Firestore quota exceeded writing default Google user doc');
              }
            }
          );
        }
      } catch (err) {
        if (isFirestoreQuotaError(err)) {
          markFirestoreUsersQuotaExceeded('Firestore quota exceeded writing Google user doc');
        } else if (isFirestorePermissionError(err)) {
          return;
        }
      }
    })();

    void syncRegisteredUserSession({
      uid: user.uid,
      email: googleEmail,
      username: displayName,
      avatar: profile.avatar,
      photoURL: resolvedPhotoUrl,
      authProvider: 'google',
      loginMethod: 'Google',
      currentScreen: 'Home Hub • Signed In',
      isOnline: true,
      createdAt: profile.createdAt,
      isLoginEvent: true,
      skipFirestoreWrite: true,
    });

    void recordUserActivityLog({
      eventType: 'login_google',
      uid: user.uid,
      email: googleEmail,
      username: displayName,
      accountType: isAuthorizedMaster ? 'admin' : 'registered',
      loginMethod: 'Google',
      screen: 'Home Hub • Signed In',
      details: detailsLabel,
    });

    if (isMountedRef.current) {
      setError(null);
      setErrorAction(null);
      setToast(null);
      setSuccessMsg(null);
      setGoogleSuccessPopup(null);
      syncAuthActionState(false, null);
      persistAndCompleteLogin(profile);
    } else {
      activeAuthActionRef.current = null;
      persistUserSessionBackup(profile);
    }
    return true;
  };
  completeFirebaseGoogleUserRef.current = completeFirebaseGoogleUser;


  // Direct Firebase Google Sign-In Handler (Native Capacitor GoogleAuth on Android APK, Direct Popup on Web)
  const handleGoogleSignIn = async () => {
    if (loading) return;
    const attemptEpoch = ++authAttemptEpochRef.current;
    initialAuthUidRef.current =
      auth.currentUser && !auth.currentUser.isAnonymous ? auth.currentUser.uid : null;
    completedGoogleUidRef.current = null;
    setError(null);
    setErrorAction(null);
    setSuccessMsg(null);
    setToast(null);
    syncAuthActionState(true, 'google');

    clearAllAuthTimers();
    // Generous 125s failsafe watchdog so account selection / 2FA never gets cut off while preventing infinite hang
    loadingWatchdogTimerRef.current = setTimeout(() => {
      loadingWatchdogTimerRef.current = null;
      if (!isMountedRef.current || authAttemptEpochRef.current !== attemptEpoch) return;
      if (
        auth.currentUser &&
        !auth.currentUser.isAnonymous &&
        (!initialAuthUidRef.current || auth.currentUser.uid !== initialAuthUidRef.current)
      ) {
        void completeFirebaseGoogleUser(
          auth.currentUser,
          'Signed in with Google (watchdog recovery)'
        );
        return;
      }
      cancelInFlightAuth();
    }, 125000);

    try {
      const credential = await signInWithGoogleSmart();
      if (!isMountedRef.current || authAttemptEpochRef.current !== attemptEpoch) return;

      const user = credential?.user || auth.currentUser;
      if (!user || user.isAnonymous) {
        syncAuthActionState(false, null);
        return;
      }

      await completeFirebaseGoogleUser(user, 'Signed in with Google');
    } catch (err: any) {
      if (isMountedRef.current && authAttemptEpochRef.current === attemptEpoch) {
        const errCode = String(err?.code || '');

        // Wait briefly for Firebase Auth state to finish settling if the popup just closed after choosing an account
        const hasNewAuthenticatedUser = () =>
          Boolean(
            auth.currentUser &&
              !auth.currentUser.isAnonymous &&
              (!initialAuthUidRef.current || auth.currentUser.uid !== initialAuthUidRef.current)
          );

        if (!hasNewAuthenticatedUser()) {
          try {
            if (typeof (auth as unknown as { authStateReady?: () => Promise<void> }).authStateReady === 'function') {
              await (auth as unknown as { authStateReady: () => Promise<void> }).authStateReady();
            }
          } catch {
            // ignore
          }
        }
        const settleDeadline = Date.now() + 1400;
        while (
          !hasNewAuthenticatedUser() &&
          Date.now() < settleDeadline &&
          isMountedRef.current &&
          authAttemptEpochRef.current === attemptEpoch
        ) {
          await new Promise((r) => setTimeout(r, 200));
        }

        if (
          isMountedRef.current &&
          authAttemptEpochRef.current === attemptEpoch &&
          hasNewAuthenticatedUser() &&
          auth.currentUser
        ) {
          const completed = await completeFirebaseGoogleUser(
            auth.currentUser,
            'Signed in with Google (recovered session)'
          );
          if (completed) return;
        }

        syncAuthActionState(false, null);

        // User closed/cancelled or popup environment restriction: reset cleanly with ZERO stuck error banners
        const isSilentResetError =
          errCode === 'auth/popup-closed-by-user' ||
          errCode === 'auth/cancelled-popup-request' ||
          errCode === 'auth/popup-blocked' ||
          errCode === 'auth/popup-restricted-in-preview' ||
          errCode === 'auth/operation-not-supported-in-this-environment' ||
          errCode === 'auth/internal-error' ||
          String(err?.message || '').toLowerCase().includes('internal-error') ||
          String(err?.message || '').toLowerCase().includes('internal error');

        if (isSilentResetError) {
          setError(null);
          setErrorAction(null);
          return;
        }

        recordServerPlaybackTelemetry({
          type: 'auth_error',
          mediaTitle: 'Google Sign In',
          episodeLabel: 'Auth',
          serverSlot: 'Firebase Auth',
          audioLang: 'HI',
          message: `${errCode || 'auth/google-error'}: ${err instanceof Error ? err.message : 'Google sign-in failed'}`.slice(0, 180),
        });
        const formattedErr = formatGoogleSignInError(err, isNativeApk);
        if (formattedErr) {
          setError(formattedErr);
        }
      }
    } finally {
      if (loadingWatchdogTimerRef.current) {
        clearTimeout(loadingWatchdogTimerRef.current);
        loadingWatchdogTimerRef.current = null;
      }
      resetNativeGoogleSignInLock();
      if (isMountedRef.current && authAttemptEpochRef.current === attemptEpoch) {
        syncAuthActionState(false, null);
      }
    }
  };

  // Instant 1-Tap "Continue as Guest" Handler (Assigns a unique per-device guest ID & guest email stored in localStorage)
  const handleGuestSignIn = () => {
    authAttemptEpochRef.current += 1;
    clearAllAuthTimers();
    resetAllGoogleAuthState();
    syncAuthActionState(false, null);
    setError(null);
    setErrorAction(null);
    clearAdminSessionState(true);
    setSuccessMsg('Entering AniVora as Guest...');
    const { guestUid, guestEmail } = getOrCreateDeviceGuestIdentity();
    const guestUnlock = getTimedAdGateUnlockStatus(`guest:${guestUid}`);
    const hasExplicitGuestAvatar = selectedAvatarId !== 'auto';
    const guestAvatar = resolveEffectiveAccountAvatar({
      uid: guestUid,
      email: guestEmail,
      explicitAvatarId: hasExplicitGuestAvatar ? selectedAvatarId : null,
    });
    saveAccountProfileOverride(guestUid, guestEmail, {
      avatarId: guestAvatar.avatarId,
      avatar: guestAvatar.avatar,
      avatarUrl: guestAvatar.avatarUrl,
    });
    const guestProfile: UserProfile = {
      uid: guestUid,
      email: guestEmail,
      username: 'Guest Otaku',
      avatar: guestAvatar.avatar,
      avatarUrl: guestAvatar.avatarUrl,
      avatarId: guestAvatar.avatarId,
      role: 'user',
      createdAt: new Date().toISOString(),
      ...(guestUnlock.isUnlocked
        ? {
            passExpiresAt: guestUnlock.unlockUntilMs,
            passVerifiedAt: Math.max(0, guestUnlock.unlockUntilMs - 24 * 60 * 60 * 1000),
          }
        : {}),
    };
    // Persist guest profile BEFORE signing out any prior Firebase user so onAuthStateChanged(null) never clears guest state
    persistUserSessionBackup(guestProfile);
    if (auth.currentUser) {
      void signOut(auth).catch(() => {});
    }
    void registerOrHeartbeatGuestUser({
      currentScreen: 'Home Hub • Guest',
      isOnline: true,
      passUnlockedUntil: guestUnlock.isUnlocked ? guestUnlock.unlockUntilMs : 0,
    });
    void hydrateGuestDeviceClaim(`guest:${guestUid}`).catch(() => {});
    persistAndCompleteLogin(guestProfile);
  };

  return (
    <div
      className={`fixed inset-0 ${onClose ? 'z-[100010]' : 'z-50'} w-full h-[100dvh] bg-[#121214] overflow-y-auto overflow-x-hidden overscroll-y-contain pb-[env(safe-area-inset-bottom,0px)] touch-manipulation selection:bg-[#ff2b4e] selection:text-white`}
    >
      {onClose && !loading && (
        <button
          type="button"
          onClick={onClose}
          aria-label="Close sign in"
          className="fixed top-[calc(env(safe-area-inset-top,0px)+14px)] right-4 z-[100020] w-9 h-9 rounded-full bg-black/60 hover:bg-black/80 border border-white/15 text-neutral-300 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      )}
      {/* Dynamic CSS Keyframes for GPU Infinite Vertical Marquee */}
      <style>{`
        @keyframes posterMarqueeUp {
          0% { transform: translate3d(0, 0, 0); }
          100% { transform: translate3d(0, -50%, 0); }
        }
        @keyframes posterMarqueeDown {
          0% { transform: translate3d(0, -50%, 0); }
          100% { transform: translate3d(0, 0, 0); }
        }
        @keyframes authLogoFloatStraight {
          0%, 100% { transform: translate3d(0, 0px, 0) scale(1); }
          50% { transform: translate3d(0, -4px, 0) scale(1.015); }
        }
        @keyframes authPopupProgress {
          0% { transform: scaleX(0); }
          100% { transform: scaleX(1); }
        }
        .animate-poster-marquee-up {
          animation: posterMarqueeUp 36s linear infinite;
          will-change: transform;
        }
        .animate-poster-marquee-down {
          animation: posterMarqueeDown 40s linear infinite;
          will-change: transform;
        }
        .animate-auth-logo-float {
          animation: authLogoFloatStraight 4.2s ease-in-out infinite;
          will-change: transform;
        }
        .animate-auth-popup-progress {
          animation: authPopupProgress 0.55s cubic-bezier(0.22, 1, 0.36, 1) forwards;
          transform-origin: left center;
          will-change: transform;
        }
        @media (prefers-reduced-motion: reduce) {
          .animate-poster-marquee-up,
          .animate-poster-marquee-down,
          .animate-auth-logo-float,
          .animate-auth-popup-progress {
            animation: none !important;
          }
        }
      `}</style>

      {/* Crisp iOS Frosted Glass Google Sign-In Verified Modal */}
      {googleSuccessPopup?.show && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Google account verified"
          className="fixed inset-0 z-[100] bg-black/72 backdrop-blur-[12px] flex items-center justify-center p-4 animate-in fade-in duration-150"
        >
          <div className="w-full max-w-[332px] login-glass-card rounded-[28px] p-6 text-center space-y-4 border border-white/22 shadow-[0_22px_54px_rgba(0,0,0,0.68)]">
            <div className="relative z-10 mx-auto w-14 h-14 rounded-2xl bg-white flex items-center justify-center shadow-[0_8px_20px_rgba(0,0,0,0.35)]">
              <svg className="w-7 h-7" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                />
                <path
                  fill="#34A853"
                  d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
                />
                <path
                  fill="#EA4335"
                  d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
                />
              </svg>
            </div>
            <div className="relative z-10 space-y-1.5">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/20 border border-emerald-400/35 text-emerald-200 text-[11px] font-bold">
                <Check className="w-3.5 h-3.5" /> {t('auth.verifiedGoogle')}
              </div>
              <h3 className="text-[17px] font-bold text-white tracking-tight truncate px-2">
                {googleSuccessPopup.name}
              </h3>
              <p className="text-xs text-white/75 truncate px-3 py-1 rounded-xl bg-white/[0.06] border border-white/12">
                {googleSuccessPopup.email}
              </p>
            </div>
            <div className="relative z-10 space-y-2.5 pt-0.5">
              <div className="w-full h-1.5 rounded-full bg-white/12 overflow-hidden">
                <div className="w-full h-full bg-emerald-400 animate-auth-popup-progress" />
              </div>
              <p className="text-[11px] font-medium text-white/70">{t('auth.enteringHome')}</p>
            </div>
          </div>
        </div>
      )}

      {/* 1. Full-Viewport Staggered Masonry Movie Poster Backdrop (Shines Softly Through Frosted Glass) */}
      <div
        aria-hidden="true"
        className={`fixed inset-0 z-0 overflow-hidden pointer-events-none select-none bg-[#0a0b10] ${
          isRevealed ? 'auth-enter-backdrop' : 'opacity-0'
        }`}
        style={{ contain: 'layout paint' }}
      >
        <div className="grid grid-cols-5 gap-2.5 w-[118%] -ml-[9%] -mt-6 opacity-70">
          {posterColumns.map((column, colIdx) => {
            const isOddCol = colIdx % 2 === 0;
            const offsetClass = isOddCol ? 'translate-y-[-28px]' : 'translate-y-[18px]';
            const marqueeAnimClass = isOddCol ? 'animate-poster-marquee-up' : 'animate-poster-marquee-down';
            const loopedPosters = [...column, ...column];

            return (
              <div key={colIdx} className={`${offsetClass} overflow-hidden`}>
                <div
                  className={`${marqueeAnimClass} flex flex-col gap-2.5`}
                  style={{ animationPlayState: isScreenVisible && isRevealed ? 'running' : 'paused' }}
                >
                  {loopedPosters.map((item, itemIdx) => (
                    <div
                      key={`${colIdx}-${itemIdx}`}
                      className="aspect-[2/3] rounded-2xl overflow-hidden bg-neutral-900 border border-white/[0.10]"
                    >
                      <img
                        src={item.url.replace('/w500/', '/w342/')}
                        alt=""
                        loading={itemIdx < 5 ? 'eager' : 'lazy'}
                        decoding="async"
                        referrerPolicy="no-referrer"
                        onError={(e) => {
                          const fallbackPool = [
                            'https://image.tmdb.org/t/p/w342/geCRueV3ElhRTr0xtJuEWJt6dJ1.jpg',
                            'https://image.tmdb.org/t/p/w342/fWVSwgjpT2D78VUh6X8UBd2rorW.jpg',
                            'https://image.tmdb.org/t/p/w342/6qQzMJG27XOJsyAEEIisoJB45j2.jpg',
                            'https://image.tmdb.org/t/p/w342/uZUtoVChBGhNj9OfrM2LYpwBm8E.jpg',
                            'https://image.tmdb.org/t/p/w342/39wmItIWsg5sZMyRUHLkWBcuVCM.jpg',
                          ];
                          const target = e.target as HTMLImageElement;
                          const nextSrc = fallbackPool[(colIdx + itemIdx) % fallbackPool.length];
                          if (target.src !== nextSrc) target.src = nextSrc;
                        }}
                        className="w-full h-full object-cover"
                      />
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        {/* Balanced Atmospheric Scrim: Preserves Vibrant Poster Color Refraction While Keeping Text Crisp */}
        <div
          className="absolute inset-0"
          style={{
            background:
              'linear-gradient(180deg, rgba(8, 9, 14, 0.30) 0%, rgba(10, 11, 18, 0.48) 38%, rgba(8, 9, 14, 0.68) 78%, rgba(7, 8, 12, 0.84) 100%)',
          }}
        />
        <div
          className="absolute inset-0"
          style={{
            background:
              'radial-gradient(ellipse 85% 65% at 50% 42%, rgba(12, 14, 22, 0.14) 0%, rgba(6, 7, 11, 0.64) 100%)',
          }}
        />
      </div>

      {/* Sleek Floating iOS Glass Toast Notification */}
      {toast?.show && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-[calc(1rem+env(safe-area-inset-top,0px))] left-4 right-4 z-50 max-w-sm mx-auto login-glass-dropdown rounded-2xl p-3.5 flex items-start gap-3 border border-white/20 shadow-[0_16px_40px_rgba(0,0,0,0.58)] animate-in fade-in slide-in-from-top-3 duration-200"
        >
          <div
            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border ${
              toast.tone === 'success'
                ? 'bg-emerald-500/20 border-emerald-400/35 text-emerald-300'
                : 'bg-[#ff2b4e]/20 border-[#ff2b4e]/40 text-[#ff4d6d]'
            }`}
          >
            {toast.tone === 'success' ? (
              <Check className="w-4 h-4" />
            ) : (
              <ShieldCheck className="w-4 h-4" />
            )}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-bold text-white truncate">{toast.title}</h4>
              <button
                type="button"
                aria-label="Dismiss notification"
                onClick={() => setToast(null)}
                className="w-6 h-6 rounded-lg flex items-center justify-center text-white/60 hover:text-white hover:bg-white/10 cursor-pointer touch-manipulation shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <p className="text-[11px] text-white/80 mt-0.5 leading-snug">{toast.message}</p>
            {toast.otpCode && (
              <div className="mt-2.5 flex items-center gap-2">
                <span className="px-2.5 py-1 rounded-lg bg-black/50 border border-white/20 font-mono text-xs font-black text-[#ff4d6d] tracking-widest">
                  {toast.otpCode}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const digits = toast.otpCode!.split('');
                    setOtpDigits(digits);
                    otpInputRefs.current[5]?.focus();
                  }}
                  className="px-2.5 py-1 rounded-lg bg-[#ff2b4e]/20 hover:bg-[#ff2b4e]/30 border border-[#ff2b4e]/35 text-[11px] text-[#ff5c79] font-bold cursor-pointer transition-transform active:scale-95 touch-manipulation"
                >
                  Auto-fill
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Top-Right Language Selector (Crystal-Clear iOS Frosted Glass Pill) */}
      <div
        ref={langDropdownRef}
        className="fixed top-[calc(1rem+env(safe-area-inset-top,0px))] right-4 z-40"
      >
        <div className="relative">
          <button
            type="button"
            onClick={() => setIsLangDropdownOpen(!isLangDropdownOpen)}
            aria-expanded={isLangDropdownOpen}
            className="login-glass-pill px-3.5 py-2 rounded-full text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <Globe className="w-3.5 h-3.5 text-white/80" />
            <span className="tracking-tight">{languageMeta.flag} {languageMeta.shortBadge}</span>
            <ChevronDown
              className={`w-3.5 h-3.5 text-white/70 transition-transform duration-150 ${
                isLangDropdownOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {isLangDropdownOpen && (
            <div className="login-glass-dropdown absolute right-0 top-full mt-2 w-48 rounded-2xl p-1.5 z-50 animate-in fade-in duration-150">
              {SUPPORTED_LANGUAGES.map((lang) => (
                <button
                  type="button"
                  key={lang.code}
                  onClick={() => {
                    setLanguage(lang.code, { showLoader: true });
                    setIsLangDropdownOpen(false);
                  }}
                  className={`w-full px-3 py-2 rounded-xl text-left text-xs font-medium flex items-center justify-between transition-opacity duration-120 active:scale-[0.98] cursor-pointer touch-manipulation ${
                    language === lang.code
                      ? 'bg-[#ff2b4e]/25 text-white font-bold border border-[#ff4d6d]/35'
                      : 'text-white/85 hover:bg-white/10 border border-transparent'
                  }`}
                >
                  <span className="flex items-center gap-1.5 truncate">
                    <span>{lang.flag}</span>
                    <span className="truncate">{lang.nativeName}</span>
                  </span>
                  {language === lang.code && <Check className="w-3.5 h-3.5 text-[#ff4d6d] shrink-0" />}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 2. Foreground Scrollable Composition Floating Over Poster Collage */}
      <div className="relative z-20 min-h-[100dvh] w-full max-w-[432px] mx-auto px-5 pt-[calc(3.5rem+env(safe-area-inset-top,0px))] pb-[calc(2.5rem+env(safe-area-inset-bottom,0px))] flex flex-col justify-center">
        {/* Subtle Cinema Ambient Glow Behind Glass Card */}
        <div
          aria-hidden="true"
          className="pointer-events-none fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[380px] h-[380px] rounded-full opacity-85"
          style={{
            background:
              'radial-gradient(circle, rgba(255,43,78,0.22) 0%, rgba(124,58,237,0.11) 36%, rgba(0,0,0,0) 70%)',
          }}
        />

        <div className="relative w-full space-y-4 sm:space-y-5">
          {/* Brand Header (Centered Straight AniVora Emblem + Subtle Ambient Glow + Welcome Back Title) */}
          <div className="flex flex-col items-center justify-center text-center">
            <div
              className={`relative flex items-center justify-center mb-3 ${
                isRevealed ? 'auth-enter-emblem' : 'auth-pre-reveal'
              }`}
            >
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -inset-5 rounded-[34px] opacity-85"
                style={{
                  background:
                    'radial-gradient(circle, rgba(255,59,92,0.34) 0%, rgba(56,189,248,0.10) 46%, transparent 74%)',
                }}
              />
              {/* Centered Straight Frosted App Icon Container */}
              <div
                className="relative w-[76px] h-[76px] sm:w-[82px] sm:h-[82px] rounded-[23px] sm:rounded-[25px] border border-white/28 flex items-center justify-center overflow-hidden select-none bg-[#0d141b] shadow-[0_16px_38px_rgba(0,0,0,0.68),inset_0_1px_0_rgba(255,255,255,0.32)]"
              >
                {!authLogoFailed ? (
                  <img
                    src={PERMANENT_ANIVORA_LOGO_ASSET}
                    alt="AniVora"
                    decoding="async"
                    onError={() => setAuthLogoFailed(true)}
                    className="w-full h-full object-cover pointer-events-none select-none"
                  />
                ) : (
                  <AniVoraInlineLogoSvg className="w-full h-full pointer-events-none select-none" />
                )}
              </div>
            </div>

            <div className={`flex flex-col items-center ${isRevealed ? 'auth-enter-header' : 'auth-pre-reveal'}`}>
              {/* Official AniVora App Name Below Logo */}
              <div
                className="flex items-center text-[21px] font-black tracking-tight font-sans leading-none drop-shadow-[0_2px_10px_rgba(0,0,0,0.72)] select-none mb-2"
              >
                <span className="text-white">Ani</span>
                <span className="bg-gradient-to-r from-[#FF3B30] via-[#FF453A] to-[#E50914] bg-clip-text text-transparent">
                  Vora
                </span>
              </div>

              {/* Title & Subtitle */}
              <h1 className="text-[27px] sm:text-[31px] font-black text-white tracking-[-0.028em] leading-tight drop-shadow-[0_2px_14px_rgba(0,0,0,0.72)] text-balance">
                {authMode === 'signin' && t('auth.welcomeBack')}
                {authMode === 'signup' && t('auth.createAccount')}
                {authMode === 'forgot' && forgotStep === 'email' && t('auth.resetPassword')}
                {authMode === 'forgot' && forgotStep === 'otp' && t('auth.verifyCode')}
                {authMode === 'forgot' && forgotStep === 'new_password' && t('auth.createNewPassword')}
              </h1>
              <p className="text-xs sm:text-[13.5px] text-white/78 mt-1.5 drop-shadow-[0_1px_6px_rgba(0,0,0,0.68)] max-w-[310px] leading-relaxed">
                {authMode === 'signin' && t('auth.signInSub')}
                {authMode === 'signup' && t('auth.signUpSub')}
                {authMode === 'forgot' && forgotStep === 'email' && t('auth.forgotEmailSub')}
                {authMode === 'forgot' && forgotStep === 'otp' && t('auth.forgotOtpSub', { email })}
                {authMode === 'forgot' && forgotStep === 'new_password' && t('auth.forgotPassSub')}
              </p>
            </div>
          </div>

          {/* Crisp Feedback Status Cards (Strictly In-App Actions — Zero External Tabs) */}
          {error && (
            <div
              role="alert"
              className="p-3.5 rounded-2xl bg-[#1f0b10]/92 backdrop-blur-[20px] border border-rose-400/35 text-xs text-rose-100 shadow-[0_12px_28px_rgba(0,0,0,0.48)] animate-in fade-in duration-150 space-y-2.5"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" />
                <span className="flex-1 leading-relaxed">{error}</span>
                <button
                  type="button"
                  aria-label="Dismiss error"
                  onClick={() => {
                    setError(null);
                    setErrorAction(null);
                  }}
                  className="w-6 h-6 -mr-1 -mt-0.5 rounded-lg flex items-center justify-center text-rose-200/70 hover:text-white hover:bg-white/10 cursor-pointer shrink-0 touch-manipulation"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              {errorAction && (
                <div className="flex flex-wrap justify-end gap-2">
                  {errorAction.secondaryLabel && errorAction.onSecondaryClick && (
                    <button
                      type="button"
                      onClick={errorAction.onSecondaryClick}
                      className="px-3 py-1.5 rounded-xl bg-white/8 hover:bg-white/16 border border-white/15 text-[11px] font-medium text-white/90 cursor-pointer active:scale-95 transition-transform touch-manipulation"
                    >
                      {errorAction.secondaryLabel}
                    </button>
                  )}
                  {errorAction.href ? (
                    <a
                      href={errorAction.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-3.5 py-1.5 rounded-xl bg-white/16 hover:bg-white/24 border border-white/25 text-[11px] font-semibold text-white cursor-pointer active:scale-95 transition-transform touch-manipulation inline-flex items-center"
                    >
                      {errorAction.label}
                    </a>
                  ) : (
                    errorAction.onClick && (
                      <button
                        type="button"
                        onClick={errorAction.onClick}
                        className="px-3.5 py-1.5 rounded-xl bg-white/14 hover:bg-white/22 border border-white/22 text-[11px] font-semibold text-white cursor-pointer active:scale-95 transition-transform touch-manipulation"
                      >
                        {errorAction.label}
                      </button>
                    )
                  )}
                </div>
              )}
            </div>
          )}

          {successMsg && (
            <div
              role="status"
              aria-live="polite"
              className="p-3.5 rounded-2xl bg-[#071f17]/92 backdrop-blur-[20px] border border-emerald-400/35 text-xs text-emerald-100 flex items-center gap-2.5 shadow-[0_12px_28px_rgba(0,0,0,0.48)] animate-in fade-in duration-150"
            >
              <Check className="w-4 h-4 text-emerald-300 shrink-0" />
              <span className="flex-1 leading-relaxed">{successMsg}</span>
            </div>
          )}

          {/* 3. Crystal-Clear Translucent Frosted Glass Login Card */}
          <form
            onSubmit={handleSubmit}
            noValidate
            className={`login-glass-card rounded-[30px] p-5 sm:p-6 space-y-3.5 overflow-hidden ${
              isRevealed ? 'auth-enter-card' : 'auth-pre-reveal'
            }`}
          >
            {/* Optional Username Field for Sign Up */}
            {authMode === 'signup' && (
              <div className="group relative z-10 login-glass-field min-h-[48px] rounded-2xl px-4 py-3 flex items-center gap-3">
                <UserIcon className="w-4 h-4 text-white/60 group-focus-within:text-white transition-colors duration-150 shrink-0" />
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={t('auth.usernamePh')}
                  className="w-full bg-transparent text-sm text-white placeholder-white/55 outline-none"
                />
              </div>
            )}

            {/* Email Field (for Sign In, Sign Up, and Step 1 of Forgot Password) */}
            {(authMode === 'signin' || authMode === 'signup' || (authMode === 'forgot' && forgotStep === 'email')) && (
              <div className="group relative z-10 login-glass-field min-h-[48px] rounded-2xl px-4 py-3 flex items-center gap-3">
                <AtSign className="w-4 h-4 text-white/60 group-focus-within:text-white transition-colors duration-150 shrink-0" />
                <input
                  ref={emailInputRef}
                  type="email"
                  required
                  autoComplete="email"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (error) {
                      setError(null);
                      setErrorAction(null);
                    }
                  }}
                  placeholder={t('auth.emailPh')}
                  className="w-full bg-transparent text-sm text-white placeholder-white/55 outline-none"
                />
              </div>
            )}

            {/* Step 2: Separate 6-Digit iOS-Style Frosted OTP Input Boxes */}
            {authMode === 'forgot' && forgotStep === 'otp' && (
              <div className="relative z-10 space-y-3 py-1 animate-in fade-in">
                <div className="flex justify-between items-center gap-1.5 sm:gap-2" onPaste={handleOtpPaste}>
                  {otpDigits.map((digit, idx) => (
                    <input
                      key={idx}
                      ref={(el) => {
                        otpInputRefs.current[idx] = el;
                      }}
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      maxLength={1}
                      value={digit}
                      onChange={(e) => handleOtpChange(idx, e.target.value)}
                      onKeyDown={(e) => handleOtpKeyDown(idx, e)}
                      className="login-glass-field w-10 h-13 sm:w-12 sm:h-14 rounded-2xl text-center text-xl font-bold text-white outline-none focus:border-[#ff4d6d]"
                    />
                  ))}
                </div>

                {/* 30-Second Countdown Timer & Resend Link */}
                <div className="flex items-center justify-between text-xs px-1 pt-1">
                  <span className="text-white/70">
                    {otpTimer > 0 ? (
                      <span>
                        {t('auth.resendIn')} <strong className="text-white font-mono">00:{otpTimer < 10 ? `0${otpTimer}` : otpTimer}</strong>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleSendOtp(true)}
                        className="text-[#ff5270] hover:text-[#ff7089] font-semibold cursor-pointer flex items-center gap-1 transition-opacity active:opacity-75 touch-manipulation"
                      >
                        <RefreshCw className="w-3.5 h-3.5" /> {t('auth.resendOtp')}
                      </button>
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setForgotStep('email');
                    }}
                    className="text-white/75 hover:text-white underline cursor-pointer text-[11px] touch-manipulation"
                  >
                    {t('auth.changeEmail')}
                  </button>
                </div>
              </div>
            )}

            {/* Step 3: Create New Password & Confirm Password Fields */}
            {authMode === 'forgot' && forgotStep === 'new_password' && (
              <div className="relative z-10 space-y-3 animate-in fade-in">
                <div className="login-glass-field rounded-2xl px-4 py-3.5 flex items-center gap-3">
                  <Lock className="w-4 h-4 text-white/65 shrink-0" />
                  <input
                    type={showNewPassword ? 'text' : 'password'}
                    required
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder={t('auth.newPasswordPh')}
                    className="w-full bg-transparent text-sm text-white placeholder-white/55 outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword(!showNewPassword)}
                    className="text-white/65 hover:text-white transition-opacity active:scale-95 cursor-pointer touch-manipulation p-0.5"
                  >
                    {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>

                <div className="login-glass-field rounded-2xl px-4 py-3.5 flex items-center gap-3">
                  <Lock className="w-4 h-4 text-white/65 shrink-0" />
                  <input
                    type={showConfirmNewPassword ? 'text' : 'password'}
                    required
                    value={confirmNewPassword}
                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                    placeholder={t('auth.confirmNewPasswordPh')}
                    className="w-full bg-transparent text-sm text-white placeholder-white/55 outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmNewPassword(!showConfirmNewPassword)}
                    className="text-white/65 hover:text-white transition-opacity active:scale-95 cursor-pointer touch-manipulation p-0.5"
                  >
                    {showConfirmNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            )}

            {/* Password Field (for standard Sign In and Sign Up) */}
            {authMode !== 'forgot' && (
              <>
                <div className="group relative z-10 login-glass-field min-h-[48px] rounded-2xl px-4 py-2.5 flex items-center gap-3">
                  <Lock className="w-4 h-4 text-white/60 group-focus-within:text-white transition-colors duration-150 shrink-0" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (error) {
                        setError(null);
                        setErrorAction(null);
                      }
                    }}
                    placeholder={t('auth.passwordPh')}
                    className="w-full bg-transparent text-sm text-white placeholder-white/55 outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="ios-spring-press w-9 h-9 -mr-1.5 rounded-xl flex items-center justify-center text-white/65 hover:text-white hover:bg-white/10 cursor-pointer touch-manipulation shrink-0"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>

                {/* Confirm Password (only for Sign Up) */}
                {authMode === 'signup' && (
                  <div className="group relative z-10 login-glass-field min-h-[48px] rounded-2xl px-4 py-3 flex items-center gap-3">
                    <Lock className="w-4 h-4 text-white/60 group-focus-within:text-white transition-colors duration-150 shrink-0" />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder={t('auth.confirmPasswordPh')}
                      className="w-full bg-transparent text-sm text-white placeholder-white/55 outline-none"
                    />
                  </div>
                )}

                {/* Forgot Password Link (Clean iOS Tap Target) */}
                {authMode === 'signin' && (
                  <div className="relative z-10 flex justify-end -mt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setErrorAction(null);
                        setSuccessMsg(null);
                        setForgotStep('email');
                        setOtpDigits(['', '', '', '', '', '']);
                        setAuthMode('forgot');
                      }}
                      className="px-2.5 py-1.5 -mr-2 rounded-full text-[#ff5c79] hover:text-[#ff7a92] text-xs font-semibold tracking-wide transition-transform duration-150 active:scale-95 active:opacity-75 cursor-pointer touch-manipulation"
                    >
                      {t('auth.forgotPasswordLink')}
                    </button>
                  </div>
                )}
              </>
            )}

            {/* Dynamic Full-Width Primary Action Button */}
            <button
              type="submit"
              disabled={loading && activeAuthAction !== 'google'}
              className="relative z-10 login-glass-btn-primary w-full min-h-[48px] mt-1 py-3.5 px-4 text-white font-bold rounded-2xl text-sm tracking-[-0.01em] cursor-pointer flex items-center justify-center gap-2 disabled:opacity-55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50"
            >
              {loading && (activeAuthAction === 'email' || activeAuthAction === 'reset') ? (
                <>
                  <SmoothSpinner size="sm" tone="white" label="Signing in" />
                  <span>
                    {authMode === 'signup'
                      ? 'Creating account...'
                      : authMode === 'forgot'
                        ? 'Sending link...'
                        : 'Signing in...'}
                  </span>
                </>
              ) : (
                <span>
                  {authMode === 'signin' && t('auth.signInBtn')}
                  {authMode === 'signup' && t('auth.createAccountBtn')}
                  {authMode === 'forgot' && forgotStep === 'email' && t('auth.sendOtpBtn')}
                  {authMode === 'forgot' && forgotStep === 'otp' && t('auth.verifyContinueBtn')}
                  {authMode === 'forgot' && forgotStep === 'new_password' && t('auth.updatePassBtn')}
                </span>
              )}
            </button>


            {/* Full-width "Continue with Google" & "Continue as Guest" iOS Glass Buttons */}
            {authMode !== 'forgot' && (
              <div className="relative z-10 space-y-2.5 pt-1">
                <div className="flex items-center gap-3 py-0.5">
                  <div className="h-px flex-1 bg-white/15" />
                  <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/50">or</span>
                  <div className="h-px flex-1 bg-white/15" />
                </div>

                <button
                  type="button"
                  onClick={handleGoogleSignIn}
                  disabled={loading}
                  className="login-glass-btn-secondary w-full min-h-[48px] py-3.5 px-4 text-white font-semibold rounded-2xl text-sm flex items-center justify-center gap-3 cursor-pointer disabled:opacity-55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
                >
                  {loading && activeAuthAction === 'google' ? (
                    <>
                      <SmoothSpinner size="sm" tone="white" label="Connecting to Google" />
                      <span>Connecting to Google...</span>
                    </>
                  ) : (
                    <>
                      {/* Official Google 'G' Icon */}
                      <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                        <path
                          fill="#4285F4"
                          d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                        />
                        <path
                          fill="#34A853"
                          d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                        />
                        <path
                          fill="#FBBC05"
                          d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
                        />
                        <path
                          fill="#EA4335"
                          d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
                        />
                      </svg>
                      <span>{t('auth.continueGoogle')}</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleGuestSignIn}
                  className="login-glass-btn-guest w-full min-h-[46px] py-3 px-4 text-white/90 hover:text-white font-semibold rounded-2xl text-xs flex items-center justify-center gap-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/35"
                >
                  <UserIcon className="w-3.5 h-3.5 text-white/75 shrink-0" />
                  <span>{t('auth.continueGuest')}</span>
                </button>
              </div>
            )}
          </form>

          {/* 4. Bottom Mode Switcher (Floating Translucent iOS Glass Pill) */}
          <div className={`flex justify-center pt-1 ${isRevealed ? 'auth-enter-footer' : 'auth-pre-reveal'}`}>
            {authMode === 'signin' && (
              <button
                type="button"
                onClick={() => {
                  cancelInFlightAuth();
                  setError(null);
                  setErrorAction(null);
                  setSuccessMsg(null);
                  setAuthMode('signup');
                }}
                className="login-glass-pill min-h-[42px] px-5 py-2.5 rounded-full text-xs text-white/82 hover:text-white cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
              >
                {t('auth.noAccountSignUp')} <span className="font-bold text-white ml-0.5">{t('auth.signUpLink')}</span>
              </button>
            )}

            {authMode === 'signup' && (
              <button
                type="button"
                onClick={() => {
                  cancelInFlightAuth();
                  setError(null);
                  setErrorAction(null);
                  setSuccessMsg(null);
                  setAuthMode('signin');
                }}
                className="login-glass-pill min-h-[42px] px-5 py-2.5 rounded-full text-xs text-white/82 hover:text-white cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
              >
                {t('auth.haveAccountSignIn')} <span className="font-bold text-white ml-0.5">{t('auth.signInLink')}</span>
              </button>
            )}

            {authMode === 'forgot' && (
              <button
                type="button"
                onClick={() => {
                  cancelInFlightAuth();
                  setError(null);
                  setErrorAction(null);
                  setSuccessMsg(null);
                  setForgotStep('email');
                  setAuthMode('signin');
                }}
                className="login-glass-pill min-h-[42px] px-5 py-2.5 rounded-full text-xs text-white/82 hover:text-white cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
              >
                {t('auth.rememberPasswordSignIn')} <span className="font-bold text-white ml-0.5">{t('auth.signInLink')}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
AuthModal.displayName = 'AuthModal';
