import { Preferences } from '@capacitor/preferences';
import { onAuthStateChanged } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  increment,
  onSnapshot,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import {
  auth,
  clearFirestoreUsersQuotaPause,
  db,
  defaultDb,
  firebaseApiKey,
  firebaseProjectId,
  isFirestoreQuotaError,
  isFirestoreUsersQuotaPaused,
  markFirestoreUsersQuotaExceeded,
  primaryFirestoreDbId,
} from '../firebase';
import {
  authorizedAdminFetch,
  getValidOwnerIdToken,
  hasPersistedVerifiedAdminSession,
  isCurrentUserVerifiedAdmin,
  resolveFirebaseUserEmail,
  VERIFIED_OWNER_EMAIL,
  VERIFIED_OWNER_UID,
} from './adminAuthService';
import {
  getOrCreateDeviceId,
  getTimedAdGateUnlockStatus,
  getVerificationStorageScopeKey,
  isGuestEmail,
  recordEmailAccountSeenOnDevice,
} from './cmsConfigService';
import {
  deduplicateGuestRecords,
  detectGuestDeviceDetails,
  ingestDiscoveredGuestFromUsersCollection,
  isGuestCurrentlyOnline,
  isValidRealGuestId,
  mergeGuestRecordSafe,
  readLocalGuestCache,
  subscribeToGuestUsers,
  syncAllFirebaseGuestUsers,
  type GuestDeviceBadge,
  type GuestUserRecord,
} from './guestTrackingService';
import { resolveBackendApiUrl } from '../utils/apiBaseUrl';
import {
  normalizeMembershipTier,
  setAccountMembershipTier,
} from './adminMembershipService';
import type { MembershipTier, UserProfile } from '../types';

export interface WatchProgressRecord {
  id: string;
  userId: string;
  mediaId: string;
  mediaTitle: string;
  watchedSeconds: number;
  totalDuration: number;
  completionPercentage: number;
  lastUpdated?: any;
}

export type RegisteredLoginMethod = 'Google' | 'Email';

export interface RegisteredUserSessionRecord extends UserProfile {
  id: string;
  uid: string;
  email: string;
  displayName?: string;
  username: string;
  avatar: string;
  avatarUrl?: string;
  role: 'user' | 'master_admin';
  authProvider?: 'google' | 'email';
  loginMethod: RegisteredLoginMethod;
  deviceId: string;
  deviceInfo: string;
  deviceBadge: GuestDeviceBadge;
  createdAt: string;
  lastLoginAt: number;
  lastActiveAt: number;
  isOnline: boolean;
  passUnlockedUntil: number;
  passExpiresAt?: number;
  currentScreen: string;
  isBlocked?: boolean;
  blockedAt?: number;
  blockedReason?: string;
  sessionRevokedAt?: number;
  membershipTier?: MembershipTier;
  membershipUpdatedAt?: number;
  ipAddress?: string;
  platform?: string;
  appVersion?: string;
}

const LOCAL_WATCH_TIME_KEY = 'anivora_analytics_watch_time';
export const REGISTERED_USERS_CACHE_KEY = 'anivora_registered_users_cache_v1';
export const REGISTERED_USERS_VAULT_KEY = 'anivora_registered_users_vault_v1';
const REGISTERED_USERS_HIGHWATER_KEY = 'anivora_registered_users_count_v1';
const REGISTERED_USERS_CACHE_MAX = 5000;
export const UNIFIED_ONLINE_HEARTBEAT_WINDOW_MS = 55_000; // Strict 55s active heartbeat window
const REGISTERED_USER_ONLINE_WINDOW_MS = UNIFIED_ONLINE_HEARTBEAT_WINDOW_MS;
const FIRESTORE_SESSION_WRITE_MIN_INTERVAL_MS = 20_000;

let registeredBroadcastChannel: BroadcastChannel | null = null;
let cachedRegisteredMap: Map<string, RegisteredUserSessionRecord> | null = null;
let lastActiveScreenLabel = 'Home Hub';
const lastFirestoreSessionWriteAt = new Map<string, number>();

function getRegisteredBroadcastChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return null;
  if (!registeredBroadcastChannel) {
    try {
      registeredBroadcastChannel = new BroadcastChannel('anivora_registered_users_sync');
    } catch {
      registeredBroadcastChannel = null;
    }
  }
  return registeredBroadcastChannel;
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.warn('Firestore Notice (handled): ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function parseFirestoreErrorMessage(err: unknown): {
  rawMessage: string;
  isPermissionDenied: boolean;
  isOffline: boolean;
  isQuotaExceeded: boolean;
} {
  const rawStr = err instanceof Error ? err.message : String(err || '');
  let extracted = rawStr;
  try {
    const parsed = JSON.parse(rawStr) as Partial<FirestoreErrorInfo>;
    if (parsed && typeof parsed.error === 'string') {
      extracted = parsed.error;
    }
  } catch {
    // plain error message
  }
  const lower = extracted.toLowerCase();
  return {
    rawMessage: extracted,
    isPermissionDenied:
      lower.includes('missing or insufficient permissions') ||
      lower.includes('permission_denied') ||
      lower.includes('permission-denied'),
    isOffline:
      lower.includes('the client is offline') ||
      lower.includes('unavailable') ||
      lower.includes('network'),
    isQuotaExceeded: isFirestoreQuotaError(err) || isFirestoreQuotaError(extracted),
  };
}

function parseEpochMs(val: unknown, fallback = 0): number {
  if (val === null || val === undefined || val === '') return fallback;
  if (typeof val === 'number') {
    if (!Number.isFinite(val) || val <= 0) return fallback;
    return val > 1e12 ? val : val * 1000;
  }
  if (typeof (val as { toMillis?: () => number })?.toMillis === 'function') {
    const ms = (val as { toMillis: () => number }).toMillis();
    return Number.isFinite(ms) && ms > 0 ? ms : fallback;
  }
  if (typeof (val as { seconds?: number })?.seconds === 'number') {
    const ms = (val as { seconds: number }).seconds * 1000;
    return Number.isFinite(ms) && ms > 0 ? ms : fallback;
  }
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  }
  return fallback;
}

export function isRealRegisteredEmail(rawEmail: unknown): boolean {
  const email = String(rawEmail ?? '').trim().toLowerCase();
  if (!email || email === 'undefined' || email === 'null' || email === 'no email provided') {
    return false;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return false;
  }
  if (isGuestEmail(email)) return false;
  if (
    email.endsWith('@anivora.local') ||
    email.endsWith('@guest.anivora.local') ||
    email.endsWith('@anivora.guest') ||
    email.endsWith('@google.user') ||
    email.endsWith('@example.com') ||
    email.endsWith('@example.org') ||
    email.endsWith('@example.net') ||
    email.endsWith('@test.local') ||
    email.endsWith('@placeholder.local') ||
    email.endsWith('@fake.local') ||
    email.endsWith('@mock.local') ||
    email === 'viewer@anivora.com' ||
    email === 'demo@anivora.app' ||
    email === 'guest@anivora.stream' ||
    email === 'test@test.com' ||
    email === 'demo@demo.com' ||
    email === 'fake@fake.com' ||
    email === 'mock@mock.com' ||
    email === 'sample@sample.com'
  ) {
    return false;
  }
  return true;
}

export function isValidRealRegisteredUser(uid: unknown, email?: unknown): boolean {
  const cleanUid = String(uid ?? '').trim();
  if (!cleanUid) return false;
  const uidLower = cleanUid.toLowerCase();
  if (
    uidLower.startsWith('guest_') ||
    uidLower.startsWith('demo_') ||
    uidLower.startsWith('fake_') ||
    uidLower.startsWith('placeholder_') ||
    uidLower.startsWith('mock_') ||
    uidLower.startsWith('test_') ||
    uidLower.startsWith('sample_') ||
    uidLower.startsWith('seed_') ||
    uidLower.startsWith('sim_') ||
    uidLower.startsWith('bot_')
  ) {
    return false;
  }
  const cleanEmail = String(email ?? '').trim().toLowerCase();
  if (
    !cleanEmail ||
    cleanEmail === 'undefined' ||
    cleanEmail === 'null' ||
    cleanEmail === 'no email provided'
  ) {
    return true;
  }
  return isRealRegisteredEmail(cleanEmail);
}

function extractClientUserEmail(raw: Record<string, any>): string {
  const candidates: unknown[] = [
    raw.email,
    raw.userEmail,
    raw.mail,
    raw.accountEmail,
    raw.authEmail,
  ];
  if (Array.isArray(raw.providerData)) {
    for (const p of raw.providerData) {
      candidates.push(p?.email);
    }
  }
  for (const candidate of candidates) {
    const clean = String(candidate ?? '').trim().toLowerCase();
    if (isRealRegisteredEmail(clean)) return clean;
  }
  return '';
}

export function detectCurrentUserLoginMethod(
  explicitMethod?: string | null,
  emailHint?: string | null
): RegisteredLoginMethod {
  if (explicitMethod) {
    const lower = explicitMethod.toLowerCase();
    if (lower.includes('google')) return 'Google';
    if (lower.includes('email') || lower.includes('password')) return 'Email';
  }
  const activeUser = auth.currentUser;
  if (activeUser && Array.isArray(activeUser.providerData)) {
    if (activeUser.providerData.some((p) => p?.providerId === 'google.com')) {
      return 'Google';
    }
    if (activeUser.providerData.some((p) => p?.providerId === 'password')) {
      return 'Email';
    }
  }
  if (emailHint && emailHint.toLowerCase().endsWith('@gmail.com') && !explicitMethod) {
    return 'Google';
  }
  return 'Email';
}

export function normalizeRegisteredUserDoc(
  id: string,
  raw: Record<string, any>
): RegisteredUserSessionRecord | null {
  if (raw?.isGuest === true) {
    return null;
  }
  const uid = String(raw.uid || raw.userId || raw.id || id || '').trim();
  const uidLower = uid.toLowerCase();
  if (
    !uid ||
    uidLower.startsWith('guest_') ||
    uidLower.startsWith('demo_') ||
    uidLower.startsWith('fake_') ||
    uidLower.startsWith('placeholder_') ||
    uidLower.startsWith('mock_') ||
    uidLower.startsWith('test_') ||
    uidLower.startsWith('sample_') ||
    uidLower.startsWith('seed_') ||
    uidLower.startsWith('sim_') ||
    uidLower.startsWith('bot_')
  ) {
    return null;
  }

  let email = extractClientUserEmail(raw);
  if (!email && uid === VERIFIED_OWNER_UID) {
    email = VERIFIED_OWNER_EMAIL.toLowerCase();
  }
  const explicitRawEmail = String(
    raw.email || raw.userEmail || raw.mail || raw.accountEmail || raw.authEmail || ''
  )
    .trim()
    .toLowerCase();
  if (
    !email &&
    explicitRawEmail &&
    explicitRawEmail !== 'undefined' &&
    explicitRawEmail !== 'null' &&
    explicitRawEmail !== 'no email provided'
  ) {
    // Document explicitly carries a synthetic/guest/invalid email address — exclude it
    return null;
  }

  const isOwner =
    uid === VERIFIED_OWNER_UID || email === VERIFIED_OWNER_EMAIL.toLowerCase();
  const role: 'user' | 'master_admin' = isOwner ? 'master_admin' : 'user';
  const rawDisplayName = String(
    raw.displayName ||
      raw.username ||
      raw.name ||
      raw.userName ||
      ''
  )
    .trim()
    .slice(0, 120);
  const rawNameLower = rawDisplayName.toLowerCase();
  const isGenericName =
    !rawDisplayName ||
    rawNameLower === 'undefined' ||
    rawNameLower === 'null' ||
    rawNameLower === 'anivora user' ||
    rawNameLower === 'anivora viewer' ||
    rawNameLower === 'viewer' ||
    rawNameLower === 'user' ||
    rawNameLower === 'google user' ||
    rawNameLower === 'registered user';
  const emailPrefix = email ? email.split('@')[0] : '';
  const username = isOwner && (isGenericName || rawNameLower === 'taniyaop29')
    ? 'Taniya Op'
    : !isGenericName
      ? rawDisplayName
      : emailPrefix || (uid.length > 6 ? `Member ${uid.slice(0, 6)}` : 'Member');

  const createdAtMs = parseEpochMs(raw.createdAt, 0);
  const createdAtIso =
    typeof raw.createdAt === 'string' && raw.createdAt.trim()
      ? raw.createdAt.trim()
      : createdAtMs > 0
        ? new Date(createdAtMs).toISOString()
        : '';

  const lastHeartbeatOrActiveAt = Math.max(
    parseEpochMs(raw.lastActiveAt, 0),
    parseEpochMs(raw.lastActive, 0),
    parseEpochMs(raw.lastLoginAt, 0),
    parseEpochMs(raw.updatedAt, 0),
    parseEpochMs(raw.addedAt, 0),
    parseEpochMs(raw.lastWatchedAt, 0),
    parseEpochMs(raw.lastUpdated, 0)
  );
  const lastActiveAt = Math.max(lastHeartbeatOrActiveAt, createdAtMs);
  const lastLoginAt = parseEpochMs(raw.lastLoginAt, lastActiveAt);

  const passUnlockedUntil = Math.max(
    0,
    Number(raw.passUnlockedUntil ?? raw.passExpiresAt ?? 0) || 0
  );

  const badgeRaw = String(raw.deviceBadge || '');
  const deviceBadge: GuestDeviceBadge =
    badgeRaw === 'Android' || badgeRaw === 'iOS' || badgeRaw === 'PC'
      ? badgeRaw
      : /iphone|ipad|ios/i.test(String(raw.deviceInfo || ''))
        ? 'iOS'
        : /windows|mac|linux|desktop/i.test(String(raw.deviceInfo || ''))
          ? 'PC'
          : 'Android';

  const providerHint = String(raw.authProvider || raw.providerId || raw.loginMethod || '')
    .trim()
    .toLowerCase();
  const loginMethod: RegisteredLoginMethod =
    providerHint.includes('google') ||
    (!providerHint && email.endsWith('@gmail.com'))
      ? 'Google'
      : 'Email';
  const authProvider: 'google' | 'email' = loginMethod === 'Google' ? 'google' : 'email';

  const isBlocked = !isOwner && Boolean(raw.isBlocked);
  const blockedAt = parseEpochMs(raw.blockedAt, 0);
  const blockedReason = raw.blockedReason ? String(raw.blockedReason).slice(0, 200) : undefined;
  const sessionRevokedAt = parseEpochMs(raw.sessionRevokedAt, 0);
  const membershipTier: MembershipTier =
    raw.membershipTier !== undefined
      ? normalizeMembershipTier(raw.membershipTier)
      : isOwner
        ? 'pro'
        : 'free';
  const membershipUpdatedAt = parseEpochMs(raw.membershipUpdatedAt, 0);
  const ipAddress = String(raw.ipAddress || raw.ip || raw.lastIp || '').trim().slice(0, 80) || undefined;
  const platform = String(raw.platform || raw.os || '').trim().slice(0, 80) || undefined;
  const appVersion = String(raw.appVersion || raw.versionName || '').trim().slice(0, 40) || undefined;

  const nowMs = Date.now();
  const revokedSession = sessionRevokedAt > 0 && sessionRevokedAt >= lastHeartbeatOrActiveAt;
  const withinActiveWindow =
    lastHeartbeatOrActiveAt > 0 &&
    nowMs - lastHeartbeatOrActiveAt < REGISTERED_USER_ONLINE_WINDOW_MS;
  const normalizedIsOnline =
    !revokedSession &&
    raw.isOnline !== false &&
    withinActiveWindow;

  return {
    id: uid,
    uid,
    email,
    displayName: username,
    username,
    avatar: String(raw.avatar || raw.avatarUrl || raw.photoURL || '/anivora-logo.png'),
    avatarUrl: String(raw.avatarUrl || raw.avatar || raw.photoURL || '/anivora-logo.png'),
    role,
    authProvider,
    loginMethod,
    deviceId: String(raw.deviceId || 'dev_registered_user'),
    deviceInfo: String(raw.deviceInfo || `${deviceBadge} • AniVora`).slice(0, 180),
    deviceBadge,
    createdAt: createdAtIso,
    lastLoginAt,
    lastActiveAt,
    isOnline: normalizedIsOnline,
    passUnlockedUntil,
    passExpiresAt: passUnlockedUntil,
    currentScreen: String(raw.currentScreen || 'Home Hub').slice(0, 120),
    isBlocked,
    membershipTier,
    ...(membershipUpdatedAt > 0 ? { membershipUpdatedAt } : {}),
    ...(blockedAt > 0 ? { blockedAt } : {}),
    ...(blockedReason ? { blockedReason } : {}),
    ...(sessionRevokedAt > 0 ? { sessionRevokedAt } : {}),
    ...(ipAddress ? { ipAddress } : {}),
    ...(platform ? { platform } : {}),
    ...(appVersion ? { appVersion } : {}),
  };
}

function ensureLocalRegisteredMap(): Map<string, RegisteredUserSessionRecord> {
  if (cachedRegisteredMap !== null) return cachedRegisteredMap;
  const map = new Map<string, RegisteredUserSessionRecord>();
  if (typeof window !== 'undefined') {
    try {
      for (const storageKey of [REGISTERED_USERS_CACHE_KEY, REGISTERED_USERS_VAULT_KEY]) {
        const raw = localStorage.getItem(storageKey);
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            for (const item of parsed) {
              const norm = normalizeRegisteredUserDoc(
                String(item?.uid || item?.userId || item?.id || ''),
                item || {}
              );
              if (norm) {
                const prev = map.get(norm.uid);
                const prevTime = Number(prev?.lastActiveAt || 0);
                const normTime = Number(norm.lastActiveAt || 0);
                map.set(
                  norm.uid,
                  prev
                    ? {
                        ...prev,
                        ...norm,
                        email: norm.email || prev.email,
                        username:
                          norm.username && norm.username !== 'AniVora User'
                            ? norm.username
                            : prev.username,
                        createdAt: prev.createdAt || norm.createdAt,
                        lastActiveAt: Math.max(prevTime, normTime),
                        lastLoginAt: Math.max(prev.lastLoginAt || 0, norm.lastLoginAt || 0),
                        isOnline:
                          normTime > prevTime
                            ? norm.isOnline
                            : prevTime > normTime
                              ? prev.isOnline
                              : prev.isOnline && norm.isOnline,
                        passUnlockedUntil: Math.max(
                          prev.passUnlockedUntil || 0,
                          norm.passUnlockedUntil || 0
                        ),
                        passExpiresAt: Math.max(
                          prev.passUnlockedUntil || 0,
                          norm.passUnlockedUntil || 0
                        ),
                      }
                    : norm
                );
              }
            }
          }
        } catch {
          // ignore malformed cache slice
        }
      }
      // Seed from active localStorage 'anivora_user' if it is a registered user (offline unless active auth matches)
      const activeUserRaw = localStorage.getItem('anivora_user');
      if (activeUserRaw) {
        const parsedUser = JSON.parse(activeUserRaw);
        const parsedUid = String(parsedUser?.uid || '').trim();
        const isCurrentlyAuthed = Boolean(auth.currentUser && auth.currentUser.uid === parsedUid);
        const normActive = normalizeRegisteredUserDoc(parsedUid, {
          ...(parsedUser || {}),
          isOnline: isCurrentlyAuthed ? parsedUser?.isOnline : false,
        });
        if (normActive && !map.has(normActive.uid)) {
          map.set(normActive.uid, normActive);
        }
      }
      // Also seed from per-account profile overrides (`anivora_account_profiles_v1`) and email pass registry (`anivora_email_pass_registry_v1`)
      const emailRegistryRaw = localStorage.getItem('anivora_email_pass_registry_v1');
      const accountProfilesRaw = localStorage.getItem('anivora_account_profiles_v1');
      const accountProfiles: Record<string, any> = accountProfilesRaw ? JSON.parse(accountProfilesRaw) : {};
      if (emailRegistryRaw) {
        const registry = JSON.parse(emailRegistryRaw) as Record<
          string,
          { email?: string; uid?: string; lastSeenAt?: number; lastExpiresAt?: number }
        >;
        for (const [emailKey, entry] of Object.entries(registry || {})) {
          const emailVal = String(entry?.email || emailKey || '').trim().toLowerCase();
          const uidVal = String(entry?.uid || '').trim();
          if (!uidVal || !isRealRegisteredEmail(emailVal)) continue;
          const profileOverride =
            accountProfiles[`uid:${uidVal}`] || accountProfiles[`email:${emailVal}`] || {};
          const normEntry = normalizeRegisteredUserDoc(uidVal, {
            uid: uidVal,
            email: emailVal,
            username: profileOverride.username || emailVal.split('@')[0],
            avatar: profileOverride.avatar || profileOverride.avatarUrl || '/anivora-logo.png',
            avatarUrl: profileOverride.avatarUrl || profileOverride.avatar || '/anivora-logo.png',
            loginMethod: emailVal.endsWith('@gmail.com') ? 'Google' : 'Email',
            deviceId: getOrCreateDeviceId(),
            ...detectGuestDeviceDetails(),
            lastActiveAt: Number(entry?.lastSeenAt || profileOverride.updatedAt || 0),
            passUnlockedUntil: Number(entry?.lastExpiresAt || 0),
            isOnline: false,
          });
          if (normEntry && !map.has(normEntry.uid)) {
            map.set(normEntry.uid, normEntry);
          }
        }
      }
    } catch {
      // ignore storage errors
    }
  }
  cachedRegisteredMap = map;
  return map;
}

let preferencesPersistTimer: ReturnType<typeof setTimeout> | null = null;
const mirroredBatchUids = new Set<string>();

function persistRegisteredUsersSnapshot(list: RegisteredUserSessionRecord[]): void {
  if (typeof window === 'undefined' || list.length === 0) return;
  try {
    const trimmed = list.slice(0, REGISTERED_USERS_CACHE_MAX);
    const serialized = JSON.stringify(trimmed);
    localStorage.setItem(REGISTERED_USERS_CACHE_KEY, serialized);
    localStorage.setItem(REGISTERED_USERS_VAULT_KEY, serialized);
    const prevHigh = Number(localStorage.getItem(REGISTERED_USERS_HIGHWATER_KEY) || 0) || 0;
    if (trimmed.length > prevHigh) {
      localStorage.setItem(REGISTERED_USERS_HIGHWATER_KEY, String(trimmed.length));
    }
    if (!preferencesPersistTimer) {
      preferencesPersistTimer = setTimeout(() => {
        preferencesPersistTimer = null;
        try {
          const latestList = Array.from(ensureLocalRegisteredMap().values())
            .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
            .slice(0, REGISTERED_USERS_CACHE_MAX);
          if (latestList.length === 0) return;
          const latestJson = JSON.stringify(latestList);
          void Preferences.set({
            key: REGISTERED_USERS_CACHE_KEY,
            value: latestJson,
          }).catch(() => {});
          void Preferences.set({
            key: REGISTERED_USERS_VAULT_KEY,
            value: latestJson,
          }).catch(() => {});
        } catch {
          // ignore
        }
      }, 600);
    }
  } catch {
    // ignore storage quota errors
  }
}

function saveLocalRegisteredUserCache(record: RegisteredUserSessionRecord): void {
  if (typeof window === 'undefined') return;
  const map = ensureLocalRegisteredMap();
  const prev = map.get(record.uid);
  const prevTime = Number(prev?.lastActiveAt || 0);
  const nextTime = Number(record.lastActiveAt || 0);
  const mergedOnline = !prev
    ? record.isOnline
    : record.isBlocked
      ? false
      : nextTime > prevTime
        ? record.isOnline
        : prevTime > nextTime
          ? prev.isOnline
          : prev.isOnline && record.isOnline;
  const mergedRecord: RegisteredUserSessionRecord = prev
    ? {
        ...prev,
        ...record,
        email: record.email || prev.email,
        username:
          record.username && record.username !== 'AniVora User'
            ? record.username
            : prev.username,
        avatar:
          record.avatar && record.avatar !== '/anivora-logo.png'
            ? record.avatar
            : prev.avatar || record.avatar,
        avatarUrl:
          record.avatarUrl && record.avatarUrl !== '/anivora-logo.png'
            ? record.avatarUrl
            : prev.avatarUrl || record.avatarUrl,
        role:
          prev.role === 'master_admin' || record.role === 'master_admin'
            ? 'master_admin'
            : 'user',
        createdAt: prev.createdAt || record.createdAt,
        lastActiveAt: Math.max(prevTime, nextTime),
        lastLoginAt: Math.max(prev.lastLoginAt || 0, record.lastLoginAt || 0),
        isOnline: mergedOnline,
        passUnlockedUntil: Math.max(prev.passUnlockedUntil || 0, record.passUnlockedUntil || 0),
        passExpiresAt: Math.max(prev.passUnlockedUntil || 0, record.passUnlockedUntil || 0),
      }
    : record;
  map.set(record.uid, mergedRecord);
  const list = Array.from(map.values())
    .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
    .slice(0, REGISTERED_USERS_CACHE_MAX);
  persistRegisteredUsersSnapshot(list);
}

export function readLocalRegisteredUsersCache(): RegisteredUserSessionRecord[] {
  if (typeof window === 'undefined') return [];
  return Array.from(ensureLocalRegisteredMap().values()).sort(
    (a, b) => b.lastActiveAt - a.lastActiveAt
  );
}

export function readPersistedRegisteredUsersHighWaterCount(): number {
  if (typeof window === 'undefined') return 0;
  try {
    const cachedLen = ensureLocalRegisteredMap().size;
    const stored = Number(localStorage.getItem(REGISTERED_USERS_HIGHWATER_KEY) || 0) || 0;
    return Math.max(cachedLen, stored);
  } catch {
    return 0;
  }
}

export function mergeRegisteredUsersNonDestructive(
  prev: RegisteredUserSessionRecord[],
  incoming: RegisteredUserSessionRecord[]
): RegisteredUserSessionRecord[] {
  if (!incoming.length) return prev;
  const map = new Map<string, RegisteredUserSessionRecord>();
  const uidByEmail = new Map<string, string>();
  for (const item of prev) {
    mergeNormalizedUserIntoMap(map, uidByEmail, item, false);
  }
  for (const item of incoming) {
    mergeNormalizedUserIntoMap(map, uidByEmail, item, true);
  }
  return sortRegisteredUsersList(map);
}

export function removeRegisteredUserFromLocalCache(uid: string): void {
  const clean = String(uid || '').trim();
  if (!clean) return;
  const map = ensureLocalRegisteredMap();
  if (!map.delete(clean)) return;
  const list = Array.from(map.values())
    .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
    .slice(0, REGISTERED_USERS_CACHE_MAX);
  if (typeof window !== 'undefined') {
    try {
      const serialized = JSON.stringify(list);
      localStorage.setItem(REGISTERED_USERS_CACHE_KEY, serialized);
      localStorage.setItem(REGISTERED_USERS_VAULT_KEY, serialized);
      void Preferences.set({ key: REGISTERED_USERS_CACHE_KEY, value: serialized }).catch(() => {});
      void Preferences.set({ key: REGISTERED_USERS_VAULT_KEY, value: serialized }).catch(() => {});
    } catch {
      // ignore storage errors
    }
  }
}

export function isRegisteredUserOnline(
  user: Pick<
    RegisteredUserSessionRecord,
    'isOnline' | 'lastActiveAt' | 'sessionRevokedAt'
  >,
  nowMs: number = Date.now()
): boolean {
  if (user.isOnline === false) return false;
  const lastMs = Number(user.lastActiveAt || 0);
  if (lastMs <= 0) return false;
  const revokedAt = Number(user.sessionRevokedAt || 0);
  if (revokedAt > 0 && revokedAt >= lastMs) return false;
  return nowMs - lastMs < REGISTERED_USER_ONLINE_WINDOW_MS;
}

function mirrorRegisteredUserToBackend(record: RegisteredUserSessionRecord): void {
  if (typeof window === 'undefined') return;
  mirroredBatchUids.add(record.uid);
  const endpoint = resolveBackendApiUrl('/api/telemetry/user-session');
  const payload = JSON.stringify({
    kind: 'registered',
    ...record,
  });
  try {
    if (
      record.isOnline === false &&
      typeof navigator !== 'undefined' &&
      typeof navigator.sendBeacon === 'function'
    ) {
      const queued = navigator.sendBeacon(
        endpoint,
        new Blob([payload], { type: 'application/json' })
      );
      if (queued) return;
    }
    if (typeof fetch === 'undefined') return;
    void fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
      body: payload,
    }).catch(() => {});
  } catch {
    // ignore background fetch errors
  }
}

function batchMirrorDiscoveredUsersToBackend(records: RegisteredUserSessionRecord[]): void {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return;
  const unmirrored = records.filter(
    (r) => r && r.uid && !r.uid.startsWith('guest_') && !mirroredBatchUids.has(r.uid)
  );
  if (unmirrored.length === 0) return;
  for (const r of unmirrored) {
    mirroredBatchUids.add(r.uid);
  }
  const chunkSize = 500;
  for (let i = 0; i < unmirrored.length; i += chunkSize) {
    const chunk = unmirrored.slice(i, i + chunkSize);
    try {
      void fetch(resolveBackendApiUrl('/api/telemetry/user-session'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          users: chunk,
        }),
      }).catch(() => {});
    } catch {
      // ignore background fetch errors
    }
  }
}

/**
 * Full real-time sync for any Signed-In / Registered user (Google or Email/Password).
 * Syncs to Firestore `users/{uid}`, backend `/api/telemetry/user-session`, and local registry.
 */
const hydratedFirestoreUserMeta = new Map<
  string,
  { createdAt?: string; passUnlockedUntil?: number }
>();

export async function syncRegisteredUserSession(params: {
  uid: string;
  email?: string | null;
  username?: string | null;
  avatar?: string | null;
  photoURL?: string | null;
  authProvider?: 'google' | 'email';
  loginMethod?: RegisteredLoginMethod;
  currentScreen?: string;
  isOnline?: boolean;
  passUnlockedUntil?: number;
  createdAt?: string;
  isLoginEvent?: boolean;
  forceWrite?: boolean;
  skipFirestoreWrite?: boolean;
}): Promise<RegisteredUserSessionRecord | null> {
  const cleanUid = String(params.uid || '').trim();
  const cleanEmail = String(
    params.email || resolveFirebaseUserEmail(auth.currentUser) || ''
  )
    .trim()
    .toLowerCase();
  if (!cleanUid || cleanUid.startsWith('guest_') || isGuestEmail(cleanEmail)) {
    return null;
  }

  if (cleanEmail) {
    recordEmailAccountSeenOnDevice(cleanEmail, cleanUid);
  }

  if (params.currentScreen && params.currentScreen.trim()) {
    lastActiveScreenLabel = params.currentScreen.trim().slice(0, 120);
  }

  const now = Date.now();
  const existingMap = ensureLocalRegisteredMap();
  const existing = existingMap.get(cleanUid);
  const hydratedMeta = hydratedFirestoreUserMeta.get(cleanUid);
  const deviceId = getOrCreateDeviceId();
  const { deviceInfo, deviceBadge } = detectGuestDeviceDetails();

  const scopeKey = cleanEmail
    ? getVerificationStorageScopeKey(`acct:${cleanEmail}__${cleanUid}`)
    : getVerificationStorageScopeKey(`uid:${cleanUid}`);
  const passStatus = getTimedAdGateUnlockStatus(scopeKey);
  const resolvedPassUntil =
    typeof params.passUnlockedUntil === 'number' && params.passUnlockedUntil >= 0
      ? params.passUnlockedUntil
      : passStatus.isUnlocked
        ? passStatus.unlockUntilMs
        : Math.max(
            0,
            Number(hydratedMeta?.passUnlockedUntil || existing?.passUnlockedUntil || 0)
          );

  const isOwner =
    cleanUid === VERIFIED_OWNER_UID ||
    (cleanEmail && cleanEmail === VERIFIED_OWNER_EMAIL.toLowerCase());
  const loginMethod = detectCurrentUserLoginMethod(
    params.loginMethod || existing?.loginMethod,
    cleanEmail
  );

  const resolvedEmail = isRealRegisteredEmail(cleanEmail)
    ? cleanEmail
    : isRealRegisteredEmail(existing?.email)
      ? String(existing?.email || '').trim().toLowerCase()
      : isOwner
        ? VERIFIED_OWNER_EMAIL.toLowerCase()
        : '';
  const resolvedDisplayName = String(
    params.username ||
      auth.currentUser?.displayName ||
      existing?.displayName ||
      existing?.username ||
      (resolvedEmail ? resolvedEmail.split('@')[0] : 'AniVora User')
  )
    .trim()
    .slice(0, 120);
  const resolvedAuthProvider: 'google' | 'email' =
    params.authProvider || (loginMethod === 'Google' ? 'google' : 'email');

  const record: RegisteredUserSessionRecord = {
    id: cleanUid,
    uid: cleanUid,
    email: resolvedEmail,
    displayName: resolvedDisplayName,
    username: resolvedDisplayName,
    avatar: String(params.avatar || existing?.avatar || '/anivora-logo.png'),
    avatarUrl: String(params.photoURL || params.avatar || existing?.avatarUrl || '/anivora-logo.png'),
    role: isOwner ? 'master_admin' : 'user',
    authProvider: resolvedAuthProvider,
    loginMethod,
    deviceId,
    deviceInfo,
    deviceBadge,
    createdAt:
      hydratedMeta?.createdAt ||
      existing?.createdAt ||
      params.createdAt ||
      new Date(now).toISOString(),
    lastLoginAt: params.isLoginEvent ? now : existing?.lastLoginAt || now,
    lastActiveAt: now,
    isOnline: params.isOnline !== undefined ? params.isOnline : true,
    passUnlockedUntil: resolvedPassUntil,
    passExpiresAt: resolvedPassUntil,
    currentScreen: lastActiveScreenLabel,
  };

  if (isValidRealRegisteredUser(record.uid, record.email)) {
    saveLocalRegisteredUserCache(record);
    mirrorRegisteredUserToBackend(record);
  }

  try {
    getRegisteredBroadcastChannel()?.postMessage({
      type: 'ANIVORA_REGISTERED_USER_UPSERT',
      user: record,
    });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('anivora-registered-user-upsert', { detail: record }));
    }
  } catch {
    // ignore broadcast errors
  }

  const lastWriteAt = lastFirestoreSessionWriteAt.get(cleanUid) || 0;
  const passIncreased =
    resolvedPassUntil > Number(hydratedMeta?.passUnlockedUntil || existing?.passUnlockedUntil || 0);
  const isImmediateStatusChange =
    Boolean(params.isLoginEvent) ||
    Boolean(params.forceWrite) ||
    params.isOnline === false ||
    passIncreased ||
    lastWriteAt === 0;
  const shouldWriteFirestore =
    !params.skipFirestoreWrite &&
    Boolean(auth.currentUser && auth.currentUser.uid === cleanUid) &&
    !isFirestoreUsersQuotaPaused() &&
    (isImmediateStatusChange ||
      now - lastWriteAt >= FIRESTORE_SESSION_WRITE_MIN_INTERVAL_MS);

  if (shouldWriteFirestore) {
    lastFirestoreSessionWriteAt.set(cleanUid, now);
    try {
      const finalPassUntil = Math.max(resolvedPassUntil, hydratedMeta?.passUnlockedUntil || 0);
      // Read-free, strictly non-destructive merge: never overwrites existing custom username,
      const authProvider = params.authProvider || (record.loginMethod === 'Google' ? 'google' : 'email');
      const livePhotoUrl = String(params.photoURL || auth.currentUser?.photoURL || record.avatarUrl || '').trim();
      const firestorePayload: Record<string, any> = {
        uid: record.uid,
        ...(record.email ? { email: record.email } : {}),
        isGuest: false,
        authProvider,
        loginMethod: record.loginMethod,
        role: isOwner ? 'master_admin' : 'user',
        deviceId: record.deviceId,
        deviceInfo: record.deviceInfo,
        deviceBadge: record.deviceBadge,
        ...(livePhotoUrl ? { photoURL: livePhotoUrl } : {}),
        lastActive: serverTimestamp(),
        lastActiveAt: record.lastActiveAt,
        isOnline: record.isOnline,
        currentScreen: record.currentScreen,
      };
      if (params.isLoginEvent) {
        firestorePayload.lastLoginAt = record.lastLoginAt;
        firestorePayload.loginCount = increment(1);
        if (record.username && record.username !== 'AniVora User') {
          firestorePayload.username = record.username;
          firestorePayload.displayName = record.username;
        }
        if (record.avatarUrl) {
          firestorePayload.avatarUrl = record.avatarUrl;
        }
        if (!hydratedMeta?.createdAt && record.createdAt) {
          firestorePayload.createdAt = record.createdAt;
        }
      } else if (!existing && record.username) {
        firestorePayload.username = record.username;
        firestorePayload.displayName = record.username;
        if (record.createdAt) {
          firestorePayload.createdAt = record.createdAt;
        }
      }
      if (finalPassUntil > 0) {
        firestorePayload.passUnlockedUntil = finalPassUntil;
        firestorePayload.passExpiresAt = finalPassUntil;
      }

      try {
        await setDoc(doc(db, 'users', cleanUid), firestorePayload, { merge: true });
        hydratedFirestoreUserMeta.set(cleanUid, {
          createdAt: hydratedMeta?.createdAt || record.createdAt,
          passUnlockedUntil: finalPassUntil,
        });
      } catch (writeErr) {
        if (isFirestoreQuotaError(writeErr)) {
          markFirestoreUsersQuotaExceeded('Firestore quota exceeded writing users/{uid}');
          return record;
        }
        // Do not schedule aggressive retries that can amplify write traffic under load
      }
      if (defaultDb && defaultDb !== db && !isFirestoreUsersQuotaPaused()) {
        void setDoc(doc(defaultDb, 'users', cleanUid), firestorePayload, { merge: true }).catch(
          (err) => {
            if (isFirestoreQuotaError(err)) {
              markFirestoreUsersQuotaExceeded('Firestore quota exceeded writing default users/{uid}');
            }
          }
        );
      }
    } catch (err) {
      if (isFirestoreQuotaError(err)) {
        markFirestoreUsersQuotaExceeded('Firestore quota exceeded syncing users/{uid}');
      }
      // Non-blocking background activity sync
    }
  }

  return record;
}

// 1. Update user's last activity timestamp & full session telemetry for Live Active User tracking
export const updateUserActivity = async (
  userId?: string | null,
  currentScreen?: string,
  options?: { isOnline?: boolean; passUnlockedUntil?: number; forceWrite?: boolean }
): Promise<void> => {
  const cleanUid = String(userId || auth.currentUser?.uid || '').trim();
  if (!cleanUid || cleanUid.startsWith('guest_')) return;

  await syncRegisteredUserSession({
    uid: cleanUid,
    email: auth.currentUser?.email,
    username: auth.currentUser?.displayName,
    currentScreen,
    isOnline: options?.isOnline,
    passUnlockedUntil: options?.passUnlockedUntil,
    forceWrite: options?.forceWrite,
  });
};

function decodeFirestoreRestFieldValue(val: any): any {
  if (!val || typeof val !== 'object') return undefined;
  if ('stringValue' in val) return val.stringValue;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('timestampValue' in val) return val.timestampValue;
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) {
    const items = Array.isArray(val.arrayValue?.values) ? val.arrayValue.values : [];
    return items.map(decodeFirestoreRestFieldValue);
  }
  if ('mapValue' in val) {
    const out: Record<string, any> = {};
    const fields = val.mapValue?.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFirestoreRestFieldValue(v);
    }
    return out;
  }
  return undefined;
}

interface FirestoreRestFetchResult {
  docs: Array<{ id: string; data: Record<string, any> }>;
  ok: boolean;
  status: number;
  error?: string;
}

export interface RegisteredUsersSyncReport {
  users: RegisteredUserSessionRecord[];
  ok: boolean;
  hasWarnings: boolean;
  hasBlockingErrors: boolean;
  summaryMessage: string;
  errors: string[];
  warnings: string[];
  syncedAt: number;
  sources: {
    firestorePrimaryCount: number;
    firestoreRestCount: number;
    firestoreDefaultRestCount: number;
    secondaryCollectionsCount: number;
    adminApiCount: number;
    firebaseAuthCount: number;
    telemetryCount: number;
    localCacheCount: number;
    backfilledCount: number;
  };
}

async function fetchFirestoreUsersViaRest(
  databaseId: string,
  idToken?: string | null
): Promise<FirestoreRestFetchResult> {
  if (!firebaseProjectId || !databaseId || typeof fetch === 'undefined') {
    return {
      docs: [],
      ok: false,
      status: 0,
      error: !firebaseProjectId || !databaseId ? 'Firebase project/database ID is not configured.' : undefined,
    };
  }
  if (isFirestoreUsersQuotaPaused()) {
    return {
      docs: [],
      ok: false,
      status: 429,
      error: 'Firestore quota cooldown active; skipping REST read.',
    };
  }
  const results: Array<{ id: string; data: Record<string, any> }> = [];
  let pageToken = '';
  let pageCount = 0;

  while (pageCount < 15) {
    const url = new URL(
      `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
        firebaseProjectId
      )}/databases/${encodeURIComponent(databaseId)}/documents/users`
    );
    url.searchParams.set('pageSize', '300');
    if (firebaseApiKey) {
      url.searchParams.set('key', firebaseApiKey);
    }
    if (pageToken) {
      url.searchParams.set('pageToken', pageToken);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const headers: Record<string, string> = {};
      if (idToken) {
        headers.Authorization = `Bearer ${idToken}`;
      }
      const res = await fetch(url.toString(), {
        method: 'GET',
        cache: 'no-store',
        headers,
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) {
        let errText = '';
        try {
          const errJson = await res.json();
          errText = String(errJson?.error?.message || errJson?.message || '');
        } catch {
          errText = await res.text().catch(() => '');
        }
        if (res.status === 429 || isFirestoreQuotaError(errText)) {
          markFirestoreUsersQuotaExceeded(errText || 'Firestore REST quota limit exceeded');
        }
        return {
          docs: results,
          ok: false,
          status: res.status,
          error:
            errText.trim().slice(0, 220) ||
            `Firestore REST returned HTTP ${res.status} for database "${databaseId}".`,
        };
      }
      const json = await res.json();
      const docs = Array.isArray(json?.documents) ? json.documents : [];
      for (const docObj of docs) {
        const namePath = String(docObj?.name || '');
        const docId = namePath.split('/').pop() || '';
        const fields = docObj?.fields || {};
        const decoded: Record<string, any> = {};
        for (const [k, v] of Object.entries(fields)) {
          decoded[k] = decodeFirestoreRestFieldValue(v);
        }
        if (docId) {
          results.push({ id: docId, data: decoded });
        }
      }
      pageToken = typeof json?.nextPageToken === 'string' ? json.nextPageToken : '';
      pageCount += 1;
      if (!pageToken) break;
    } catch (err) {
      clearTimeout(timer);
      return {
        docs: results,
        ok: false,
        status: 0,
        error: err instanceof Error ? err.message : 'Network error reading Firestore REST API.',
      };
    }
  }

  return { docs: results, ok: true, status: 200 };
}

function isSyntheticRegisteredUid(uid: string): boolean {
  return uid.startsWith('bound_') || uid.startsWith('email_') || uid.startsWith('anon_');
}

function mergeNormalizedUserIntoMap(
  usersMap: Map<string, RegisteredUserSessionRecord>,
  uidByEmail: Map<string, string>,
  norm: RegisteredUserSessionRecord | null,
  persistToCache: boolean = true
): boolean {
  if (!norm) return false;
  let targetUid = norm.uid;
  const normEmail = String(norm.email || '').trim().toLowerCase();

  if (normEmail && uidByEmail.has(normEmail)) {
    const mappedUid = uidByEmail.get(normEmail)!;
    if (mappedUid !== targetUid) {
      const preferIncomingUid =
        targetUid === VERIFIED_OWNER_UID ||
        (!isSyntheticRegisteredUid(targetUid) && isSyntheticRegisteredUid(mappedUid));
      if (preferIncomingUid) {
        const oldEntry = usersMap.get(mappedUid);
        if (oldEntry) {
          usersMap.delete(mappedUid);
          usersMap.set(targetUid, { ...oldEntry, id: targetUid, uid: targetUid });
        }
        uidByEmail.set(normEmail, targetUid);
      } else {
        targetUid = mappedUid;
      }
    }
  } else if (normEmail) {
    uidByEmail.set(normEmail, targetUid);
  }

  const normalizedForUid: RegisteredUserSessionRecord =
    targetUid === norm.uid ? norm : { ...norm, id: targetUid, uid: targetUid };

  const prev = usersMap.get(targetUid);
  if (!prev) {
    usersMap.set(targetUid, normalizedForUid);
    if (persistToCache) saveLocalRegisteredUserCache(normalizedForUid);
    return true;
  }

  const cleanIncomingName =
    normalizedForUid.username &&
    normalizedForUid.username !== 'AniVora User' &&
    normalizedForUid.username !== 'User' &&
    normalizedForUid.username !== 'Registered User'
      ? normalizedForUid.username
      : '';
  const cleanPrevName =
    prev.username &&
    prev.username !== 'AniVora User' &&
    prev.username !== 'User' &&
    prev.username !== 'Registered User'
      ? prev.username
      : '';

  const mergedAvatar =
    normalizedForUid.avatar && normalizedForUid.avatar !== '/anivora-logo.png'
      ? normalizedForUid.avatar
      : prev.avatar || normalizedForUid.avatar || '/anivora-logo.png';

  const mergedEmail = normalizedForUid.email || prev.email;
  if (mergedEmail && (!uidByEmail.has(mergedEmail) || !isSyntheticRegisteredUid(targetUid))) {
    uidByEmail.set(mergedEmail, targetUid);
  }

  const resolvedMergedUsername =
    cleanIncomingName ||
    cleanPrevName ||
    normalizedForUid.username ||
    prev.username ||
    (mergedEmail ? mergedEmail.split('@')[0] : 'AniVora User');
  const resolvedMergedLoginMethod: RegisteredLoginMethod =
    normalizedForUid.loginMethod || prev.loginMethod || 'Email';

  const incomingTime = Number(normalizedForUid.lastActiveAt || 0);
  const prevTime = Number(prev.lastActiveAt || 0);
  const incomingRevoked =
    Number(normalizedForUid.sessionRevokedAt || 0) >= incomingTime && incomingTime > 0;
  const prevRevoked = Number(prev.sessionRevokedAt || 0) >= prevTime && prevTime > 0;
  const resolvedIsOnline =
    incomingTime > prevTime
      ? Boolean(normalizedForUid.isOnline) && !incomingRevoked
      : prevTime > incomingTime
        ? Boolean(prev.isOnline) && !prevRevoked
        : normalizedForUid.isOnline === false || prev.isOnline === false || incomingRevoked || prevRevoked
          ? false
          : Boolean(prev.isOnline && normalizedForUid.isOnline);

  const mergedBlocked =
    normalizedForUid.role === 'master_admin' || prev.role === 'master_admin'
      ? false
      : normalizedForUid.isBlocked !== undefined &&
          (incomingTime >= prevTime || Number(normalizedForUid.blockedAt || 0) >= Number(prev.blockedAt || 0))
        ? Boolean(normalizedForUid.isBlocked)
        : Boolean(prev.isBlocked);
  const mergedBlockedAt = mergedBlocked
    ? Math.max(prev.blockedAt || 0, normalizedForUid.blockedAt || 0)
    : 0;
  const mergedRevokedAt = Math.max(
    prev.sessionRevokedAt || 0,
    normalizedForUid.sessionRevokedAt || 0
  );

  const prevTierAt = Number(prev.membershipUpdatedAt || 0);
  const incomingTierAt = Number(normalizedForUid.membershipUpdatedAt || 0);
  const mergedMembershipTier: MembershipTier =
    incomingTierAt > prevTierAt
      ? normalizeMembershipTier(normalizedForUid.membershipTier)
      : prevTierAt > incomingTierAt
        ? normalizeMembershipTier(prev.membershipTier)
        : normalizedForUid.membershipTier && normalizedForUid.membershipTier !== 'free'
          ? normalizedForUid.membershipTier
          : prev.membershipTier || normalizedForUid.membershipTier || 'free';
  const mergedMembershipUpdatedAt = Math.max(prevTierAt, incomingTierAt);

  const merged: RegisteredUserSessionRecord = {
    ...prev,
    ...normalizedForUid,
    id: targetUid,
    uid: targetUid,
    email: mergedEmail,
    displayName: resolvedMergedUsername,
    username: resolvedMergedUsername,
    avatar: mergedAvatar,
    avatarUrl: mergedAvatar,
    createdAt: prev.createdAt || normalizedForUid.createdAt,
    membershipTier: mergedMembershipTier,
    ...(mergedMembershipUpdatedAt > 0 ? { membershipUpdatedAt: mergedMembershipUpdatedAt } : {}),
    authProvider:
      normalizedForUid.authProvider ||
      prev.authProvider ||
      (resolvedMergedLoginMethod === 'Google' ? 'google' : 'email'),
    loginMethod: resolvedMergedLoginMethod,
    deviceId:
      normalizedForUid.deviceId && normalizedForUid.deviceId !== 'dev_registered_user'
        ? normalizedForUid.deviceId
        : prev.deviceId,
    deviceInfo: normalizedForUid.deviceInfo || prev.deviceInfo,
    deviceBadge: normalizedForUid.deviceBadge || prev.deviceBadge,
    lastActiveAt: Math.max(prevTime, incomingTime),
    lastLoginAt: Math.max(prev.lastLoginAt || 0, normalizedForUid.lastLoginAt || 0),
    isOnline: mergedBlocked ? false : resolvedIsOnline,
    passUnlockedUntil: Math.max(
      prev.passUnlockedUntil || 0,
      normalizedForUid.passUnlockedUntil || 0
    ),
    passExpiresAt: Math.max(
      prev.passUnlockedUntil || 0,
      normalizedForUid.passUnlockedUntil || 0
    ),
    currentScreen:
      incomingTime >= prevTime
        ? normalizedForUid.currentScreen || prev.currentScreen
        : prev.currentScreen || normalizedForUid.currentScreen,
    isBlocked: mergedBlocked,
    blockedAt: mergedBlockedAt || undefined,
    blockedReason: mergedBlocked
      ? normalizedForUid.blockedReason || prev.blockedReason
      : undefined,
    sessionRevokedAt: mergedRevokedAt || undefined,
  };
  usersMap.set(targetUid, merged);
  if (persistToCache) saveLocalRegisteredUserCache(merged);
  return true;
}

function sortRegisteredUsersList(
  usersMap: Map<string, RegisteredUserSessionRecord>
): RegisteredUserSessionRecord[] {
  const now = Date.now();
  return Array.from(usersMap.values()).sort((a, b) => {
    const aOnline = isRegisteredUserOnline(a, now) ? 1 : 0;
    const bOnline = isRegisteredUserOnline(b, now) ? 1 : 0;
    if (aOnline !== bOnline) return bOnline - aOnline;
    return b.lastActiveAt - a.lastActiveAt;
  });
}

function dispatchSyncReportEvent(report: RegisteredUsersSyncReport): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(
      new CustomEvent('anivora-registered-users-sync-report', { detail: report })
    );
  } catch {
    // ignore
  }
}

export function triggerRegisteredUsersFullRefresh(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent('anivora-registered-users-force-refresh'));
  } catch {
    // ignore
  }
}

/**
 * Performs an explicit full sync across Firestore (`users/{uid}` primary & default DBs),
 * secondary Firebase collections, Firebase Auth via `/api/admin/users`, backend telemetry,
 * and local cache, returning merged user accounts plus detailed diagnostic feedback
 * if permissions or Firebase config block complete syncing.
 */
export async function syncAllFirebaseRegisteredUsers(options?: {
  force?: boolean;
}): Promise<RegisteredUsersSyncReport> {
  const forceRefresh = Boolean(options?.force);
  if (forceRefresh) {
    clearFirestoreUsersQuotaPause();
  }

  const usersMap = new Map<string, RegisteredUserSessionRecord>();
  const uidByEmail = new Map<string, string>();
  const errors: string[] = [];
  const warnings: string[] = [];
  const sources = {
    firestorePrimaryCount: 0,
    firestoreRestCount: 0,
    firestoreDefaultRestCount: 0,
    secondaryCollectionsCount: 0,
    adminApiCount: 0,
    firebaseAuthCount: 0,
    telemetryCount: 0,
    localCacheCount: 0,
    backfilledCount: 0,
  };

  for (const item of readLocalRegisteredUsersCache()) {
    if (mergeNormalizedUserIntoMap(usersMap, uidByEmail, item, false)) {
      sources.localCacheCount += 1;
    }
  }

  for (const prefKey of [REGISTERED_USERS_CACHE_KEY, REGISTERED_USERS_VAULT_KEY]) {
    try {
      const { value } = await Preferences.get({ key: prefKey });
      if (value) {
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            const norm = normalizeRegisteredUserDoc(
              String(item?.uid || item?.userId || item?.id || ''),
              (item || {}) as Record<string, any>
            );
            mergeNormalizedUserIntoMap(usersMap, uidByEmail, norm, true);
          }
        }
      }
    } catch {
      // ignore local Preferences read error
    }
  }

  try {
    await Promise.race([
      auth.authStateReady(),
      new Promise<void>((resolve) => setTimeout(resolve, 2500)),
    ]);
  } catch {
    // ignore authStateReady failure
  }

  if (auth.currentUser && !auth.currentUser.isAnonymous && !auth.currentUser.uid.startsWith('guest_')) {
    const activeEmail = resolveFirebaseUserEmail(auth.currentUser);
    const activeTabVisible =
      typeof document === 'undefined' || document.visibilityState !== 'hidden';
    const activeNorm = normalizeRegisteredUserDoc(auth.currentUser.uid, {
      uid: auth.currentUser.uid,
      email: activeEmail || '',
      username:
        auth.currentUser.displayName ||
        (activeEmail ? activeEmail.split('@')[0] : '') ||
        'AniVora User',
      loginMethod: detectCurrentUserLoginMethod(null, activeEmail),
      deviceId: getOrCreateDeviceId(),
      ...detectGuestDeviceDetails(),
      lastActiveAt: Date.now(),
      isOnline: activeTabVisible,
      currentScreen: lastActiveScreenLabel,
    });
    mergeNormalizedUserIntoMap(usersMap, uidByEmail, activeNorm, true);
  }

  const isAdminSession =
    isCurrentUserVerifiedAdmin(auth.currentUser) || hasPersistedVerifiedAdminSession();
  const hasActiveAdminAuth = Boolean(
    auth.currentUser && isCurrentUserVerifiedAdmin(auth.currentUser)
  );

  if (!firebaseProjectId || !firebaseApiKey || !primaryFirestoreDbId) {
    errors.push(
      'Firebase configuration is incomplete (missing projectId, apiKey, or firestoreDatabaseId in firebase-applet-config.json).'
    );
  }

  const primaryFirestoreDocs = new Map<string, Record<string, any>>();
  const quotaAlreadyPaused = isFirestoreUsersQuotaPaused();
  if (quotaAlreadyPaused) {
    warnings.push(
      'Firestore read quota limit exceeded recently — direct Firestore users/{uid} reads are paused temporarily. Tap Sync Firebase to retry immediately.'
    );
  }

  let sdkPermissionDenied = false;

  // 1. Direct Firestore SDK read (`users/{uid}` on configured database) with timeout guard for Android WebView APK
  if (!isFirestoreUsersQuotaPaused()) {
    try {
      const snap = await Promise.race([
        getDocs(collection(db, 'users')),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Firestore SDK users read timed out')), 7500)
        ),
      ]);
      snap.forEach((docSnap) => {
        const rawData = docSnap.data() as Record<string, any>;
        if (docSnap.id.startsWith('guest_') || rawData?.isGuest === true) {
          ingestDiscoveredGuestFromUsersCollection(docSnap.id, rawData);
          return;
        }
        const uid = String(rawData.uid || rawData.userId || docSnap.id || '').trim();
        if (uid) {
          primaryFirestoreDocs.set(uid, rawData);
        }
        const norm = normalizeRegisteredUserDoc(docSnap.id, rawData);
        if (mergeNormalizedUserIntoMap(usersMap, uidByEmail, norm, true)) {
          sources.firestorePrimaryCount += 1;
        }
      });
    } catch (err) {
      const parsed = parseFirestoreErrorMessage(err);
      if (parsed.isQuotaExceeded) {
        markFirestoreUsersQuotaExceeded(parsed.rawMessage);
        warnings.push(
          'Firestore Quota limit exceeded on users/{uid} — automatic read retries paused; showing cached & backend accounts.'
        );
      } else if (parsed.isPermissionDenied) {
        sdkPermissionDenied = true;
        try {
          handleFirestoreError(err, OperationType.LIST, 'users');
        } catch {
          // structured error logged without crashing UI
        }
        errors.push(
          `Firestore permission denied reading users/{uid} (${parsed.rawMessage}). Showing cached & backend session records.`
        );
      } else if (parsed.isOffline || /timed out/i.test(parsed.rawMessage)) {
        warnings.push(
          'Firestore SDK read was slow/offline; syncing directly via Firestore REST API.'
        );
      } else {
        warnings.push(`Firestore SDK read issue on users/{uid}: ${parsed.rawMessage}`);
      }
    }
  }

  // 2. Paginated Firestore REST API read: fallback when SDK returned 0–1 doc or timed out
  // (avoids billing a duplicate full-collection read when SDK already returned live docs)
  if (!sdkPermissionDenied && !isFirestoreUsersQuotaPaused()) {
    const needPrimaryRest =
      sources.firestorePrimaryCount <= 1 ||
      (forceRefresh && sources.firestorePrimaryCount === 0);
    const needDefaultRest =
      Boolean(primaryFirestoreDbId) &&
      primaryFirestoreDbId !== '(default)' &&
      (forceRefresh || sources.firestorePrimaryCount <= 1);
    const idToken =
      needPrimaryRest || needDefaultRest
        ? await getValidOwnerIdToken(false).catch(() => null)
        : null;

    if (primaryFirestoreDbId && needPrimaryRest && !isFirestoreUsersQuotaPaused()) {
      const restPrimary = await fetchFirestoreUsersViaRest(primaryFirestoreDbId, idToken);
      for (const item of restPrimary.docs) {
        if (item.id.startsWith('guest_') || item.data?.isGuest === true) {
          ingestDiscoveredGuestFromUsersCollection(item.id, item.data);
          continue;
        }
        if (!primaryFirestoreDocs.has(item.id)) {
          primaryFirestoreDocs.set(item.id, item.data);
        }
        const norm = normalizeRegisteredUserDoc(item.id, item.data);
        if (mergeNormalizedUserIntoMap(usersMap, uidByEmail, norm, true)) {
          sources.firestoreRestCount += 1;
        }
      }
      if (!restPrimary.ok && restPrimary.error) {
        if (restPrimary.status === 429 || isFirestoreQuotaError(restPrimary.error)) {
          markFirestoreUsersQuotaExceeded(restPrimary.error);
          warnings.push(
            'Firestore REST quota limit exceeded on users/{uid}; pausing direct Firestore reads and keeping cached/backend data.'
          );
        } else if (restPrimary.status === 401 || restPrimary.status === 403) {
          sdkPermissionDenied = true;
          errors.push(`Firestore REST access blocked (HTTP ${restPrimary.status}): ${restPrimary.error}`);
        } else if (restPrimary.status === 404 && /database.*does not exist/i.test(restPrimary.error)) {
          errors.push(`Configured Firestore database "${primaryFirestoreDbId}" does not exist.`);
        } else if (sources.firestorePrimaryCount === 0) {
          warnings.push(`Firestore REST fallback warning: ${restPrimary.error}`);
        }
      }
    }

    // Also check legacy `(default)` Firestore database when configured DB is a named database
    // so any historical Firebase users written to `(default)` are surfaced too.
    if (needDefaultRest && !sdkPermissionDenied && !isFirestoreUsersQuotaPaused()) {
      const restDefault = await fetchFirestoreUsersViaRest('(default)', idToken);
      for (const item of restDefault.docs) {
        if (item.id.startsWith('guest_') || item.data?.isGuest === true) {
          ingestDiscoveredGuestFromUsersCollection(item.id, item.data);
          continue;
        }
        const norm = normalizeRegisteredUserDoc(item.id, item.data);
        if (mergeNormalizedUserIntoMap(usersMap, uidByEmail, norm, true)) {
          sources.firestoreDefaultRestCount += 1;
        }
      }
    }
  }

  // 3. Secondary Firestore collections (run on explicit manual Sync or empty-primary recovery to conserve read quota)
  if (
    isAdminSession &&
    (forceRefresh || usersMap.size === 0) &&
    !sdkPermissionDenied &&
    !isFirestoreUsersQuotaPaused()
  ) {
    const secondaryCols: Array<{
      name: string;
      extract: (docId: string, data: Record<string, any>) => Record<string, any> | null;
    }> = [
      {
        name: 'admins',
        extract: (docId, data) => ({
          uid: String(data.uid || docId || '').trim(),
          email: data.email || '',
          username: data.username || data.displayName || '',
          createdAt: data.createdAt || '',
          lastActiveAt: data.updatedAt || data.lastActiveAt || 0,
        }),
      },
      {
        name: 'support_tickets',
        extract: (_docId, data) => {
          const uid = String(data.userId || data.uid || '').trim();
          if (!uid || uid.startsWith('guest_')) return null;
          return {
            uid,
            email: data.email || data.userEmail || '',
            username: data.username || data.userName || '',
            createdAt: data.createdAt || '',
            lastActiveAt: data.updatedAt || data.createdAt || 0,
            currentScreen: 'Support Ticket',
          };
        },
      },
      {
        name: 'watchlist',
        extract: (_docId, data) => {
          const uid = String(data.userId || data.uid || '').trim();
          if (!uid || uid.startsWith('guest_')) return null;
          return {
            uid,
            email: data.email || data.userEmail || '',
            username: data.username || data.userName || '',
            lastActiveAt: data.addedAt || data.updatedAt || 0,
            currentScreen: 'My List',
          };
        },
      },
      {
        name: 'watch_history',
        extract: (_docId, data) => {
          const uid = String(data.userId || data.uid || '').trim();
          if (!uid || uid.startsWith('guest_')) return null;
          return {
            uid,
            email: data.email || data.userEmail || '',
            username: data.username || data.userName || '',
            lastActiveAt: data.lastWatchedAt || data.updatedAt || 0,
            currentScreen: 'Watch History',
          };
        },
      },
      {
        name: 'analytics_watch_time',
        extract: (_docId, data) => {
          const uid = String(data.userId || data.uid || '').trim();
          if (!uid || uid.startsWith('guest_')) return null;
          return {
            uid,
            email: data.email || '',
            username: data.username || '',
            lastActiveAt: data.lastUpdated || 0,
            currentScreen: data.mediaTitle ? `Watching ${data.mediaTitle}` : 'Video Player',
          };
        },
      },
    ];

    const snaps = await Promise.allSettled(
      secondaryCols.map((c) => getDocs(collection(db, c.name)))
    );
    let secondaryPermissionDenied = false;
    let secondaryQuotaExceeded = false;
    snaps.forEach((result, idx) => {
      if (result.status !== 'fulfilled') {
        const parsed = parseFirestoreErrorMessage(result.reason);
        if (parsed.isQuotaExceeded) {
          secondaryQuotaExceeded = true;
          markFirestoreUsersQuotaExceeded(parsed.rawMessage);
        } else if (parsed.isPermissionDenied && secondaryCols[idx].name !== 'admins') {
          secondaryPermissionDenied = true;
        }
        return;
      }
      const extractor = secondaryCols[idx].extract;
      result.value.forEach((docSnap) => {
        const raw = extractor(docSnap.id, docSnap.data() as Record<string, any>);
        if (!raw || !raw.uid) return;
        const existingUser = usersMap.get(raw.uid);
        const enrichedEmail = isRealRegisteredEmail(raw.email)
          ? raw.email
          : existingUser?.email || '';
        if (!isValidRealRegisteredUser(raw.uid, enrichedEmail)) return;
        const norm = normalizeRegisteredUserDoc(raw.uid, {
          ...raw,
          email: enrichedEmail,
          isOnline: false,
        });
        if (mergeNormalizedUserIntoMap(usersMap, uidByEmail, norm, true)) {
          sources.secondaryCollectionsCount += 1;
        }
      });
    });
    if (secondaryQuotaExceeded) {
      warnings.push('Firestore quota limit reached during secondary collection reads; reads paused.');
    }
    if (secondaryPermissionDenied && !hasActiveAdminAuth) {
      warnings.push(
        'Protected user collections (watchlist/watch_history/support_tickets) require signing into the Master Admin Google/Email account.'
      );
    }
  }

  // 4. Backend telemetry sessions endpoint
  if (typeof fetch !== 'undefined') {
    try {
      const res = await fetch(resolveBackendApiUrl('/api/telemetry/user-sessions'), {
        cache: 'no-store',
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.registeredUsers)) {
          for (const raw of data.registeredUsers) {
            const norm = normalizeRegisteredUserDoc(
              String(raw?.uid || raw?.userId || raw?.id || ''),
              (raw || {}) as Record<string, any>
            );
            if (mergeNormalizedUserIntoMap(usersMap, uidByEmail, norm, true)) {
              sources.telemetryCount += 1;
            }
          }
        }
      }
    } catch {
      // non-fatal telemetry fallback
    }
  }

  // 5. Verified Admin Backend Directory (merges server session store + optional Admin Auth if custom SA exists)
  if (isAdminSession && typeof fetch !== 'undefined') {
    if (!hasActiveAdminAuth) {
      if (sources.firestorePrimaryCount === 0 && usersMap.size === 0) {
        warnings.push(
          'Admin backend sync skipped: Master Admin Firebase sign-in token is not active (showing local cached records).'
        );
      }
    } else {
      try {
        const adminRes = await authorizedAdminFetch('/api/admin/users', {
          cache: 'no-store',
        });
        const adminData = (await adminRes.json().catch(() => ({}))) as {
          success?: boolean;
          users?: Array<Record<string, any>>;
          error?: string;
          code?: string;
          diagnostics?: {
            adminFirestoreStatus?: string;
            adminFirestoreError?: string;
            firebaseAuthStatus?: string;
            firebaseAuthUsersCount?: number;
            firebaseAuthError?: string;
            backfilledUsersCount?: number;
          };
        };

        if (!adminRes.ok) {
          const errText =
            adminData?.error ||
            `Admin users sync endpoint returned HTTP ${adminRes.status}.`;
          if (adminRes.status === 401 || adminRes.status === 403) {
            warnings.push(`Admin backend sync notice: ${errText}`);
          } else {
            warnings.push(`Admin users backend warning: ${errText}`);
          }
        } else {
          if (Array.isArray(adminData?.users)) {
            for (const raw of adminData.users) {
              const norm = normalizeRegisteredUserDoc(
                String(raw?.uid || raw?.userId || raw?.id || ''),
                raw
              );
              if (mergeNormalizedUserIntoMap(usersMap, uidByEmail, norm, true)) {
                sources.adminApiCount += 1;
              }
            }
          }
          const diag = adminData?.diagnostics;
          if (diag) {
            sources.firebaseAuthCount = Number(diag.firebaseAuthUsersCount || 0);
            sources.backfilledCount += Number(diag.backfilledUsersCount || 0);
            if (
              diag.firebaseAuthStatus &&
              diag.firebaseAuthStatus !== 'ok' &&
              diag.firebaseAuthStatus !== 'starter_tier_client_only' &&
              diag.firebaseAuthStatus !== 'no_credentials'
            ) {
              warnings.push(
                diag.firebaseAuthError ||
                  `Firebase Auth sync notice (${diag.firebaseAuthStatus}).`
              );
            }
            if (
              diag.adminFirestoreStatus === 'permission_denied' ||
              diag.adminFirestoreStatus === 'quota_exceeded' ||
              diag.adminFirestoreStatus === 'error'
            ) {
              if (diag.adminFirestoreStatus === 'quota_exceeded') {
                markFirestoreUsersQuotaExceeded(diag.adminFirestoreError || 'Backend Firestore quota exceeded');
              }
              warnings.push(
                diag.adminFirestoreError ||
                  `Server Admin Firestore status: ${diag.adminFirestoreStatus}.`
              );
            }
          }
        }
      } catch (err) {
        warnings.push(
          err instanceof Error
            ? `Failed to reach /api/admin/users: ${err.message}`
            : 'Failed to reach /api/admin/users.'
        );
      }
    }
  }

  // 6. Client-side non-destructive backfill when Master Admin has Firebase Auth write privileges
  // and discovered real Firebase UIDs are missing or incomplete in Firestore `users/{uid}`
  if (hasActiveAdminAuth && primaryFirestoreDbId && !isFirestoreUsersQuotaPaused()) {
    const candidates = Array.from(usersMap.values()).filter((u) => {
      if (!u.uid || isSyntheticRegisteredUid(u.uid) || u.uid.startsWith('guest_')) return false;
      const fsDoc = primaryFirestoreDocs.get(u.uid);
      return !fsDoc || !fsDoc.uid || !fsDoc.email || !fsDoc.username;
    });

    if (candidates.length > 0 && candidates.length <= 100) {
      let backfillPermissionBlocked = false;
      let backfillQuotaExceeded = false;
      for (const u of candidates) {
        if (isFirestoreUsersQuotaPaused() || backfillQuotaExceeded) break;
        const fsDoc = primaryFirestoreDocs.get(u.uid);
        const payload: Record<string, any> = {
          uid: u.uid,
          ...(u.email ? { email: u.email } : {}),
          ...(u.username ? { username: u.username } : {}),
          ...(u.avatar ? { avatar: u.avatar } : {}),
          ...(u.avatarUrl ? { avatarUrl: u.avatarUrl } : {}),
          role:
            fsDoc?.role === 'master_admin' || u.role === 'master_admin'
              ? 'master_admin'
              : 'user',
          loginMethod: u.loginMethod || 'Email',
          ...(u.createdAt ? { createdAt: u.createdAt } : {}),
          ...(u.lastLoginAt ? { lastLoginAt: u.lastLoginAt } : {}),
          ...(u.lastActiveAt ? { lastActiveAt: u.lastActiveAt } : {}),
        };
        try {
          await setDoc(doc(db, 'users', u.uid), payload, { merge: true });
          sources.backfilledCount += 1;
        } catch (err) {
          const parsed = parseFirestoreErrorMessage(err);
          if (parsed.isQuotaExceeded) {
            backfillQuotaExceeded = true;
            markFirestoreUsersQuotaExceeded(parsed.rawMessage);
            break;
          }
          if (parsed.isPermissionDenied) {
            backfillPermissionBlocked = true;
          }
        }
      }
      if (backfillQuotaExceeded) {
        warnings.push('Stopped Firestore backfill because Firestore quota limit was exceeded.');
      }
      if (backfillPermissionBlocked) {
        warnings.push(
          'Some discovered accounts could not be backfilled into Firestore users/{uid} due to write permissions.'
        );
      }
    }
  }

  const sortedUsers = sortRegisteredUsersList(usersMap);
  batchMirrorDiscoveredUsersToBackend(sortedUsers);

  const hasBlockingErrors = errors.length > 0;
  const hasWarnings = warnings.length > 0;
  const summaryMessage = hasBlockingErrors
    ? errors[0]
    : hasWarnings
      ? `Synced ${sortedUsers.length} account(s) with notice: ${warnings[0]}`
      : `Synced ${sortedUsers.length} Firebase user account${sortedUsers.length === 1 ? '' : 's'} & device records.`;

  const report: RegisteredUsersSyncReport = {
    users: sortedUsers,
    ok: !hasBlockingErrors,
    hasWarnings,
    hasBlockingErrors,
    summaryMessage,
    errors,
    warnings,
    syncedAt: Date.now(),
    sources,
  };

  dispatchSyncReportEvent(report);
  return report;
}

/**
 * Subscribes CyberCMS Admin Panel to real-time Signed-In / Registered Users across
 * the app's main configured Firestore database (`ai-studio-41d5c416-3e4b-46ea-8a0b-128ccca75847` -> `users`),
 * secondary Firebase user collections (`admins`, `support_tickets`, `watchlist`, `watch_history`,
 * `analytics_watch_time`), `/api/telemetry/user-sessions`, `/api/admin/users`,
 * `/api/admin/device-bindings`, and local device cache.
 */
export function subscribeToRegisteredUsers(
  onUpdate: (users: RegisteredUserSessionRecord[]) => void,
  onSyncReport?: (report: RegisteredUsersSyncReport) => void
): () => void {
  const usersMap = new Map<string, RegisteredUserSessionRecord>();
  const uidByEmail = new Map<string, string>();

  const mergeUserRecord = (norm: RegisteredUserSessionRecord | null): boolean =>
    mergeNormalizedUserIntoMap(usersMap, uidByEmail, norm, true);

  for (const item of readLocalRegisteredUsersCache()) {
    mergeUserRecord(item);
  }

  let disposed = false;

  // If currently signed in as a registered user, ensure they are immediately present
  if (auth.currentUser && !auth.currentUser.isAnonymous && !auth.currentUser.uid.startsWith('guest_')) {
    const activeEmail = resolveFirebaseUserEmail(auth.currentUser);
    const activeTabVisible =
      typeof document === 'undefined' || document.visibilityState !== 'hidden';
    const activeNorm = normalizeRegisteredUserDoc(auth.currentUser.uid, {
      uid: auth.currentUser.uid,
      email: activeEmail || '',
      username:
        auth.currentUser.displayName ||
        (activeEmail ? activeEmail.split('@')[0] : '') ||
        'User',
      loginMethod: detectCurrentUserLoginMethod(null, activeEmail),
      deviceId: getOrCreateDeviceId(),
      ...detectGuestDeviceDetails(),
      lastActiveAt: Date.now(),
      isOnline: activeTabVisible,
      currentScreen: lastActiveScreenLabel,
    });
    mergeUserRecord(activeNorm);
  }

  let emitDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  const emitSortedNow = () => {
    if (disposed) return;
    if (emitDebounceTimer !== null) {
      clearTimeout(emitDebounceTimer);
      emitDebounceTimer = null;
    }
    const sorted = sortRegisteredUsersList(usersMap);
    batchMirrorDiscoveredUsersToBackend(sorted);
    onUpdate(sorted);
  };

  const emitSorted = (immediate: boolean = false) => {
    if (disposed) return;
    if (immediate) {
      emitSortedNow();
      return;
    }
    if (emitDebounceTimer !== null) {
      clearTimeout(emitDebounceTimer);
    }
    emitDebounceTimer = setTimeout(() => {
      emitDebounceTimer = null;
      emitSortedNow();
    }, 120);
  };

  emitSorted(true);

  // Hydrate persistent Capacitor Preferences registry (primary + vault) so APK/app updates never lose historical users
  void Promise.allSettled([
    Preferences.get({ key: REGISTERED_USERS_CACHE_KEY }),
    Preferences.get({ key: REGISTERED_USERS_VAULT_KEY }),
  ]).then((results) => {
    if (disposed) return;
    let hydratedChanged = false;
    for (const res of results) {
      if (res.status !== 'fulfilled' || !res.value?.value) continue;
      try {
        const parsed = JSON.parse(res.value.value);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            const norm = normalizeRegisteredUserDoc(
              String(item?.uid || item?.userId || item?.id || ''),
              (item || {}) as Record<string, any>
            );
            if (mergeUserRecord(norm)) hydratedChanged = true;
          }
        }
      } catch {
        // ignore malformed Preferences slice
      }
    }
    if (hydratedChanged) emitSorted();
  });

  let unsubFirestore = () => {};
  let attachedKey: string | null = null;
  let deepSyncInFlight = false;
  let lastDeepSyncAt = 0;

  const isAdminOrPersistedOwner = () =>
    isCurrentUserVerifiedAdmin(auth.currentUser) || hasPersistedVerifiedAdminSession();

  const runDeepSync = async (force: boolean = false) => {
    if (disposed) return;
    if (!force && isFirestoreUsersQuotaPaused()) return;
    const now = Date.now();
    const minIntervalMs = force ? 3_500 : 18_000;
    if (deepSyncInFlight || now - lastDeepSyncAt < minIntervalMs) return;
    deepSyncInFlight = true;
    lastDeepSyncAt = now;
    try {
      const report = await syncAllFirebaseRegisteredUsers({ force });
      if (disposed) return;
      for (const u of report.users) {
        mergeUserRecord(u);
      }
      emitSorted();
      onSyncReport?.(report);
    } finally {
      deepSyncInFlight = false;
    }
  };

  const pauseFirestoreUsersListener = (reason?: string) => {
    attachedKey = 'quota_paused';
    unsubFirestore();
    unsubFirestore = () => {};
    emitSorted();
    if (onSyncReport && !disposed) {
      const pausedUsers = sortRegisteredUsersList(usersMap);
      const notice =
        reason ||
        'Firestore read quota exceeded on users/{uid}; automatic listener & retries paused to protect daily quota.';
      onSyncReport({
        users: pausedUsers,
        ok: true,
        hasWarnings: true,
        hasBlockingErrors: false,
        summaryMessage: `Showing ${pausedUsers.length} cached account(s) · ${notice}`,
        errors: [],
        warnings: [notice],
        syncedAt: Date.now(),
        sources: {
          firestorePrimaryCount: 0,
          firestoreRestCount: 0,
          firestoreDefaultRestCount: 0,
          secondaryCollectionsCount: 0,
          adminApiCount: 0,
          firebaseAuthCount: 0,
          telemetryCount: 0,
          localCacheCount: pausedUsers.length,
          backfilledCount: 0,
        },
      });
    }
  };

  const attachFirestoreUsersListener = (forceReattach: boolean = false) => {
    if (disposed) return;
    if (isFirestoreUsersQuotaPaused()) {
      pauseFirestoreUsersListener();
      return;
    }
    const currentKey = auth.currentUser?.uid || (isAdminOrPersistedOwner() ? 'persisted_owner' : 'public_users_read');
    const canBreakPermissionLock =
      attachedKey === 'permission_denied' &&
      Boolean(auth.currentUser && isCurrentUserVerifiedAdmin(auth.currentUser));
    if (!forceReattach && !canBreakPermissionLock && (attachedKey === currentKey || attachedKey === 'permission_denied')) {
      return;
    }
    attachedKey = currentKey;
    unsubFirestore();
    unsubFirestore = () => {};

    try {
      const colRef = collection(db, 'users');
      unsubFirestore = onSnapshot(
        colRef,
        (snap) => {
          if (disposed) return;
          // Non-destructive merge: only explicit Master Admin deletion removes persisted user records
          snap.forEach((docSnap) => {
            const rawData = docSnap.data() as Record<string, any>;
            if (docSnap.id.startsWith('guest_') || rawData?.isGuest === true) {
              ingestDiscoveredGuestFromUsersCollection(docSnap.id, rawData);
              return;
            }
            const norm = normalizeRegisteredUserDoc(docSnap.id, rawData);
            mergeUserRecord(norm);
          });
          emitSorted();
          if (snap.empty && usersMap.size === 0) {
            void runDeepSync(false);
          }
        },
        (error) => {
          const parsed = parseFirestoreErrorMessage(error);
          if (parsed.isQuotaExceeded) {
            markFirestoreUsersQuotaExceeded(parsed.rawMessage);
            pauseFirestoreUsersListener(
              'Firestore Quota limit exceeded on users/{uid}; automatic retries paused and cached users preserved.'
            );
            return;
          }
          if (parsed.isPermissionDenied) {
            attachedKey = 'permission_denied';
            unsubFirestore();
            unsubFirestore = () => {};
            try {
              handleFirestoreError(error, OperationType.LIST, 'users');
            } catch {
              // logged structured FirestoreErrorInfo
            }
            void runDeepSync(false);
            return;
          }
          attachedKey = null;
          void runDeepSync(false);
        }
      );
    } catch (err) {
      if (isFirestoreQuotaError(err)) {
        markFirestoreUsersQuotaExceeded('Firestore quota exceeded attaching users listener');
        pauseFirestoreUsersListener();
        return;
      }
      attachedKey = null;
      void runDeepSync(false);
    }
  };

  const hydrateFromBackendWithoutFirestore = async () => {
    if (disposed || typeof fetch === 'undefined') return;
    let added = false;
    try {
      const res = await fetch(resolveBackendApiUrl('/api/telemetry/user-sessions'), {
        cache: 'no-store',
      });
      if (!disposed && res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.registeredUsers)) {
          for (const raw of data.registeredUsers) {
            const norm = normalizeRegisteredUserDoc(
              String(raw?.uid || raw?.userId || raw?.id || ''),
              (raw || {}) as Record<string, any>
            );
            if (mergeUserRecord(norm)) added = true;
          }
        }
      }
    } catch {
      // ignore non-fatal telemetry fetch errors
    }
    if (!disposed && isCurrentUserVerifiedAdmin(auth.currentUser)) {
      try {
        const adminRes = await authorizedAdminFetch('/api/admin/users', { cache: 'no-store' });
        if (!disposed && adminRes.ok) {
          const adminData = await adminRes.json();
          if (Array.isArray(adminData?.users)) {
            for (const raw of adminData.users) {
              const norm = normalizeRegisteredUserDoc(
                String(raw?.uid || raw?.userId || raw?.id || ''),
                (raw || {}) as Record<string, any>
              );
              if (mergeUserRecord(norm)) added = true;
            }
          }
        }
      } catch {
        // ignore non-fatal backend admin fetch errors
      }
    }
    if (added) emitSorted();
  };

  attachFirestoreUsersListener(false);
  void hydrateFromBackendWithoutFirestore();

  void auth
    .authStateReady()
    .then(() => {
      if (disposed) return;
      if (isFirestoreUsersQuotaPaused()) {
        void hydrateFromBackendWithoutFirestore();
        return;
      }
      attachFirestoreUsersListener(false);
      void hydrateFromBackendWithoutFirestore();
    })
    .catch(() => {});

  const authUnsub = onAuthStateChanged(auth, (user) => {
    if (disposed) return;
    if (user && isCurrentUserVerifiedAdmin(user)) {
      clearFirestoreUsersQuotaPause();
      attachFirestoreUsersListener(true);
      void runDeepSync(true);
      void hydrateFromBackendWithoutFirestore();
    } else if (hasPersistedVerifiedAdminSession()) {
      if (isFirestoreUsersQuotaPaused()) {
        pauseFirestoreUsersListener();
        return;
      }
      attachFirestoreUsersListener(false);
    } else if (!user && !hasPersistedVerifiedAdminSession()) {
      attachedKey = null;
      unsubFirestore();
      unsubFirestore = () => {};
    }
  });

  const bc = getRegisteredBroadcastChannel();
  const handleBc = (event: MessageEvent) => {
    if (event.data?.type === 'ANIVORA_REGISTERED_USER_UPSERT' && event.data.user) {
      const norm = normalizeRegisteredUserDoc(
        String(event.data.user.uid || ''),
        event.data.user as Record<string, any>
      );
      if (mergeUserRecord(norm)) emitSorted();
    }
  };
  bc?.addEventListener('message', handleBc);

  const handleWindowEvent = (event: Event) => {
    const custom = event as CustomEvent<RegisteredUserSessionRecord>;
    if (custom?.detail?.uid) {
      const norm = normalizeRegisteredUserDoc(
        custom.detail.uid,
        custom.detail as unknown as Record<string, any>
      );
      if (mergeUserRecord(norm)) emitSorted();
    }
  };
  const handleSyncReportEvent = (event: Event) => {
    if (disposed) return;
    const custom = event as CustomEvent<RegisteredUsersSyncReport>;
    if (custom?.detail?.users) {
      for (const u of custom.detail.users) {
        mergeUserRecord(u);
      }
      emitSorted();
      onSyncReport?.(custom.detail);
    }
  };
  const handleAdminSessionUpdated = () => {
    if (disposed || isFirestoreUsersQuotaPaused()) return;
    attachFirestoreUsersListener(true);
    void runDeepSync(true);
  };
  const handleForceRefresh = () => {
    if (disposed) return;
    if (!isFirestoreUsersQuotaPaused()) {
      attachFirestoreUsersListener(true);
    }
    void runDeepSync(true);
  };
  const handleQuotaPausedEvent = () => {
    if (disposed) return;
    pauseFirestoreUsersListener();
  };

  const handleAdminUserDeleted = (event: Event) => {
    if (disposed) return;
    const custom = event as CustomEvent<{ uid?: string }>;
    const removedUid = String(custom?.detail?.uid || '').trim();
    if (!removedUid) return;
    const existingUser = usersMap.get(removedUid);
    if (existingUser?.email) {
      uidByEmail.delete(existingUser.email.trim().toLowerCase());
    }
    usersMap.delete(removedUid);
    removeRegisteredUserFromLocalCache(removedUid);
    emitSorted(true);
  };

  const handleNetworkOrForegroundResume = () => {
    if (disposed) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (!isFirestoreUsersQuotaPaused()) {
      if (!attachedKey) {
        attachFirestoreUsersListener(false);
      }
    }
    void hydrateFromBackendWithoutFirestore();
    emitSorted();
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('anivora-registered-user-upsert', handleWindowEvent);
    window.addEventListener('anivora-registered-users-sync-report', handleSyncReportEvent);
    window.addEventListener('anivora-admin-session-updated', handleAdminSessionUpdated);
    window.addEventListener('anivora-registered-users-force-refresh', handleForceRefresh);
    window.addEventListener('anivora-firestore-users-quota-paused', handleQuotaPausedEvent);
    window.addEventListener('anivora-admin-user-deleted', handleAdminUserDeleted);
    window.addEventListener('online', handleNetworkOrForegroundResume);
    document.addEventListener('visibilitychange', handleNetworkOrForegroundResume);
  }

  const tick = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    if (!isFirestoreUsersQuotaPaused() && isAdminOrPersistedOwner() && !attachedKey) {
      attachFirestoreUsersListener(false);
    }
    emitSorted();
  }, 20_000);

  return () => {
    disposed = true;
    if (emitDebounceTimer !== null) {
      clearTimeout(emitDebounceTimer);
      emitDebounceTimer = null;
    }
    authUnsub();
    unsubFirestore();
    bc?.removeEventListener('message', handleBc);
    if (typeof window !== 'undefined') {
      window.removeEventListener('anivora-registered-user-upsert', handleWindowEvent);
      window.removeEventListener('anivora-registered-users-sync-report', handleSyncReportEvent);
      window.removeEventListener('anivora-admin-session-updated', handleAdminSessionUpdated);
      window.removeEventListener('anivora-registered-users-force-refresh', handleForceRefresh);
      window.removeEventListener('anivora-firestore-users-quota-paused', handleQuotaPausedEvent);
      window.removeEventListener('anivora-admin-user-deleted', handleAdminUserDeleted);
      window.removeEventListener('online', handleNetworkOrForegroundResume);
      document.removeEventListener('visibilitychange', handleNetworkOrForegroundResume);
    }
    clearInterval(tick);
  };
}

/**
 * Revokes / resets an individual registered user's 24-hour unlock pass in Firestore
 * (`users/{uid}` and optionally `device_passes/{deviceId}`). Master Admin only.
 */
export async function revokeRegisteredUserPass(
  uid: string,
  deviceId?: string
): Promise<void> {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid || cleanUid.startsWith('guest_')) {
    throw new Error('Invalid user UID.');
  }
  if (!auth.currentUser || !isCurrentUserVerifiedAdmin(auth.currentUser)) {
    throw new Error(`Unauthorized: Active sign-in as ${VERIFIED_OWNER_EMAIL} is required.`);
  }
  if (cleanUid === VERIFIED_OWNER_UID) {
    throw new Error('Master Admin has permanent bypass and cannot be revoked.');
  }
  const ops: Promise<unknown>[] = [
    setDoc(
      doc(db, 'users', cleanUid),
      { passUnlockedUntil: 0, passExpiresAt: 0 },
      { merge: true }
    ),
  ];
  const cleanDeviceId = String(deviceId || '').trim();
  if (cleanDeviceId && /^dev_[a-zA-Z0-9_-]{8,60}$/.test(cleanDeviceId)) {
    ops.push(deleteDoc(doc(db, 'device_passes', cleanDeviceId)));
  }
  const results = await Promise.allSettled(ops);
  if (results[0].status === 'rejected') {
    throw results[0].reason instanceof Error
      ? results[0].reason
      : new Error('Failed to revoke 24-hour pass in Firestore.');
  }
  const map = ensureLocalRegisteredMap();
  const cached = map.get(cleanUid);
  if (cached) {
    saveLocalRegisteredUserCache({ ...cached, passUnlockedUntil: 0, passExpiresAt: 0 });
  }
}

/**
 * Grants an individual registered user a 24-hour unlock pass in Firestore (`users/{uid}`). Master Admin only.
 */
export async function grantRegisteredUserPass(
  uid: string,
  durationHours: number = 24
): Promise<number> {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid || cleanUid.startsWith('guest_')) {
    throw new Error('Invalid user UID.');
  }
  if (!auth.currentUser || !isCurrentUserVerifiedAdmin(auth.currentUser)) {
    throw new Error(`Unauthorized: Active sign-in as ${VERIFIED_OWNER_EMAIL} is required.`);
  }
  const unlockUntil = Date.now() + Math.max(1, durationHours) * 60 * 60 * 1000;
  await setDoc(
    doc(db, 'users', cleanUid),
    { passUnlockedUntil: unlockUntil, passExpiresAt: unlockUntil },
    { merge: true }
  );
  const map = ensureLocalRegisteredMap();
  const cached = map.get(cleanUid);
  if (cached) {
    saveLocalRegisteredUserCache({
      ...cached,
      passUnlockedUntil: unlockUntil,
      passExpiresAt: unlockUntil,
    });
  }
  return unlockUntil;
}

export async function setRegisteredUserBlockedStatus(
  uid: string,
  blocked: boolean,
  reason: string = 'Account access restricted by Master Admin.'
): Promise<void> {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid || cleanUid.startsWith('guest_')) {
    throw new Error('Invalid user UID.');
  }
  if (!auth.currentUser || !isCurrentUserVerifiedAdmin(auth.currentUser)) {
    throw new Error(`Unauthorized: Active sign-in as ${VERIFIED_OWNER_EMAIL} is required.`);
  }
  if (cleanUid === VERIFIED_OWNER_UID || cleanUid === auth.currentUser.uid) {
    throw new Error('Forbidden: The Master Admin account cannot be blocked.');
  }
  const now = Date.now();
  const safeReason = blocked ? String(reason || '').trim().slice(0, 200) : '';
  await setDoc(
    doc(db, 'users', cleanUid),
    {
      isBlocked: blocked,
      blockedAt: blocked ? now : 0,
      blockedReason: safeReason,
      ...(blocked ? { isOnline: false, sessionRevokedAt: now } : {}),
    },
    { merge: true }
  );
  const map = ensureLocalRegisteredMap();
  const cached = map.get(cleanUid);
  if (cached) {
    saveLocalRegisteredUserCache({
      ...cached,
      isBlocked: blocked,
      blockedAt: blocked ? now : 0,
      blockedReason: safeReason || undefined,
      isOnline: blocked ? false : cached.isOnline,
      ...(blocked ? { sessionRevokedAt: now } : {}),
    });
  }
}

export async function revokeRegisteredUserSession(uid: string): Promise<number> {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid || cleanUid.startsWith('guest_')) {
    throw new Error('Invalid user UID.');
  }
  if (!auth.currentUser || !isCurrentUserVerifiedAdmin(auth.currentUser)) {
    throw new Error(`Unauthorized: Active sign-in as ${VERIFIED_OWNER_EMAIL} is required.`);
  }
  if (cleanUid === VERIFIED_OWNER_UID || cleanUid === auth.currentUser.uid) {
    throw new Error('Forbidden: Cannot force-revoke the active Master Admin session.');
  }
  const revokedAt = Date.now();
  await setDoc(
    doc(db, 'users', cleanUid),
    {
      isOnline: false,
      sessionRevokedAt: revokedAt,
    },
    { merge: true }
  );
  const map = ensureLocalRegisteredMap();
  const cached = map.get(cleanUid);
  if (cached) {
    const updatedCached: RegisteredUserSessionRecord = {
      ...cached,
      isOnline: false,
      sessionRevokedAt: revokedAt,
    };
    saveLocalRegisteredUserCache(updatedCached);
    mirrorRegisteredUserToBackend(updatedCached);
  }
  return revokedAt;
}

export async function deleteRegisteredUserRecord(uid: string): Promise<void> {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid || cleanUid.startsWith('guest_')) {
    throw new Error('Invalid user UID.');
  }
  if (!auth.currentUser || !isCurrentUserVerifiedAdmin(auth.currentUser)) {
    throw new Error(`Unauthorized: Active sign-in as ${VERIFIED_OWNER_EMAIL} is required.`);
  }
  if (cleanUid === VERIFIED_OWNER_UID || cleanUid === auth.currentUser.uid) {
    throw new Error('Forbidden: Cannot delete the Master Admin account.');
  }
  const ops: Promise<unknown>[] = [deleteDoc(doc(db, 'users', cleanUid))];
  if (typeof fetch !== 'undefined') {
    ops.push(
      authorizedAdminFetch(`/api/admin/users/${encodeURIComponent(cleanUid)}`, {
        method: 'DELETE',
      }).catch(() => null)
    );
  }
  await Promise.allSettled(ops);
  removeRegisteredUserFromLocalCache(cleanUid);
  dispatchAdminUserDeletedEvent(cleanUid);
}

export async function setRegisteredUserMembershipTier(
  uid: string,
  tier: MembershipTier
): Promise<MembershipTier> {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid || cleanUid.startsWith('guest_')) {
    throw new Error('Invalid user UID.');
  }
  const savedTier = await setAccountMembershipTier(cleanUid, tier, false);
  const now = Date.now();
  const map = ensureLocalRegisteredMap();
  const cached = map.get(cleanUid);
  if (cached) {
    saveLocalRegisteredUserCache({
      ...cached,
      membershipTier: savedTier,
      membershipUpdatedAt: now,
    });
  }
  return savedTier;
}

// 2. Track how many seconds & percentage a user watched a movie or anime episode
export const trackWatchProgress = async (
  userId: string | undefined | null,
  mediaId: string,
  mediaTitle: string,
  watchedSeconds: number,
  totalDuration: number
): Promise<void> => {
  if (!userId || !mediaId) return;

  const safeWatched = Math.max(0, Math.round(watchedSeconds));
  const safeDuration = Math.max(0, Math.round(totalDuration));
  const completionPercentage =
    safeDuration > 0 ? Math.min(100, Math.round((safeWatched / safeDuration) * 100)) : 0;

  const docId = `${userId}_${mediaId}`;
  const localRecord: WatchProgressRecord = {
    id: docId,
    userId,
    mediaId,
    mediaTitle,
    watchedSeconds: safeWatched,
    totalDuration: safeDuration,
    completionPercentage,
    lastUpdated: new Date().toISOString(),
  };

  // Persist locally so demo/offline previews also show immediate watch-time metrics
  try {
    const existingRaw = localStorage.getItem(LOCAL_WATCH_TIME_KEY);
    const existingList: WatchProgressRecord[] = existingRaw ? JSON.parse(existingRaw) : [];
    const updatedList = [localRecord, ...existingList.filter((r) => r.id !== docId)].slice(0, 50);
    localStorage.setItem(LOCAL_WATCH_TIME_KEY, JSON.stringify(updatedList));
  } catch {
    // ignore localStorage errors
  }

  if (!auth.currentUser || auth.currentUser.uid !== userId) {
    return;
  }

  try {
    const watchRef = doc(db, 'analytics_watch_time', docId);
    await setDoc(
      watchRef,
      {
        userId,
        mediaId,
        mediaTitle,
        watchedSeconds: safeWatched,
        totalDuration: safeDuration,
        completionPercentage,
        lastUpdated: serverTimestamp(),
      },
      { merge: true }
    );
  } catch {
    // Non-blocking background watch progress sync
  }
};

// =========================================================================
// LIVE & HISTORICAL APP-OPEN, LOGIN, GUEST & 24H UNLOCK ACTIVITY LOGS
// =========================================================================

export type UserActivityEventType =
  | 'app_open'
  | 'login_google'
  | 'login_email'
  | 'signup_email'
  | 'guest_enter'
  | 'pass_unlocked'
  | 'gate_blocked'
  | 'logout';

export interface UserActivityLogEntry {
  id: string;
  eventType: UserActivityEventType;
  timestamp: number;
  isoTime: string;
  uid: string;
  email: string;
  username: string;
  accountType: 'registered' | 'guest' | 'admin';
  loginMethod: string;
  deviceId: string;
  deviceBadge: string;
  deviceInfo: string;
  screen: string;
  passUnlockedUntil: number;
  details: string;
}

export interface ActivityLogSummary {
  totalEvents: number;
  opensToday: number;
  loginsToday: number;
  guestEntersToday: number;
  unlocksToday: number;
  activeNow: number;
  activeRegistered: number;
  activeGuests: number;
  totalRegistered: number;
  totalGuests: number;
}

const LOCAL_ACTIVITY_LOGS_KEY = 'anivora_admin_activity_logs_v1';
const ACTIVITY_LOGS_CHANNEL = 'anivora_activity_logs_channel_v1';
const MAX_LOCAL_ACTIVITY_LOGS = 250;

let activityLogsBroadcastChannel: BroadcastChannel | null = null;
function getActivityLogsBroadcastChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return null;
  if (!activityLogsBroadcastChannel) {
    try {
      activityLogsBroadcastChannel = new BroadcastChannel(ACTIVITY_LOGS_CHANNEL);
    } catch {
      activityLogsBroadcastChannel = null;
    }
  }
  return activityLogsBroadcastChannel;
}

export function readLocalActivityLogs(): UserActivityLogEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(LOCAL_ACTIVITY_LOGS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is UserActivityLogEntry => Boolean(item && typeof item.timestamp === 'number'))
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, MAX_LOCAL_ACTIVITY_LOGS);
  } catch {
    return [];
  }
}

function saveLocalActivityLogEntry(entry: UserActivityLogEntry): void {
  if (typeof window === 'undefined') return;
  try {
    const current = readLocalActivityLogs();
    const deduped = [entry, ...current.filter((item) => item.id !== entry.id)]
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, MAX_LOCAL_ACTIVITY_LOGS);
    localStorage.setItem(LOCAL_ACTIVITY_LOGS_KEY, JSON.stringify(deduped));
  } catch {
    // ignore storage quota errors
  }
}

export async function recordUserActivityLog(input: {
  eventType: UserActivityEventType;
  uid?: string | null;
  email?: string | null;
  username?: string | null;
  accountType?: 'registered' | 'guest' | 'admin';
  loginMethod?: string | null;
  screen?: string | null;
  passUnlockedUntil?: number;
  details?: string;
}): Promise<UserActivityLogEntry> {
  const now = Date.now();
  const deviceDetails = detectGuestDeviceDetails();
  const deviceId = getOrCreateDeviceId();
  const rawUid = String(input.uid || auth.currentUser?.uid || '').trim();
  const rawEmail = String(input.email || resolveFirebaseUserEmail(auth.currentUser) || '')
    .trim()
    .toLowerCase();
  const isGuest =
    input.accountType === 'guest' ||
    rawUid.startsWith('guest_') ||
    rawEmail.endsWith('@anivora.local') ||
    rawEmail.endsWith('@guest.anivora.local');
  const isAdmin =
    input.accountType === 'admin' ||
    rawEmail === 'taniyaop29@gmail.com';
  const accountType: 'registered' | 'guest' | 'admin' = isAdmin
    ? 'admin'
    : isGuest
      ? 'guest'
      : 'registered';

  const uid = rawUid || `anon_${deviceId.slice(-8)}`;
  const username =
    String(
      input.username ||
        auth.currentUser?.displayName ||
        (rawEmail ? rawEmail.split('@')[0] : isGuest ? `Guest ${uid.replace(/^guest_/i, '').slice(0, 6).toUpperCase()}` : 'Visitor')
    )
      .trim()
      .slice(0, 100);

  const entry: UserActivityLogEntry = {
    id: `act_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    eventType: input.eventType,
    timestamp: now,
    isoTime: new Date(now).toISOString(),
    uid,
    email: rawEmail,
    username,
    accountType,
    loginMethod: String(
      input.loginMethod ||
        (isGuest ? 'Guest Pass' : detectCurrentUserLoginMethod(null, rawEmail))
    )
      .trim()
      .slice(0, 40),
    deviceId,
    deviceBadge: deviceDetails.deviceBadge,
    deviceInfo: deviceDetails.deviceInfo,
    screen: String(input.screen || lastActiveScreenLabel || 'Home Hub').trim().slice(0, 100),
    passUnlockedUntil: Math.max(0, Number(input.passUnlockedUntil || 0)),
    details: String(input.details || '').trim().slice(0, 220),
  };

  saveLocalActivityLogEntry(entry);

  try {
    getActivityLogsBroadcastChannel()?.postMessage({
      type: 'ANIVORA_ACTIVITY_LOG_ADDED',
      entry,
    });
  } catch {
    // ignore broadcast issues
  }
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent('anivora-activity-log-added', { detail: entry }));
    } catch {
      // ignore event dispatch issues
    }
  }

  if (typeof fetch !== 'undefined') {
    void fetch(resolveBackendApiUrl('/api/telemetry/activity-log'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(entry),
      keepalive: true,
    }).catch(() => {});
  }

  return entry;
}

export function subscribeToActivityLogs(
  onUpdate: (logs: UserActivityLogEntry[], summary: ActivityLogSummary) => void
): () => void {
  let disposed = false;
  const map = new Map<string, UserActivityLogEntry>();

  for (const item of readLocalActivityLogs()) {
    map.set(item.id, item);
  }

  let serverSummary: ActivityLogSummary | null = null;

  const computeLocalSummary = (logs: UserActivityLogEntry[]): ActivityLogSummary => {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const dayStartMs = startOfDay.getTime();
    const opensToday = logs.filter(
      (l) => l.timestamp >= dayStartMs && l.eventType === 'app_open'
    ).length;
    const loginsToday = logs.filter(
      (l) =>
        l.timestamp >= dayStartMs &&
        (l.eventType === 'login_google' ||
          l.eventType === 'login_email' ||
          l.eventType === 'signup_email')
    ).length;
    const guestEntersToday = logs.filter(
      (l) => l.timestamp >= dayStartMs && l.eventType === 'guest_enter'
    ).length;
    const unlocksToday = logs.filter(
      (l) => l.timestamp >= dayStartMs && l.eventType === 'pass_unlocked'
    ).length;

    return {
      totalEvents: logs.length,
      opensToday: Math.max(opensToday, serverSummary?.opensToday || 0),
      loginsToday: Math.max(loginsToday, serverSummary?.loginsToday || 0),
      guestEntersToday: Math.max(guestEntersToday, serverSummary?.guestEntersToday || 0),
      unlocksToday: Math.max(unlocksToday, serverSummary?.unlocksToday || 0),
      activeNow: serverSummary?.activeNow || 0,
      activeRegistered: serverSummary?.activeRegistered || 0,
      activeGuests: serverSummary?.activeGuests || 0,
      totalRegistered: serverSummary?.totalRegistered || 0,
      totalGuests: serverSummary?.totalGuests || 0,
    };
  };

  const emit = () => {
    if (disposed) return;
    const sorted = Array.from(map.values())
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, 300);
    onUpdate(sorted, computeLocalSummary(sorted));
  };

  emit();

  const fetchFromBackend = async () => {
    if (disposed || typeof fetch === 'undefined') return;
    if (!isCurrentUserVerifiedAdmin(auth.currentUser)) return;
    try {
      const res = await authorizedAdminFetch('/api/admin/activity-logs?limit=250');
      if (!res.ok) return;
      const data = await res.json();
      if (disposed) return;
      if (data?.summary) {
        serverSummary = data.summary as ActivityLogSummary;
      }
      if (Array.isArray(data?.logs)) {
        for (const item of data.logs as UserActivityLogEntry[]) {
          if (item && item.id && typeof item.timestamp === 'number') {
            map.set(item.id, item);
            saveLocalActivityLogEntry(item);
          }
        }
      }
      emit();
    } catch {
      // ignore background fetch errors
    }
  };

  void fetchFromBackend();

  const bc = getActivityLogsBroadcastChannel();
  const handleBc = (event: MessageEvent) => {
    if (event.data?.type === 'ANIVORA_ACTIVITY_LOG_ADDED' && event.data.entry?.id) {
      map.set(event.data.entry.id, event.data.entry as UserActivityLogEntry);
      emit();
    }
  };
  bc?.addEventListener('message', handleBc);

  const handleWindow = (event: Event) => {
    const custom = event as CustomEvent<UserActivityLogEntry>;
    if (custom?.detail?.id) {
      map.set(custom.detail.id, custom.detail);
      emit();
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('anivora-activity-log-added', handleWindow);
  }

  const authUnsub = onAuthStateChanged(auth, (u) => {
    if (!disposed && u && isCurrentUserVerifiedAdmin(u)) {
      void fetchFromBackend();
    }
  });

  const intervalId = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    void fetchFromBackend();
  }, 12_000);

  return () => {
    disposed = true;
    authUnsub();
    bc?.removeEventListener('message', handleBc);
    if (typeof window !== 'undefined') {
      window.removeEventListener('anivora-activity-log-added', handleWindow);
    }
    clearInterval(intervalId);
  };
}

// =========================================================================
// UNIFIED DEBOUNCED ADMIN USERS & TELEMETRY REDUCER (SINGLE SOURCE OF TRUTH)
// =========================================================================

export function dispatchAdminUserDeletedEvent(uid: string): void {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid || typeof window === 'undefined') return;
  try {
    window.dispatchEvent(
      new CustomEvent('anivora-admin-user-deleted', { detail: { uid: cleanUid } })
    );
  } catch {
    // ignore
  }
}

export interface UnifiedAdminUsersSnapshot {
  totalUsers: number;
  onlineUsers: number;
  authUsersCount: number;
  googleUsersCount: number;
  emailUsersCount: number;
  onlineAuthUsersCount: number;
  guestUsersCount: number;
  onlineGuestUsersCount: number;
  activeInAppCount: number;
  activeInAppAuthCount: number;
  activeInAppGuestCount: number;
  unlockedUsersCount: number;
  unlockedAuthUsersCount: number;
  unlockedGuestUsersCount: number;
  blockedUsersCount: number;
  blockedAuthUsersCount: number;
  blockedGuestUsersCount: number;
  authSharePct: number;
  guestSharePct: number;
  recentSignInsCount: number;
  authUsers: RegisteredUserSessionRecord[];
  guestUsers: GuestUserRecord[];
  heartbeatWindowMs: number;
  syncReport: RegisteredUsersSyncReport | null;
  updatedAt: number;
}

export function createEmptyUnifiedAdminUsersSnapshot(): UnifiedAdminUsersSnapshot {
  return {
    totalUsers: 0,
    onlineUsers: 0,
    authUsersCount: 0,
    googleUsersCount: 0,
    emailUsersCount: 0,
    onlineAuthUsersCount: 0,
    guestUsersCount: 0,
    onlineGuestUsersCount: 0,
    activeInAppCount: 0,
    activeInAppAuthCount: 0,
    activeInAppGuestCount: 0,
    unlockedUsersCount: 0,
    unlockedAuthUsersCount: 0,
    unlockedGuestUsersCount: 0,
    blockedUsersCount: 0,
    blockedAuthUsersCount: 0,
    blockedGuestUsersCount: 0,
    authSharePct: 0,
    guestSharePct: 0,
    recentSignInsCount: 0,
    authUsers: [],
    guestUsers: [],
    heartbeatWindowMs: UNIFIED_ONLINE_HEARTBEAT_WINDOW_MS,
    syncReport: null,
    updatedAt: 0,
  };
}

interface UnifiedAdminUsersSharedStore {
  listeners: Set<(snapshot: UnifiedAdminUsersSnapshot) => void>;
  started: boolean;
  debounceTimer: ReturnType<typeof setTimeout> | null;
  onlineExpiryTick: ReturnType<typeof setInterval> | null;
  unsubReg: (() => void) | null;
  unsubGuests: (() => void) | null;
  handleUserDeleted: ((event: Event) => void) | null;
  handleGuestDeleted: ((event: Event) => void) | null;
  handleGuestsSynced: ((event: Event) => void) | null;
  handleUsersSynced: ((event: Event) => void) | null;
  authMap: Map<string, RegisteredUserSessionRecord>;
  authUidByEmail: Map<string, string>;
  guestMap: Map<string, GuestUserRecord>;
  deletedAuthUids: Set<string>;
  deletedGuestIds: Set<string>;
  latestSyncReport: RegisteredUsersSyncReport | null;
  latestSnapshot: UnifiedAdminUsersSnapshot;
}

const unifiedAdminUsersStore: UnifiedAdminUsersSharedStore = {
  listeners: new Set(),
  started: false,
  debounceTimer: null,
  onlineExpiryTick: null,
  unsubReg: null,
  unsubGuests: null,
  handleUserDeleted: null,
  handleGuestDeleted: null,
  handleGuestsSynced: null,
  handleUsersSynced: null,
  authMap: new Map(),
  authUidByEmail: new Map(),
  guestMap: new Map(),
  deletedAuthUids: new Set(),
  deletedGuestIds: new Set(),
  latestSyncReport: null,
  latestSnapshot: createEmptyUnifiedAdminUsersSnapshot(),
};

export function getLatestUnifiedAdminUsersSnapshot(): UnifiedAdminUsersSnapshot {
  return unifiedAdminUsersStore.latestSnapshot;
}

function mergeGuestIntoUnifiedMap(
  guestMap: Map<string, GuestUserRecord>,
  incoming: GuestUserRecord
): void {
  if (!incoming || !isValidRealGuestId(incoming.guestId)) return;
  const gid = incoming.guestId.trim();
  const prev = guestMap.get(gid);
  guestMap.set(gid, mergeGuestRecordSafe(prev, { ...incoming, guestId: gid }, false));
}

function buildAndBroadcastUnifiedSnapshot(): void {
  const store = unifiedAdminUsersStore;
  if (store.debounceTimer !== null) {
    clearTimeout(store.debounceTimer);
    store.debounceTimer = null;
  }

  const nowMs = Date.now();
  const authUsers = sortRegisteredUsersList(store.authMap).filter(
    (u) =>
      !store.deletedAuthUids.has(u.uid) &&
      !u.uid.startsWith('guest_') &&
      isValidRealRegisteredUser(u.uid, u.email)
  );

  const authUidSet = new Set(authUsers.map((u) => u.uid));
  const guestUsers = deduplicateGuestRecords(store.guestMap.values(), {
    deletedGuestIds: store.deletedGuestIds,
    excludeUids: authUidSet,
    nowMs,
  });

  let googleUsersCount = 0;
  let emailUsersCount = 0;
  let onlineAuthUsersCount = 0;
  let activeInAppAuthCount = 0;
  let unlockedAuthUsersCount = 0;
  let blockedAuthUsersCount = 0;
  let recentSignInsCount = 0;
  const recentWindowMs = 5 * 60 * 1000;

  for (const u of authUsers) {
    if (u.loginMethod === 'Google' || u.authProvider === 'google') {
      googleUsersCount += 1;
    } else {
      emailUsersCount += 1;
    }
    const isRowOwner =
      u.role === 'master_admin' ||
      u.uid === VERIFIED_OWNER_UID ||
      u.email?.trim().toLowerCase() === VERIFIED_OWNER_EMAIL;
    const isBlocked = !isRowOwner && Boolean(u.isBlocked);
    if (isBlocked) {
      blockedAuthUsersCount += 1;
    }
    const isOnline = isRegisteredUserOnline(u, nowMs);
    if (isOnline) {
      onlineAuthUsersCount += 1;
      if (Boolean(String(u.currentScreen || 'Home').trim())) {
        activeInAppAuthCount += 1;
      }
    }
    if (isRowOwner || (u.passUnlockedUntil || 0) > nowMs) {
      unlockedAuthUsersCount += 1;
    }
    if (Number(u.lastLoginAt || 0) > 0 && nowMs - Number(u.lastLoginAt || 0) <= recentWindowMs) {
      recentSignInsCount += 1;
    }
  }

  let onlineGuestUsersCount = 0;
  let activeInAppGuestCount = 0;
  let unlockedGuestUsersCount = 0;
  let blockedGuestUsersCount = 0;
  for (const g of guestUsers) {
    const isBlocked = Boolean(g.isBlocked);
    if (isBlocked) {
      blockedGuestUsersCount += 1;
    }
    const isOnline = isGuestCurrentlyOnline(g, nowMs);
    if (isOnline) {
      onlineGuestUsersCount += 1;
      if (Boolean(String(g.currentScreen || 'Home').trim())) {
        activeInAppGuestCount += 1;
      }
    }
    if ((g.passUnlockedUntil || 0) > nowMs) {
      unlockedGuestUsersCount += 1;
    }
  }

  const authUsersCount = authUsers.length;
  const guestUsersCount = guestUsers.length;
  const totalUsers = authUsersCount + guestUsersCount;
  const onlineUsers = onlineAuthUsersCount + onlineGuestUsersCount;
  const activeInAppCount = activeInAppAuthCount + activeInAppGuestCount;
  const unlockedUsersCount = unlockedAuthUsersCount + unlockedGuestUsersCount;
  const blockedUsersCount = blockedAuthUsersCount + blockedGuestUsersCount;
  const authSharePct = totalUsers > 0 ? Math.round((authUsersCount / totalUsers) * 100) : 0;
  const guestSharePct = totalUsers > 0 ? Math.max(0, 100 - authSharePct) : 0;

  const snapshot: UnifiedAdminUsersSnapshot = {
    totalUsers,
    onlineUsers,
    authUsersCount,
    googleUsersCount,
    emailUsersCount,
    onlineAuthUsersCount,
    guestUsersCount,
    onlineGuestUsersCount,
    activeInAppCount,
    activeInAppAuthCount,
    activeInAppGuestCount,
    unlockedUsersCount,
    unlockedAuthUsersCount,
    unlockedGuestUsersCount,
    blockedUsersCount,
    blockedAuthUsersCount,
    blockedGuestUsersCount,
    authSharePct,
    guestSharePct,
    recentSignInsCount,
    authUsers,
    guestUsers,
    heartbeatWindowMs: UNIFIED_ONLINE_HEARTBEAT_WINDOW_MS,
    syncReport: store.latestSyncReport,
    updatedAt: nowMs,
  };

  store.latestSnapshot = snapshot;
  store.listeners.forEach((listener) => {
    try {
      listener(snapshot);
    } catch {
      // isolate subscriber errors
    }
  });
}

function scheduleUnifiedStoreBroadcast(immediate: boolean = false): void {
  const store = unifiedAdminUsersStore;
  if (!store.started) return;
  if (immediate) {
    buildAndBroadcastUnifiedSnapshot();
    return;
  }
  if (store.debounceTimer !== null) {
    clearTimeout(store.debounceTimer);
  }
  store.debounceTimer = setTimeout(() => {
    store.debounceTimer = null;
    buildAndBroadcastUnifiedSnapshot();
  }, 90);
}

function startUnifiedAdminUsersStore(): void {
  const store = unifiedAdminUsersStore;
  if (store.started) return;
  store.started = true;

  if (isCurrentUserVerifiedAdmin(auth.currentUser)) {
    clearFirestoreUsersQuotaPause();
  }

  // Seed non-destructively from local caches immediately so reloads/APK updates never drop TOTAL UNIQUE
  for (const cachedAuth of readLocalRegisteredUsersCache()) {
    if (
      cachedAuth?.uid &&
      !store.deletedAuthUids.has(cachedAuth.uid) &&
      isValidRealRegisteredUser(cachedAuth.uid, cachedAuth.email)
    ) {
      mergeNormalizedUserIntoMap(store.authMap, store.authUidByEmail, cachedAuth, false);
    }
  }
  for (const cachedGuest of readLocalGuestCache()) {
    if (
      cachedGuest?.guestId &&
      cachedGuest.guestId.startsWith('guest_') &&
      !store.deletedGuestIds.has(cachedGuest.guestId)
    ) {
      mergeGuestIntoUnifiedMap(store.guestMap, cachedGuest);
    }
  }

  const ingestSyncedAuthUsers = (
    list: RegisteredUserSessionRecord[],
    report?: RegisteredUsersSyncReport
  ) => {
    if (!store.started) return;
    if (report) {
      store.latestSyncReport = report;
    }
    const wasEmpty = store.authMap.size === 0;
    for (const item of list) {
      if (
        !item?.uid ||
        store.deletedAuthUids.has(item.uid) ||
        !isValidRealRegisteredUser(item.uid, item.email)
      ) {
        continue;
      }
      mergeNormalizedUserIntoMap(store.authMap, store.authUidByEmail, item, false);
    }
    scheduleUnifiedStoreBroadcast(wasEmpty && list.length > 0);
  };

  store.unsubReg = subscribeToRegisteredUsers(
    (list) => {
      ingestSyncedAuthUsers(list);
    },
    (report) => {
      ingestSyncedAuthUsers(Array.isArray(report?.users) ? report.users : [], report);
    }
  );

  store.unsubGuests = subscribeToGuestUsers((list) => {
    if (!store.started) return;
    const wasEmpty = store.guestMap.size === 0;
    for (const g of list) {
      if (!g?.guestId || !g.guestId.startsWith('guest_') || store.deletedGuestIds.has(g.guestId)) {
        continue;
      }
      mergeGuestIntoUnifiedMap(store.guestMap, g);
    }
    scheduleUnifiedStoreBroadcast(wasEmpty && list.length > 0);
  });

  if (isCurrentUserVerifiedAdmin(auth.currentUser)) {
    void syncAllFirebaseRegisteredUsers({ force: true })
      .then((report) => {
        if (store.started && Array.isArray(report?.users)) {
          ingestSyncedAuthUsers(report.users, report);
        }
      })
      .catch(() => {});
    void syncAllFirebaseGuestUsers({ force: true })
      .then((guests) => {
        if (!store.started || !Array.isArray(guests)) return;
        for (const g of guests) {
          if (!g?.guestId || !isValidRealGuestId(g.guestId) || store.deletedGuestIds.has(g.guestId)) {
            continue;
          }
          mergeGuestIntoUnifiedMap(store.guestMap, g);
        }
        scheduleUnifiedStoreBroadcast(true);
      })
      .catch(() => {});
  }

  store.handleUserDeleted = (event: Event) => {
    const custom = event as CustomEvent<{ uid?: string }>;
    const removedUid = String(custom?.detail?.uid || '').trim();
    if (!removedUid) return;
    store.deletedAuthUids.add(removedUid);
    const prev = store.authMap.get(removedUid);
    if (prev?.email) {
      store.authUidByEmail.delete(prev.email.trim().toLowerCase());
    }
    store.authMap.delete(removedUid);
    scheduleUnifiedStoreBroadcast(true);
  };

  store.handleGuestDeleted = (event: Event) => {
    const custom = event as CustomEvent<{ guestId?: string }>;
    const removedGuestId = String(custom?.detail?.guestId || '').trim();
    if (!removedGuestId) return;
    store.deletedGuestIds.add(removedGuestId);
    store.guestMap.delete(removedGuestId);
    scheduleUnifiedStoreBroadcast(true);
  };

  store.handleGuestsSynced = (event: Event) => {
    if (!store.started) return;
    const custom = event as CustomEvent<GuestUserRecord[]>;
    const list = Array.isArray(custom?.detail) ? custom.detail : [];
    for (const g of list) {
      if (!g?.guestId || !isValidRealGuestId(g.guestId) || store.deletedGuestIds.has(g.guestId)) {
        continue;
      }
      mergeGuestIntoUnifiedMap(store.guestMap, g);
    }
    scheduleUnifiedStoreBroadcast(true);
  };

  store.handleUsersSynced = (event: Event) => {
    if (!store.started) return;
    const custom = event as CustomEvent<RegisteredUsersSyncReport>;
    const report = custom?.detail;
    if (report && Array.isArray(report.users)) {
      ingestSyncedAuthUsers(report.users, report);
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('anivora-admin-user-deleted', store.handleUserDeleted);
    window.addEventListener('anivora-admin-guest-deleted', store.handleGuestDeleted);
    window.addEventListener('anivora-guest-users-synced', store.handleGuestsSynced);
    window.addEventListener('anivora-registered-users-sync-report', store.handleUsersSynced);
  }

  buildAndBroadcastUnifiedSnapshot();

  store.onlineExpiryTick = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    scheduleUnifiedStoreBroadcast();
  }, 5_000);
}

function stopUnifiedAdminUsersStore(): void {
  const store = unifiedAdminUsersStore;
  if (!store.started) return;
  store.started = false;
  if (store.debounceTimer !== null) {
    clearTimeout(store.debounceTimer);
    store.debounceTimer = null;
  }
  if (store.onlineExpiryTick !== null) {
    clearInterval(store.onlineExpiryTick);
    store.onlineExpiryTick = null;
  }
  if (typeof window !== 'undefined') {
    if (store.handleUserDeleted) {
      window.removeEventListener('anivora-admin-user-deleted', store.handleUserDeleted);
      store.handleUserDeleted = null;
    }
    if (store.handleGuestDeleted) {
      window.removeEventListener('anivora-admin-guest-deleted', store.handleGuestDeleted);
      store.handleGuestDeleted = null;
    }
    if (store.handleGuestsSynced) {
      window.removeEventListener('anivora-guest-users-synced', store.handleGuestsSynced);
      store.handleGuestsSynced = null;
    }
    if (store.handleUsersSynced) {
      window.removeEventListener('anivora-registered-users-sync-report', store.handleUsersSynced);
      store.handleUsersSynced = null;
    }
  }
  store.unsubReg?.();
  store.unsubReg = null;
  store.unsubGuests?.();
  store.unsubGuests = null;
}

export function subscribeToUnifiedAdminUsers(
  onUpdate: (snapshot: UnifiedAdminUsersSnapshot) => void
): () => void {
  const store = unifiedAdminUsersStore;
  store.listeners.add(onUpdate);
  if (!store.started) {
    startUnifiedAdminUsersStore();
  } else {
    try {
      onUpdate(store.latestSnapshot);
    } catch {
      // ignore subscriber errors
    }
  }

  return () => {
    store.listeners.delete(onUpdate);
    if (store.listeners.size === 0) {
      stopUnifiedAdminUsersStore();
    }
  };
}


