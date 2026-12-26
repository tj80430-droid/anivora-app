import { useEffect, useState } from 'react';
import { doc, onSnapshot, setDoc } from 'firebase/firestore';
import { auth, db } from '../firebase';
import {
  ensureVerifiedMasterAdminWriteAccess,
  isVerifiedOwnerEmail,
  resolveFirebaseUserEmail,
  VERIFIED_OWNER_EMAIL,
  VERIFIED_OWNER_UID,
} from './adminAuthService';
import { OFFICIAL_TELEGRAM_LINK } from './cmsConfigService';

export const APP_LOCK_COLLECTION = 'config';
export const APP_LOCK_DOC_ID = 'appLock';
const APP_LOCK_TELEGRAM_CACHE_KEY = 'anivora_app_lock_telegram_url_v1';

export const DEFAULT_APP_LOCK_TITLE = 'Update Available';
export const DEFAULT_APP_LOCK_MESSAGE =
  'A new AniVora update is required to continue streaming. Join our official Telegram channel below to get the latest update immediately.';
export const DEFAULT_APP_LOCK_TELEGRAM_URL = OFFICIAL_TELEGRAM_LINK;

export interface AppLockConfigState {
  enabled: boolean;
  telegramUrl: string;
  title: string;
  message: string;
  updatedAt: string;
  updatedBy?: string;
  loaded: boolean;
}

export function normalizeAppLockTelegramUrl(raw: unknown, fallback = DEFAULT_APP_LOCK_TELEGRAM_URL): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return fallback;
  if (trimmed.startsWith('@')) {
    const handle = trimmed.replace(/^@+/, '').replace(/[^a-zA-Z0-9_]/g, '');
    return handle ? `https://t.me/${handle}` : fallback;
  }
  if (/^https:\/\//i.test(trimmed) || /^tg:\/\//i.test(trimmed)) {
    return trimmed.slice(0, 500);
  }
  if (/^http:\/\//i.test(trimmed)) {
    return `https://${trimmed.slice(7)}`.slice(0, 500);
  }
  if (/^(?:www\.)?(?:t\.me|telegram\.me)\//i.test(trimmed)) {
    return `https://${trimmed.replace(/^www\./i, '')}`.slice(0, 500);
  }
  return fallback;
}

function readCachedTelegramUrl(): string {
  if (typeof window === 'undefined') return DEFAULT_APP_LOCK_TELEGRAM_URL;
  try {
    const cached = localStorage.getItem(APP_LOCK_TELEGRAM_CACHE_KEY);
    return normalizeAppLockTelegramUrl(cached, DEFAULT_APP_LOCK_TELEGRAM_URL);
  } catch {
    return DEFAULT_APP_LOCK_TELEGRAM_URL;
  }
}

function writeCachedTelegramUrl(url: string): void {
  if (typeof window === 'undefined') return;
  try {
    const clean = normalizeAppLockTelegramUrl(url, DEFAULT_APP_LOCK_TELEGRAM_URL);
    localStorage.setItem(APP_LOCK_TELEGRAM_CACHE_KEY, clean);
  } catch {
    // ignore storage errors
  }
}

const DEFAULT_APP_LOCK_STATE: AppLockConfigState = {
  enabled: false,
  telegramUrl: readCachedTelegramUrl(),
  title: DEFAULT_APP_LOCK_TITLE,
  message: DEFAULT_APP_LOCK_MESSAGE,
  updatedAt: '',
  loaded: false,
};

let sharedAppLockState: AppLockConfigState = { ...DEFAULT_APP_LOCK_STATE };
const subscribers = new Set<(state: AppLockConfigState) => void>();
let activeUnsubscribe: (() => void) | null = null;

function emitState(next: AppLockConfigState): void {
  if (
    sharedAppLockState.enabled === next.enabled &&
    sharedAppLockState.telegramUrl === next.telegramUrl &&
    sharedAppLockState.title === next.title &&
    sharedAppLockState.message === next.message &&
    sharedAppLockState.updatedAt === next.updatedAt &&
    sharedAppLockState.loaded === next.loaded
  ) {
    return;
  }
  sharedAppLockState = next;
  if (next.telegramUrl) {
    writeCachedTelegramUrl(next.telegramUrl);
  }
  subscribers.forEach((listener) => {
    try {
      listener(sharedAppLockState);
    } catch {
      // ignore listener errors
    }
  });
}

function ensureAppLockListenerStarted(): void {
  if (activeUnsubscribe) return;
  try {
    const docRef = doc(db, APP_LOCK_COLLECTION, APP_LOCK_DOC_ID);
    activeUnsubscribe = onSnapshot(
      docRef,
      (snap) => {
        if (!snap.exists()) {
          emitState({
            ...sharedAppLockState,
            enabled: false,
            loaded: true,
          });
          return;
        }
        const data = snap.data() as Record<string, unknown> | undefined;
        const isEnabled = typeof data?.enabled === 'boolean' ? data.enabled : false;
        if (snap.metadata.fromCache && isEnabled && !sharedAppLockState.loaded) {
          return;
        }
        const telegramUrl = normalizeAppLockTelegramUrl(
          data?.telegramUrl,
          DEFAULT_APP_LOCK_TELEGRAM_URL
        );
        const title =
          typeof data?.title === 'string' && data.title.trim()
            ? data.title.trim().slice(0, 120)
            : DEFAULT_APP_LOCK_TITLE;
        const message =
          typeof data?.message === 'string' && data.message.trim()
            ? data.message.trim().slice(0, 600)
            : DEFAULT_APP_LOCK_MESSAGE;
        const updatedAt = typeof data?.updatedAt === 'string' ? data.updatedAt : '';
        const updatedBy = typeof data?.updatedBy === 'string' ? data.updatedBy : undefined;

        emitState({
          enabled: isEnabled,
          telegramUrl,
          title,
          message,
          updatedAt,
          updatedBy,
          loaded: true,
        });
      },
      () => {
        // Default strictly to false on listener error so users are never falsely locked out
        emitState({
          ...sharedAppLockState,
          enabled: false,
          loaded: true,
        });
      }
    );
  } catch {
    emitState({
      ...DEFAULT_APP_LOCK_STATE,
      enabled: false,
      loaded: true,
    });
  }
}

export function getAppLockConfigState(): AppLockConfigState {
  ensureAppLockListenerStarted();
  return sharedAppLockState;
}

export function subscribeAppLockConfig(
  listener: (state: AppLockConfigState) => void
): () => void {
  ensureAppLockListenerStarted();
  subscribers.add(listener);
  listener(sharedAppLockState);
  return () => {
    subscribers.delete(listener);
  };
}

export function useAppLockConfig(): AppLockConfigState {
  const [state, setState] = useState<AppLockConfigState>(() => getAppLockConfigState());

  useEffect(() => {
    return subscribeAppLockConfig((next) => {
      setState(next);
    });
  }, []);

  return state;
}

export function isStrictOwnerForAppLock(): boolean {
  const active = auth.currentUser;
  if (!active) return false;
  if (active.uid === VERIFIED_OWNER_UID) return true;
  const email = resolveFirebaseUserEmail(active);
  return isVerifiedOwnerEmail(email);
}

export function isStrictOwnerSessionActive(): boolean {
  const active = auth.currentUser;
  if (!active || active.isAnonymous) return false;
  if (active.uid === VERIFIED_OWNER_UID) return true;
  const email = resolveFirebaseUserEmail(active);
  return Boolean(email && isVerifiedOwnerEmail(email));
}

export async function saveAppLockConfig(params: {
  enabled: boolean;
  telegramUrl?: string;
  title?: string;
  message?: string;
}): Promise<AppLockConfigState> {
  const authCheck = await ensureVerifiedMasterAdminWriteAccess();
  if (!authCheck.ok || !authCheck.user) {
    throw new Error(
      authCheck.message ||
        `Unauthorized: Only ${VERIFIED_OWNER_EMAIL} can control Full App Lock.`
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
      `Unauthorized: Full App Lock can only be modified by ${VERIFIED_OWNER_EMAIL}.`
    );
  }

  const rawTelegram =
    params.telegramUrl !== undefined ? params.telegramUrl.trim() : sharedAppLockState.telegramUrl;
  const normalizedTelegram = normalizeAppLockTelegramUrl(
    rawTelegram,
    DEFAULT_APP_LOCK_TELEGRAM_URL
  );
  if (rawTelegram && !/^(?:https:\/\/|tg:\/\/)/i.test(normalizedTelegram)) {
    throw new Error('Telegram Update URL must be a valid https://t.me/... or tg:// link.');
  }

  const nextEnabled = Boolean(params.enabled);
  const nextTitle =
    params.title !== undefined && params.title.trim()
      ? params.title.trim().slice(0, 120)
      : sharedAppLockState.title || DEFAULT_APP_LOCK_TITLE;
  const nextMessage =
    params.message !== undefined && params.message.trim()
      ? params.message.trim().slice(0, 600)
      : sharedAppLockState.message || DEFAULT_APP_LOCK_MESSAGE;
  const nowIso = new Date().toISOString();
  const updatedBy = (resolvedEmail || VERIFIED_OWNER_EMAIL).slice(0, 160);

  const payload = {
    enabled: nextEnabled,
    telegramUrl: normalizedTelegram,
    title: nextTitle,
    message: nextMessage,
    updatedAt: nowIso,
    updatedBy,
  };

  try {
    await setDoc(doc(db, APP_LOCK_COLLECTION, APP_LOCK_DOC_ID), payload, { merge: true });
  } catch (err: unknown) {
    const code = String((err as { code?: unknown })?.code || '');
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      code === 'permission-denied'
        ? `Permission denied writing config/appLock. Please verify you are signed in as ${VERIFIED_OWNER_EMAIL}.`
        : `Failed to save Full App Lock (${code || 'firestore'}): ${msg}`
    );
  }

  const updated: AppLockConfigState = {
    enabled: nextEnabled,
    telegramUrl: normalizedTelegram,
    title: nextTitle,
    message: nextMessage,
    updatedAt: nowIso,
    updatedBy,
    loaded: true,
  };
  emitState(updated);
  return updated;
}
