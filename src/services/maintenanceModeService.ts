import { useEffect, useState } from 'react';
import { doc, onSnapshot, setDoc } from 'firebase/firestore';
import { auth, db } from '../firebase';
import {
  ensureVerifiedMasterAdminWriteAccess,
  isCurrentUserVerifiedAdmin,
  resolveFirebaseUserEmail,
} from './adminAuthService';

export const MAINTENANCE_COLLECTION = 'app_config';
export const MAINTENANCE_DOC_ID = 'maintenance';

export const MASTER_ADMIN_UID = '03GWUhMW1pOwB1vEJQrxOBrbtNu2';
export const MASTER_ADMIN_EMAIL = 'taniyaop29@gmail.com';

export const DEFAULT_MAINTENANCE_TITLE = 'Updating AniVora';
export const DEFAULT_MAINTENANCE_MESSAGE =
  'AniVora is currently undergoing scheduled maintenance to bring you faster streaming & new releases. Please check back shortly!';
export const DEFAULT_MAINTENANCE_TELEGRAM_URL = 'https://t.me/ANIVORASTREAM';

export interface MaintenanceModeState {
  enabled: boolean;
  title: string;
  message: string;
  telegramUrl: string;
  updatedAt: string;
  updatedBy?: string;
  loaded: boolean;
}

const DEFAULT_MAINTENANCE_STATE: MaintenanceModeState = {
  enabled: false,
  title: DEFAULT_MAINTENANCE_TITLE,
  message: DEFAULT_MAINTENANCE_MESSAGE,
  telegramUrl: DEFAULT_MAINTENANCE_TELEGRAM_URL,
  updatedAt: '',
  loaded: false,
};

let sharedState: MaintenanceModeState = { ...DEFAULT_MAINTENANCE_STATE };
const subscribers = new Set<(state: MaintenanceModeState) => void>();
let activeUnsubscribe: (() => void) | null = null;
let scrubbedLegacyLocalStorage = false;

/**
 * Proactively scrubs any legacy localStorage maintenance flags that previously caused
 * conflicting/flickering maintenance overlays when Firestore Maintenance Mode was OFF.
 */
function scrubLegacyMaintenanceStorageFlags(): void {
  if (scrubbedLegacyLocalStorage || typeof window === 'undefined') return;
  scrubbedLegacyLocalStorage = true;
  try {
    const appStatusRaw = localStorage.getItem('anivora_app_config_status_v1');
    if (appStatusRaw) {
      const parsed = JSON.parse(appStatusRaw);
      if (parsed && typeof parsed === 'object' && parsed.maintenanceMode === true) {
        parsed.maintenanceMode = false;
        localStorage.setItem('anivora_app_config_status_v1', JSON.stringify(parsed));
      }
    }
  } catch {
    // ignore storage errors
  }
  try {
    const cmsRaw = localStorage.getItem('anivora_cms_site_config_v1');
    if (cmsRaw) {
      const parsed = JSON.parse(cmsRaw);
      if (parsed && typeof parsed === 'object' && parsed.maintenance && parsed.maintenance.enabled === true) {
        parsed.maintenance.enabled = false;
        localStorage.setItem('anivora_cms_site_config_v1', JSON.stringify(parsed));
      }
    }
  } catch {
    // ignore storage errors
  }
}

function emitState(next: MaintenanceModeState): void {
  if (
    sharedState.enabled === next.enabled &&
    sharedState.title === next.title &&
    sharedState.message === next.message &&
    sharedState.telegramUrl === next.telegramUrl &&
    sharedState.updatedAt === next.updatedAt &&
    sharedState.loaded === next.loaded
  ) {
    return;
  }
  sharedState = next;
  subscribers.forEach((listener) => {
    try {
      listener(sharedState);
    } catch {
      // ignore listener errors
    }
  });
}

function ensureSingleMaintenanceListenerStarted(): void {
  scrubLegacyMaintenanceStorageFlags();
  if (activeUnsubscribe) return;

  try {
    const docRef = doc(db, MAINTENANCE_COLLECTION, MAINTENANCE_DOC_ID);
    activeUnsubscribe = onSnapshot(
      docRef,
      (snap) => {
        if (!snap.exists()) {
          emitState({
            ...DEFAULT_MAINTENANCE_STATE,
            enabled: false,
            loaded: true,
          });
          return;
        }
        const data = snap.data() as Record<string, unknown> | undefined;
        // Single source of truth: boolean field `enabled` strictly defaulting to false if missing/non-boolean
        const isEnabled = typeof data?.enabled === 'boolean' ? data.enabled : false;
        // Never allow a stale local IndexedDB cache snapshot to flash Maintenance Mode ON before live server confirms
        if (snap.metadata.fromCache && isEnabled && !sharedState.loaded) {
          return;
        }
        const title =
          typeof data?.title === 'string' && data.title.trim()
            ? data.title.trim().slice(0, 120)
            : DEFAULT_MAINTENANCE_TITLE;
        const message =
          typeof data?.message === 'string' && data.message.trim()
            ? data.message.trim().slice(0, 600)
            : typeof data?.maintenanceMessage === 'string' && data.maintenanceMessage.trim()
              ? data.maintenanceMessage.trim().slice(0, 600)
              : DEFAULT_MAINTENANCE_MESSAGE;
        const telegramUrl =
          typeof data?.telegramUrl === 'string' && /^https?:\/\//i.test(data.telegramUrl.trim())
            ? data.telegramUrl.trim().slice(0, 500)
            : DEFAULT_MAINTENANCE_TELEGRAM_URL;
        const updatedAt = typeof data?.updatedAt === 'string' ? data.updatedAt : '';
        const updatedBy = typeof data?.updatedBy === 'string' ? data.updatedBy : undefined;

        emitState({
          enabled: isEnabled,
          title,
          message,
          telegramUrl,
          updatedAt,
          updatedBy,
          loaded: true,
        });
      },
      () => {
        // Default strictly to false on listener error so users are never falsely locked out
        emitState({
          ...sharedState,
          enabled: false,
          loaded: true,
        });
      }
    );
  } catch {
    emitState({
      ...DEFAULT_MAINTENANCE_STATE,
      enabled: false,
      loaded: true,
    });
  }
}

export function getMaintenanceModeState(): MaintenanceModeState {
  ensureSingleMaintenanceListenerStarted();
  return sharedState;
}

export function subscribeMaintenanceMode(
  listener: (state: MaintenanceModeState) => void
): () => void {
  ensureSingleMaintenanceListenerStarted();
  subscribers.add(listener);
  listener(sharedState);
  return () => {
    subscribers.delete(listener);
  };
}

export function useMaintenanceMode(): MaintenanceModeState {
  const [state, setState] = useState<MaintenanceModeState>(() => getMaintenanceModeState());

  useEffect(() => {
    return subscribeMaintenanceMode((next) => {
      setState(next);
    });
  }, []);

  return state;
}

export async function setMaintenanceMode(
  enabled: boolean,
  options?: {
    title?: string;
    message?: string;
    telegramUrl?: string;
    skipAuthCheck?: boolean;
  }
): Promise<MaintenanceModeState> {
  let updatedBy = MASTER_ADMIN_EMAIL;
  if (!options?.skipAuthCheck) {
    const authCheck = await ensureVerifiedMasterAdminWriteAccess();
    if (!authCheck.ok) {
      throw new Error(
        authCheck.message ||
          'Unauthorized: Only the verified Master Admin can change Maintenance Mode.'
      );
    }
    updatedBy = (authCheck.email || authCheck.user?.email || MASTER_ADMIN_EMAIL).slice(0, 160);
  } else {
    const active = auth.currentUser;
    const directEmail = resolveFirebaseUserEmail(active);
    updatedBy = (directEmail || active?.email || MASTER_ADMIN_EMAIL).slice(0, 160);
  }

  const nextEnabled = Boolean(enabled);
  const nextTitle =
    options?.title !== undefined && options.title.trim()
      ? options.title.trim().slice(0, 120)
      : sharedState.title || DEFAULT_MAINTENANCE_TITLE;
  const nextMessage =
    options?.message !== undefined && options.message.trim()
      ? options.message.trim().slice(0, 600)
      : sharedState.message || DEFAULT_MAINTENANCE_MESSAGE;
  const nextTelegramUrl =
    options?.telegramUrl !== undefined && /^https?:\/\//i.test(options.telegramUrl.trim())
      ? options.telegramUrl.trim().slice(0, 500)
      : sharedState.telegramUrl || DEFAULT_MAINTENANCE_TELEGRAM_URL;
  const nowIso = new Date().toISOString();

  const updated: MaintenanceModeState = {
    enabled: nextEnabled,
    title: nextTitle,
    message: nextMessage,
    telegramUrl: nextTelegramUrl,
    updatedAt: nowIso,
    updatedBy,
    loaded: true,
  };

  // Immediate local emission + localStorage sync so UI updates with 0 lag
  emitState(updated);
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem('anivora_maintenance_mode_v2', JSON.stringify(updated));
    } catch {
      // ignore storage quota errors
    }
  }

  try {
    await setDoc(
      doc(db, MAINTENANCE_COLLECTION, MAINTENANCE_DOC_ID),
      {
        enabled: nextEnabled,
        title: nextTitle,
        message: nextMessage,
        maintenanceMessage: nextMessage,
        telegramUrl: nextTelegramUrl,
        updatedAt: nowIso,
        updatedBy,
      },
      { merge: true }
    );
  } catch (err) {
    console.warn('[MaintenanceMode] Firestore write notice (persisted locally):', err);
  }

  return updated;
}

/**
 * Absolute Master Admin bypass check for Maintenance Mode.
 * Checks Firebase Auth user, profile, and persisted Master Admin identity hint during initial auth hydration
 * so the Master Admin NEVER sees the "Updating AniVora" lock screen even for a split second.
 */
export function isMasterAdminBypassActive(params: {
  isMasterAdmin: boolean;
  firebaseUser?: { uid?: string | null; email?: string | null } | null;
  userProfile?: { uid?: string | null; email?: string | null } | null;
  firebaseAuthReady: boolean;
}): boolean {
  try {
    const profileUid = String(params.userProfile?.uid || '').trim();
    const profileEmail = String(params.userProfile?.email || '').trim().toLowerCase();
    if (profileUid.startsWith('guest_') || (profileEmail && profileEmail !== MASTER_ADMIN_EMAIL)) {
      return false;
    }

    const activeUser = auth.currentUser;
    if (activeUser) {
      if (activeUser.isAnonymous) return false;
      const activeEmail = resolveFirebaseUserEmail(activeUser);
      if (activeEmail !== MASTER_ADMIN_EMAIL) {
        return false;
      }
      if (params.firebaseUser && params.firebaseUser.uid && params.firebaseUser.uid !== activeUser.uid) {
        return false;
      }
      return isCurrentUserVerifiedAdmin(activeUser);
    }

    return false;
  } catch {
    return false;
  }
}
