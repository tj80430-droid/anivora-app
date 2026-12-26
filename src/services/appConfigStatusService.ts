import { useEffect, useState } from 'react';
import { doc, getDoc, onSnapshot, setDoc } from 'firebase/firestore';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { auth, db } from '../firebase';
import { ensureVerifiedMasterAdminWriteAccess } from './adminAuthService';
import { setMaintenanceMode } from './maintenanceModeService';

export const APP_CONFIG_COLLECTION = 'appConfig';
export const APP_CONFIG_STATUS_DOC_ID = 'status';
const LOCAL_CACHE_KEY = 'anivora_app_config_status_v1';

// Matches android/app/build.gradle (versionCode 13 / versionName "3.6.0")
export const CURRENT_APP_VERSION_CODE = 13;
export const CURRENT_APP_VERSION_NAME = '3.6.0';

export const DEFAULT_MAINTENANCE_MESSAGE =
  'AniVora is receiving live streaming & catalog upgrades right now. Please check back in a few minutes.';

export interface AppConfigStatus {
  maintenanceMode: boolean;
  maintenanceMessage: string;
  minVersionCode: number;
  latestVersion: string;
  updateUrl: string;
  forceUpdate: boolean;
  updatedAt?: string;
  updatedBy?: string;
}

export interface InstalledAppVersionInfo {
  versionCode: number;
  versionName: string;
  isNative: boolean;
}

export const DEFAULT_APP_CONFIG_STATUS: AppConfigStatus = {
  maintenanceMode: false,
  maintenanceMessage: DEFAULT_MAINTENANCE_MESSAGE,
  minVersionCode: CURRENT_APP_VERSION_CODE,
  latestVersion: CURRENT_APP_VERSION_NAME,
  updateUrl: '',
  forceUpdate: false,
};

enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  };
}

function buildFirestoreErrorInfo(
  error: unknown,
  operationType: OperationType,
  path: string | null
): FirestoreErrorInfo {
  return {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL,
        })) || [],
    },
    operationType,
    path,
  };
}

function isTransientWatchStreamError(error: unknown): boolean {
  const code = String((error as { code?: unknown })?.code ?? '').toLowerCase();
  const message = String(error instanceof Error ? error.message : error ?? '').toLowerCase();
  return (
    message.includes('target id already exists') ||
    code === 'already-exists' ||
    code === 'unavailable' ||
    code === 'cancelled' ||
    message.includes('the client is offline')
  );
}

function logFirestoreError(error: unknown, operationType: OperationType, path: string | null): FirestoreErrorInfo {
  return buildFirestoreErrorInfo(error, operationType, path);
}

export function sanitizeAppConfigStatus(raw: Partial<AppConfigStatus> | null | undefined): AppConfigStatus {
  const parsedMinCode = Number(raw?.minVersionCode);
  const safeMinCode = Number.isFinite(parsedMinCode)
    ? Math.max(0, Math.min(999999, Math.floor(parsedMinCode)))
    : DEFAULT_APP_CONFIG_STATUS.minVersionCode;

  const rawLatest = typeof raw?.latestVersion === 'string' ? raw.latestVersion.trim() : '';
  const safeLatest = (rawLatest || DEFAULT_APP_CONFIG_STATUS.latestVersion).slice(0, 40);

  const rawMsg = typeof raw?.maintenanceMessage === 'string' ? raw.maintenanceMessage.trim() : '';
  const safeMsg = rawMsg.slice(0, 600);

  const rawUrl = typeof raw?.updateUrl === 'string' ? raw.updateUrl.trim() : '';
  const safeUrl =
    rawUrl && /^https:\/\//i.test(rawUrl) ? rawUrl.slice(0, 1000) : '';

  const sanitized: AppConfigStatus = {
    maintenanceMode: Boolean(raw?.maintenanceMode),
    maintenanceMessage: safeMsg,
    minVersionCode: safeMinCode,
    latestVersion: safeLatest,
    updateUrl: safeUrl,
    forceUpdate: Boolean(raw?.forceUpdate),
  };

  if (typeof raw?.updatedAt === 'string' && raw.updatedAt.trim()) {
    sanitized.updatedAt = raw.updatedAt.trim().slice(0, 64);
  }
  if (typeof raw?.updatedBy === 'string' && raw.updatedBy.trim()) {
    sanitized.updatedBy = raw.updatedBy.trim().slice(0, 160);
  }

  return sanitized;
}

export function readCachedAppConfigStatus(): AppConfigStatus {
  if (typeof window === 'undefined') return DEFAULT_APP_CONFIG_STATUS;
  try {
    const raw = localStorage.getItem(LOCAL_CACHE_KEY);
    if (!raw) return DEFAULT_APP_CONFIG_STATUS;
    const parsed = JSON.parse(raw) as Partial<AppConfigStatus>;
    // Never read maintenanceMode or forceUpdate triggers from localStorage; live Firestore is the single source of truth
    return sanitizeAppConfigStatus({
      ...parsed,
      maintenanceMode: false,
      forceUpdate: false,
      minVersionCode: CURRENT_APP_VERSION_CODE,
    });
  } catch {
    return DEFAULT_APP_CONFIG_STATUS;
  }
}

function writeCachedAppConfigStatus(status: AppConfigStatus): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(LOCAL_CACHE_KEY, JSON.stringify(status));
  } catch {
    // ignore storage quota errors
  }
}

let cachedInstalledVersion: InstalledAppVersionInfo | null = null;

export async function getInstalledAppVersionInfo(): Promise<InstalledAppVersionInfo> {
  if (cachedInstalledVersion) return cachedInstalledVersion;

  const fallback: InstalledAppVersionInfo = {
    versionCode: CURRENT_APP_VERSION_CODE,
    versionName: CURRENT_APP_VERSION_NAME,
    isNative: false,
  };

  try {
    if (Capacitor.isNativePlatform()) {
      const info = await CapacitorApp.getInfo();
      const parsedCode = Number.parseInt(String(info?.build ?? ''), 10);
      const versionCode =
        Number.isFinite(parsedCode) && parsedCode > 0 ? parsedCode : CURRENT_APP_VERSION_CODE;
      const versionName =
        typeof info?.version === 'string' && info.version.trim()
          ? info.version.trim()
          : CURRENT_APP_VERSION_NAME;

      cachedInstalledVersion = {
        versionCode,
        versionName,
        isNative: true,
      };
      return cachedInstalledVersion;
    }
  } catch {
    // fallback cleanly on web preview or unavailable plugin
  }

  cachedInstalledVersion = fallback;
  return fallback;
}

// ---------------------------------------------------------------------------
// Single shared module-level store for appConfig/status
// Prevents duplicate Firestore Watch target allocations ("Target ID already exists")
// when multiple components (App, AdminDashboard, AdminPanel) call useAppConfigStatus().
// ---------------------------------------------------------------------------
type StatusSubscriber = (
  status: AppConfigStatus,
  meta: { exists: boolean; fromServer: boolean; loaded: boolean }
) => void;

let sharedStatus: AppConfigStatus | null = null;
let sharedDocExists = false;
let sharedFromServer = false;
let sharedLoaded = false;
let sharedStoreStarted = false;
let sharedUnsubFirestore: (() => void) | null = null;
let sharedFallbackPollTimer: ReturnType<typeof setInterval> | null = null;
const statusSubscribers = new Set<StatusSubscriber>();

function broadcastStatus(
  next: AppConfigStatus,
  meta: { exists: boolean; fromServer: boolean; loaded: boolean },
  persist = true
): void {
  sharedStatus = next;
  sharedDocExists = meta.exists;
  sharedFromServer = meta.fromServer;
  sharedLoaded = meta.loaded;
  if (persist) {
    writeCachedAppConfigStatus(next);
  }
  statusSubscribers.forEach((listener) => {
    try {
      listener(next, meta);
    } catch {
      // isolate subscriber errors
    }
  });
}

async function hydrateAppConfigViaGetDoc(silentOnTransient = true): Promise<AppConfigStatus> {
  const path = `${APP_CONFIG_COLLECTION}/${APP_CONFIG_STATUS_DOC_ID}`;
  try {
    const snap = await getDoc(doc(db, APP_CONFIG_COLLECTION, APP_CONFIG_STATUS_DOC_ID));
    if (!snap.exists()) {
      const fallback = DEFAULT_APP_CONFIG_STATUS;
      broadcastStatus(fallback, { exists: false, fromServer: !snap.metadata.fromCache, loaded: true });
      return fallback;
    }
    const next = sanitizeAppConfigStatus({
      ...(snap.data() as Partial<AppConfigStatus>),
      maintenanceMode: false,
    });
    // Never allow a stale offline cache snapshot to flash Force Update ON before live server confirms
    if (snap.metadata.fromCache && next.forceUpdate && !sharedLoaded) {
      return DEFAULT_APP_CONFIG_STATUS;
    }
    broadcastStatus(next, { exists: true, fromServer: !snap.metadata.fromCache, loaded: true });
    return next;
  } catch (err) {
    if (!silentOnTransient || !isTransientWatchStreamError(err)) {
      logFirestoreError(err, OperationType.GET, path);
    }
    const safeFallback = sanitizeAppConfigStatus({
      ...(sharedStatus ?? DEFAULT_APP_CONFIG_STATUS),
      maintenanceMode: false,
      forceUpdate: false,
      minVersionCode: CURRENT_APP_VERSION_CODE,
    });
    broadcastStatus(safeFallback, { exists: sharedDocExists, fromServer: false, loaded: true }, false);
    return safeFallback;
  }
}

function startFallbackPolling(): void {
  if (sharedFallbackPollTimer || typeof window === 'undefined') return;
  sharedFallbackPollTimer = setInterval(() => {
    if (
      typeof document !== 'undefined' &&
      (document.hidden || document.documentElement.dataset.anivoraPlayerOpen === 'true')
    ) {
      return;
    }
    void hydrateAppConfigViaGetDoc(true);
  }, 45000);
}

function attachSharedFirestoreListener(): void {
  if (sharedUnsubFirestore) return;
  const path = `${APP_CONFIG_COLLECTION}/${APP_CONFIG_STATUS_DOC_ID}`;
  const docRef = doc(db, APP_CONFIG_COLLECTION, APP_CONFIG_STATUS_DOC_ID);

  sharedUnsubFirestore = onSnapshot(
    docRef,
    (snap) => {
      if (sharedFallbackPollTimer) {
        clearInterval(sharedFallbackPollTimer);
        sharedFallbackPollTimer = null;
      }
      if (!snap.exists()) {
        broadcastStatus(DEFAULT_APP_CONFIG_STATUS, {
          exists: false,
          fromServer: !snap.metadata.fromCache,
          loaded: true,
        });
        return;
      }
      const next = sanitizeAppConfigStatus({
        ...(snap.data() as Partial<AppConfigStatus>),
        // Maintenance Mode is managed strictly by app_config/maintenance (maintenanceModeService)
        maintenanceMode: false,
      });
      // Never allow a stale IndexedDB cache snapshot to flash Force Update ON before live server confirms
      if (snap.metadata.fromCache && next.forceUpdate && !sharedLoaded) {
        return;
      }
      broadcastStatus(next, {
        exists: true,
        fromServer: !snap.metadata.fromCache,
        loaded: true,
      });
    },
    (err) => {
      if (sharedUnsubFirestore) {
        try {
          sharedUnsubFirestore();
        } catch {
          // ignore
        }
        sharedUnsubFirestore = null;
      }

      if (isTransientWatchStreamError(err)) {
        void hydrateAppConfigViaGetDoc(true);
        startFallbackPolling();
        return;
      }

      logFirestoreError(err, OperationType.GET, path);
      const safeFallback = sanitizeAppConfigStatus({
        ...(sharedStatus ?? DEFAULT_APP_CONFIG_STATUS),
        maintenanceMode: false,
        forceUpdate: false,
        minVersionCode: CURRENT_APP_VERSION_CODE,
      });
      broadcastStatus(safeFallback, { exists: sharedDocExists, fromServer: false, loaded: true }, false);
    }
  );
}

function ensureSharedStoreStarted(): void {
  if (sharedStatus === null) {
    sharedStatus = readCachedAppConfigStatus();
  }
  if (sharedStoreStarted || typeof window === 'undefined') return;
  sharedStoreStarted = true;

  // Immediate one-shot read + single shared real-time listener for the whole app
  void hydrateAppConfigViaGetDoc(true);
  attachSharedFirestoreListener();

  window.addEventListener('anivora-app-config-status-updated', (e: Event) => {
    const detail = (e as CustomEvent<AppConfigStatus>).detail;
    if (detail) {
      broadcastStatus(
        sanitizeAppConfigStatus(detail),
        { exists: true, fromServer: true, loaded: true },
        true
      );
    }
  });

  window.addEventListener('storage', (e: StorageEvent) => {
    if (e.key === LOCAL_CACHE_KEY && e.newValue) {
      try {
        const parsed = sanitizeAppConfigStatus(JSON.parse(e.newValue) as Partial<AppConfigStatus>);
        broadcastStatus(parsed, { exists: true, fromServer: false, loaded: true }, false);
      } catch {
        // ignore malformed storage
      }
    }
  });
}

export async function fetchAppConfigStatus(): Promise<AppConfigStatus> {
  return hydrateAppConfigViaGetDoc(false);
}

export function subscribeAppConfigStatus(
  onUpdate: (status: AppConfigStatus, meta: { exists: boolean; fromServer: boolean }) => void
): () => void {
  ensureSharedStoreStarted();

  const wrapped: StatusSubscriber = (next, meta) => {
    onUpdate(next, { exists: meta.exists, fromServer: meta.fromServer });
  };
  statusSubscribers.add(wrapped);

  if (sharedLoaded && sharedStatus) {
    wrapped(sharedStatus, {
      exists: sharedDocExists,
      fromServer: sharedFromServer,
      loaded: true,
    });
  }

  return () => {
    statusSubscribers.delete(wrapped);
  };
}

export async function saveAppConfigStatus(input: {
  maintenanceMode: boolean;
  maintenanceMessage: string;
  minVersionCode: number;
  latestVersion: string;
  updateUrl: string;
  forceUpdate: boolean;
}): Promise<AppConfigStatus> {
  const path = `${APP_CONFIG_COLLECTION}/${APP_CONFIG_STATUS_DOC_ID}`;
  const rawUrl = (input.updateUrl || '').trim();
  if (rawUrl && !/^https:\/\//i.test(rawUrl)) {
    throw new Error('Update Download URL must start with https:// (or be left empty).');
  }

  const authCheck = await ensureVerifiedMasterAdminWriteAccess();
  if (!authCheck.ok) {
    throw new Error(
      authCheck.message ||
        'Unauthorized: Only the verified Master Admin can update App Control Settings.'
    );
  }

  const sanitized = sanitizeAppConfigStatus({
    ...sharedStatus,
    ...input,
    updatedAt: new Date().toISOString(),
    updatedBy: (authCheck.email || authCheck.user?.email || 'admin').slice(0, 160),
  });

  // Immediate cache write + broadcast for zero-latency UI toggle
  writeCachedAppConfigStatus(sanitized);
  broadcastStatus(
    { ...sanitized, maintenanceMode: false },
    { exists: true, fromServer: true, loaded: true },
    true
  );

  const payload: Record<string, unknown> = {
    maintenanceMode: sanitized.maintenanceMode,
    maintenanceMessage: sanitized.maintenanceMessage,
    minVersionCode: sanitized.minVersionCode,
    latestVersion: sanitized.latestVersion,
    updateUrl: sanitized.updateUrl,
    forceUpdate: sanitized.forceUpdate,
    updatedAt: sanitized.updatedAt || new Date().toISOString(),
    updatedBy: sanitized.updatedBy || 'admin',
  };

  try {
    // Write single source of truth for Maintenance Mode (`app_config/maintenance`) + version gate (`appConfig/status`)
    await Promise.all([
      setMaintenanceMode(sanitized.maintenanceMode, {
        message: sanitized.maintenanceMessage,
        skipAuthCheck: true,
      }),
      setDoc(doc(db, APP_CONFIG_COLLECTION, APP_CONFIG_STATUS_DOC_ID), payload),
    ]);
  } catch (err) {
    console.warn('[AppConfigStatus] Firestore sync notice (persisted in local state):', err);
  }

  return sanitized;
}

export function useAppConfigStatus() {
  const [status, setStatus] = useState<AppConfigStatus>(() => sharedStatus ?? readCachedAppConfigStatus());
  const [loaded, setLoaded] = useState<boolean>(sharedLoaded);
  const [docExists, setDocExists] = useState<boolean>(sharedDocExists);
  const [installedVersionLoaded, setInstalledVersionLoaded] = useState<boolean>(
    () => Boolean(cachedInstalledVersion) || !Capacitor.isNativePlatform()
  );
  const [installedVersion, setInstalledVersion] = useState<InstalledAppVersionInfo>(
    () =>
      cachedInstalledVersion ?? {
        versionCode: CURRENT_APP_VERSION_CODE,
        versionName: CURRENT_APP_VERSION_NAME,
        isNative: false,
      }
  );

  useEffect(() => {
    let active = true;
    void getInstalledAppVersionInfo().then((info) => {
      if (active) {
        setInstalledVersion(info);
        setInstalledVersionLoaded(true);
      }
    });

    const unsub = subscribeAppConfigStatus((next, meta) => {
      if (!active) return;
      setStatus(next);
      setDocExists(meta.exists);
      setLoaded(true);
    });

    return () => {
      active = false;
      unsub();
    };
  }, []);

  return {
    status,
    loaded: loaded && installedVersionLoaded,
    docExists,
    installedVersion,
  };
}
