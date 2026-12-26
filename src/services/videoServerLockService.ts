import { useEffect, useState } from 'react';
import { doc, onSnapshot, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import {
  ensureVerifiedMasterAdminWriteAccess,
  isVerifiedOwnerEmail,
  resolveFirebaseUserEmail,
  VERIFIED_OWNER_EMAIL,
  VERIFIED_OWNER_UID,
} from './adminAuthService';
import { isStrictOwnerSessionActive } from './appLockService';

export const VIDEO_SERVER_LOCK_COLLECTION = 'app_config';
export const VIDEO_SERVER_LOCK_DOC_ID = 'video_server_lock';
const VIDEO_SERVER_LOCK_CACHE_KEY = 'anivora_video_server_lock_v1';
export const VIDEO_SERVER_LOCK_UPDATED_EVENT = 'anivora-video-server-lock-updated';

export const DEFAULT_VIDEO_SERVER_LOCK_REASON =
  'AniVora Video Server Lock is active: raw stream URLs, server hostnames, server switching, and custom server overrides are locked for security.';

export interface VideoServerLockState {
  /** Default true (ON / LOCKED) so servers stay protected until Master Admin unlocks */
  locked: boolean;
  hideRawStreamUrls: boolean;
  lockServerSwitcher: boolean;
  lockCustomServers: boolean;
  lockReason: string;
  updatedAt: string;
  updatedBy?: string;
  loaded: boolean;
}

const DEFAULT_VIDEO_SERVER_LOCK_STATE: VideoServerLockState = {
  locked: true,
  hideRawStreamUrls: true,
  lockServerSwitcher: true,
  lockCustomServers: true,
  lockReason: DEFAULT_VIDEO_SERVER_LOCK_REASON,
  updatedAt: '',
  updatedBy: 'system',
  loaded: false,
};

function readCachedLockState(): VideoServerLockState {
  if (typeof window === 'undefined') return { ...DEFAULT_VIDEO_SERVER_LOCK_STATE };
  try {
    const raw = localStorage.getItem(VIDEO_SERVER_LOCK_CACHE_KEY);
    if (!raw) return { ...DEFAULT_VIDEO_SERVER_LOCK_STATE };
    const parsed = JSON.parse(raw) as Partial<VideoServerLockState>;
    const locked = typeof parsed?.locked === 'boolean' ? parsed.locked : true;
    return {
      locked,
      hideRawStreamUrls: typeof parsed?.hideRawStreamUrls === 'boolean' ? parsed.hideRawStreamUrls : locked,
      lockServerSwitcher: typeof parsed?.lockServerSwitcher === 'boolean' ? parsed.lockServerSwitcher : locked,
      lockCustomServers: typeof parsed?.lockCustomServers === 'boolean' ? parsed.lockCustomServers : locked,
      lockReason:
        typeof parsed?.lockReason === 'string' && parsed.lockReason.trim()
          ? parsed.lockReason.trim().slice(0, 300)
          : DEFAULT_VIDEO_SERVER_LOCK_REASON,
      updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : '',
      updatedBy: typeof parsed?.updatedBy === 'string' ? parsed.updatedBy : undefined,
      loaded: false,
    };
  } catch {
    return { ...DEFAULT_VIDEO_SERVER_LOCK_STATE };
  }
}

function writeCachedLockState(state: VideoServerLockState): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(
      VIDEO_SERVER_LOCK_CACHE_KEY,
      JSON.stringify({
        locked: state.locked,
        hideRawStreamUrls: state.hideRawStreamUrls,
        lockServerSwitcher: state.lockServerSwitcher,
        lockCustomServers: state.lockCustomServers,
        lockReason: state.lockReason,
        updatedAt: state.updatedAt,
        updatedBy: state.updatedBy,
      })
    );
  } catch {
    // ignore storage errors
  }
}

let sharedLockState: VideoServerLockState = readCachedLockState();
const subscribers = new Set<(state: VideoServerLockState) => void>();
let activeUnsubscribe: (() => void) | null = null;

function emitLockState(next: VideoServerLockState): void {
  if (
    sharedLockState.locked === next.locked &&
    sharedLockState.hideRawStreamUrls === next.hideRawStreamUrls &&
    sharedLockState.lockServerSwitcher === next.lockServerSwitcher &&
    sharedLockState.lockCustomServers === next.lockCustomServers &&
    sharedLockState.lockReason === next.lockReason &&
    sharedLockState.updatedAt === next.updatedAt &&
    sharedLockState.loaded === next.loaded
  ) {
    return;
  }
  sharedLockState = next;
  writeCachedLockState(next);
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent(VIDEO_SERVER_LOCK_UPDATED_EVENT, { detail: next }));
    } catch {
      // ignore
    }
  }
  subscribers.forEach((listener) => {
    try {
      listener(sharedLockState);
    } catch {
      // ignore subscriber errors
    }
  });
}

function ensureVideoServerLockListenerStarted(): void {
  if (activeUnsubscribe || typeof window === 'undefined') return;
  try {
    const docRef = doc(db, VIDEO_SERVER_LOCK_COLLECTION, VIDEO_SERVER_LOCK_DOC_ID);
    activeUnsubscribe = onSnapshot(
      docRef,
      (snap) => {
        if (!snap.exists()) {
          // Strict default: ON / LOCKED when document has not been explicitly unlocked yet
          emitLockState({
            ...DEFAULT_VIDEO_SERVER_LOCK_STATE,
            locked: true,
            hideRawStreamUrls: true,
            lockServerSwitcher: true,
            lockCustomServers: true,
            loaded: true,
          });
          return;
        }
        const data = snap.data() as Record<string, unknown> | undefined;
        const locked = typeof data?.locked === 'boolean' ? data.locked : true;
        emitLockState({
          locked,
          hideRawStreamUrls:
            typeof data?.hideRawStreamUrls === 'boolean' ? data.hideRawStreamUrls : locked,
          lockServerSwitcher:
            typeof data?.lockServerSwitcher === 'boolean' ? data.lockServerSwitcher : locked,
          lockCustomServers:
            typeof data?.lockCustomServers === 'boolean' ? data.lockCustomServers : locked,
          lockReason:
            typeof data?.lockReason === 'string' && data.lockReason.trim()
              ? data.lockReason.trim().slice(0, 300)
              : DEFAULT_VIDEO_SERVER_LOCK_REASON,
          updatedAt: typeof data?.updatedAt === 'string' ? data.updatedAt : '',
          updatedBy: typeof data?.updatedBy === 'string' ? data.updatedBy : undefined,
          loaded: true,
        });
      },
      () => {
        // On listener error, remain safely locked
        emitLockState({
          ...sharedLockState,
          locked: true,
          hideRawStreamUrls: true,
          lockServerSwitcher: true,
          lockCustomServers: true,
          loaded: true,
        });
      }
    );
  } catch {
    emitLockState({
      ...DEFAULT_VIDEO_SERVER_LOCK_STATE,
      locked: true,
      loaded: true,
    });
  }
}

export function getVideoServerLockState(): VideoServerLockState {
  ensureVideoServerLockListenerStarted();
  return sharedLockState;
}

export function subscribeVideoServerLock(
  listener: (state: VideoServerLockState) => void
): () => void {
  ensureVideoServerLockListenerStarted();
  subscribers.add(listener);
  listener(sharedLockState);
  return () => {
    subscribers.delete(listener);
  };
}

export function useVideoServerLock(): VideoServerLockState {
  const [state, setState] = useState<VideoServerLockState>(() => getVideoServerLockState());

  useEffect(() => {
    return subscribeVideoServerLock((next) => {
      setState(next);
    });
  }, []);

  return state;
}

/**
 * Returns true when non-admin client UI/helpers must hide raw video server URLs,
 * hostnames, custom server settings, and server-switcher controls.
 * Master Admin (`taniyaop29@gmail.com`) retains full diagnostic visibility.
 */
export function isVideoServerLockedForClient(state: VideoServerLockState = getVideoServerLockState()): boolean {
  if (!state.locked) return false;
  return !isStrictOwnerSessionActive();
}

/**
 * Redacts raw upstream URLs / hosts from error text or UI copy when Video Server Lock is active.
 */
export function redactServerDetailsIfLocked(text?: string | null): string {
  const raw = String(text || '').trim();
  if (!raw) return '';
  if (!isVideoServerLockedForClient()) return raw;
  return raw
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[protected-stream]')
    .replace(
      /\b(?:embed\.|www\.)?(?:vidrift\.in|vidnest\.fun|viduki\.net|vidrock\.net|vidprime\.top|archive\.org)\b/gi,
      'AniVora Stream Server'
    );
}

export async function saveVideoServerLockConfig(params: {
  locked: boolean;
  hideRawStreamUrls?: boolean;
  lockServerSwitcher?: boolean;
  lockCustomServers?: boolean;
  lockReason?: string;
}): Promise<VideoServerLockState> {
  const authCheck = await ensureVerifiedMasterAdminWriteAccess();
  if (!authCheck.ok || !authCheck.user) {
    throw new Error(
      authCheck.message ||
        `Unauthorized: Only ${VERIFIED_OWNER_EMAIL} can control Video Server Lock.`
    );
  }

  const resolvedEmail = (
    authCheck.email ||
    resolveFirebaseUserEmail(authCheck.user) ||
    ''
  )
    .trim()
    .toLowerCase();

  if (
    authCheck.user.uid !== VERIFIED_OWNER_UID &&
    !isVerifiedOwnerEmail(resolvedEmail)
  ) {
    throw new Error(
      `Unauthorized: Video Server Lock can only be modified by ${VERIFIED_OWNER_EMAIL}.`
    );
  }

  const locked = Boolean(params.locked);
  const hideRawStreamUrls =
    typeof params.hideRawStreamUrls === 'boolean' ? params.hideRawStreamUrls : locked;
  const lockServerSwitcher =
    typeof params.lockServerSwitcher === 'boolean' ? params.lockServerSwitcher : locked;
  const lockCustomServers =
    typeof params.lockCustomServers === 'boolean' ? params.lockCustomServers : locked;
  const lockReason =
    typeof params.lockReason === 'string' && params.lockReason.trim()
      ? params.lockReason.trim().slice(0, 300)
      : sharedLockState.lockReason || DEFAULT_VIDEO_SERVER_LOCK_REASON;
  const updatedAt = new Date().toISOString();
  const updatedBy = (resolvedEmail || VERIFIED_OWNER_EMAIL).slice(0, 160);

  const payload = {
    locked,
    hideRawStreamUrls,
    lockServerSwitcher,
    lockCustomServers,
    lockReason,
    updatedAt,
    updatedBy,
  };

  try {
    await setDoc(doc(db, VIDEO_SERVER_LOCK_COLLECTION, VIDEO_SERVER_LOCK_DOC_ID), payload, {
      merge: true,
    });
  } catch (err: unknown) {
    const code = String((err as { code?: unknown })?.code || '');
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      code === 'permission-denied'
        ? `Permission denied writing app_config/video_server_lock. Please sign in as ${VERIFIED_OWNER_EMAIL}.`
        : `Failed to save Video Server Lock (${code || 'firestore'}): ${msg}`
    );
  }

  const nextState: VideoServerLockState = {
    ...payload,
    loaded: true,
  };
  emitLockState(nextState);
  return nextState;
}
