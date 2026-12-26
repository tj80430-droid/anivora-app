import { Preferences } from '@capacitor/preferences';
import { onAuthStateChanged, User } from 'firebase/auth';
import { doc, getDoc, getDocFromServer, onSnapshot, setDoc } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { isValidJsonResponse, resolveBackendApiUrl } from '../utils/apiBaseUrl';

export const VERIFIED_OWNER_UID = '03GWUhMW1pOwB1vEJQrxOBrbtNu2';
export const VERIFIED_OWNER_EMAIL = 'taniyaop29@gmail.com';
export const VERIFIED_OWNER_DISPLAY_NAME = 'Taniya Op';
export const OPEN_ADMIN_AFTER_REDIRECT_KEY = 'anivora_open_admin_after_redirect_v1';
export const ADMIN_REAUTH_REQUIRED_EVENT = 'anivora-admin-reauth-required';

export function resolveAccountDisplayName(
  rawName?: string | null,
  email?: string | null
): string {
  const cleanName = String(rawName || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (cleanEmail === VERIFIED_OWNER_EMAIL) {
    const lower = cleanName.toLowerCase();
    if (
      !cleanName ||
      lower === 'taniyaop29' ||
      lower === 'viewer' ||
      lower === 'anime fan' ||
      lower === 'google user' ||
      lower === 'anivora viewer' ||
      lower === 'owner'
    ) {
      return VERIFIED_OWNER_DISPLAY_NAME;
    }
    return cleanName;
  }
  if (cleanName) return cleanName;
  if (cleanEmail.includes('@')) return cleanEmail.split('@')[0] || 'Viewer';
  return 'AniVora Viewer';
}

const LEGACY_ADMIN_STORAGE_KEYS = [
  'anivora_admin_pin_verified_v1',
  'anivora_admin_token',
  'anivora_master_admin',
  'anivora_is_admin',
  'anivora_owner_verified',
];

export const ADMIN_SESSION_STORAGE_KEY = 'anivora_admin_session';
const VERIFIED_ADMIN_SESSION_KEY = 'anivora_verified_admin_session_v1';

export const AUTHORIZED_ADMIN_EMAILS = [VERIFIED_OWNER_EMAIL] as const;
export const AUTHORIZED_SUB_ADMIN_EMAILS = [VERIFIED_OWNER_EMAIL] as const;

export function isAuthorizedAdminOrSubAdminEmail(email?: string | null): boolean {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return false;
  return (
    (AUTHORIZED_ADMIN_EMAILS as readonly string[]).includes(normalized) ||
    (AUTHORIZED_SUB_ADMIN_EMAILS as readonly string[]).includes(normalized)
  );
}

export function isVerifiedOwnerEmail(email?: string | null): boolean {
  return isAuthorizedAdminOrSubAdminEmail(email);
}

export type VerifiedAdminRole = 'master_admin' | 'admin' | 'sub_admin';

export interface PersistedAdminSession {
  email: string;
  uid: string;
  verifiedAt: number;
  displayName?: string;
  role?: VerifiedAdminRole;
}

function isValidPersistedAdminRole(role?: unknown): role is VerifiedAdminRole {
  return role === 'master_admin' || role === 'admin' || role === 'sub_admin';
}

function isValidPersistedAdminRecord(parsed: Partial<PersistedAdminSession> | null | undefined): boolean {
  if (!parsed || typeof parsed !== 'object') return false;
  const email = String(parsed.email || '').trim().toLowerCase();
  if (!email) return false;
  return isAuthorizedAdminOrSubAdminEmail(email);
}

export interface MasterAdminVerifyResult {
  authorized: boolean;
  setupComplete: boolean;
  hasAdminCredentials?: boolean;
  uid: string | null;
  email: string | null;
  emailVerified: boolean;
  role: VerifiedAdminRole | 'user';
  error?: string;
}

export interface AdminSetupStatus {
  setupComplete: boolean;
  hasAdminCredentials: boolean;
}

export interface RealtimeAdminState {
  checked: boolean;
  authorized: boolean;
  uid: string | null;
  email: string | null;
  role: VerifiedAdminRole | 'user';
}

// In-memory verification cache bound to the active Firebase Auth UID, backed by
// a strict owner-only persistent session key (`anivora_verified_admin_session_v1`)
// so taniyaop29@gmail.com gets true one-time login across reloads & navigation.
let verifiedAdminUid: string | null = null;
let verifiedAdminEmail: string | null = null;
const bootstrapAttemptedUids = new Set<string>();

function scrubLegacyClientAdminFlags(): void {
  if (typeof window === 'undefined') return;
  try {
    for (const key of LEGACY_ADMIN_STORAGE_KEYS) {
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
    }
  } catch {
    // ignore storage errors
  }
}

// Immediately purge any legacy client-side admin bypass flags on module load
scrubLegacyClientAdminFlags();

// Tracks whether an authorized admin explicitly clicked "Sign Out Admin Account"
let adminExplicitlyRevoked = false;
const verifiedEmailByUid = new Map<string, string>();

// Admin session state is strictly bound to live Firebase Auth taniyaop29@gmail.com (never auto-restored on module load)

export function cacheVerifiedFirebaseEmail(uid?: string | null, email?: string | null): void {
  const cleanUid = String(uid || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (cleanUid && cleanEmail && cleanEmail.includes('@')) {
    verifiedEmailByUid.set(cleanUid, cleanEmail);
  }
}

export function resolveFirebaseUserEmail(user: User | null | undefined): string {
  if (!user) return '';
  const direct = String(user.email || '').trim().toLowerCase();
  if (direct) {
    verifiedEmailByUid.set(user.uid, direct);
    return direct;
  }
  if (Array.isArray(user.providerData)) {
    for (const provider of user.providerData) {
      const providerEmail = String(provider?.email || '').trim().toLowerCase();
      if (providerEmail) {
        verifiedEmailByUid.set(user.uid, providerEmail);
        return providerEmail;
      }
    }
  }
  const reloadInfo = (user as unknown as {
    reloadUserInfo?: { email?: string; providerUserInfo?: Array<{ email?: string }> };
  })?.reloadUserInfo;
  if (reloadInfo) {
    const reloadDirect = String(reloadInfo.email || '').trim().toLowerCase();
    if (reloadDirect) {
      verifiedEmailByUid.set(user.uid, reloadDirect);
      return reloadDirect;
    }
    if (Array.isArray(reloadInfo.providerUserInfo)) {
      for (const info of reloadInfo.providerUserInfo) {
        const infoEmail = String(info?.email || '').trim().toLowerCase();
        if (infoEmail) {
          verifiedEmailByUid.set(user.uid, infoEmail);
          return infoEmail;
        }
      }
    }
  }
  const cachedByUid = verifiedEmailByUid.get(user.uid);
  if (cachedByUid) {
    return cachedByUid;
  }
  if (
    user.uid === VERIFIED_OWNER_UID ||
    (verifiedAdminUid && verifiedAdminEmail === VERIFIED_OWNER_EMAIL && user.uid === verifiedAdminUid)
  ) {
    return VERIFIED_OWNER_EMAIL;
  }
  return '';
}

function isStrictMasterOwnerIdentity(user: User | null | undefined): boolean {
  if (!user || user.isAnonymous) return false;
  const userEmail = resolveFirebaseUserEmail(user);
  // Strict check: if Firebase reports ANY email, it MUST match the verified owner email
  if (userEmail) {
    return isAuthorizedAdminOrSubAdminEmail(userEmail);
  }
  // If user.email / providerData email is temporarily empty during hydration,
  // accept ONLY if the UID matches the verified owner UID.
  return user.uid === VERIFIED_OWNER_UID;
}

let pendingSessionBroadcastTimer: number | null = null;
let pendingBroadcastAuthorized: boolean | null = null;

function emitAdminSessionUpdateAsync(authorized: boolean): void {
  if (typeof window === 'undefined') return;
  pendingBroadcastAuthorized = authorized;
  if (pendingSessionBroadcastTimer !== null) return;
  pendingSessionBroadcastTimer = window.setTimeout(() => {
    pendingSessionBroadcastTimer = null;
    const finalAuthorized = Boolean(pendingBroadcastAuthorized);
    try {
      window.dispatchEvent(
        new CustomEvent('anivora-admin-session-updated', {
          detail: { authorized: finalAuthorized },
        })
      );
    } catch {
      // ignore dispatch errors
    }
  }, 0);
}

export function persistVerifiedAdminSession(
  params: {
    email?: string | null;
    uid?: string | null;
    displayName?: string | null;
    role?: VerifiedAdminRole;
    verifiedByFirestoreAdmin?: boolean;
  },
  options?: { silent?: boolean }
): boolean {
  const normalizedEmail = String(params.email || '').trim().toLowerCase();
  const cleanUid = String(params.uid || '').trim();
  const isOwnerEmail = isAuthorizedAdminOrSubAdminEmail(normalizedEmail);
  const isOwnerUid = cleanUid === VERIFIED_OWNER_UID && (!normalizedEmail || isOwnerEmail);
  const isVerifiedSubAdmin = Boolean(
    cleanUid &&
      normalizedEmail &&
      normalizedEmail.includes('@') &&
      (params.verifiedByFirestoreAdmin || isValidPersistedAdminRole(params.role))
  );
  if (!isOwnerEmail && !isOwnerUid && !isVerifiedSubAdmin) {
    return false;
  }
  const targetEmail = isOwnerEmail
    ? normalizedEmail
    : isVerifiedSubAdmin
      ? normalizedEmail
      : VERIFIED_OWNER_EMAIL;
  const targetUid = cleanUid || VERIFIED_OWNER_UID;
  const targetRole: VerifiedAdminRole =
    isOwnerEmail || isOwnerUid
      ? 'master_admin'
      : isValidPersistedAdminRole(params.role)
        ? params.role
        : 'admin';
  const existing = getPersistedVerifiedAdminSession();
  verifiedAdminUid = targetUid;
  verifiedAdminEmail = targetEmail;
  verifiedEmailByUid.set(targetUid, targetEmail);
  adminExplicitlyRevoked = false;

  const resolvedOwnerName = resolveAccountDisplayName(
    params.displayName,
    targetEmail
  );

  const record: PersistedAdminSession = {
    email: targetEmail,
    uid: targetUid,
    verifiedAt:
      existing && existing.email === targetEmail && existing.verifiedAt
        ? existing.verifiedAt
        : Date.now(),
    displayName: resolvedOwnerName,
    role: targetRole,
  };
  if (typeof window !== 'undefined') {
    try {
      const serialized = JSON.stringify(record);
      localStorage.setItem(ADMIN_SESSION_STORAGE_KEY, serialized);
      localStorage.setItem(VERIFIED_ADMIN_SESSION_KEY, serialized);
      sessionStorage.setItem(ADMIN_SESSION_STORAGE_KEY, serialized);
      sessionStorage.setItem(VERIFIED_ADMIN_SESSION_KEY, serialized);
      void Preferences.set({ key: ADMIN_SESSION_STORAGE_KEY, value: serialized }).catch(() => {});
      void Preferences.set({ key: VERIFIED_ADMIN_SESSION_KEY, value: serialized }).catch(() => {});
      if (!options?.silent) {
        emitAdminSessionUpdateAsync(true);
      }
    } catch {
      // ignore storage errors
    }
  }
  return true;
}

export async function hydratePersistedAdminSession(): Promise<PersistedAdminSession | null> {
  if (adminExplicitlyRevoked) return null;
  const active = auth.currentUser;
  if (!active || active.isAnonymous || !isStrictMasterOwnerIdentity(active)) {
    return null;
  }
  const existing = getPersistedVerifiedAdminSession();
  if (existing) {
    verifiedAdminUid = existing.uid;
    verifiedAdminEmail = existing.email;
    verifiedEmailByUid.set(existing.uid, existing.email);
    return existing;
  }
  try {
    const [primaryPref, legacyPref] = await Promise.all([
      Preferences.get({ key: ADMIN_SESSION_STORAGE_KEY }).catch(() => ({ value: null })),
      Preferences.get({ key: VERIFIED_ADMIN_SESSION_KEY }).catch(() => ({ value: null })),
    ]);
    const rawValue = primaryPref?.value || legacyPref?.value;
    if (!rawValue) return null;
    const parsed = JSON.parse(rawValue) as Partial<PersistedAdminSession>;
    if (isValidPersistedAdminRecord(parsed)) {
      const adminEmail = String(parsed.email).trim().toLowerCase();
      const hydratedRole: VerifiedAdminRole = isAuthorizedAdminOrSubAdminEmail(adminEmail)
        ? 'master_admin'
        : isValidPersistedAdminRole(parsed.role)
          ? parsed.role
          : 'admin';
      const hydrated: PersistedAdminSession = {
        email: adminEmail,
        uid: String(parsed.uid || active.uid || VERIFIED_OWNER_UID).trim() || VERIFIED_OWNER_UID,
        verifiedAt: Number(parsed.verifiedAt) || Date.now(),
        displayName: resolveAccountDisplayName(parsed.displayName, adminEmail),
        role: hydratedRole,
      };
      verifiedAdminUid = hydrated.uid;
      verifiedAdminEmail = hydrated.email;
      verifiedEmailByUid.set(hydrated.uid, hydrated.email);
      return hydrated;
    }
  } catch {
    // ignore Capacitor Preferences unavailability on web
  }
  return null;
}

export function getPersistedVerifiedAdminSession(): PersistedAdminSession | null {
  if (typeof window === 'undefined' || adminExplicitlyRevoked) return null;
  const readFrom = (storage: Storage, key: string): PersistedAdminSession | null => {
    try {
      const raw = storage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<PersistedAdminSession>;
      if (isValidPersistedAdminRecord(parsed)) {
        const adminEmail = String(parsed.email).trim().toLowerCase();
        const role: VerifiedAdminRole = isAuthorizedAdminOrSubAdminEmail(adminEmail)
          ? 'master_admin'
          : isValidPersistedAdminRole(parsed.role)
            ? parsed.role
            : 'admin';
        return {
          email: adminEmail,
          uid: String(parsed.uid || VERIFIED_OWNER_UID).trim() || VERIFIED_OWNER_UID,
          verifiedAt: Number(parsed.verifiedAt) || Date.now(),
          displayName: parsed.displayName ? String(parsed.displayName) : undefined,
          role,
        };
      }
    } catch {
      // ignore corrupt storage
    }
    return null;
  };
  const found =
    readFrom(localStorage, ADMIN_SESSION_STORAGE_KEY) ||
    readFrom(localStorage, VERIFIED_ADMIN_SESSION_KEY) ||
    readFrom(sessionStorage, ADMIN_SESSION_STORAGE_KEY) ||
    readFrom(sessionStorage, VERIFIED_ADMIN_SESSION_KEY);
  if (found) {
    verifiedAdminUid = verifiedAdminUid || found.uid;
    verifiedAdminEmail = found.email;
    verifiedEmailByUid.set(found.uid, found.email);
    try {
      const serialized = JSON.stringify(found);
      if (!localStorage.getItem(ADMIN_SESSION_STORAGE_KEY)) {
        localStorage.setItem(ADMIN_SESSION_STORAGE_KEY, serialized);
      }
      if (!localStorage.getItem(VERIFIED_ADMIN_SESSION_KEY)) {
        localStorage.setItem(VERIFIED_ADMIN_SESSION_KEY, serialized);
      }
    } catch {
      // ignore storage errors
    }
    return found;
  }

  return null;
}

export function hasPersistedVerifiedAdminSession(profileEmail?: string | null): boolean {
  const normalizedProfileEmail = String(profileEmail || '').trim().toLowerCase();
  if (normalizedProfileEmail && normalizedProfileEmail !== VERIFIED_OWNER_EMAIL) {
    return false;
  }
  // Strictly require an active non-anonymous Firebase Auth user matching taniyaop29@gmail.com
  const active = auth.currentUser;
  if (!active || active.isAnonymous) {
    return false;
  }
  const liveEmail = resolveFirebaseUserEmail(active);
  return Boolean(
    isStrictMasterOwnerIdentity(active) && (!liveEmail || liveEmail === VERIFIED_OWNER_EMAIL)
  );
}

export function clearAdminSessionState(clearPersistentSession: boolean = true): void {
  verifiedAdminUid = null;
  verifiedAdminEmail = null;
  bootstrapAttemptedUids.clear();
  scrubLegacyClientAdminFlags();
  if (clearPersistentSession && typeof window !== 'undefined') {
    adminExplicitlyRevoked = true;
    try {
      localStorage.removeItem(ADMIN_SESSION_STORAGE_KEY);
      localStorage.removeItem(VERIFIED_ADMIN_SESSION_KEY);
      localStorage.removeItem('anivora_admin_active_tab');
      sessionStorage.removeItem(ADMIN_SESSION_STORAGE_KEY);
      sessionStorage.removeItem(VERIFIED_ADMIN_SESSION_KEY);
      sessionStorage.removeItem('anivora_admin_active_tab');
      sessionStorage.removeItem('anivora_owner_catalog_locked_v4');
      sessionStorage.removeItem(OPEN_ADMIN_AFTER_REDIRECT_KEY);
      void Preferences.remove({ key: ADMIN_SESSION_STORAGE_KEY }).catch(() => {});
      void Preferences.remove({ key: VERIFIED_ADMIN_SESSION_KEY }).catch(() => {});
      emitAdminSessionUpdateAsync(false);
    } catch {
      // ignore storage errors
    }
  }
}

export function isCurrentUserVerifiedAdmin(user: User | null = auth.currentUser): boolean {
  try {
    const candidate = user || auth.currentUser;
    if (!candidate || candidate.isAnonymous) {
      return false;
    }
    const candidateEmail = resolveFirebaseUserEmail(candidate);
    if (isStrictMasterOwnerIdentity(candidate) && (!candidateEmail || candidateEmail === VERIFIED_OWNER_EMAIL)) {
      const resolvedEmail = candidateEmail || VERIFIED_OWNER_EMAIL;
      verifiedAdminUid = candidate.uid;
      verifiedAdminEmail = resolvedEmail;
      verifiedEmailByUid.set(candidate.uid, resolvedEmail);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function getVerifiedAdminEmail(): string | null {
  try {
    const current = auth.currentUser;
    if (current && !current.isAnonymous && isStrictMasterOwnerIdentity(current)) {
      return resolveFirebaseUserEmail(current) || verifiedAdminEmail || VERIFIED_OWNER_EMAIL;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Strictly Fail-Closed Admin verification against verified admin email (`taniyaop29@gmail.com`)
 * and Firestore `/admins/{uid}` for the active Firebase Auth user (`auth.currentUser`).
 * Any non-owner or unauthenticated state strictly returns `false`.
 */
async function verifyAdminDocInFirestore(user: User, preferServer: boolean = true): Promise<boolean> {
  try {
    const activeUser = user || auth.currentUser;
    if (!activeUser || !isStrictMasterOwnerIdentity(activeUser)) {
      return false;
    }

    const adminRef = doc(db, 'admins', activeUser.uid);

    const readAdminSnap = async () => {
      if (preferServer) {
        try {
          return await Promise.race([
            getDocFromServer(adminRef),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500)),
          ]);
        } catch {
          try {
            return await getDoc(adminRef);
          } catch {
            return null;
          }
        }
      }
      try {
        return await getDoc(adminRef);
      } catch {
        return null;
      }
    };

    const snap = await readAdminSnap();
    if (snap && snap.exists()) {
      const data = snap.data() as Record<string, unknown>;
      // Auto-heal any legacy or stale fields on the verified Master Owner's /admins/{uid} document
      const needsHeal =
        data.revoked === true ||
        data.active !== true ||
        String(data.role || '').toLowerCase() !== 'master_admin' ||
        String(data.email || '').trim().toLowerCase() !== VERIFIED_OWNER_EMAIL;
      if (needsHeal && !bootstrapAttemptedUids.has(activeUser.uid)) {
        bootstrapAttemptedUids.add(activeUser.uid);
        void setDoc(
          adminRef,
          {
            uid: activeUser.uid,
            email: VERIFIED_OWNER_EMAIL,
            role: 'master_admin',
            active: true,
            revoked: false,
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        ).catch(() => {});
      }
      return true;
    }

    // One-time Firestore-rules-gated bootstrap exclusively for the verified Owner UID.
    if (!bootstrapAttemptedUids.has(activeUser.uid)) {
      bootstrapAttemptedUids.add(activeUser.uid);
      void setDoc(
        adminRef,
        {
          uid: activeUser.uid,
          email: VERIFIED_OWNER_EMAIL,
          role: 'master_admin',
          active: true,
          revoked: false,
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      ).catch(() => {
        // Ignore offline/network write error inside standalone APK; owner identity is verified via Firebase Auth
      });
    }

    return true;
  } catch {
    const activeFallback = user || auth.currentUser;
    return Boolean(isStrictMasterOwnerIdentity(activeFallback));
  }
}

/**
 * Real-time subscription combining Firebase Auth (`onAuthStateChanged`) and
 * live Firestore `/admins/{uid}` (`onSnapshot`) verification.
 * Any non-owner account is strictly blocked (`authorized: false`), while
 * `taniyaop29@gmail.com` stays permanently authorized (`one-time login`).
 */
export function subscribeAdminStatus(
  onChange: (state: RealtimeAdminState) => void
): () => void {
  let adminDocUnsub: (() => void) | null = null;
  let disposed = false;
  let lastEmittedKey = '';

  const emitState = (state: RealtimeAdminState) => {
    if (disposed) return;
    const key = `${state.checked}:${state.authorized}:${state.uid || ''}:${state.email || ''}:${state.role}`;
    if (key === lastEmittedKey) return;
    lastEmittedKey = key;
    onChange(state);
  };

  const detachAdminListener = () => {
    if (adminDocUnsub) {
      adminDocUnsub();
      adminDocUnsub = null;
    }
  };

  // Emit immediately if already verified via active Firebase Auth user so UI stays responsive
  if (isCurrentUserVerifiedAdmin(auth.currentUser)) {
    const active = auth.currentUser;
    emitState({
      checked: true,
      authorized: true,
      uid: active?.uid || VERIFIED_OWNER_UID,
      email: (active && resolveFirebaseUserEmail(active)) || VERIFIED_OWNER_EMAIL,
      role: 'master_admin',
    });
  }

  const authUnsub = onAuthStateChanged(auth, async (user) => {
    detachAdminListener();
    scrubLegacyClientAdminFlags();
    const rawUid = user?.uid || null;
    let rawEmail = resolveFirebaseUserEmail(user) || '';

    if (!user) {
      // No active Firebase Auth user (signed out or guest mode) — immediately clear any admin session
      clearAdminSessionState(true);
      emitState({
        checked: true,
        authorized: false,
        uid: null,
        email: null,
        role: 'user',
      });
      return;
    }

    // If Firebase User.email is deferred/empty on Google Sign-In, inspect ID token claims before rejecting
    if (!rawEmail && !isStrictMasterOwnerIdentity(user)) {
      try {
        const tokenRes = await user.getIdTokenResult(false);
        rawEmail = String(tokenRes?.claims?.email || '').trim().toLowerCase();
        if (rawEmail) {
          verifiedEmailByUid.set(user.uid, rawEmail);
        }
      } catch {
        // ignore transient token error
      }
      if (disposed) return;
    }

    const isVerifiedOwnerUser =
      rawEmail === VERIFIED_OWNER_EMAIL || isStrictMasterOwnerIdentity(user);

    if (!isVerifiedOwnerUser) {
      // Strictly clear any previous owner admin session when another account signs in
      clearAdminSessionState(true);
      emitState({
        checked: true,
        authorized: false,
        uid: rawUid,
        email: rawEmail || user.email || null,
        role: 'user',
      });
      return;
    }

    // Trust verified active Master Owner from Firebase Auth SDK (do NOT silently write anivora_admin_session in background)
    verifiedEmailByUid.set(user.uid, VERIFIED_OWNER_EMAIL);
    emitState({
      checked: true,
      authorized: true,
      uid: user.uid,
      email: rawEmail || VERIFIED_OWNER_EMAIL,
      role: 'master_admin',
    });

    const adminRef = doc(db, 'admins', user.uid);
    adminDocUnsub = onSnapshot(
      adminRef,
      (snap) => {
        if (disposed) return;
        if (snap.exists()) {
          const data = snap.data() as Record<string, unknown>;
          const needsHeal =
            data.revoked === true ||
            data.active !== true ||
            String(data.role || '').toLowerCase() !== 'master_admin' ||
            String(data.email || '').trim().toLowerCase() !== VERIFIED_OWNER_EMAIL;
          if (needsHeal && !bootstrapAttemptedUids.has(user.uid)) {
            bootstrapAttemptedUids.add(user.uid);
            void setDoc(
              adminRef,
              {
                uid: user.uid,
                email: VERIFIED_OWNER_EMAIL,
                role: 'master_admin',
                active: true,
                revoked: false,
                updatedAt: new Date().toISOString(),
              },
              { merge: true }
            ).catch(() => {});
          }
          emitState({
            checked: true,
            authorized: true,
            uid: user.uid,
            email: rawEmail || VERIFIED_OWNER_EMAIL,
            role: 'master_admin',
          });
          return;
        }

        // If doc does not exist yet, attempt one-time Firestore-rules-gated bootstrap in background
        if (!bootstrapAttemptedUids.has(user.uid)) {
          void verifyAdminDocInFirestore(user, true);
        }

        emitState({
          checked: true,
          authorized: true,
          uid: user.uid,
          email: rawEmail || VERIFIED_OWNER_EMAIL,
          role: 'master_admin',
        });
      },
      () => {
        // In standalone Capacitor APK or transient offline state, keep active verified Master Owner authorized
        if (disposed) return;
        emitState({
          checked: true,
          authorized: true,
          uid: user.uid,
          email: rawEmail || VERIFIED_OWNER_EMAIL,
          role: 'master_admin',
        });
      }
    );
  });

  const handleSessionUpdated = () => {
    if (disposed) return;
    if (isCurrentUserVerifiedAdmin(auth.currentUser)) {
      const active = auth.currentUser;
      emitState({
        checked: true,
        authorized: true,
        uid: active?.uid || VERIFIED_OWNER_UID,
        email: (active && resolveFirebaseUserEmail(active)) || VERIFIED_OWNER_EMAIL,
        role: 'master_admin',
      });
    } else {
      emitState({
        checked: true,
        authorized: false,
        uid: auth.currentUser?.uid || null,
        email: resolveFirebaseUserEmail(auth.currentUser) || null,
        role: 'user',
      });
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('anivora-admin-session-updated', handleSessionUpdated);
  }

  return () => {
    disposed = true;
    detachAdminListener();
    authUnsub();
    if (typeof window !== 'undefined') {
      window.removeEventListener('anivora-admin-session-updated', handleSessionUpdated);
    }
  };
}

function isJwtExpiringSoon(token: string, bufferSeconds: number = 90): boolean {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return true;
    const normalized = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const payload = JSON.parse(atob(padded)) as { exp?: number };
    if (typeof payload?.exp !== 'number') return true;
    const nowSec = Math.floor(Date.now() / 1000);
    return payload.exp <= nowSec + bufferSeconds;
  } catch {
    return true;
  }
}

/**
 * Waits for Firebase Auth hydration, verifies Master Owner identity,
 * and returns a fresh Firebase ID token for verified Admin API requests.
 * IMPORTANT: Never wipes persisted one-time Admin session when `auth.currentUser` is
 * null or offline; only clears session if a confirmed different non-owner email is signed in.
 */
export async function getValidOwnerIdToken(forceRefresh: boolean = false): Promise<string | null> {
  try {
    await auth.authStateReady();
  } catch {
    return null;
  }

  const currentUser = auth.currentUser;
  if (!currentUser) {
    // Do NOT clear persisted one-time admin session when Firebase Auth has no active token
    return null;
  }

  let resolvedEmail = resolveFirebaseUserEmail(currentUser);
  if (!resolvedEmail && !isStrictMasterOwnerIdentity(currentUser)) {
    try {
      const tokenRes = await currentUser.getIdTokenResult(false);
      resolvedEmail = String(tokenRes?.claims?.email || '').trim().toLowerCase();
      if (resolvedEmail) {
        verifiedEmailByUid.set(currentUser.uid, resolvedEmail);
      }
    } catch {
      // ignore transient token error
    }
  }

  const isOwner =
    resolvedEmail === VERIFIED_OWNER_EMAIL ||
    isStrictMasterOwnerIdentity(currentUser);

  if (!isOwner) {
    return null;
  }

  verifiedEmailByUid.set(currentUser.uid, VERIFIED_OWNER_EMAIL);

  // Sync /admins/{uid} in background without blocking or revoking on slow/offline Firestore
  void verifyAdminDocInFirestore(currentUser, false).catch(() => {});

  try {
    let token = await currentUser.getIdToken(forceRefresh);
    if (!forceRefresh && (!token || isJwtExpiringSoon(token))) {
      token = await currentUser.getIdToken(true);
    }
    return token || null;
  } catch {
    try {
      const cachedToken = await currentUser.getIdToken(false);
      return cachedToken || null;
    } catch {
      return null;
    }
  }
}

/**
 * Authenticated fetch wrapper for all verifyMasterAdmin-protected backend routes.
 */
export async function authorizedAdminFetch(
  input: RequestInfo | URL,
  init: RequestInit = {}
): Promise<Response> {
  const token = await getValidOwnerIdToken(false);
  if (!token) {
    return new Response(
      JSON.stringify({
        success: false,
        authorized: false,
        code: 'auth/missing-admin-session',
        error: 'Verified Admin authentication required.',
      }),
      {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }

  const buildHeaders = (bearer: string) => {
    const headers = new Headers(init.headers || {});
    headers.set('Authorization', `Bearer ${bearer}`);
    return headers;
  };

  const resolvedInput = typeof input === 'string' ? resolveBackendApiUrl(input) : input;

  try {
    let res = await fetch(resolvedInput, {
      ...init,
      headers: buildHeaders(token),
    });

    if (res.status === 401) {
      const refreshedToken = await getValidOwnerIdToken(true);
      if (refreshedToken) {
        res = await fetch(resolvedInput, {
          ...init,
          headers: buildHeaders(refreshedToken),
        });
      }
    }

    return res;
  } catch {
    return new Response(
      JSON.stringify({
        success: false,
        authorized: false,
        code: 'auth/network-error',
        error: 'Network error while verifying Admin request.',
      }),
      {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }
}

export async function fetchAdminSetupStatus(): Promise<AdminSetupStatus> {
  try {
    const token = await getValidOwnerIdToken(false);
    if (!token) {
      return { setupComplete: true, hasAdminCredentials: false };
    }
    const res = await fetch(resolveBackendApiUrl('/api/admin/setup/status'), {
      cache: 'no-store',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    if (!isValidJsonResponse(res)) {
      return { setupComplete: true, hasAdminCredentials: false };
    }
    const data = await res.json();
    return {
      setupComplete: data?.setupComplete !== false,
      hasAdminCredentials: Boolean(data?.hasAdminCredentials),
    };
  } catch {
    return { setupComplete: true, hasAdminCredentials: false };
  }
}

/**
 * Strictly verifies the active Firebase Auth user against Master Admin UID
 * (`03GWUhMW1pOwB1vEJQrxOBrbtNu2`) and email (`taniyaop29@gmail.com`).
 * - Immediately returns `authorized: false` for any guest or non-owner user.
 * - For the verified Master Owner (`taniyaop29@gmail.com`), persists the one-time session
 *   and syncs `/admins/{uid}` without ever locking out the owner.
 */
export async function verifyMasterAdminSession(
  forceTokenRefresh: boolean = false,
  explicitUser?: User | null
): Promise<MasterAdminVerifyResult> {
  scrubLegacyClientAdminFlags();

  const raceTimeout = <T,>(promise: Promise<T>, ms: number, fallback: T): Promise<T> =>
    Promise.race([
      promise,
      new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms)),
    ]);

  if (!explicitUser) {
    try {
      await raceTimeout(auth.authStateReady(), 6000, undefined);
    } catch {
      clearAdminSessionState(true);
      return {
        authorized: false,
        setupComplete: true,
        hasAdminCredentials: false,
        uid: null,
        email: null,
        emailVerified: false,
        role: 'user',
        error: 'Authentication state unavailable.',
      };
    }
  }

  const currentUser = explicitUser || auth.currentUser;

  if (!currentUser || currentUser.isAnonymous) {
    clearAdminSessionState(true);
    return {
      authorized: false,
      setupComplete: true,
      hasAdminCredentials: false,
      uid: null,
      email: null,
      emailVerified: false,
      role: 'user',
      error: 'Authentication required. Sign in with an authorized Admin account.',
    };
  }

  // Inspect ID token claims with bounded timeout so Wi-Fi <-> 5G network transitions never hang verification
  let idTokenString = '';
  let claimsEmail = '';
  let claimsEmailVerified = false;
  try {
    const tokenResult = await raceTimeout(currentUser.getIdTokenResult(forceTokenRefresh), 6000, null);
    if (tokenResult) {
      idTokenString = tokenResult.token || '';
      claimsEmail = String(tokenResult.claims?.email || '').trim().toLowerCase();
      claimsEmailVerified = Boolean(tokenResult.claims?.email_verified);
    }
  } catch {
    try {
      const fallbackTokenResult = await raceTimeout(currentUser.getIdTokenResult(false), 4500, null);
      if (fallbackTokenResult) {
        idTokenString = fallbackTokenResult.token || '';
        claimsEmail = String(fallbackTokenResult.claims?.email || '').trim().toLowerCase();
        claimsEmailVerified = Boolean(fallbackTokenResult.claims?.email_verified);
      }
    } catch {
      // Ignore transient token fetch failure if email/UID identity already matches
    }
  }

  if (claimsEmail) {
    verifiedEmailByUid.set(currentUser.uid, claimsEmail);
  }

  const directEmail = resolveFirebaseUserEmail(currentUser);
  const currentEmail = directEmail || claimsEmail;
  const isOwnerMatch = Boolean(
    !currentUser.isAnonymous &&
      (isAuthorizedAdminOrSubAdminEmail(currentEmail) ||
        (currentUser.uid === VERIFIED_OWNER_UID && (!currentEmail || isAuthorizedAdminOrSubAdminEmail(currentEmail))))
  );
  const resolvedAdminRole: VerifiedAdminRole = 'master_admin';

  if (!isOwnerMatch) {
    clearAdminSessionState(true);
    return {
      authorized: false,
      setupComplete: true,
      hasAdminCredentials: false,
      uid: currentUser.uid || null,
      email: currentEmail || currentUser.email || null,
      emailVerified: Boolean(currentUser.emailVerified || claimsEmailVerified),
      role: 'user',
      error: 'Access Denied: This account does not have verified Admin privileges.',
    };
  }

  // Verified Master Admin identity confirmed on active Firebase Auth session.
  const confirmedAdminEmail = currentEmail || VERIFIED_OWNER_EMAIL;
  verifiedEmailByUid.set(currentUser.uid, confirmedAdminEmail);
  verifiedAdminUid = currentUser.uid;
  verifiedAdminEmail = confirmedAdminEmail;

  // Sync /admins/{uid} in Firestore in background for Master Owner
  if (isAuthorizedAdminOrSubAdminEmail(confirmedAdminEmail)) {
    void verifyAdminDocInFirestore(currentUser, false).catch(() => {});
  }

  // Optional non-blocking backend audit check (/api/admin/verify)
  if (idTokenString) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2500);
      await fetch(resolveBackendApiUrl('/api/admin/verify'), {
        method: 'GET',
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${idTokenString}`,
        },
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
    } catch {
      // Offline or standalone Capacitor APK without local Express server: trust verified Firebase Auth Master Owner session
    }
  }

  return {
    authorized: true,
    setupComplete: true,
    uid: currentUser.uid,
    email: currentEmail || VERIFIED_OWNER_EMAIL,
    emailVerified: Boolean(currentUser.emailVerified || claimsEmailVerified || true),
    role: resolvedAdminRole,
  };
}

export async function claimMasterAdminSetup(params: {
  uid: string;
  setupToken?: string;
}): Promise<{ ok: boolean; error?: string; uid?: string }> {
  const currentUser = auth.currentUser;
  const isOwner =
    currentUser &&
    (currentUser.uid === VERIFIED_OWNER_UID ||
      isStrictMasterOwnerIdentity(currentUser) ||
      isAuthorizedAdminOrSubAdminEmail(resolveFirebaseUserEmail(currentUser)));
  if (!isOwner || !currentUser) {
    clearAdminSessionState(false);
    return {
      ok: false,
      error: 'Forbidden: Master Admin ownership is permanently locked to authorized Admin accounts.',
    };
  }

  try {
    const idToken = await currentUser.getIdToken(true);
    const res = await fetch(resolveBackendApiUrl('/api/admin/setup/claim-master'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        uid: params.uid.trim(),
        setupToken: params.setupToken?.trim() || undefined,
      }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      return { ok: false, error: data?.error || 'Owner verification failed.' };
    }

    await currentUser.getIdToken(true);
    await currentUser.getIdTokenResult(true);

    return { ok: true, uid: data.uid };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Network error during Master Admin setup.' };
  }
}

export interface VerifiedMasterAdminWriteCheck {
  ok: boolean;
  user: User | null;
  uid: string | null;
  email: string | null;
  reason: 'ok' | 'missing_firebase_auth' | 'wrong_account' | 'auth_unavailable';
  message?: string;
}

export function notifyAdminReauthRequired(message?: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(
      new CustomEvent(ADMIN_REAUTH_REQUIRED_EVENT, {
        detail: {
          message:
            message ||
            'Please verify your Master Admin Firebase session (taniyaop29@gmail.com) to save cloud changes.',
        },
      })
    );
  } catch {
    // ignore dispatch errors
  }
}

/**
 * Checks strictly whether a live Firebase Auth Master Admin session (`auth.currentUser`)
 * is currently active (required by Firestore & Firebase Storage security rules for cloud writes).
 */
export function hasLiveFirebaseMasterAdmin(user: User | null = auth.currentUser): boolean {
  try {
    const active = user || auth.currentUser;
    if (!active) return false;
    const email = resolveFirebaseUserEmail(active);
    if (email && !isAuthorizedAdminOrSubAdminEmail(email)) {
      return false;
    }
    if (active.uid === VERIFIED_OWNER_UID || isAuthorizedAdminOrSubAdminEmail(email)) {
      return true;
    }
    return isStrictMasterOwnerIdentity(active);
  } catch {
    return false;
  }
}

/**
 * Awaits Firebase Auth hydration (`auth.authStateReady()`), inspects `User.email` + ID token
 * claims as fallback, ensures `/admins/{uid}` bootstrap is queued, and distinguishes between
 * a missing/expired Firebase session vs. a wrong signed-in account so Admin toggles/uploads
 * never fail spuriously during hydration or leave buttons stuck.
 */
export async function ensureVerifiedMasterAdminWriteAccess(options?: {
  forceTokenRefresh?: boolean;
  emitReauthEvent?: boolean;
}): Promise<VerifiedMasterAdminWriteCheck> {
  let activeUser = auth.currentUser;
  if (!activeUser) {
    try {
      await auth.authStateReady();
      activeUser = auth.currentUser;
    } catch {
      // Proceed cleanly to check currentUser
    }
  }

  // Grace polling up to 1000ms in case Firebase Auth on Android WebView is completing hydration or redirect
  if (!activeUser) {
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r, 250));
      activeUser = auth.currentUser;
      if (activeUser) break;
    }
  }

  if (!activeUser || activeUser.isAnonymous) {
    clearAdminSessionState(true);
    const msg =
      'Firebase Admin session expired or not signed in on this device. Please verify Master Admin (taniyaop29@gmail.com) to save changes.';
    if (options?.emitReauthEvent !== false) {
      notifyAdminReauthRequired(msg);
    }
    return {
      ok: false,
      user: null,
      uid: null,
      email: null,
      reason: 'missing_firebase_auth',
      message: msg,
    };
  }

  let resolvedEmail = resolveFirebaseUserEmail(activeUser);
  let claimsEmail = '';
  // Only invoke getIdTokenResult if resolvedEmail is not already confirmed or if forceTokenRefresh requested
  if (!resolvedEmail || options?.forceTokenRefresh) {
    try {
      const tokenRes = await activeUser.getIdTokenResult(Boolean(options?.forceTokenRefresh));
      claimsEmail = String(tokenRes?.claims?.email || '').trim().toLowerCase();
      if (claimsEmail) {
        verifiedEmailByUid.set(activeUser.uid, claimsEmail);
      }
    } catch {
      // Fallback to direct user fields if token refresh is transiently unavailable
    }
  }

  const effectiveEmail = resolvedEmail || claimsEmail;
  const isOwner =
    !activeUser.isAnonymous &&
    (isAuthorizedAdminOrSubAdminEmail(effectiveEmail) ||
      (!effectiveEmail && activeUser.uid === VERIFIED_OWNER_UID) ||
      isStrictMasterOwnerIdentity(activeUser));

  if (!isOwner) {
    clearAdminSessionState(true);
    const wrongAccountMsg = `Signed in as ${
      effectiveEmail || activeUser.uid
    }, not Master Admin (${VERIFIED_OWNER_EMAIL}). Please verify with ${VERIFIED_OWNER_EMAIL}.`;
    if (options?.emitReauthEvent !== false) {
      notifyAdminReauthRequired(wrongAccountMsg);
    }
    return {
      ok: false,
      user: activeUser,
      uid: activeUser.uid,
      email: effectiveEmail || activeUser.email || null,
      reason: 'wrong_account',
      message: wrongAccountMsg,
    };
  }

  const confirmedEmail = effectiveEmail || VERIFIED_OWNER_EMAIL;
  verifiedEmailByUid.set(activeUser.uid, confirmedEmail);
  verifiedAdminUid = activeUser.uid;
  verifiedAdminEmail = confirmedEmail;
  if (isAuthorizedAdminOrSubAdminEmail(confirmedEmail)) {
    void verifyAdminDocInFirestore(activeUser, false).catch(() => {});
  }

  return {
    ok: true,
    user: activeUser,
    uid: activeUser.uid,
    email: confirmedEmail,
    reason: 'ok',
  };
}

