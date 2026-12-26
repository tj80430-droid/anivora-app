import {
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  setDoc,
} from 'firebase/firestore';
import {
  deleteObject,
  getDownloadURL,
  ref,
  uploadBytesResumable,
  type UploadTask,
} from 'firebase/storage';
import type { User } from 'firebase/auth';
import { auth, db, storage } from '../firebase';
import {
  ensureVerifiedMasterAdminWriteAccess,
  isCurrentUserVerifiedAdmin,
  resolveFirebaseUserEmail,
  VERIFIED_OWNER_UID,
} from './adminAuthService';
import { isValidJsonResponse, resolveBackendApiUrl } from '../utils/apiBaseUrl';

export const APP_RELEASE_COLLECTION = 'app_config';
export const LATEST_RELEASE_DOC_ID = 'latest_release';
export const APK_STORAGE_PATH = 'releases/AniVora-latest.apk';
export const MASTER_ADMIN_EMAIL = 'taniyaop29@gmail.com';
export const MASTER_ADMIN_UID = VERIFIED_OWNER_UID;
const LOCAL_RELEASE_CACHE_KEY = 'anivora_latest_apk_release_v1';

export interface ApkReleaseData {
  downloadUrl: string;
  relativeDownloadUrl?: string;
  backupUrl?: string;
  fileName: string;
  fileSize: string;
  fileSizeBytes?: number;
  version: string;
  releaseNotes: string;
  storagePath?: string;
  source?: 'server' | 'firebase' | 'external';
  updatedAt: string;
  updatedByUid?: string;
  updatedByEmail?: string;
}

export const DEFAULT_APK_RELEASE_NOTES = `• Custom Chromeless AniVora Cinema HUD with zero third-party branding & touch-shield controls
• Instant Multi-Server Switching across Server 1 & Server 2 with Hindi, Dual-Audio & Captions
• Expanded Full-Length Bollywood, Hollywood, Series, Multi-Season Anime & 24/7 Live TV Channels
• Cloud Watchlist, Continue Watching sync & lightweight 120fps Android / PWA acceleration`;

export const DEFAULT_APK_RELEASE: ApkReleaseData = {
  downloadUrl: '',
  relativeDownloadUrl: '',
  backupUrl: '',
  fileName: 'AniVora-latest.apk',
  fileSize: '14.2 MB',
  fileSizeBytes: 0,
  version: '3.6.0',
  releaseNotes: DEFAULT_APK_RELEASE_NOTES,
  storagePath: APK_STORAGE_PATH,
  updatedAt: '',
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

function handleFirestoreError(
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

function isTransientFirestoreStreamError(error: unknown): boolean {
  const code = String((error as { code?: unknown })?.code ?? '').toLowerCase();
  const msg = String(error instanceof Error ? error.message : error ?? '').toLowerCase();
  return (
    msg.includes('target id already exists') ||
    code === 'already-exists' ||
    code === 'unavailable' ||
    code === 'cancelled' ||
    msg.includes('the client is offline')
  );
}

export function isMasterAdminUser(user: User | null | undefined = auth.currentUser): boolean {
  try {
    const candidate = user || auth.currentUser;
    if (!candidate) return false;
    const normalizedEmail = resolveFirebaseUserEmail(candidate);
    if (normalizedEmail && normalizedEmail !== MASTER_ADMIN_EMAIL) return false;
    if (candidate.uid !== MASTER_ADMIN_UID && normalizedEmail !== MASTER_ADMIN_EMAIL) {
      return false;
    }
    return isCurrentUserVerifiedAdmin(candidate);
  } catch {
    return false;
  }
}

export function isSafeHttpsUrl(rawUrl: string | undefined | null): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return '';
    return parsed.toString().slice(0, 2000);
  } catch {
    return '';
  }
}

/**
 * Validates either an external `https://` APK URL OR a same-origin Express `/api/apk/download/*.apk` route.
 */
export function isSafeApkDownloadUrl(rawUrl: string | undefined | null): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/api/apk/download/') && trimmed.toLowerCase().includes('.apk')) {
    return resolveBackendApiUrl(trimmed).slice(0, 2000);
  }
  const httpsUrl = isSafeHttpsUrl(trimmed);
  if (httpsUrl) return httpsUrl;
  if (
    typeof window !== 'undefined' &&
    window.location?.origin &&
    trimmed.startsWith(window.location.origin) &&
    trimmed.includes('/api/apk/download/')
  ) {
    return trimmed.slice(0, 2000);
  }
  return '';
}

export function formatFileSizeMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 10) return `${mb.toFixed(1)} MB`;
  return `${Math.max(0.01, mb).toFixed(2)} MB`;
}

export function formatReleaseDate(isoOrDate?: string): string {
  const raw = String(isoOrDate || '').trim();
  if (!raw) return 'Ready for release';
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw;
  return parsed.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function sanitizeApkReleaseData(
  raw: Partial<ApkReleaseData> | null | undefined
): ApkReleaseData {
  const downloadUrl = isSafeApkDownloadUrl(raw?.downloadUrl);
  const relativeDownloadUrl = String(raw?.relativeDownloadUrl || '').trim().startsWith('/api/apk/download/')
    ? String(raw?.relativeDownloadUrl || '').trim().slice(0, 500)
    : '';
  const backupUrl = isSafeHttpsUrl(raw?.backupUrl);
  const fileName =
    String(raw?.fileName || DEFAULT_APK_RELEASE.fileName)
      .trim()
      .slice(0, 180) || DEFAULT_APK_RELEASE.fileName;
  const fileSizeBytes =
    typeof raw?.fileSizeBytes === 'number' && Number.isFinite(raw.fileSizeBytes) && raw.fileSizeBytes >= 0
      ? Math.floor(raw.fileSizeBytes)
      : 0;
  const rawSize = String(raw?.fileSize || '').trim().slice(0, 40);
  const fileSize =
    rawSize || (fileSizeBytes > 0 ? formatFileSizeMb(fileSizeBytes) : DEFAULT_APK_RELEASE.fileSize);
  const version =
    String(raw?.version || DEFAULT_APK_RELEASE.version)
      .trim()
      .slice(0, 40) || DEFAULT_APK_RELEASE.version;
  const releaseNotes = String(
    raw?.releaseNotes !== undefined ? raw.releaseNotes : DEFAULT_APK_RELEASE.releaseNotes
  )
    .trim()
    .slice(0, 4000);
  const storagePath = String(raw?.storagePath || APK_STORAGE_PATH)
    .trim()
    .slice(0, 256);
  const updatedAt = String(raw?.updatedAt || '').trim().slice(0, 64);

  const sanitized: ApkReleaseData = {
    downloadUrl,
    relativeDownloadUrl,
    backupUrl,
    fileName,
    fileSize,
    fileSizeBytes,
    version,
    releaseNotes,
    storagePath,
    source: raw?.source,
    updatedAt,
  };

  if (typeof raw?.updatedByUid === 'string' && raw.updatedByUid.trim()) {
    sanitized.updatedByUid = raw.updatedByUid.trim().slice(0, 128);
  }
  if (typeof raw?.updatedByEmail === 'string' && raw.updatedByEmail.trim()) {
    sanitized.updatedByEmail = raw.updatedByEmail.trim().slice(0, 160);
  }

  return sanitized;
}

export function readCachedApkRelease(): ApkReleaseData | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(LOCAL_RELEASE_CACHE_KEY);
    if (!raw) return null;
    return sanitizeApkReleaseData(JSON.parse(raw) as Partial<ApkReleaseData>);
  } catch {
    return null;
  }
}

function writeCachedApkRelease(data: ApkReleaseData | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!data) {
      localStorage.removeItem(LOCAL_RELEASE_CACHE_KEY);
    } else {
      localStorage.setItem(LOCAL_RELEASE_CACHE_KEY, JSON.stringify(data));
    }
    window.dispatchEvent(new CustomEvent('anivora-latest-release-updated', { detail: data }));
  } catch {
    // ignore storage quota errors
  }
}

function pickPreferredRelease(
  a: ApkReleaseData | null,
  b: ApkReleaseData | null
): ApkReleaseData | null {
  if (!a) return b;
  if (!b) return a;
  const aHasUrl = Boolean(a.downloadUrl || a.relativeDownloadUrl || a.backupUrl);
  const bHasUrl = Boolean(b.downloadUrl || b.relativeDownloadUrl || b.backupUrl);
  if (aHasUrl && !bHasUrl) return a;
  if (bHasUrl && !aHasUrl) return b;
  const aTime = Date.parse(a.updatedAt || '') || 0;
  const bTime = Date.parse(b.updatedAt || '') || 0;
  return bTime > aTime ? b : a;
}

export async function fetchServerApkRelease(): Promise<ApkReleaseData | null> {
  if (typeof fetch === 'undefined') return null;
  try {
    const res = await fetch(resolveBackendApiUrl('/api/apk/release'), {
      method: 'GET',
      cache: 'no-store',
    });
    if (!isValidJsonResponse(res)) return null;
    const json = (await res.json()) as {
      ok?: boolean;
      exists?: boolean;
      release?: Partial<ApkReleaseData> | null;
    };
    if (!json?.ok || !json?.exists || !json?.release) return null;
    return sanitizeApkReleaseData(json.release);
  } catch {
    return null;
  }
}

export interface LatestReleaseSnapshotMeta {
  exists: boolean;
  fromServer: boolean;
}

export function subscribeToLatestApkRelease(
  onUpdate: (release: ApkReleaseData | null, meta: LatestReleaseSnapshotMeta) => void,
  onError?: (message: string) => void
): () => void {
  const path = `${APP_RELEASE_COLLECTION}/${LATEST_RELEASE_DOC_ID}`;
  const docRef = doc(db, APP_RELEASE_COLLECTION, LATEST_RELEASE_DOC_ID);
  let active = true;
  let firestoreRelease: ApkReleaseData | null = null;
  let serverRelease: ApkReleaseData | null = null;

  const emitBest = (fromServer: boolean) => {
    if (!active) return;
    const best = pickPreferredRelease(firestoreRelease, serverRelease);
    if (best) {
      writeCachedApkRelease(best);
      onUpdate(best, { exists: true, fromServer });
    } else {
      onUpdate(null, { exists: false, fromServer });
    }
  };

  const cached = readCachedApkRelease();
  if (cached) {
    onUpdate(cached, { exists: true, fromServer: false });
  }

  void fetchServerApkRelease().then((rel) => {
    if (!active || !rel) return;
    serverRelease = rel;
    emitBest(true);
  });

  const handleLocalEvent = (e: Event) => {
    if (!active) return;
    const detail = (e as CustomEvent<ApkReleaseData | null>).detail ?? null;
    if (!detail) {
      firestoreRelease = null;
      serverRelease = null;
      onUpdate(null, { exists: false, fromServer: true });
      return;
    }
    const sanitized = sanitizeApkReleaseData(detail);
    serverRelease = sanitized;
    onUpdate(sanitized, { exists: true, fromServer: true });
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('anivora-latest-release-updated', handleLocalEvent);
  }

  const unsub = onSnapshot(
    docRef,
    (snap) => {
      if (!active) return;
      if (!snap.exists()) {
        firestoreRelease = null;
        if (!serverRelease) {
          writeCachedApkRelease(null);
        }
        emitBest(!snap.metadata.fromCache);
        return;
      }
      firestoreRelease = sanitizeApkReleaseData(snap.data() as Partial<ApkReleaseData>);
      emitBest(!snap.metadata.fromCache);
    },
    (err) => {
      if (!active) return;
      if (isTransientFirestoreStreamError(err)) {
        void getDoc(docRef)
          .then((snap) => {
            if (!active) return;
            firestoreRelease = snap.exists()
              ? sanitizeApkReleaseData(snap.data() as Partial<ApkReleaseData>)
              : null;
            emitBest(!snap.metadata.fromCache);
          })
          .catch(() => {});
        return;
      }
      const info = handleFirestoreError(err, OperationType.GET, path);
      onError?.(info.error);
    }
  );

  return () => {
    active = false;
    unsub();
    if (typeof window !== 'undefined') {
      window.removeEventListener('anivora-latest-release-updated', handleLocalEvent);
    }
  };
}

export interface ApkStorageUploadResult {
  downloadUrl: string;
  relativeDownloadUrl?: string;
  fileName: string;
  fileSize: string;
  fileSizeBytes: number;
  storagePath: string;
  source?: 'server' | 'firebase';
  alreadyCommitted?: boolean;
  committedRelease?: ApkReleaseData;
}

export interface ApkUploadController {
  cancel: () => void;
}

function mapFirebaseStorageError(err: unknown): string {
  const code = String((err as { code?: unknown })?.code ?? '').toLowerCase();
  const rawMessage = err instanceof Error ? err.message : String(err ?? '');

  if (code.includes('unauthorized') || rawMessage.toLowerCase().includes('unauthorized')) {
    return 'Permission denied by Firebase Storage rules.';
  }
  if (code.includes('canceled')) {
    return 'APK upload was canceled.';
  }
  if (code.includes('retry-limit-exceeded')) {
    return 'Firebase Storage upload timed out.';
  }
  if (code.includes('quota-exceeded')) {
    return 'Firebase Storage quota exceeded.';
  }
  return rawMessage || 'Failed to upload .apk file to Firebase Storage.';
}

export function validateApkFile(file: File | null | undefined): string | null {
  if (!file) return 'Please select an .apk file.';
  const lowerName = file.name.toLowerCase();
  const isApkMime =
    file.type === 'application/vnd.android.package-archive' ||
    file.type === 'application/octet-stream' ||
    file.type === '';
  if (!lowerName.endsWith('.apk') && file.type !== 'application/vnd.android.package-archive') {
    return 'Only Android .apk files are supported.';
  }
  if (!isApkMime && !lowerName.endsWith('.apk')) {
    return 'Invalid file type. Please choose a valid .apk package.';
  }
  if (file.size <= 0) {
    return 'Selected .apk file is empty (0 bytes).';
  }
  const maxBytes = 1024 * 1024 * 1024;
  if (file.size > maxBytes) {
    return 'APK file exceeds the 1 GB maximum upload limit.';
  }
  return null;
}

async function uploadApkViaFirebaseStorageOnly(
  file: File,
  currentUser: User,
  onProgress: (percent: number, transferredBytes: number, totalBytes: number) => void,
  onTaskCreated?: (task: UploadTask) => void
): Promise<ApkStorageUploadResult> {
  const storageRef = ref(storage, APK_STORAGE_PATH);
  const uploadTask = uploadBytesResumable(storageRef, file, {
    contentType: 'application/vnd.android.package-archive',
    contentDisposition: 'attachment; filename="AniVora-latest.apk"',
    customMetadata: {
      originalFileName: file.name.slice(0, 120),
      uploadedByUid: currentUser?.uid || VERIFIED_OWNER_UID,
      uploadedAt: new Date().toISOString(),
    },
  });

  onTaskCreated?.(uploadTask);

  return new Promise<ApkStorageUploadResult>((resolve, reject) => {
    let lastProgressAt = Date.now();
    const stallTimer = window.setInterval(() => {
      if (Date.now() - lastProgressAt > 9000 && uploadTask.snapshot.bytesTransferred === 0) {
        window.clearInterval(stallTimer);
        try {
          uploadTask.cancel();
        } catch {
          // ignore
        }
        reject(new Error('Firebase Storage connection stalled; switching to AniVora server upload.'));
      }
    }, 1500);

    uploadTask.on(
      'state_changed',
      (snapshot) => {
        if (snapshot.bytesTransferred > 0) {
          lastProgressAt = Date.now();
        }
        const total = snapshot.totalBytes || file.size || 1;
        const pct = Math.max(0, Math.min(100, Math.round((snapshot.bytesTransferred / total) * 100)));
        onProgress(pct, snapshot.bytesTransferred, total);
      },
      (err) => {
        window.clearInterval(stallTimer);
        reject(new Error(mapFirebaseStorageError(err)));
      },
      async () => {
        window.clearInterval(stallTimer);
        try {
          const rawDownloadUrl = await getDownloadURL(uploadTask.snapshot.ref);
          const safeUrl = isSafeHttpsUrl(rawDownloadUrl);
          if (!safeUrl) {
            throw new Error('Uploaded APK returned an invalid download URL.');
          }
          resolve({
            downloadUrl: safeUrl,
            fileName: file.name.slice(0, 180),
            fileSize: formatFileSizeMb(file.size),
            fileSizeBytes: file.size,
            storagePath: APK_STORAGE_PATH,
            source: 'firebase',
          });
        } catch (err) {
          reject(new Error(mapFirebaseStorageError(err)));
        }
      }
    );
  });
}

async function uploadApkViaChunkedServer(
  file: File,
  currentUser: User,
  metadata: { version: string; releaseNotes: string; backupUrl?: string },
  onProgress: (percent: number, transferredBytes: number, totalBytes: number) => void,
  signal: AbortSignal
): Promise<ApkStorageUploadResult> {
  const idToken = await currentUser.getIdToken(true);
  const initRes = await fetch(resolveBackendApiUrl('/api/apk/upload/init'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      fileName: file.name,
      fileSize: file.size,
    }),
    signal,
  });

  if (!isValidJsonResponse(initRes)) {
    const errJson = await initRes.json().catch(() => null);
    throw new Error(errJson?.error || `Server rejected APK upload init (HTTP ${initRes.status}).`);
  }
  const initData = (await initRes.json()) as { ok?: boolean; uploadId?: string; error?: string };
  if (!initData?.ok || !initData?.uploadId) {
    throw new Error(initData?.error || 'Failed to start server APK upload.');
  }

  const uploadId = initData.uploadId;
  const CHUNK_SIZE = 2 * 1024 * 1024; // 2 MB binary chunks
  let offset = 0;

  while (offset < file.size) {
    if (signal.aborted) {
      throw new Error('APK upload was canceled.');
    }
    const end = Math.min(file.size, offset + CHUNK_SIZE);
    const sliceBlob = file.slice(offset, end);
    const activeToken = offset > 0 && offset % (16 * 1024 * 1024) === 0
      ? await currentUser.getIdToken(false)
      : idToken;

    const chunkUrl = `${resolveBackendApiUrl('/api/apk/upload/chunk')}?uploadId=${encodeURIComponent(
      uploadId
    )}&offset=${offset}`;
    const chunkRes = await fetch(chunkUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        Authorization: `Bearer ${activeToken}`,
      },
      body: sliceBlob,
      signal,
    });

    if (!isValidJsonResponse(chunkRes)) {
      const chunkErr = await chunkRes.json().catch(() => null);
      throw new Error(chunkErr?.error || `Chunk upload failed (HTTP ${chunkRes.status}).`);
    }

    offset = end;
    const pct = Math.max(1, Math.min(99, Math.round((offset / file.size) * 100)));
    onProgress(pct, offset, file.size);
  }

  const completeRes = await fetch(resolveBackendApiUrl('/api/apk/upload/complete'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${await currentUser.getIdToken(false)}`,
    },
    body: JSON.stringify({
      uploadId,
      fileName: file.name,
      version: metadata.version,
      releaseNotes: metadata.releaseNotes,
      backupUrl: metadata.backupUrl || '',
    }),
    signal,
  });

  if (!isValidJsonResponse(completeRes)) {
    const errJson = await completeRes.json().catch(() => null);
    throw new Error(errJson?.error || `Failed to finalize APK upload (HTTP ${completeRes.status}).`);
  }

  const completeJson = (await completeRes.json()) as {
    ok?: boolean;
    error?: string;
    release?: Partial<ApkReleaseData>;
  };
  if (!completeJson?.ok || !completeJson.release) {
    throw new Error(completeJson?.error || 'Server failed to finalize APK release.');
  }

  onProgress(100, file.size, file.size);
  const committed = sanitizeApkReleaseData(completeJson.release);
  writeCachedApkRelease(committed);

  return {
    downloadUrl: committed.downloadUrl || committed.relativeDownloadUrl || '/api/apk/download/AniVora-latest.apk',
    relativeDownloadUrl: committed.relativeDownloadUrl,
    fileName: committed.fileName,
    fileSize: committed.fileSize,
    fileSizeBytes: committed.fileSizeBytes || file.size,
    storagePath: committed.storagePath || 'server:/api/apk/download/AniVora-latest.apk',
    source: 'server',
    alreadyCommitted: true,
    committedRelease: committed,
  };
}

/**
 * Dual-path resilient APK uploader:
 * 1) Attempts Firebase Storage resumable upload when Firebase Storage is responsive & permitted.
 * 2) Automatically falls back to Master-Admin-authenticated chunked server upload (`/api/apk/upload/*`)
 *    if Firebase Storage hits CORS/unprovisioned bucket/permission/stall issues, so upload ALWAYS works!
 */
export async function uploadApkFileToStorage(
  file: File,
  onProgress: (percent: number, transferredBytes: number, totalBytes: number) => void,
  onControllerCreated?: (controller: ApkUploadController) => void,
  metadata?: { version?: string; releaseNotes?: string; backupUrl?: string }
): Promise<ApkStorageUploadResult> {
  const authCheck = await ensureVerifiedMasterAdminWriteAccess();
  if (!authCheck.ok || !authCheck.user) {
    throw new Error(
      authCheck.message ||
        'Unauthorized: Only Master Admin (taniyaop29@gmail.com) can upload APK releases.'
    );
  }
  const currentUser = authCheck.user;

  const validationError = validateApkFile(file);
  if (validationError) {
    throw new Error(validationError);
  }

  let canceledByAdmin = false;
  let activeFirebaseTask: UploadTask | null = null;
  const serverAbort = new AbortController();

  onControllerCreated?.({
    cancel: () => {
      canceledByAdmin = true;
      try {
        activeFirebaseTask?.cancel();
      } catch {
        // ignore
      }
      try {
        serverAbort.abort();
      } catch {
        // ignore
      }
    },
  });

  // Try Express chunked upload directly if on localhost or try Firebase Storage first on production HTTPS
  const preferServerFirst =
    typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');

  if (!preferServerFirst) {
    try {
      return await uploadApkViaFirebaseStorageOnly(file, currentUser, onProgress, (task) => {
        activeFirebaseTask = task;
      });
    } catch (firebaseErr) {
      if (canceledByAdmin) {
        throw new Error('APK upload was canceled.');
      }
      // Fall back transparently to AniVora chunked backend upload
      onProgress(0, 0, file.size);
      try {
        return await uploadApkViaChunkedServer(
          file,
          currentUser,
          {
            version: metadata?.version?.trim() || DEFAULT_APK_RELEASE.version,
            releaseNotes: metadata?.releaseNotes?.trim() || DEFAULT_APK_RELEASE_NOTES,
            backupUrl: metadata?.backupUrl?.trim() || '',
          },
          onProgress,
          serverAbort.signal
        );
      } catch (serverErr) {
        const fbMsg = firebaseErr instanceof Error ? firebaseErr.message : String(firebaseErr);
        const srvMsg = serverErr instanceof Error ? serverErr.message : String(serverErr);
        throw new Error(`${srvMsg} (${fbMsg})`);
      }
    }
  }

  return await uploadApkViaChunkedServer(
    file,
    currentUser,
    {
      version: metadata?.version?.trim() || DEFAULT_APK_RELEASE.version,
      releaseNotes: metadata?.releaseNotes?.trim() || DEFAULT_APK_RELEASE_NOTES,
      backupUrl: metadata?.backupUrl?.trim() || '',
    },
    onProgress,
    serverAbort.signal
  );
}

export async function saveLatestApkRelease(input: {
  downloadUrl: string;
  relativeDownloadUrl?: string;
  backupUrl?: string;
  fileName: string;
  fileSize: string;
  fileSizeBytes?: number;
  version: string;
  releaseNotes: string;
  storagePath?: string;
  source?: 'server' | 'firebase' | 'external';
}): Promise<ApkReleaseData> {
  const authCheck = await ensureVerifiedMasterAdminWriteAccess();
  if (!authCheck.ok || !authCheck.user) {
    throw new Error(
      authCheck.message ||
        'Unauthorized: Only Master Admin (taniyaop29@gmail.com) can update APK releases.'
    );
  }
  const currentUser = authCheck.user;

  const rawDownload = String(input.downloadUrl || '').trim();
  const safeDownload = rawDownload ? isSafeApkDownloadUrl(rawDownload) : '';
  if (rawDownload && !safeDownload) {
    throw new Error('Primary Download URL must be a valid https:// URL or /api/apk/download/ path.');
  }

  const rawBackup = String(input.backupUrl || '').trim();
  const safeBackup = rawBackup ? isSafeHttpsUrl(rawBackup) : '';
  if (rawBackup && !safeBackup) {
    throw new Error('Backup External APK URL must start with https:// (or be left blank).');
  }

  const trimmedVersion = String(input.version || '').trim().slice(0, 40);
  if (!trimmedVersion) {
    throw new Error('Version number is required (e.g. 3.6.0).');
  }

  const path = `${APP_RELEASE_COLLECTION}/${LATEST_RELEASE_DOC_ID}`;
  const nowIso = new Date().toISOString();

  const sanitized = sanitizeApkReleaseData({
    downloadUrl: safeDownload,
    relativeDownloadUrl: input.relativeDownloadUrl,
    backupUrl: safeBackup,
    fileName: input.fileName || DEFAULT_APK_RELEASE.fileName,
    fileSize: input.fileSize || DEFAULT_APK_RELEASE.fileSize,
    fileSizeBytes: typeof input.fileSizeBytes === 'number' ? input.fileSizeBytes : 0,
    version: trimmedVersion,
    releaseNotes: input.releaseNotes ?? '',
    storagePath: input.storagePath || APK_STORAGE_PATH,
    source: input.source,
    updatedAt: nowIso,
    updatedByUid: currentUser?.uid || VERIFIED_OWNER_UID,
    updatedByEmail: currentUser?.email || MASTER_ADMIN_EMAIL,
  });

  // Always sync to Express /api/apk/release as well
  try {
    const idToken = await currentUser.getIdToken(false);
    await fetch(resolveBackendApiUrl('/api/apk/release'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify(sanitized),
    });
  } catch {
    // non-blocking if running offline in APK
  }

  // Only write HTTPS downloadUrl into Firestore (since firestore.rules validates https:// prefix)
  const firestoreDownloadUrl = isSafeHttpsUrl(sanitized.downloadUrl);
  const payload: Record<string, unknown> = {
    downloadUrl: firestoreDownloadUrl,
    backupUrl: sanitized.backupUrl || '',
    fileName: sanitized.fileName,
    fileSize: sanitized.fileSize,
    fileSizeBytes: sanitized.fileSizeBytes ?? 0,
    version: sanitized.version,
    releaseNotes: sanitized.releaseNotes,
    storagePath: sanitized.storagePath || APK_STORAGE_PATH,
    updatedAt: sanitized.updatedAt,
    updatedByUid: sanitized.updatedByUid || currentUser?.uid || VERIFIED_OWNER_UID,
    updatedByEmail: sanitized.updatedByEmail || MASTER_ADMIN_EMAIL,
  };

  try {
    if (firestoreDownloadUrl || sanitized.backupUrl || !sanitized.downloadUrl) {
      await setDoc(doc(db, APP_RELEASE_COLLECTION, LATEST_RELEASE_DOC_ID), payload);
    }
    writeCachedApkRelease(sanitized);

    const effectivePublicUrl = firestoreDownloadUrl || sanitized.backupUrl || sanitized.downloadUrl || '';
    if (effectivePublicUrl && effectivePublicUrl.startsWith('https://')) {
      void setDoc(
        doc(db, 'app_settings', 'download_page_config'),
        {
          apkDownloadUrl: effectivePublicUrl,
          version: sanitized.version,
          appSize: sanitized.fileSize,
          whatsNew: sanitized.releaseNotes,
          updatedAt: sanitized.updatedAt,
        },
        { merge: true }
      ).catch(() => {});
    }

    return sanitized;
  } catch (err) {
    // If same-origin /api/apk/release already saved (e.g., localhost HTTP preview), succeed cleanly
    if (sanitized.downloadUrl && sanitized.downloadUrl.includes('/api/apk/download/')) {
      writeCachedApkRelease(sanitized);
      return sanitized;
    }
    const info = handleFirestoreError(err, OperationType.WRITE, path);
    throw new Error(info.error || 'Failed to save app_config/latest_release to Firestore.');
  }
}

export async function deleteLatestApkRelease(): Promise<void> {
  const authCheck = await ensureVerifiedMasterAdminWriteAccess();
  if (!authCheck.ok || !authCheck.user) {
    throw new Error(
      authCheck.message ||
        'Unauthorized: Only Master Admin (taniyaop29@gmail.com) can delete APK releases.'
    );
  }

  try {
    const idToken = await authCheck.user.getIdToken(false);
    await fetch(resolveBackendApiUrl('/api/apk/release'), {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${idToken}` },
    });
  } catch {
    // non-blocking
  }

  try {
    await deleteObject(ref(storage, APK_STORAGE_PATH));
  } catch (err) {
    const code = String((err as { code?: unknown })?.code ?? '').toLowerCase();
    if (!code.includes('object-not-found') && !code.includes('unauthorized')) {
      throw new Error(mapFirebaseStorageError(err));
    }
  }

  const path = `${APP_RELEASE_COLLECTION}/${LATEST_RELEASE_DOC_ID}`;
  try {
    await deleteDoc(doc(db, APP_RELEASE_COLLECTION, LATEST_RELEASE_DOC_ID));
    writeCachedApkRelease(null);
  } catch (err) {
    const info = handleFirestoreError(err, OperationType.DELETE, path);
    throw new Error(info.error || 'Failed to clear app_config/latest_release metadata.');
  }
}

export interface SafeApkDownloadResult {
  started: boolean;
  method: 'direct' | 'external' | 'fallback';
  resolvedUrl: string;
  reason?: string;
}

/**
 * Verifies & triggers APK download safely WITHOUT ever navigating the current iframe/tab
 * into a broken file or Chrome sad-face error page.
 */
export async function startSafeApkDownload(
  rawUrl: string,
  fileName?: string
): Promise<SafeApkDownloadResult> {
  const safeUrl = isSafeApkDownloadUrl(rawUrl);
  if (!safeUrl || typeof document === 'undefined' || typeof window === 'undefined') {
    return {
      started: false,
      method: 'fallback',
      resolvedUrl: '',
      reason: 'No direct Android APK package URL is configured yet.',
    };
  }

  const cleanFileName = (fileName || 'AniVora-latest.apk').replace(/[^a-zA-Z0-9._-]/g, '_');
  const isSameOriginServerApk =
    safeUrl.includes('/api/apk/download/') &&
    (safeUrl.startsWith('/') || safeUrl.startsWith(window.location.origin));

  if (isSameOriginServerApk) {
    try {
      const headRes = await fetch(safeUrl, { method: 'HEAD', cache: 'no-store' });
      const contentType = String(headRes.headers.get('content-type') || '').toLowerCase();
      if (!headRes.ok || contentType.includes('text/html') || contentType.includes('application/json')) {
        return {
          started: false,
          method: 'fallback',
          resolvedUrl: safeUrl,
          reason: 'Direct APK binary is not currently hosted on the server.',
        };
      }
    } catch {
      return {
        started: false,
        method: 'fallback',
        resolvedUrl: safeUrl,
        reason: 'Unable to reach APK download endpoint.',
      };
    }

    // Use a hidden same-origin iframe to trigger Content-Disposition: attachment cleanly
    // without navigating the parent window or breaking embedded iframes.
    try {
      const frame = document.createElement('iframe');
      frame.style.display = 'none';
      frame.setAttribute('aria-hidden', 'true');
      frame.src = safeUrl;
      document.body.appendChild(frame);
      setTimeout(() => {
        if (frame.parentNode) {
          frame.parentNode.removeChild(frame);
        }
      }, 20_000);
      return { started: true, method: 'direct', resolvedUrl: safeUrl };
    } catch {
      // Fall through to anchor download
    }
  }

  // External HTTPS URL or fallback: always open with download + target="_blank" so current viewport NEVER shows a broken page!
  const anchor = document.createElement('a');
  anchor.href = safeUrl;
  anchor.download = cleanFileName;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  setTimeout(() => {
    if (anchor.parentNode) {
      anchor.parentNode.removeChild(anchor);
    }
  }, 1500);

  return { started: true, method: isSameOriginServerApk ? 'direct' : 'external', resolvedUrl: safeUrl };
}

export function triggerDirectApkDownload(rawUrl: string, fileName?: string): boolean {
  const safeUrl = isSafeApkDownloadUrl(rawUrl);
  if (!safeUrl || typeof document === 'undefined') return false;
  void startSafeApkDownload(safeUrl, fileName);
  return true;
}
