import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Lock,
  Unlock,
  Clock,
  ShieldCheck,
  ExternalLink,
  Play,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  RotateCcw,
  Volume2,
  Pause,
  LogIn,
  X,
} from 'lucide-react';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import {
  useCmsSiteConfig,
  useCmsRemoteConfigLoaded,
  getGuestDevicePassState,
  getOrCreateDeviceGuestEmail,
  getTimedAdGateUnlockStatus,
  grantTimedAdGate24hUnlock,
  getVerificationGateEnabled,
  getVerificationStorageScopeKey,
  hydrateDevicePassFromFirestore,
  hydrateGuestDeviceClaim,
  DEFAULT_MONETAG_DIRECT_URL,
  type GuestDevicePassState,
} from '../services/cmsConfigService';
import { isCurrentUserVerifiedAdmin } from '../services/adminAuthService';
import { isMasterAdminBypassActive } from '../services/maintenanceModeService';
import { recordUserActivityLog } from '../services/analyticsService';
import { registerOrHeartbeatGuestUser } from '../services/guestTrackingService';
import { recordServerPlaybackTelemetry } from '../services/visitorTelemetryService';
import { auth } from '../firebase';
import { AniVoraEmblem } from './AniVoraEmblem';
import { useI18n } from '../i18n/I18nContext';
import {
  HindiVoiceGuidePlayer,
  getHindiVerificationScript,
  isHindiSpeechSupported,
  EARLY_RETURN_RESET_MESSAGE_HINGLISH,
  type VoiceGuidePhase,
} from '../utils/hindiVoiceGuide';

interface TimedAdGateModalProps {
  userIdentity?: string | null;
  isAdminBypass?: boolean;
  forceOpenForPlayback?: boolean;
  forceCompulsoryGate?: boolean;
  onUnlocked?: (passInfo?: { verifiedAt: number; expiresAt: number }) => void;
  onSwitchToAccountLogin?: () => void;
  onDismiss?: () => void;
}

type VerificationPhase = 'idle' | 'counting' | 'failed' | 'ready';

interface PersistedVerificationSession {
  clickedAt: number;
  leftAt: number | null;
  hasLeft: boolean;
  verified: boolean;
}

const VERIFICATION_START_STORAGE_PREFIX = 'anivora_verification_started_at_v2';
const EARLY_TAP_GRACE_MS = 750;
const FALLBACK_SWITCH_GRACE_MS = 3200;

function openSponsorAdUrl(rawUrl: string): { launched: boolean; usedNativeBridge: boolean } {
  if (typeof window === 'undefined') return { launched: false, usedNativeBridge: false };
  const safeUrl = String(rawUrl || '').trim() || DEFAULT_MONETAG_DIRECT_URL;
  if (!/^https?:\/\//i.test(safeUrl)) return { launched: false, usedNativeBridge: false };

  try {
    const winAny = window as unknown as {
      AniVoraNative?: { openExternalUrl?: (url: string) => boolean | void };
      Android?: { openExternalUrl?: (url: string) => void; openUrl?: (url: string) => void };
      AndroidBridge?: { openExternalUrl?: (url: string) => void };
      Capacitor?: {
        Plugins?: {
          Browser?: { open?: (opts: { url: string; windowName?: string }) => Promise<void> };
        };
      };
    };

    if (typeof winAny.AniVoraNative?.openExternalUrl === 'function') {
      const opened = winAny.AniVoraNative.openExternalUrl(safeUrl);
      if (opened !== false) return { launched: true, usedNativeBridge: true };
    }
    if (typeof winAny.Capacitor?.Plugins?.Browser?.open === 'function') {
      void winAny.Capacitor.Plugins.Browser.open({ url: safeUrl }).catch(() => {});
      return { launched: true, usedNativeBridge: true };
    }
    if (typeof winAny.Android?.openExternalUrl === 'function') {
      winAny.Android.openExternalUrl(safeUrl);
      return { launched: true, usedNativeBridge: true };
    }
    if (typeof winAny.Android?.openUrl === 'function') {
      winAny.Android.openUrl(safeUrl);
      return { launched: true, usedNativeBridge: true };
    }
    if (typeof winAny.AndroidBridge?.openExternalUrl === 'function') {
      winAny.AndroidBridge.openExternalUrl(safeUrl);
      return { launched: true, usedNativeBridge: true };
    }
  } catch {
    // fall through to browser window.open
  }

  try {
    const popup = window.open(safeUrl, '_blank', 'noopener,noreferrer');
    if (popup) {
      return { launched: true, usedNativeBridge: false };
    }
  } catch {
    // fall through to anchor click
  }

  try {
    const a = document.createElement('a');
    a.href = safeUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    return { launched: true, usedNativeBridge: false };
  } catch {
    return { launched: false, usedNativeBridge: false };
  }
}

function getScopedStartKey(scopeKey: string): string {
  return `${VERIFICATION_START_STORAGE_PREFIX}:${scopeKey}`;
}

function readPersistedSession(
  scopeKey: string,
  durationSeconds: number
): PersistedVerificationSession | null {
  if (typeof window === 'undefined' || !scopeKey || scopeKey === 'anonymous') return null;
  try {
    sessionStorage.removeItem('anivora_verification_started_at_v1');
    const raw = sessionStorage.getItem(getScopedStartKey(scopeKey));
    if (!raw) return null;

    // Backwards-compatible handling if numeric timestamp was stored previously
    if (/^\d+$/.test(raw)) {
      const ts = Number(raw);
      if (!Number.isFinite(ts) || ts <= 0) return null;
      if (Date.now() - ts > Math.max(durationSeconds * 1000, 30 * 60 * 1000)) {
        sessionStorage.removeItem(getScopedStartKey(scopeKey));
        return null;
      }
      return { clickedAt: ts, leftAt: ts, hasLeft: true, verified: false };
    }

    const parsed = JSON.parse(raw) as Partial<PersistedVerificationSession>;
    const clickedAt = Number(parsed?.clickedAt || 0);
    if (!Number.isFinite(clickedAt) || clickedAt <= 0) {
      sessionStorage.removeItem(getScopedStartKey(scopeKey));
      return null;
    }
    if (Date.now() - clickedAt > Math.max(durationSeconds * 1000, 30 * 60 * 1000)) {
      sessionStorage.removeItem(getScopedStartKey(scopeKey));
      return null;
    }
    return {
      clickedAt,
      leftAt: typeof parsed.leftAt === 'number' && parsed.leftAt > 0 ? parsed.leftAt : null,
      hasLeft: Boolean(parsed.hasLeft),
      verified: Boolean(parsed.verified),
    };
  } catch {
    return null;
  }
}

function savePersistedSession(scopeKey: string, session: PersistedVerificationSession): void {
  if (typeof window === 'undefined' || !scopeKey || scopeKey === 'anonymous') return;
  try {
    sessionStorage.setItem(getScopedStartKey(scopeKey), JSON.stringify(session));
  } catch {
    // ignore storage errors
  }
}

function clearPersistedSession(scopeKey: string): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem('anivora_verification_started_at_v1');
    if (scopeKey && scopeKey !== 'anonymous') {
      sessionStorage.removeItem(getScopedStartKey(scopeKey));
    }
  } catch {
    // ignore
  }
}

export const TimedAdGateModal: React.FC<TimedAdGateModalProps> = ({
  userIdentity,
  isAdminBypass = false,
  forceOpenForPlayback = false,
  forceCompulsoryGate = false,
  onUnlocked,
  onSwitchToAccountLogin,
  onDismiss,
}) => {
  const { t } = useI18n();
  const cmsConfig = useCmsSiteConfig();
  const cmsConfigLoaded = useCmsRemoteConfigLoaded();

  const rawScopeKey = getVerificationStorageScopeKey(userIdentity);
  const effectiveScopeKey =
    rawScopeKey && rawScopeKey !== 'anonymous' ? rawScopeKey : '';
  const isGuestScope = Boolean(
    effectiveScopeKey.startsWith('guest:') || effectiveScopeKey.startsWith('guest_')
  );
  const displayScopeLabel = (() => {
    if (isGuestScope) return 'Guest Mode · 24h Verification Pass';
    if (effectiveScopeKey.startsWith('acct:')) {
      const emailPart = effectiveScopeKey.slice(5).split('__')[0]?.trim();
      if (emailPart) return emailPart;
    }
    if (effectiveScopeKey.startsWith('email:')) {
      const emailPart = effectiveScopeKey.slice(6).trim();
      if (emailPart) return emailPart;
    }
    const authEmail = (auth.currentUser?.email || '').trim().toLowerCase();
    if (authEmail) return authEmail;
    return 'Account 24h Verification';
  })();

  const adminActive = Boolean(
    !isGuestScope &&
      (isAdminBypass ||
        isCurrentUserVerifiedAdmin(auth.currentUser) ||
        isMasterAdminBypassActive({
          isMasterAdmin: isAdminBypass,
          firebaseUser: auth.currentUser,
          userProfile: null,
          firebaseAuthReady: true,
        }))
  );
  const canonicalGateEnabled = getVerificationGateEnabled(cmsConfig);
  const gateEnabled = Boolean(
    cmsConfigLoaded &&
      canonicalGateEnabled &&
      (forceCompulsoryGate || forceOpenForPlayback || canonicalGateEnabled)
  );
  const configuredSeconds = Math.max(
    3,
    Math.min(300, Number(cmsConfig.monetization.timedAdGateCountdownSeconds) || 15)
  );
  const sponsorUrl =
    (cmsConfig.monetization.timedAdGateSponsorUrl || '').trim() ||
    DEFAULT_MONETAG_DIRECT_URL;

  const [unlockState, setUnlockState] = useState(() =>
    getTimedAdGateUnlockStatus(effectiveScopeKey)
  );
  const [guestPassState, setGuestPassState] = useState<GuestDevicePassState | null>(() =>
    isGuestScope ? getGuestDevicePassState(effectiveScopeKey) : null
  );

  const sessionRef = useRef<PersistedVerificationSession | null>(
    readPersistedSession(effectiveScopeKey, configuredSeconds)
  );

  const [phase, setPhase] = useState<VerificationPhase>(() => {
    const existing = sessionRef.current;
    if (!existing) return 'idle';
    if (existing.verified) return 'ready';
    const baseTs = existing.leftAt || existing.clickedAt;
    const elapsed = Math.floor((Date.now() - baseTs) / 1000);
    if (existing.hasLeft && elapsed >= configuredSeconds) return 'ready';
    // If tab was reloaded cleanly while active, require fresh verification so early-return can't be bypassed
    return 'idle';
  });

  const [secondsLeft, setSecondsLeft] = useState<number>(() => {
    const existing = sessionRef.current;
    if (existing?.verified) return 0;
    return configuredSeconds;
  });

  const [failureMessage, setFailureMessage] = useState<string | null>(null);
  const [inAppFallbackMode, setInAppFallbackMode] = useState<boolean>(false);
  const [activatedStatusText, setActivatedStatusText] = useState<string | null>(null);
  const [isVoicePlaying, setIsVoicePlaying] = useState(false);
  const [voiceAutoBlocked, setVoiceAutoBlocked] = useState(false);
  const [audioElapsedSec, setAudioElapsedSec] = useState(0);
  const [audioDurationSec, setAudioDurationSec] = useState(28);
  const voiceSupported = isHindiSpeechSupported();
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const mp3FailedRef = useRef(false);
  const voicePlayerRef = useRef<HindiVoiceGuidePlayer | null>(null);
  const hasAttemptedAutoVoiceRef = useRef(false);
  const unlockCommittedRef = useRef(false);
  const onUnlockedRef = useRef(onUnlocked);
  onUnlockedRef.current = onUnlocked;

  useEffect(() => {
    voicePlayerRef.current = new HindiVoiceGuidePlayer();
    const warmVoices = () => {
      try {
        window.speechSynthesis?.getVoices?.();
      } catch {
        // ignore
      }
    };
    warmVoices();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.addEventListener?.('voiceschanged', warmVoices);
    }

    return () => {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.removeEventListener?.('voiceschanged', warmVoices);
      }
      if (audioElRef.current) {
        audioElRef.current.pause();
      }
      voicePlayerRef.current?.dispose();
      voicePlayerRef.current = null;
    };
  }, []);

  // Strict 24h Cooldown Enforcement: once unlocked, never re-open until 24h expires
  const shouldShowGate = !adminActive && gateEnabled && !unlockState.isUnlocked;
  const isGuestOneTimeUsedExpired = Boolean(
    isGuestScope && !unlockState.isUnlocked && guestPassState?.status === 'used_expired'
  );

  const stopVoiceGuide = useCallback(() => {
    if (audioElRef.current) {
      try {
        audioElRef.current.pause();
        audioElRef.current.currentTime = 0;
      } catch {
        // ignore
      }
    }
    voicePlayerRef.current?.stop();
    setIsVoicePlaying(false);
    setAudioElapsedSec(0);
  }, []);

  const speakHindiSpeechFallback = useCallback(
    (targetPhase: VoiceGuidePhase, isAutoAttempt = false) => {
      if (!voiceSupported || !voicePlayerRef.current) return;
      const script = getHindiVerificationScript(targetPhase, configuredSeconds);
      voicePlayerRef.current.speak(
        script,
        {
          onStart: () => {
            setVoiceAutoBlocked(false);
            setIsVoicePlaying(true);
          },
          onEnd: () => {
            setIsVoicePlaying(false);
          },
          onBlockedOrError: (blockedByAutoplay) => {
            setIsVoicePlaying(false);
            if (blockedByAutoplay) {
              setVoiceAutoBlocked(true);
            }
          },
        },
        { isAutoAttempt }
      );
    },
    [configuredSeconds, voiceSupported]
  );

  const playHindiAudioGuide = useCallback(
    async (isAutoAttempt = false, resetToStart = false) => {
      const audio = audioElRef.current;
      if (audio && !mp3FailedRef.current) {
        try {
          voicePlayerRef.current?.stop();
          if (resetToStart || audio.ended) {
            audio.currentTime = 0;
            setAudioElapsedSec(0);
          }
          await audio.play();
          setVoiceAutoBlocked(false);
          setIsVoicePlaying(true);
          return;
        } catch (err) {
          const errName = (err as { name?: string })?.name || '';
          if (isAutoAttempt || errName === 'NotAllowedError') {
            setIsVoicePlaying(false);
            setVoiceAutoBlocked(true);
            return;
          }
          mp3FailedRef.current = true;
        }
      }
      speakHindiSpeechFallback(phase, isAutoAttempt);
    },
    [phase, speakHindiSpeechFallback]
  );

  const handleToggleVoiceGuide = useCallback(() => {
    const audio = audioElRef.current;
    if (isVoicePlaying) {
      if (audio && !audio.paused && !mp3FailedRef.current) {
        audio.pause();
        setIsVoicePlaying(false);
      } else {
        stopVoiceGuide();
      }
      return;
    }
    setVoiceAutoBlocked(false);
    void playHindiAudioGuide(false, false);
  }, [isVoicePlaying, playHindiAudioGuide, stopVoiceGuide]);

  const activate24hPassImmediately = useCallback(
    (sourceLabel: string) => {
      if (unlockCommittedRef.current) {
        const existingStatus = getTimedAdGateUnlockStatus(effectiveScopeKey);
        if (existingStatus.isUnlocked) {
          setUnlockState(existingStatus);
          onUnlockedRef.current?.({
            verifiedAt: Math.max(0, existingStatus.unlockUntilMs - 24 * 60 * 60 * 1000),
            expiresAt: existingStatus.unlockUntilMs,
          });
        }
        return;
      }
      unlockCommittedRef.current = true;
      stopVoiceGuide();
      clearPersistedSession(effectiveScopeKey);
      sessionRef.current = null;
      setInAppFallbackMode(false);
      setFailureMessage(null);
      setSecondsLeft(0);
      setPhase('ready');

      const verifiedAt = Date.now();
      const expiresAt = grantTimedAdGate24hUnlock(
        24,
        effectiveScopeKey,
        auth.currentUser?.uid || null
      );

      if (expiresAt > 0) {
        const remMs = Math.max(0, expiresAt - Date.now());
        const totalMins = Math.max(1, Math.ceil(remMs / 60000));
        const fallbackRemainingText = `${Math.floor(totalMins / 60)}h ${totalMins % 60}m`;
        const nextStatus = getTimedAdGateUnlockStatus(effectiveScopeKey);
        const committedUnlockState = nextStatus.isUnlocked
          ? nextStatus
          : {
              isUnlocked: true,
              unlockUntilMs: expiresAt,
              remainingMs: remMs,
              remainingText: fallbackRemainingText,
            };

        // Commit unlocked state synchronously and notify parent immediately so no background
        // listener or timer can revert the UI back to "Quick Verification Pass".
        setUnlockState(committedUnlockState);
        setActivatedStatusText(null);
        onUnlockedRef.current?.({ verifiedAt, expiresAt });

        if (isGuestScope) {
          void registerOrHeartbeatGuestUser({
            currentScreen: '24h Pass Unlocked • Guest',
            isOnline: true,
            passUnlockedUntil: expiresAt,
          }).catch(() => {});
        }

        void recordUserActivityLog({
          eventType: 'pass_unlocked',
          uid: isGuestScope ? effectiveScopeKey.replace(/^guest:/i, '') : auth.currentUser?.uid,
          email: isGuestScope
            ? getOrCreateDeviceGuestEmail()
            : auth.currentUser?.email,
          accountType: isGuestScope ? 'guest' : 'registered',
          loginMethod: isGuestScope ? 'Guest Pass' : 'Account 24h Pass',
          screen: '24h Unlock Gate',
          passUnlockedUntil: expiresAt,
          details: `${isGuestScope ? 'Guest 24h pass' : 'Account 24h pass'} unlocked (${sourceLabel})`,
        });
        recordServerPlaybackTelemetry({
          type: 'unlock_success',
          mediaTitle: '24h Unlock Gate',
          episodeLabel: isGuestScope ? 'Guest' : 'Email',
          serverSlot: 'System',
          audioLang: 'HI',
          message: `24h pass unlocked (${sourceLabel})`,
        });
      } else {
        unlockCommittedRef.current = false;
        setPhase('idle');
        setSecondsLeft(configuredSeconds);
        recordServerPlaybackTelemetry({
          type: 'unlock_error',
          mediaTitle: '24h Unlock Gate',
          episodeLabel: isGuestScope ? 'Guest' : 'Email',
          serverSlot: 'System',
          audioLang: 'HI',
          message: `24h pass activation failed (${sourceLabel})`,
        });
      }
    },
    [configuredSeconds, effectiveScopeKey, isGuestScope, stopVoiceGuide]
  );

  const failAndResetVerification = useCallback(
    (reason: string) => {
      clearPersistedSession(effectiveScopeKey);
      sessionRef.current = null;
      unlockCommittedRef.current = false;
      setInAppFallbackMode(false);
      setFailureMessage(reason);
      setPhase('failed');
      setSecondsLeft(configuredSeconds);
      stopVoiceGuide();
      recordServerPlaybackTelemetry({
        type: 'unlock_error',
        mediaTitle: '24h Unlock Gate',
        episodeLabel: isGuestScope ? 'Guest' : 'Email',
        serverSlot: 'System',
        audioLang: 'HI',
        message: String(reason || '24h unlock verification failed').slice(0, 180),
      });
      setTimeout(() => {
        speakHindiSpeechFallback('failed', false);
      }, 120);
    },
    [effectiveScopeKey, configuredSeconds, isGuestScope, stopVoiceGuide, speakHindiSpeechFallback]
  );

  // Sync displayed seconds whenever Admin dynamically updates Sponsor Wait Timer in Firestore
  useEffect(() => {
    if (phase === 'idle' || phase === 'failed') {
      setSecondsLeft(configuredSeconds);
    }
  }, [configuredSeconds, phase]);

  // Re-evaluate unlock state & reset active session whenever user identity changes
  useEffect(() => {
    let active = true;
    unlockCommittedRef.current = false;
    setInAppFallbackMode(false);
    setActivatedStatusText(null);
    const freshUnlock = getTimedAdGateUnlockStatus(effectiveScopeKey);
    setUnlockState(freshUnlock);
    if (isGuestScope) {
      setGuestPassState(getGuestDevicePassState(effectiveScopeKey));
    } else {
      setGuestPassState(null);
    }
    if (freshUnlock.isUnlocked) {
      unlockCommittedRef.current = true;
      onUnlockedRef.current?.({
        verifiedAt: Math.max(0, freshUnlock.unlockUntilMs - 24 * 60 * 60 * 1000),
        expiresAt: freshUnlock.unlockUntilMs,
      });
      return () => {
        active = false;
      };
    }
    void Promise.all([
      isGuestScope ? hydrateGuestDeviceClaim(effectiveScopeKey) : Promise.resolve(false),
      effectiveScopeKey ? hydrateDevicePassFromFirestore(effectiveScopeKey) : Promise.resolve(false),
    ]).then(([, hydratedPass]) => {
      if (!active || unlockCommittedRef.current) return;
      const latestUnlock = getTimedAdGateUnlockStatus(effectiveScopeKey);
      setUnlockState(latestUnlock);
      if (isGuestScope) {
        setGuestPassState(getGuestDevicePassState(effectiveScopeKey));
      }
      if ((hydratedPass || latestUnlock.isUnlocked) && latestUnlock.isUnlocked) {
        unlockCommittedRef.current = true;
        onUnlockedRef.current?.({
          verifiedAt: Math.max(0, latestUnlock.unlockUntilMs - 24 * 60 * 60 * 1000),
          expiresAt: latestUnlock.unlockUntilMs,
        });
      }
    });

    const existing = readPersistedSession(effectiveScopeKey, configuredSeconds);
    sessionRef.current = existing;
    setFailureMessage(null);

    if (existing?.verified) {
      activate24hPassImmediately('persisted-verified-session');
    } else if (existing?.hasLeft) {
      const baseTs = existing.leftAt || existing.clickedAt;
      const elapsed = Math.floor((Date.now() - baseTs) / 1000);
      if (elapsed >= configuredSeconds) {
        activate24hPassImmediately('persisted-sponsor-dwell');
      } else {
        const waited = Math.max(0, elapsed);
        failAndResetVerification(
          `${EARLY_RETURN_RESET_MESSAGE_HINGLISH} (${waited}s / ${configuredSeconds}s)`
        );
      }
    } else {
      clearPersistedSession(effectiveScopeKey);
      sessionRef.current = null;
      setPhase('idle');
      setSecondsLeft(configuredSeconds);
    }
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveScopeKey, isGuestScope]);

  useEffect(() => {
    const syncStatus = (fromInterval = false) => {
      if (
        fromInterval &&
        typeof document !== 'undefined' &&
        (document.hidden || document.documentElement.dataset.anivoraPlayerOpen === 'true')
      ) {
        return;
      }
      const nextUnlock = getTimedAdGateUnlockStatus(effectiveScopeKey);
      if (nextUnlock.isUnlocked) {
        unlockCommittedRef.current = true;
      }
      if (isGuestScope) {
        const nextGuestState = getGuestDevicePassState(effectiveScopeKey);
        setGuestPassState((prev) =>
          prev &&
          prev.status === nextGuestState.status &&
          prev.expiresAt === nextGuestState.expiresAt
            ? prev
            : nextGuestState
        );
      }
      setUnlockState((prev) => {
        // Never allow a background sync tick to revert a freshly committed unexpired unlock
        if (unlockCommittedRef.current && prev.isUnlocked && prev.unlockUntilMs > Date.now() && !nextUnlock.isUnlocked) {
          return prev;
        }
        return prev.isUnlocked === nextUnlock.isUnlocked &&
          prev.unlockUntilMs === nextUnlock.unlockUntilMs &&
          (!nextUnlock.isUnlocked || Math.abs(prev.remainingMs - nextUnlock.remainingMs) < 60000)
          ? prev
          : nextUnlock;
      });
    };
    const handleEventSync = () => syncStatus(false);
    syncStatus(false);

    window.addEventListener('anivora-24h-ad-gate-updated', handleEventSync);
    window.addEventListener('anivora-guest-claim-updated', handleEventSync);
    window.addEventListener('anivora-device-id-hydrated', handleEventSync);
    window.addEventListener('anivora-cms-config-updated', handleEventSync);
    window.addEventListener('storage', handleEventSync);
    const interval = setInterval(() => syncStatus(true), 15000);

    return () => {
      window.removeEventListener('anivora-24h-ad-gate-updated', handleEventSync);
      window.removeEventListener('anivora-guest-claim-updated', handleEventSync);
      window.removeEventListener('anivora-device-id-hydrated', handleEventSync);
      window.removeEventListener('anivora-cms-config-updated', handleEventSync);
      window.removeEventListener('storage', handleEventSync);
      clearInterval(interval);
    };
  }, [effectiveScopeKey, isGuestScope]);

  useEffect(() => {
    if (!shouldShowGate || typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [shouldShowGate]);

  useEffect(() => {
    if (!shouldShowGate || isGuestOneTimeUsedExpired) {
      hasAttemptedAutoVoiceRef.current = false;
      stopVoiceGuide();
      return;
    }

    if (hasAttemptedAutoVoiceRef.current || phase !== 'idle') {
      return;
    }

    const voiceTimer = setTimeout(() => {
      if (hasAttemptedAutoVoiceRef.current) return;
      hasAttemptedAutoVoiceRef.current = true;
      void playHindiAudioGuide(true, true);
    }, 300);

    return () => {
      clearTimeout(voiceTimer);
    };
  }, [shouldShowGate, isGuestOneTimeUsedExpired, phase, playHindiAudioGuide, stopVoiceGuide]);

  // Anti-Cheat Focus, Visibility, Capacitor Native Resume & In-App Ad Fallback Monitor
  useEffect(() => {
    if (!shouldShowGate || phase !== 'counting') return;

    const markUserLeftForSponsor = () => {
      const active = sessionRef.current;
      if (!active || active.verified) return;
      if (!active.hasLeft || !active.leftAt) {
        const updated: PersistedVerificationSession = {
          ...active,
          hasLeft: true,
          leftAt: Date.now(),
        };
        sessionRef.current = updated;
        savePersistedSession(effectiveScopeKey, updated);
      }
    };

    const evaluateFocusOrReturn = () => {
      const active = sessionRef.current;
      if (!active || active.verified) return;

      const isAppForegroundVisible =
        document.visibilityState === 'visible' &&
        (typeof document.hasFocus !== 'function' || document.hasFocus());

      if (!isAppForegroundVisible) {
        markUserLeftForSponsor();
        return;
      }

      const now = Date.now();

      // If user returned back to the app after genuinely leaving for the sponsor page
      if (active.hasLeft && active.leftAt && !inAppFallbackMode) {
        // Ignore ultra-short focus flickers (<750ms right after click) while browser opens external tab
        if (now - active.clickedAt < EARLY_TAP_GRACE_MS) return;

        const awaySeconds = (now - active.leftAt) / 1000;
        if (awaySeconds < configuredSeconds) {
          const waited = Math.max(0, Math.floor(awaySeconds));
          failAndResetVerification(
            `${EARLY_RETURN_RESET_MESSAGE_HINGLISH} (${waited}s / ${configuredSeconds}s)`
          );
          return;
        }

        // Full sponsor duration genuinely spent on sponsor page -> unlock 24h pass & advance flow
        const completed: PersistedVerificationSession = {
          ...active,
          verified: true,
        };
        sessionRef.current = completed;
        savePersistedSession(effectiveScopeKey, completed);
        activate24hPassImmediately('sponsor-dwell-verified');
        return;
      }

      // If ad link was blocked or failed to open an external tab within 3.2s,
      // seamlessly activate the in-app verification countdown so the user is never stuck!
      if (!active.hasLeft && !inAppFallbackMode && now - active.clickedAt >= FALLBACK_SWITCH_GRACE_MS) {
        setInAppFallbackMode(true);
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden || document.visibilityState === 'hidden') {
        markUserLeftForSponsor();
      } else {
        evaluateFocusOrReturn();
      }
    };

    const handleBlurOrHide = () => {
      markUserLeftForSponsor();
    };

    const handleFocusOrShow = () => {
      evaluateFocusOrReturn();
    };

    let appStateHandle: { remove: () => Promise<void> } | null = null;
    if (Capacitor.isNativePlatform()) {
      void CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        if (!isActive) {
          markUserLeftForSponsor();
        } else {
          evaluateFocusOrReturn();
        }
      })
        .then((handle) => {
          appStateHandle = handle;
        })
        .catch(() => {});
    }

    const tick = setInterval(() => {
      const active = sessionRef.current;
      if (!active || active.verified) return;

      const now = Date.now();
      const isAway =
        document.hidden ||
        document.visibilityState === 'hidden' ||
        (typeof document.hasFocus === 'function' && !document.hasFocus());

      if (isAway) {
        markUserLeftForSponsor();
        const base = sessionRef.current?.leftAt || active.clickedAt;
        const elapsed = Math.floor((now - base) / 1000);
        const rem = Math.max(0, configuredSeconds - elapsed);
        setSecondsLeft(rem);
      } else if (inAppFallbackMode) {
        const elapsed = Math.floor((now - active.clickedAt) / 1000);
        const rem = Math.max(0, configuredSeconds - elapsed);
        setSecondsLeft(rem);
        if (rem <= 0) {
          const completed: PersistedVerificationSession = {
            ...active,
            verified: true,
          };
          sessionRef.current = completed;
          savePersistedSession(effectiveScopeKey, completed);
          activate24hPassImmediately('in-app-fallback-verified');
        }
      } else {
        const elapsed = Math.floor((now - active.clickedAt) / 1000);
        const rem = Math.max(0, configuredSeconds - elapsed);
        setSecondsLeft(rem);
        evaluateFocusOrReturn();
      }
    }, 250);

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('blur', handleBlurOrHide);
    window.addEventListener('pagehide', handleBlurOrHide);
    window.addEventListener('focus', handleFocusOrShow);
    window.addEventListener('pageshow', handleFocusOrShow);

    return () => {
      clearInterval(tick);
      void appStateHandle?.remove().catch(() => {});
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('blur', handleBlurOrHide);
      window.removeEventListener('pagehide', handleBlurOrHide);
      window.removeEventListener('focus', handleFocusOrShow);
      window.removeEventListener('pageshow', handleFocusOrShow);
    };
  }, [
    shouldShowGate,
    phase,
    configuredSeconds,
    effectiveScopeKey,
    inAppFallbackMode,
    isGuestScope,
    failAndResetVerification,
    activate24hPassImmediately,
  ]);

  const handleLaunchSponsorAd = useCallback(() => {
    stopVoiceGuide();
    unlockCommittedRef.current = false;
    const now = Date.now();
    const { launched } = openSponsorAdUrl(sponsorUrl);
    const freshSession: PersistedVerificationSession = {
      clickedAt: now,
      leftAt: null,
      hasLeft: false,
      verified: false,
    };
    sessionRef.current = freshSession;
    savePersistedSession(effectiveScopeKey, freshSession);
    setFailureMessage(null);
    setActivatedStatusText(null);
    setInAppFallbackMode(!launched);
    setSecondsLeft(configuredSeconds);
    setPhase('counting');
  }, [configuredSeconds, effectiveScopeKey, sponsorUrl, stopVoiceGuide]);

  const handleUnlockNow = useCallback(() => {
    if (phase !== 'ready' || secondsLeft > 0) return;
    const currentStatus = getTimedAdGateUnlockStatus(effectiveScopeKey);
    if (currentStatus.isUnlocked) {
      unlockCommittedRef.current = true;
      setUnlockState(currentStatus);
      setActivatedStatusText(null);
      onUnlockedRef.current?.({
        verifiedAt: Math.max(0, currentStatus.unlockUntilMs - 24 * 60 * 60 * 1000),
        expiresAt: currentStatus.unlockUntilMs,
      });
      return;
    }
    activate24hPassImmediately('manual-unlock-confirm');
  }, [phase, secondsLeft, effectiveScopeKey, activate24hPassImmediately]);

  if (!shouldShowGate && !activatedStatusText) {
    return null;
  }

  const isReadyToUnlock = phase === 'ready' && secondsLeft <= 0;
  const isFailed = phase === 'failed';
  const elapsedSeconds =
    phase === 'idle' || phase === 'failed'
      ? 0
      : isReadyToUnlock
        ? configuredSeconds
        : Math.max(0, configuredSeconds - secondsLeft);
  const progressPct = Math.min(
    100,
    Math.max(0, Math.round((elapsedSeconds / configuredSeconds) * 100))
  );

  // SVG circular gauge geometry (clean iPhone-style compact timer ring)
  const ringRadius = 15;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringDashOffset = ringCircumference * (1 - progressPct / 100);

  const audioProgressPct =
    audioDurationSec > 0
      ? Math.min(100, Math.max(0, (audioElapsedSec / audioDurationSec) * 100))
      : 0;

  const formatAudioClock = (sec: number) => {
    const whole = Math.max(0, Math.floor(sec));
    const mins = Math.floor(whole / 60);
    const rem = whole % 60;
    return `${mins}:${rem < 10 ? '0' : ''}${rem}`;
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="anivora-verification-title"
      className="fixed inset-0 z-[260] bg-black/82 flex items-center justify-center p-3.5 sm:p-4 overflow-hidden select-none"
    >
      {/* Uploaded Hindi Verification Explanation MP3 */}
      <audio
        ref={audioElRef}
        src="/media/verification-guide.mp3"
        preload="auto"
        playsInline
        onLoadedMetadata={(e) => {
          const dur = e.currentTarget.duration;
          if (Number.isFinite(dur) && dur > 0) {
            setAudioDurationSec(dur);
          }
        }}
        onTimeUpdate={(e) => {
          setAudioElapsedSec(e.currentTarget.currentTime || 0);
        }}
        onPlay={() => {
          setVoiceAutoBlocked(false);
          setIsVoicePlaying(true);
        }}
        onPause={() => {
          setIsVoicePlaying(false);
        }}
        onEnded={() => {
          setIsVoicePlaying(false);
          setAudioElapsedSec(0);
        }}
        onError={() => {
          mp3FailedRef.current = true;
          setIsVoicePlaying(false);
        }}
      />

      {/* Clean Compact Dark Frosted Glass Card */}
      <div
        className={`anivora-lightleak-glass-card relative z-10 w-full max-w-[388px] sm:max-w-[408px] max-h-[calc(100dvh-1.5rem)] overflow-y-auto no-scrollbar rounded-[26px] p-4 sm:p-5 space-y-3 transition-[border-color] duration-200 ease-out ${
          isReadyToUnlock
            ? 'border-emerald-300/45'
            : isFailed
              ? 'border-rose-300/45'
              : 'border-white/20'
        }`}
      >

        {onDismiss && (
          <button
            type="button"
            onClick={() => {
              stopVoiceGuide();
              onDismiss();
            }}
            aria-label="Close and continue in Guest mode"
            className="absolute top-3 right-3 z-20 w-8 h-8 rounded-full iphone-glass-icon flex items-center justify-center text-white/90 hover:text-white transition active:scale-95 cursor-pointer touch-manipulation"
          >
            <X className="w-3.5 h-3.5" strokeWidth={2.2} />
          </button>
        )}

        {/* Compact Top Brand Lockup */}
        <div className="relative z-10 flex flex-col items-center text-center space-y-1.5">
          <AniVoraEmblem size="xs" />

          <div className="max-w-full text-[10.5px] font-semibold tracking-wide text-white/85 flex items-center justify-center gap-1.5 px-2.5 py-0.5 rounded-full bg-white/[0.07] border border-white/15">
            <span className="text-rose-200 shrink-0">
              {isGuestOneTimeUsedExpired ? 'One-Time Guest Pass Used' : t('timedAdGate.passDuration')}
            </span>
            <span aria-hidden="true" className="text-white/40 shrink-0">·</span>
            <span className="truncate text-white/75">{displayScopeLabel}</span>
          </div>

          <h1
            id="anivora-verification-title"
            className="text-[17px] sm:text-[18px] font-bold text-white tracking-[-0.02em] leading-snug"
          >
            {isGuestOneTimeUsedExpired
              ? 'Device Guest Pass Completed'
              : activatedStatusText
                ? '24-Hour Pass Unlocked!'
                : isReadyToUnlock
                  ? t('timedAdGate.accessReady')
                  : isFailed
                    ? 'Verification Reset'
                    : phase === 'counting'
                      ? inAppFallbackMode
                        ? 'Completing Verification...'
                        : 'Stay on Sponsor Page'
                      : 'Quick Verification Pass'}
          </h1>

          <p className="text-[12px] text-white/75 leading-snug max-w-[320px]">
            {isGuestOneTimeUsedExpired
              ? "This device's one-time guest pass has already been used. Sign in with an email to unlock 24h access."
              : activatedStatusText
                ? activatedStatusText
                : isReadyToUnlock
                  ? `Full ${configuredSeconds}s verified. Tap below to unlock AniVora.`
                  : isFailed
                    ? failureMessage ||
                      `Stay on the sponsor page for the full ${configuredSeconds}s before returning.`
                    : phase === 'counting'
                      ? inAppFallbackMode
                        ? `Completing built-in verification (${secondsLeft}s remaining).`
                        : `Keep sponsor page open for ${secondsLeft}s before returning.`
                      : `Visit the sponsor page for ${configuredSeconds}s to unlock 24h streaming.`}
          </p>
        </div>

        {isGuestOneTimeUsedExpired ? (
          <div className="relative z-10 pt-1 space-y-2">
            {onSwitchToAccountLogin && (
              <button
                type="button"
                onClick={() => {
                  stopVoiceGuide();
                  onSwitchToAccountLogin();
                }}
                className="w-full min-h-[46px] py-2.5 px-5 rounded-xl bg-gradient-to-b from-[#FF3B4D] via-[#E50914] to-[#B91C1C] hover:brightness-110 border border-white/25 text-white font-semibold text-[14px] tracking-tight flex items-center justify-center gap-2 shadow-[0_8px_20px_rgba(0,0,0,0.42),inset_0_1px_0_rgba(255,255,255,0.30)] transform-gpu will-change-transform transition-[transform,filter] duration-150 ease-out active:scale-[0.975] cursor-pointer touch-manipulation whitespace-nowrap"
              >
                <LogIn className="w-4 h-4 shrink-0" />
                <span>Sign In with Email / Google</span>
              </button>
            )}
            {onDismiss && (
              <button
                type="button"
                onClick={() => {
                  stopVoiceGuide();
                  onDismiss();
                }}
                className="w-full min-h-[38px] py-1.5 px-3 rounded-xl iphone-glass-btn text-white/85 hover:text-white text-[12px] font-medium transition cursor-pointer touch-manipulation"
              >
                Continue Browsing
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Compact Single-Line Verification Rows */}
            <div className="relative z-10 space-y-2">
              {/* Row 1: Compact Single-Line Hindi Audio Guide */}
              <button
                type="button"
                onClick={handleToggleVoiceGuide}
                aria-pressed={isVoicePlaying}
                aria-label={isVoicePlaying ? 'Pause Hindi audio guide' : 'Play Hindi audio guide'}
                className={`anivora-lightleak-glass-subcard group relative overflow-hidden w-full min-h-[46px] px-3 py-2 rounded-xl flex items-center justify-between gap-2.5 text-left transition-[transform,border-color] duration-150 ease-out active:scale-[0.985] cursor-pointer touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 ${
                  isVoicePlaying
                    ? 'border-white/40'
                    : 'hover:border-white/30'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  <div
                    className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 border transition-colors duration-150 ease-out ${
                      isVoicePlaying
                        ? 'bg-gradient-to-br from-[#FF3B4D] to-[#E50914] border-white/35 text-white'
                        : 'bg-white/[0.10] border-white/20 text-white group-hover:bg-white/[0.16]'
                    }`}
                  >
                    {isVoicePlaying ? (
                      <Pause className="w-3.5 h-3.5 fill-current" />
                    ) : (
                      <Volume2 className="w-3.5 h-3.5" strokeWidth={2.15} />
                    )}
                  </div>

                  <p className="text-[12.5px] font-semibold text-white tracking-[-0.01em] truncate tabular-nums">
                    {isVoicePlaying
                      ? `Hindi Audio · ${formatAudioClock(audioElapsedSec)} / ${formatAudioClock(audioDurationSec)}`
                      : audioElapsedSec > 0
                        ? `Hindi Audio · Paused ${formatAudioClock(audioElapsedSec)}`
                        : voiceAutoBlocked
                          ? 'Hindi Audio Guide · Tap to play'
                          : 'Hindi Audio Guide'}
                  </p>
                </div>

                <span
                  className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold whitespace-nowrap shrink-0 flex items-center gap-1 transition-colors duration-150 ${
                    isVoicePlaying
                      ? 'bg-white/20 border-white/40 text-white'
                      : 'bg-white/[0.10] border-white/20 text-white group-hover:bg-white/[0.16]'
                  }`}
                >
                  {isVoicePlaying ? (
                    <>
                      <span className="inline-flex items-end gap-[2px] h-3" aria-hidden="true">
                        <span className="w-[2px] h-1.5 bg-white rounded-full animate-bounce motion-reduce:animate-none" />
                        <span className="w-[2px] h-3 bg-white rounded-full animate-bounce [animation-delay:120ms] motion-reduce:animate-none" />
                        <span className="w-[2px] h-1.5 bg-white rounded-full animate-bounce [animation-delay:240ms] motion-reduce:animate-none" />
                      </span>
                      <span>Pause</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-3 h-3 fill-current shrink-0 text-white" />
                      <span>Listen</span>
                    </>
                  )}
                </span>

                {(isVoicePlaying || audioElapsedSec > 0) && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 bottom-0 h-[2px] bg-white/10 overflow-hidden"
                  >
                    <span
                      className="block w-full h-full origin-left bg-[#E50914] transition-transform duration-150 ease-linear"
                      style={{ transform: `scaleX(${audioProgressPct / 100}) translateZ(0)` }}
                    />
                  </span>
                )}
              </button>

              {/* Row 2: Compact Single-Line Sponsor Verification Progress */}
              <div
                className={`anivora-lightleak-glass-subcard relative overflow-hidden w-full min-h-[46px] px-3 py-2 rounded-xl transition-[border-color] duration-150 ease-out ${
                  isReadyToUnlock
                    ? 'border-emerald-300/50'
                    : phase === 'counting' || isFailed
                      ? 'border-white/35'
                      : ''
                }`}
              >
                <div className="flex items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <div
                      className={`relative w-7 h-7 rounded-lg flex items-center justify-center shrink-0 border ${
                        isReadyToUnlock
                          ? 'bg-emerald-500/20 border-emerald-300/45'
                          : 'bg-white/[0.10] border-white/20'
                      }`}
                    >
                      <svg className="w-6 h-6 -rotate-90 transform-gpu" viewBox="0 0 36 36" aria-hidden="true">
                        <circle
                          cx="18"
                          cy="18"
                          r={ringRadius}
                          fill="none"
                          stroke="rgba(255,255,255,0.18)"
                          strokeWidth="2.8"
                        />
                        <circle
                          cx="18"
                          cy="18"
                          r={ringRadius}
                          fill="none"
                          stroke={
                            isReadyToUnlock
                              ? '#34D399'
                              : isFailed
                                ? '#FB7185'
                                : phase === 'counting'
                                  ? '#FFFFFF'
                                  : '#FF3B4D'
                          }
                          strokeWidth="2.8"
                          strokeLinecap="round"
                          strokeDasharray={ringCircumference}
                          strokeDashoffset={ringDashOffset}
                          className="transition-[stroke-dashoffset,stroke] duration-150 ease-linear will-change-[stroke-dashoffset]"
                        />
                      </svg>
                      <div className="absolute inset-0 flex items-center justify-center">
                        {isReadyToUnlock ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-300" />
                        ) : isFailed ? (
                          <AlertTriangle className="w-3 h-3 text-rose-300" />
                        ) : phase === 'counting' ? (
                          <Loader2 className="w-3 h-3 text-white transform-gpu will-change-transform animate-spin" />
                        ) : (
                          <Clock className="w-3 h-3 text-white" strokeWidth={2.2} />
                        )}
                      </div>
                    </div>

                    <p className="text-[12.5px] font-semibold text-white tracking-[-0.01em] truncate">
                      {isReadyToUnlock
                        ? 'Verified · Ready to unlock'
                        : isFailed
                          ? `Timer reset · Stay full ${configuredSeconds}s`
                          : phase === 'counting'
                            ? inAppFallbackMode
                              ? 'Verifying pass automatically...'
                              : 'Stay on sponsor page...'
                            : `Sponsor Visit · Stay ${configuredSeconds}s`}
                    </p>
                  </div>

                  <span
                    className={`font-mono tabular-nums text-[13px] font-bold shrink-0 whitespace-nowrap ${
                      isReadyToUnlock
                        ? 'text-emerald-300'
                        : isFailed
                          ? 'text-rose-300'
                          : 'text-white'
                    }`}
                  >
                    {isReadyToUnlock ? t('timedAdGate.readyBadge') : `${secondsLeft}s`}
                  </span>
                </div>

                <span
                  aria-hidden="true"
                  className="absolute inset-x-0 bottom-0 h-[2.5px] bg-white/[0.10] overflow-hidden"
                >
                  <span
                    className={`block w-full h-full origin-left transition-transform duration-150 ease-linear ${
                      isReadyToUnlock
                        ? 'bg-emerald-400'
                        : isFailed
                          ? 'bg-rose-400/85'
                          : phase === 'counting'
                            ? 'bg-[#E50914]'
                            : 'bg-white/40'
                    }`}
                    style={{ transform: `scaleX(${progressPct / 100}) translateZ(0)` }}
                  />
                </span>
              </div>
            </div>

            {/* Compact Single-Line Sponsor Partner Strip */}
            <div className="relative z-10 pt-2 border-t border-white/10 flex items-center justify-between gap-2 text-left">
              <p className="text-[11px] font-medium text-white/70 truncate">
                {cmsConfig.monetization.homeBannerTitle || 'AniVora Official Streaming Partner'}
              </p>
              <span className="flex items-center gap-1 text-[10.5px] text-emerald-300 font-semibold shrink-0 whitespace-nowrap">
                <ShieldCheck className="w-3 h-3 shrink-0" />
                <span>{t('timedAdGate.verifiedPartner')}</span>
              </span>
            </div>

            {/* Compact Primary Tactile Action Area */}
            <div className="relative z-10 pt-0.5 space-y-1.5">
              {phase === 'idle' || phase === 'failed' ? (
                <>
                  <button
                    type="button"
                    onClick={handleLaunchSponsorAd}
                    className="w-full min-h-[46px] py-2.5 px-5 rounded-xl bg-gradient-to-b from-[#FF3B4D] via-[#E50914] to-[#B91C1C] hover:brightness-110 border border-white/25 text-white font-semibold text-[14px] tracking-tight flex items-center justify-center gap-2 shadow-[0_8px_20px_rgba(0,0,0,0.42),inset_0_1px_0_rgba(255,255,255,0.30)] transform-gpu will-change-transform transition-[transform,filter] duration-150 ease-out active:scale-[0.975] cursor-pointer touch-manipulation whitespace-nowrap"
                  >
                    {isFailed ? (
                      <RotateCcw className="w-4 h-4 shrink-0" />
                    ) : (
                      <ExternalLink className="w-4 h-4 shrink-0" />
                    )}
                    <span>
                      {isFailed
                        ? `Retry Unlock for 24h (${configuredSeconds}s)`
                        : `Unlock for 24h (${configuredSeconds}s)`}
                    </span>
                  </button>
                  {onDismiss ? (
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          stopVoiceGuide();
                          onDismiss();
                        }}
                        className="flex-1 min-h-[36px] py-1.5 px-3 rounded-xl iphone-glass-btn text-white/85 hover:text-white text-[11.5px] font-medium transition cursor-pointer touch-manipulation"
                      >
                        Continue in Guest Mode
                      </button>
                      {onSwitchToAccountLogin && (
                        <button
                          type="button"
                          onClick={() => {
                            stopVoiceGuide();
                            onSwitchToAccountLogin();
                          }}
                          className="min-h-[36px] py-1.5 px-3 rounded-xl iphone-glass-btn text-white/90 hover:text-white text-[11.5px] font-semibold flex items-center gap-1.5 transition cursor-pointer touch-manipulation whitespace-nowrap"
                        >
                          <LogIn className="w-3.5 h-3.5 shrink-0" />
                          <span>Sign In</span>
                        </button>
                      )}
                    </div>
                  ) : onSwitchToAccountLogin ? (
                    <button
                      type="button"
                      onClick={() => {
                        stopVoiceGuide();
                        onSwitchToAccountLogin();
                      }}
                      className="w-full min-h-[34px] py-1 px-3 text-[11.5px] font-medium text-white/75 hover:text-white flex items-center justify-center gap-1.5 transition cursor-pointer touch-manipulation"
                    >
                      <LogIn className="w-3.5 h-3.5 shrink-0" />
                      <span>Sign In / Switch Account</span>
                    </button>
                  ) : null}
                </>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={!isReadyToUnlock}
                    onClick={handleUnlockNow}
                    className={`w-full min-h-[46px] py-2.5 px-5 rounded-xl font-semibold text-[14px] tracking-tight flex items-center justify-center gap-2 transform-gpu will-change-transform transition-[transform,filter] duration-150 ease-out touch-manipulation whitespace-nowrap ${
                      isReadyToUnlock
                        ? 'bg-gradient-to-b from-emerald-300 via-emerald-400 to-emerald-500 hover:brightness-105 text-black border border-white/35 shadow-[0_8px_20px_rgba(0,0,0,0.42),inset_0_1px_0_rgba(255,255,255,0.45)] active:scale-[0.975] cursor-pointer'
                        : 'bg-white/[0.08] border border-white/20 text-white/75 cursor-not-allowed'
                    }`}
                  >
                    {isReadyToUnlock ? (
                      <>
                        <Unlock className="w-4 h-4 shrink-0" />
                        <span>{t('timedAdGate.unlockNowBtn')}</span>
                        <Play className="w-3.5 h-3.5 fill-black shrink-0" />
                      </>
                    ) : (
                      <>
                        <Lock className="w-3.5 h-3.5 text-white/85 shrink-0" />
                        <span className="tabular-nums">
                          {t('timedAdGate.waitButtonPrefix', { sec: secondsLeft })}
                        </span>
                      </>
                    )}
                  </button>

                  {phase === 'counting' && sponsorUrl && !inAppFallbackMode && (
                    <button
                      type="button"
                      onClick={handleLaunchSponsorAd}
                      className="w-full min-h-[34px] text-[11.5px] font-medium text-white/80 hover:text-white flex items-center justify-center gap-1.5 transform-gpu will-change-transform transition-[transform,color] duration-150 active:scale-[0.98] cursor-pointer touch-manipulation"
                    >
                      <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                      <span>Open Sponsor Page Again</span>
                    </button>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};

