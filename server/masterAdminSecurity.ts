import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import type express from 'express';
import { initializeApp, getApps, cert, deleteApp, type App as FirebaseAdminApp } from 'firebase-admin/app';
import { getAuth, type Auth as FirebaseAdminAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { getFirestore, type Firestore as AdminFirestore } from 'firebase-admin/firestore';
import { getMessaging, type Messaging as FirebaseAdminMessaging } from 'firebase-admin/messaging';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const CONFIG_PATH = path.resolve(ROOT_DIR, 'firebase-applet-config.json');
const MASTER_LOCK_PATH = path.resolve(ROOT_DIR, '.anivora-master-admin.json');
const SETUP_STATE_PATH = path.resolve(ROOT_DIR, '.anivora-setup-state.json');
const SERVICE_ACCOUNT_PATH = path.resolve(ROOT_DIR, '.anivora-sa.json');

export const VERIFIED_OWNER_UID = '03GWUhMW1pOwB1vEJQrxOBrbtNu2';
export const AUTHORIZED_ADMIN_EMAILS = ['taniyaop29@gmail.com'] as const;

export function isAuthorizedAdminEmail(email?: string | null): boolean {
  const normalized = String(email || '').trim().toLowerCase();
  return Boolean(normalized && (AUTHORIZED_ADMIN_EMAILS as readonly string[]).includes(normalized));
}

export const firebaseProjectConfig = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8')) as {
  projectId: string;
  firestoreDatabaseId: string;
};

interface MasterLockRecord {
  uid: string;
  email: string;
  role: 'master_admin';
  locked: true;
  verifiedAt: string;
}

export interface VerifiedMasterRequest extends express.Request {
  masterAdmin?: {
    uid: string;
    email: string;
    claims: DecodedIdToken;
  };
}

let activeAdminApp: FirebaseAdminApp | null = null;
let loadedServiceAccountCert: Record<string, any> | null = null;

function parseServiceAccountJson(rawInput: string): Record<string, any> | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  let parsed: any = null;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    try {
      const decoded = Buffer.from(trimmed, 'base64').toString('utf-8');
      parsed = JSON.parse(decoded);
    } catch {
      return null;
    }
  }
  if (
    parsed &&
    typeof parsed === 'object' &&
    parsed.type === 'service_account' &&
    typeof parsed.project_id === 'string' &&
    typeof parsed.private_key === 'string' &&
    typeof parsed.client_email === 'string'
  ) {
    return parsed;
  }
  return null;
}

function loadPersistedServiceAccount(): Record<string, any> | null {
  const candidates: Array<{ source: string; parsed: Record<string, any> | null }> = [];
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    candidates.push({
      source: 'FIREBASE_SERVICE_ACCOUNT_JSON',
      parsed: parseServiceAccountJson(process.env.FIREBASE_SERVICE_ACCOUNT_JSON),
    });
  }
  if (process.env.GOOGLE_APPLICATION_CREDENTIALS && fs.existsSync(process.env.GOOGLE_APPLICATION_CREDENTIALS)) {
    candidates.push({
      source: 'GOOGLE_APPLICATION_CREDENTIALS',
      parsed: parseServiceAccountJson(fs.readFileSync(process.env.GOOGLE_APPLICATION_CREDENTIALS, 'utf-8')),
    });
  }
  if (fs.existsSync(SERVICE_ACCOUNT_PATH)) {
    candidates.push({
      source: '.anivora-sa.json',
      parsed: parseServiceAccountJson(fs.readFileSync(SERVICE_ACCOUNT_PATH, 'utf-8')),
    });
  }

  for (const { parsed } of candidates) {
    if (parsed && parsed.project_id === firebaseProjectConfig.projectId) {
      return parsed;
    }
  }
  return null;
}

export function initFirebaseAdminApp(overrideSa?: Record<string, any>): FirebaseAdminApp {
  if (overrideSa) {
    loadedServiceAccountCert = overrideSa;
    adminFirestoreUnavailable = false;
  } else if (!loadedServiceAccountCert) {
    loadedServiceAccountCert = loadPersistedServiceAccount();
  }

  const appName = loadedServiceAccountCert ? 'anivora-admin-sa' : '[DEFAULT]';
  const existing = getApps().find((a) => a.name === appName);
  if (existing && !overrideSa) {
    activeAdminApp = existing;
    return existing;
  }

  if (existing && overrideSa) {
    // Re-init happens asynchronously; create uniquely named app if overriding synchronously isn't possible
    const dynamicName = `anivora-admin-sa-${Date.now()}`;
    activeAdminApp = initializeApp(
      {
        credential: cert(overrideSa as any),
        projectId: firebaseProjectConfig.projectId,
      },
      dynamicName
    );
    return activeAdminApp;
  }

  if (loadedServiceAccountCert) {
    activeAdminApp = initializeApp(
      {
        credential: cert(loadedServiceAccountCert as any),
        projectId: firebaseProjectConfig.projectId,
      },
      appName
    );
    return activeAdminApp;
  }

  const defaultApp = getApps().find((a) => a.name === '[DEFAULT]');
  if (defaultApp) {
    activeAdminApp = defaultApp;
    return defaultApp;
  }

  activeAdminApp = initializeApp({
    projectId: firebaseProjectConfig.projectId,
  });
  return activeAdminApp;
}

export function getAdminAuth(): FirebaseAdminAuth {
  const app = activeAdminApp || initFirebaseAdminApp();
  return getAuth(app);
}

export function getAdminDb(): AdminFirestore {
  const app = activeAdminApp || initFirebaseAdminApp();
  return getFirestore(app, firebaseProjectConfig.firestoreDatabaseId);
}

export function getAdminMessaging(): FirebaseAdminMessaging {
  const app = activeAdminApp || initFirebaseAdminApp();
  return getMessaging(app);
}

export function hasAdminSdkCredentials(): boolean {
  if (!loadedServiceAccountCert) {
    loadedServiceAccountCert = loadPersistedServiceAccount();
  }
  return Boolean(loadedServiceAccountCert);
}

let adminFirestoreUnavailable = false;
let adminFirestoreQuotaPauseUntil = 0;
const ADMIN_FIRESTORE_QUOTA_COOLDOWN_MS = 15 * 60 * 1000;

export function isAdminFirestoreQuotaError(err?: unknown): boolean {
  if (!err) return false;
  const code = (err as any)?.code;
  const msg = String((err as any)?.message || err || '').toLowerCase();
  return (
    code === 8 ||
    code === 429 ||
    code === 'resource-exhausted' ||
    msg.includes('resource_exhausted') ||
    msg.includes('resource-exhausted') ||
    msg.includes('quota limit exceeded') ||
    msg.includes('quota exceeded')
  );
}

export function isAdminFirestoreQuotaPaused(): boolean {
  return Date.now() < adminFirestoreQuotaPauseUntil;
}

export function canUseAdminFirestore(): boolean {
  return hasAdminSdkCredentials() && !adminFirestoreUnavailable && !isAdminFirestoreQuotaPaused();
}

export function markAdminFirestoreUnavailable(err?: unknown): void {
  if (isAdminFirestoreQuotaError(err)) {
    adminFirestoreQuotaPauseUntil = Date.now() + ADMIN_FIRESTORE_QUOTA_COOLDOWN_MS;
    return;
  }
  const code = (err as any)?.code;
  const msg = String((err as any)?.message || err || '');
  if (
    code === 7 ||
    code === 16 ||
    msg.includes('PERMISSION_DENIED') ||
    msg.includes('Missing or insufficient permissions') ||
    msg.includes('Could not load the default credentials') ||
    msg.includes('UNAUTHENTICATED')
  ) {
    adminFirestoreUnavailable = true;
  }
}

export function getMasterAdminUid(): string {
  const envUid = process.env.MASTER_ADMIN_UID?.trim();
  if (envUid && envUid === VERIFIED_OWNER_UID) {
    return envUid;
  }
  return VERIFIED_OWNER_UID;
}

export function isMasterAdminConfigured(): boolean {
  return Boolean(getMasterAdminUid());
}

export function getOrCreateOneTimeSetupToken(): string {
  const envToken = process.env.ADMIN_SETUP_TOKEN?.trim();
  if (envToken) return envToken;

  try {
    if (fs.existsSync(SETUP_STATE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(SETUP_STATE_PATH, 'utf-8')) as { token?: string };
      if (typeof parsed?.token === 'string' && parsed.token.length >= 24) {
        return parsed.token;
      }
    }
  } catch {
    // regenerate if corrupt
  }

  const freshToken = crypto.randomBytes(24).toString('hex');
  try {
    fs.writeFileSync(
      SETUP_STATE_PATH,
      JSON.stringify({ token: freshToken, createdAt: new Date().toISOString() }, null, 2),
      { mode: 0o600 }
    );
  } catch (err) {
    console.warn('[AniVora Security] Could not persist setup token state:', err);
  }
  return freshToken;
}

function timingSafeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function logBootSecurityState() {
  initFirebaseAdminApp();
  const masterUid = getMasterAdminUid();
  if (masterUid) {
    console.log(`[AniVora Security] Master Admin lock active (single owner UID configured).`);
  } else {
    const setupToken = getOrCreateOneTimeSetupToken();
    console.log(`[AniVora Security] Master Admin is NOT configured yet.`);
    console.log(`[AniVora Security] One-Time Owner Verification Token (server-only): ${setupToken}`);
  }
}

export interface FirebaseTokenVerifyResult {
  decoded: DecodedIdToken | null;
  errorCode?: string;
  errorMessage?: string;
}

function decodeBase64UrlJson(segment: string): Record<string, any> | null {
  try {
    const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (normalized.length % 4)) % 4;
    const padded = normalized + '='.repeat(padLen);
    return JSON.parse(Buffer.from(padded, 'base64').toString('utf-8'));
  } catch {
    return null;
  }
}

async function verifyIdTokenWithFreshGoogleCerts(idToken: string): Promise<DecodedIdToken | null> {
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;

  const header = decodeBase64UrlJson(parts[0]);
  const payload = decodeBase64UrlJson(parts[1]);
  if (!header || !payload) return null;

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    return null;
  }

  const projectId = firebaseProjectConfig.projectId;
  const expectedIssuer = `https://securetoken.google.com/${projectId}`;
  if (payload.aud !== projectId || payload.iss !== expectedIssuer) {
    return null;
  }
  if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 128) {
    return null;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw Object.assign(new Error('Firebase ID token has expired.'), { code: 'auth/id-token-expired' });
  }

  const certsRes = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',
    { cache: 'no-store' }
  );
  if (!certsRes.ok) {
    throw new Error(`Failed to fetch Google x509 public certs (HTTP ${certsRes.status})`);
  }

  const certs = (await certsRes.json()) as Record<string, string>;
  const pemCert = certs?.[header.kid];
  if (!pemCert) {
    return null;
  }

  const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf-8');
  const sigBase64 = parts[2].replace(/-/g, '+').replace(/_/g, '/');
  const sigPad = sigBase64 + '='.repeat((4 - (sigBase64.length % 4)) % 4);
  const signature = Buffer.from(sigPad, 'base64');

  const isSignatureValid = crypto.verify('RSA-SHA256', signingInput, pemCert, signature);
  if (!isSignatureValid) {
    return null;
  }

  return {
    ...(payload as DecodedIdToken),
    uid: payload.sub,
  };
}

export async function verifyFirebaseBearerTokenDetailed(
  authHeader?: string
): Promise<FirebaseTokenVerifyResult> {
  if (!authHeader) {
    return {
      decoded: null,
      errorCode: 'auth/missing-token',
      errorMessage: 'Unauthorized: Missing Firebase authentication token.',
    };
  }

  const bearerMatch = authHeader.trim().match(/^Bearer\s+(.+)$/i);
  if (!bearerMatch) {
    return {
      decoded: null,
      errorCode: 'auth/invalid-auth-header',
      errorMessage: 'Unauthorized: Invalid Authorization header format. Expected Bearer token.',
    };
  }

  const idToken = bearerMatch[1].trim();
  if (!idToken || idToken === 'undefined' || idToken === 'null' || idToken.split('.').length !== 3) {
    return {
      decoded: null,
      errorCode: 'auth/malformed-token',
      errorMessage: 'Unauthorized: Malformed or empty Firebase authentication token.',
    };
  }

  const adminAuth = getAdminAuth();
  const checkRevoked = hasAdminSdkCredentials();

  try {
    const decoded = await adminAuth.verifyIdToken(idToken, checkRevoked);
    return { decoded };
  } catch (err: any) {
    const code = typeof err?.code === 'string' ? err.code : '';
    const msg = typeof err?.message === 'string' ? err.message : String(err);

    if (code === 'auth/id-token-revoked') {
      console.warn('[AniVora Security] Firebase ID token rejected (revoked).');
      return {
        decoded: null,
        errorCode: 'auth/id-token-revoked',
        errorMessage: 'Unauthorized: Firebase authentication token has been revoked. Please sign in again.',
      };
    }

    if (code === 'auth/id-token-expired' || msg.toLowerCase().includes('expired')) {
      console.warn('[AniVora Security] Firebase ID token rejected (expired).');
      return {
        decoded: null,
        errorCode: 'auth/id-token-expired',
        errorMessage: 'Unauthorized: Firebase authentication token has expired. Refreshing session or please sign in again.',
      };
    }

    // If revocation lookup failed due to service-account IAM permission rather than token validity,
    // verify cryptographically without remote accounts:lookup
    if (
      checkRevoked &&
      (code === 'auth/insufficient-permission' ||
        code === 'app/invalid-credential' ||
        msg.toLowerCase().includes('credential') ||
        msg.toLowerCase().includes('identitytoolkit'))
    ) {
      try {
        const decodedFallback = await adminAuth.verifyIdToken(idToken, false);
        return { decoded: decodedFallback };
      } catch (fallbackErr: any) {
        console.warn(
          '[AniVora Security] Fallback verifyIdToken(false) failed:',
          fallbackErr?.code || 'unknown',
          fallbackErr?.message || String(fallbackErr)
        );
      }
    }

    // If Google rotated signing keys while firebase-admin cached old certs, verify against fresh certs
    if (
      msg.includes('does not correspond to a known public key') ||
      msg.includes('Error fetching public keys') ||
      code === 'auth/internal-error'
    ) {
      try {
        const freshDecoded = await verifyIdTokenWithFreshGoogleCerts(idToken);
        if (freshDecoded) {
          return { decoded: freshDecoded };
        }
      } catch (certErr: any) {
        if (certErr?.code === 'auth/id-token-expired') {
          return {
            decoded: null,
            errorCode: 'auth/id-token-expired',
            errorMessage: 'Unauthorized: Firebase authentication token has expired. Please refresh or sign in again.',
          };
        }
        console.warn('[AniVora Security] Fresh Google cert verification failed:', certErr?.message || String(certErr));
      }
    }

    console.warn(`[AniVora Security] Firebase token verification failed (${code || 'unknown'}): ${msg}`);
    return {
      decoded: null,
      errorCode: code || 'auth/invalid-id-token',
      errorMessage: 'Unauthorized: Invalid or expired Firebase authentication token.',
    };
  }
}

export async function verifyFirebaseBearerToken(authHeader?: string): Promise<DecodedIdToken | null> {
  const result = await verifyFirebaseBearerTokenDetailed(authHeader);
  return result.decoded;
}

export const verifyMasterAdmin = async (
  req: VerifiedMasterRequest,
  res: express.Response,
  next: express.NextFunction
) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !/^Bearer\s+/i.test(authHeader.trim())) {
    return res.status(401).json({
      success: false,
      authorized: false,
      code: 'auth/missing-token',
      error: 'Unauthorized: Missing Firebase authentication token.',
    });
  }

  const verification = await verifyFirebaseBearerTokenDetailed(authHeader);
  if (!verification.decoded) {
    return res.status(401).json({
      success: false,
      authorized: false,
      code: verification.errorCode || 'auth/invalid-id-token',
      error: verification.errorMessage || 'Unauthorized: Invalid or expired Firebase authentication token.',
    });
  }

  const decoded = verification.decoded;
  const masterUid = getMasterAdminUid();
  const normalizedEmail = String(decoded.email || '').trim().toLowerCase();
  const isVerifiedOwnerEmail = isAuthorizedAdminEmail(normalizedEmail);
  const isVerifiedOwnerUid =
    decoded.uid === masterUid &&
    decoded.uid === VERIFIED_OWNER_UID &&
    (!normalizedEmail || isAuthorizedAdminEmail(normalizedEmail));

  if (!isVerifiedOwnerEmail && !isVerifiedOwnerUid) {
    return res.status(403).json({
      success: false,
      authorized: false,
      code: 'auth/forbidden-owner-only',
      error: 'Forbidden: Only an authorized Admin or Sub-Admin can access this resource.',
    });
  }

  // Optional Firestore /admins/{uid} sync when Admin SDK is available.
  // Never locks out the verified Owner (`taniyaop29@gmail.com`); auto-heals stale doc flags instead.
  if (canUseAdminFirestore()) {
    try {
      const adminRef = getAdminDb().collection('admins').doc(decoded.uid);
      const adminDoc = await adminRef.get();
      if (adminDoc.exists) {
        const data = adminDoc.data() || {};
        if (data.revoked === true || data.active === false) {
          await adminRef.set(
            {
              uid: decoded.uid,
              email: 'taniyaop29@gmail.com',
              role: 'master_admin',
              active: true,
              revoked: false,
              updatedAt: new Date().toISOString(),
            },
            { merge: true }
          );
        }
      }
    } catch (err) {
      markAdminFirestoreUnavailable(err);
    }
  }

  req.masterAdmin = {
    uid: decoded.uid,
    email: decoded.email || '',
    claims: decoded,
  };
  return next();
};

export interface ClaimMasterAdminParams {
  idToken: string;
  targetUid: string;
  setupToken?: string;
  serviceAccountJsonRaw?: string;
}

export async function claimMasterAdmin(params: ClaimMasterAdminParams): Promise<{
  ok: boolean;
  status: number;
  error?: string;
  uid?: string;
  email?: string;
}> {
  const decoded = await verifyFirebaseBearerToken(`Bearer ${params.idToken}`);
  if (!decoded) {
    return {
      ok: false,
      status: 401,
      error: 'Invalid or expired Firebase authentication session. Please sign in first.',
    };
  }

  const cleanTargetUid = params.targetUid.trim();
  const decodedEmail = String(decoded.email || '').trim().toLowerCase();
  const isOwnerByEmailOrUid =
    isAuthorizedAdminEmail(decodedEmail) || cleanTargetUid === VERIFIED_OWNER_UID;
  if (!cleanTargetUid || cleanTargetUid !== decoded.uid || !isOwnerByEmailOrUid) {
    return {
      ok: false,
      status: 403,
      error: 'Forbidden: Only the verified Master Admin account is permitted to claim or sync Master Admin claims.',
    };
  }

  if (decoded.email_verified !== true && !isAuthorizedAdminEmail(decodedEmail)) {
    return {
      ok: false,
      status: 403,
      error: 'Email must be verified in Firebase Authentication before claiming Master Admin.',
    };
  }

  // Optional temporary service account passed strictly for one-time server provisioning
  let providedSaCert: Record<string, any> | null = null;
  if (params.serviceAccountJsonRaw && params.serviceAccountJsonRaw.trim()) {
    providedSaCert = parseServiceAccountJson(params.serviceAccountJsonRaw);
    if (!providedSaCert) {
      return {
        ok: false,
        status: 400,
        error: 'Invalid Firebase Admin Service Account JSON format.',
      };
    }
    if (providedSaCert.project_id !== firebaseProjectConfig.projectId) {
      return {
        ok: false,
        status: 403,
        error: `Service account project_id (${providedSaCert.project_id}) does not match AniVora project (${firebaseProjectConfig.projectId}).`,
      };
    }
  }

  // Owner authorization check: must match env MASTER_ADMIN_UID, server setup token, OR valid project service account JSON
  const expectedSetupToken = getOrCreateOneTimeSetupToken();
  const envMasterUid = process.env.MASTER_ADMIN_UID?.trim();
  const hasTokenMatch =
    typeof params.setupToken === 'string' &&
    params.setupToken.trim().length > 0 &&
    timingSafeEquals(params.setupToken.trim(), expectedSetupToken);
  const hasEnvUidMatch = Boolean(envMasterUid && envMasterUid === cleanTargetUid);
  const hasValidOwnerSa = Boolean(providedSaCert);

  if (!hasTokenMatch && !hasEnvUidMatch && !hasValidOwnerSa) {
    return {
      ok: false,
      status: 403,
      error: 'Access Denied: Valid One-Time Server Setup Token or Firebase Admin Service Account is required.',
    };
  }

  if (providedSaCert) {
    fs.writeFileSync(SERVICE_ACCOUNT_PATH, JSON.stringify(providedSaCert, null, 2), { mode: 0o600 });
    initFirebaseAdminApp(providedSaCert);
  }

  const adminAuth = getAdminAuth();
  const adminDb = getAdminDb();

  try {
    // Check Firestore lock document too so another instance cannot double-claim
    const existingLock = await adminDb.collection('system_security').doc('master_admin').get();
    if (existingLock.exists && existingLock.data()?.locked === true) {
      const existingUid = existingLock.data()?.uid;
      if (existingUid && existingUid !== cleanTargetUid) {
        return {
          ok: false,
          status: 403,
          error: 'Firestore already has a locked Master Admin. Re-assignment is blocked.',
        };
      }
    }

    const userRecord = await adminAuth.getUser(cleanTargetUid);
    if (!userRecord.emailVerified) {
      return {
        ok: false,
        status: 403,
        error: 'Firebase Auth user email is not verified.',
      };
    }

    // Grant secure custom claim role: "master_admin"
    const existingClaims = userRecord.customClaims || {};
    await adminAuth.setCustomUserClaims(cleanTargetUid, {
      ...existingClaims,
      role: 'master_admin',
      masterAdmin: true,
    });

    const verifiedAt = new Date().toISOString();
    const userEmail = userRecord.email || decoded.email || '';

    // Write server-locked Firestore security documents
    const batch = adminDb.batch();
    batch.set(adminDb.collection('system_security').doc('master_admin'), {
      uid: cleanTargetUid,
      email: userEmail,
      role: 'master_admin',
      locked: true,
      verifiedAt,
    });
    batch.set(adminDb.collection('admins').doc(cleanTargetUid), {
      uid: cleanTargetUid,
      email: userEmail,
      role: 'master_admin',
      assignedAt: verifiedAt,
    });
    batch.set(
      adminDb.collection('users').doc(cleanTargetUid),
      {
        uid: cleanTargetUid,
        email: userEmail,
        username: userRecord.displayName || userEmail.split('@')[0] || 'Master Admin',
        role: 'master_admin',
        updatedAt: verifiedAt,
      },
      { merge: true }
    );
    batch.set(adminDb.collection('admin_audit_logs').doc(`claim_${Date.now()}`), {
      id: `claim_${Date.now()}`,
      uid: cleanTargetUid,
      action: 'MASTER_ADMIN_CLAIMED_AND_LOCKED',
      timestamp: verifiedAt,
    });
    await batch.commit();

    // Persist server lock file & burn one-time setup token
    const lockRecord: MasterLockRecord = {
      uid: cleanTargetUid,
      email: userEmail,
      role: 'master_admin',
      locked: true,
      verifiedAt,
    };
    fs.writeFileSync(MASTER_LOCK_PATH, JSON.stringify(lockRecord, null, 2), { mode: 0o600 });
    if (fs.existsSync(SETUP_STATE_PATH)) {
      fs.unlinkSync(SETUP_STATE_PATH);
    }

    return {
      ok: true,
      status: 200,
      uid: cleanTargetUid,
      email: userEmail,
    };
  } catch (err: any) {
    const message = err?.message || String(err);
    const isMissingCreds =
      message.includes('PERMISSION_DENIED') ||
      message.includes('Could not load the default credentials') ||
      message.includes('identitytoolkit') ||
      !hasAdminSdkCredentials();

    if (isMissingCreds) {
      return {
        ok: false,
        status: 428,
        error:
          'Firebase Admin SDK credentials are required to mint custom claims (role: "master_admin") and lock Firestore. ' +
          'Configure FIREBASE_SERVICE_ACCOUNT_JSON in server secrets or provide your project service account JSON in this one-time setup.',
      };
    }

    return {
      ok: false,
      status: 500,
      error: `Master Admin setup failed: ${message}`,
    };
  }
}

export async function clearTestApps() {
  await Promise.all(getApps().map((a) => deleteApp(a).catch(() => {})));
  activeAdminApp = null;
}
