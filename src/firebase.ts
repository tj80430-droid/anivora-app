import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  browserLocalPersistence,
  setPersistence,
  GoogleAuthProvider,
  Auth,
} from 'firebase/auth';
import {
  initializeFirestore,
  getFirestore,
  memoryLocalCache,
  setLogLevel,
  doc,
  getDoc,
  getDocFromCache,
  getDocFromServer,
  type Firestore,
} from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import firebaseConfig from '../firebase-applet-config.json';

// Silence noisy internal @firebase/firestore WebChannel transport retry logs in iframe/proxy environments
try {
  setLogLevel('silent');
} catch {
  // ignore
}

// Clear any stale legacy Firestore IndexedDB caches once per install (avoids slow cold-boot I/O in APK/WebView)
const FIRESTORE_IDB_PURGED_FLAG = 'anivora_firestore_idb_purged_v2';

function purgeLegacyFirestoreIndexedDb(): void {
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') return;
  try {
    if (localStorage.getItem(FIRESTORE_IDB_PURGED_FLAG) === '1') return;
    localStorage.setItem(FIRESTORE_IDB_PURGED_FLAG, '1');
  } catch {
    // ignore storage access errors
  }
  try {
    const idbAny = indexedDB as IDBFactory & {
      databases?: () => Promise<Array<{ name?: string }>>;
    };
    if (typeof idbAny.databases !== 'function') return;
    void idbAny
      .databases()
      .then((dbs) => {
        for (const entry of dbs) {
          const name = entry?.name;
          if (name && name.startsWith('firestore')) {
            try {
              indexedDB.deleteDatabase(name);
            } catch {
              // ignore individual database delete errors
            }
          }
        }
      })
      .catch(() => {});
  } catch {
    // ignore
  }
}

purgeLegacyFirestoreIndexedDb();

const app = !getApps().length ? initializeApp(firebaseConfig) : getApp();
const primaryDbId =
  firebaseConfig.firestoreDatabaseId || 'ai-studio-41d5c416-3e4b-46ea-8a0b-128ccca75847';

function createResilientFirestore(): Firestore {
  // Auto-detect long-polling with in-memory local cache so iframe/proxy/mobile networks
  // use fast WebChannel when available and seamlessly fall back to long-polling when blocked.
  try {
    return initializeFirestore(
      app,
      {
        experimentalAutoDetectLongPolling: true,
        ignoreUndefinedProperties: true,
        localCache: memoryLocalCache(),
      },
      primaryDbId
    );
  } catch {
    try {
      return getFirestore(app, primaryDbId);
    } catch {
      return initializeFirestore(
        app,
        {
          localCache: memoryLocalCache(),
        },
        primaryDbId
      );
    }
  }
}

const firestoreInstance = createResilientFirestore();

const authInstance: Auth = getAuth(app);

export async function ensureBrowserLocalPersistence(): Promise<void> {
  try {
    await setPersistence(authInstance, browserLocalPersistence);
  } catch {
    // ignore environments where persistence is already locked or storage is restricted
  }
}

export const firebaseApp = app;
export const firebaseProjectId = firebaseConfig.projectId || '';
export const firebaseApiKey = firebaseConfig.apiKey || '';
export const primaryFirestoreDbId = primaryDbId;
export const db = firestoreInstance;
export const userRequestedDb = firestoreInstance;
export const defaultDb: Firestore = firestoreInstance;
export const legacyDefaultDb: Firestore | null = null;
export const auth = authInstance;
export const storage = getStorage(app);
export function createCleanGoogleProvider(): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  provider.addScope('email');
  provider.addScope('profile');
  provider.setCustomParameters({ prompt: 'select_account' });
  return provider;
}

export const googleProvider = createCleanGoogleProvider();

let serverCheckDone = false;
let testConnectionPromise: Promise<boolean> | null = null;

const FIRESTORE_USERS_QUOTA_PAUSE_KEY = 'anivora_firestore_users_quota_pause_until_v1';
const FIRESTORE_USERS_QUOTA_COOLDOWN_MS = 15 * 60 * 1000;
let firestoreUsersQuotaPauseUntilMemory = 0;

function isClientOfflineError(error: unknown): boolean {
  return error instanceof Error && error.message.includes('the client is offline');
}

type RestProbeResult = 'reachable' | 'misconfigured' | 'network_unavailable';

async function verifyFirestoreRestEndpoint(): Promise<RestProbeResult> {
  if (!firebaseConfig.projectId || !firebaseConfig.apiKey || !primaryDbId) {
    return 'misconfigured';
  }
  if (typeof fetch !== 'function') {
    return 'network_unavailable';
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), 10000);
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      firebaseConfig.projectId
    )}/databases/${encodeURIComponent(primaryDbId)}/documents/app_settings/global_config?key=${encodeURIComponent(
      firebaseConfig.apiKey
    )}`;
    const res = await fetch(url, { method: 'GET', signal: controller.signal });
    if (res.status === 200 || res.status === 403) {
      return 'reachable';
    }
    if (res.status === 404) {
      const bodyText = await res.text().catch(() => '');
      // 404 on a missing document confirms valid database; only a missing database/project is a misconfig
      if (/database.*does not exist/i.test(bodyText)) {
        return 'misconfigured';
      }
      return 'reachable';
    }
    if (res.status === 400) {
      const bodyText = await res.text().catch(() => '');
      if (/API_KEY_INVALID|invalid.*api.*key|project.*not.*found/i.test(bodyText)) {
        return 'misconfigured';
      }
    }
    return 'network_unavailable';
  } catch {
    return 'network_unavailable';
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function testConnection(): Promise<boolean> {
  if (serverCheckDone) return true;
  if (testConnectionPromise) return testConnectionPromise;

  testConnectionPromise = (async () => {
    if (!firebaseConfig.projectId || !firebaseConfig.apiKey || !primaryDbId) {
      console.warn('Firebase configuration notice: Project ID, API Key, or Database ID pending.');
      return false;
    }

    // Skip network probes if the browser itself reports offline
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return false;
    }

    const attemptServerRead = async (): Promise<'ok' | 'offline'> => {
      if (isFirestoreUsersQuotaPaused()) {
        return 'ok';
      }
      try {
        await getDocFromServer(doc(db, 'app_settings', 'global_config'));
        return 'ok';
      } catch (error) {
        if (isFirestoreQuotaError(error)) {
          markFirestoreUsersQuotaExceeded('Firestore quota exceeded during connectivity check');
          return 'ok';
        }
        if (isClientOfflineError(error)) {
          return 'offline';
        }
        // Errors like permission-denied prove the Firestore backend is reachable and configured.
        return 'ok';
      }
    };

    try {
      const first = await attemptServerRead();
      if (first === 'ok') {
        serverCheckDone = true;
        return true;
      }

      // Retry once after brief cold-start settle before probing REST endpoint
      await new Promise((resolve) => setTimeout(resolve, 1800));
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return false;
      }

      const second = await attemptServerRead();
      if (second === 'ok') {
        serverCheckDone = true;
        return true;
      }

      // Distinguish genuine Firebase misconfiguration from transient network/proxy offline states
      const restStatus = await verifyFirestoreRestEndpoint();
      if (restStatus === 'reachable') {
        serverCheckDone = true;
        return true;
      }
      if (restStatus === 'misconfigured') {
        console.warn('Firebase configuration notice: Please verify Firebase REST endpoints.');
        return false;
      }
      return false;
    } finally {
      testConnectionPromise = null;
    }
  })();

  return testConnectionPromise;
}

// Non-blocking server connectivity check using publicly readable app_settings collection
export async function testFirestoreServerConnection(): Promise<boolean> {
  if (serverCheckDone) return true;
  return testConnection();
}

// Connection status helper that doesn't block UI execution
export async function verifyFirestoreConnectivity(): Promise<boolean> {
  if (serverCheckDone) return true;
  try {
    await getDocFromCache(doc(db, 'app_settings', 'global_config'));
    return true;
  } catch {
    return testConnection();
  }
}

export function isFirestoreQuotaError(error: unknown): boolean {
  if (!error) return false;
  const errObj = error as { code?: unknown; status?: unknown; message?: unknown };
  const code = String(errObj?.code ?? '').toLowerCase();
  const status = Number(errObj?.status ?? 0);
  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof errObj?.message === 'string'
        ? errObj.message
        : String(error);
  const lower = rawMessage.toLowerCase();
  return (
    code === 'resource-exhausted' ||
    code === '8' ||
    code === '429' ||
    status === 429 ||
    lower.includes('resource-exhausted') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota limit exceeded') ||
    lower.includes('quota exceeded')
  );
}

export function isFirestorePermissionError(error: unknown): boolean {
  if (!error) return false;
  const errObj = error as { code?: unknown; status?: unknown; message?: unknown };
  const code = String(errObj?.code ?? '').toLowerCase();
  const status = Number(errObj?.status ?? 0);
  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof errObj?.message === 'string'
        ? errObj.message
        : String(error);
  const lower = rawMessage.toLowerCase();
  return (
    code === 'permission-denied' ||
    status === 403 ||
    lower.includes('permission-denied') ||
    lower.includes('missing or insufficient permissions')
  );
}

function readStoredQuotaPauseUntil(): number {
  const now = Date.now();
  const maxValid = now + FIRESTORE_USERS_QUOTA_COOLDOWN_MS;
  let until = firestoreUsersQuotaPauseUntilMemory;
  if (typeof window !== 'undefined') {
    for (const storageArea of [sessionStorage, localStorage]) {
      try {
        const raw = Number(storageArea.getItem(FIRESTORE_USERS_QUOTA_PAUSE_KEY) || 0);
        if (Number.isFinite(raw) && raw > now) {
          const clamped = Math.min(raw, maxValid);
          if (clamped > until) {
            until = clamped;
            firestoreUsersQuotaPauseUntilMemory = clamped;
          }
        }
      } catch {
        // ignore storage errors
      }
    }
  }
  return until;
}

export function getFirestoreUsersQuotaPauseRemainingMs(): number {
  const now = Date.now();
  const until = readStoredQuotaPauseUntil();
  return until > now ? until - now : 0;
}

export function isFirestoreUsersQuotaPaused(): boolean {
  return getFirestoreUsersQuotaPauseRemainingMs() > 0;
}

export function markFirestoreUsersQuotaExceeded(reason?: string): void {
  const until = Date.now() + FIRESTORE_USERS_QUOTA_COOLDOWN_MS;
  const alreadyPaused = isFirestoreUsersQuotaPaused();
  if (until > firestoreUsersQuotaPauseUntilMemory) {
    firestoreUsersQuotaPauseUntilMemory = until;
  }
  if (typeof window !== 'undefined') {
    try {
      sessionStorage.setItem(FIRESTORE_USERS_QUOTA_PAUSE_KEY, String(until));
    } catch {
      // ignore storage errors
    }
    try {
      localStorage.setItem(FIRESTORE_USERS_QUOTA_PAUSE_KEY, String(until));
    } catch {
      // ignore storage errors
    }
    if (!alreadyPaused) {
      try {
        window.dispatchEvent(
          new CustomEvent('anivora-firestore-users-quota-paused', {
            detail: { until, reason: reason || 'Quota limit exceeded' },
          })
        );
      } catch {
        // ignore event dispatch errors
      }
    }
  }
}

export function clearFirestoreUsersQuotaPause(): void {
  firestoreUsersQuotaPauseUntilMemory = 0;
  if (typeof window !== 'undefined') {
    for (const storageArea of [sessionStorage, localStorage]) {
      try {
        storageArea.removeItem(FIRESTORE_USERS_QUOTA_PAUSE_KEY);
      } catch {
        // ignore storage errors
      }
    }
  }
}

clearFirestoreUsersQuotaPause();

export interface SafeUserDocReadResult {
  ok: boolean;
  exists: boolean;
  data: Record<string, any> | null;
  reason?: 'quota' | 'timeout' | 'permission' | 'error';
}

const USER_DOC_MEMORY_CACHE_TTL_MS = 5 * 60 * 1000;
const userDocInFlightMap = new Map<string, Promise<SafeUserDocReadResult>>();
const userDocMemoryCache = new Map<string, { result: SafeUserDocReadResult; at: number }>();

export function invalidateUserDocCache(uid?: string | null): void {
  const clean = String(uid || '').trim();
  if (!clean) {
    userDocMemoryCache.clear();
    return;
  }
  userDocMemoryCache.delete(clean);
}

export function seedUserDocMemoryCache(
  uid: string | null | undefined,
  data: Record<string, any> | null
): void {
  const clean = String(uid || '').trim();
  if (!clean || !data) return;
  const existing = userDocMemoryCache.get(clean);
  const mergedData =
    existing?.result?.ok && existing.result.data
      ? { ...existing.result.data, ...data }
      : { ...data };
  userDocMemoryCache.set(clean, {
    result: { ok: true, exists: true, data: mergedData },
    at: Date.now(),
  });
}

/**
 * Coalesced, quota-safe read for `users/{uid}` so AuthModal, App hydration,
 * session sync, and pass hydration share at most ONE read per login/boot burst
 * and cleanly distinguish confirmed-missing docs from quota/timeout/offline errors.
 */
export async function readUserDocSafe(
  uid: string,
  options?: { timeoutMs?: number; forceFresh?: boolean }
): Promise<SafeUserDocReadResult> {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid) {
    return { ok: false, exists: false, data: null, reason: 'error' };
  }

  const cached = !options?.forceFresh ? userDocMemoryCache.get(cleanUid) : undefined;
  if (cached && cached.result.ok && Date.now() - cached.at < USER_DOC_MEMORY_CACHE_TTL_MS) {
    return cached.result;
  }

  if (isFirestoreUsersQuotaPaused()) {
    return { ok: false, exists: false, data: null, reason: 'quota' };
  }

  const existingInFlight = userDocInFlightMap.get(cleanUid);
  if (existingInFlight) {
    return existingInFlight;
  }

  const timeoutMs = Math.max(800, options?.timeoutMs ?? 4500);
  const task = (async (): Promise<SafeUserDocReadResult> => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const readPromise = getDoc(doc(db, 'users', cleanUid))
        .then((snap): SafeUserDocReadResult => ({
          ok: true,
          exists: snap.exists(),
          data: snap.exists() ? (snap.data() as Record<string, any>) : null,
        }))
        .catch((err): SafeUserDocReadResult => {
          if (isFirestoreQuotaError(err)) {
            markFirestoreUsersQuotaExceeded('Firestore quota exceeded reading users/{uid}');
            return { ok: false, exists: false, data: null, reason: 'quota' };
          }
          if (isFirestorePermissionError(err)) {
            return { ok: false, exists: false, data: null, reason: 'permission' };
          }
          return { ok: false, exists: false, data: null, reason: 'error' };
        });

      const timeoutPromise = new Promise<SafeUserDocReadResult>((resolve) => {
        timer = setTimeout(() => {
          resolve({ ok: false, exists: false, data: null, reason: 'timeout' });
        }, timeoutMs);
      });

      const result = await Promise.race([readPromise, timeoutPromise]);
      if (result.ok) {
        userDocMemoryCache.set(cleanUid, { result, at: Date.now() });
      }
      return result;
    } finally {
      if (timer !== null) clearTimeout(timer);
      userDocInFlightMap.delete(cleanUid);
    }
  })();

  userDocInFlightMap.set(cleanUid, task);
  return task;
}

// Start non-blocking connectivity check only after all module constants & helpers are initialized
void testConnection();

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    if (!serverCheckDone) {
      void testConnection();
    }
  });
}
