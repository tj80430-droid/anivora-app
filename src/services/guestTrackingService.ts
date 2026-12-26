import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import {
  auth,
  clearFirestoreUsersQuotaPause,
  db,
  firebaseApiKey,
  firebaseProjectId,
  isFirestoreQuotaError,
  isFirestoreUsersQuotaPaused,
  markFirestoreUsersQuotaExceeded,
  primaryFirestoreDbId,
} from '../firebase';
import {
  getActiveGuestSessionId,
  getOrCreateDeviceId,
  getOrCreateStableGuestUid,
  getTimedAdGateUnlockStatus,
} from './cmsConfigService';
import {
  authorizedAdminFetch,
  getValidOwnerIdToken,
  isCurrentUserVerifiedAdmin,
  VERIFIED_OWNER_EMAIL,
} from './adminAuthService';
import { resolveBackendApiUrl } from '../utils/apiBaseUrl';
import {
  normalizeMembershipTier,
  setAccountMembershipTier,
} from './adminMembershipService';
import type { MembershipTier } from '../types';

export const GUEST_FIRST_SEEN_STORAGE_KEY = 'anivora_guest_first_seen_at_v1';
export const GUEST_LOCAL_CACHE_STORAGE_KEY = 'anivora_guest_users_cache_v1';
export const GUEST_VAULT_STORAGE_KEY = 'anivora_guest_users_vault_v1';
const GUEST_HEARTBEAT_INTERVAL_MS = 20_000;
const GUEST_ONLINE_WINDOW_MS = 55_000; // Strict 55s active heartbeat window
// Full Firestore guest reads (guest_users + users isGuest) are expensive; realtime listeners keep data live,
// so the full scan runs at most once per interval (or immediately on a forced sync).
const FULL_GUEST_READ_MIN_INTERVAL_MS = 5 * 60_000;
let lastFullGuestReadAt = 0;

export type GuestDeviceBadge = 'Android' | 'iOS' | 'PC';

export interface GuestUserRecord {
  guestId: string;
  deviceId: string;
  deviceInfo: string;
  deviceBadge: GuestDeviceBadge;
  firstSeenAt: number;
  lastActiveAt: number;
  lastHeartbeat: number;
  isOnline: boolean;
  passUnlockedUntil: number;
  currentScreen?: string;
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

function logGuestFirestoreError(error: unknown, operationType: OperationType, path: string | null): void {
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
  void errInfo;
}

let guestHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
let guestCurrentScreen = 'Home Hub';
let guestBroadcastChannel: BroadcastChannel | null = null;

// Keyed by guestId so switching or refreshing guest session IDs never collides with immutable Firestore fields
const remoteGuestMetaByGuestId = new Map<
  string,
  { firstSeenAt: number; deviceId: string; syncedFromRemote: boolean }
>();

function getGuestBroadcastChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return null;
  if (!guestBroadcastChannel) {
    try {
      guestBroadcastChannel = new BroadcastChannel('anivora_guest_users_sync');
    } catch {
      guestBroadcastChannel = null;
    }
  }
  return guestBroadcastChannel;
}

export function getOrCreateGuestFirstSeenAt(guestId?: string): number {
  if (guestId) {
    const cached = remoteGuestMetaByGuestId.get(guestId);
    if (cached && cached.firstSeenAt > 0) {
      return cached.firstSeenAt;
    }
  }
  if (typeof window === 'undefined') return Date.now();
  try {
    const scopedKey = guestId
      ? `${GUEST_FIRST_SEEN_STORAGE_KEY}:${guestId}`
      : GUEST_FIRST_SEEN_STORAGE_KEY;
    const raw = localStorage.getItem(scopedKey) || localStorage.getItem(GUEST_FIRST_SEEN_STORAGE_KEY);
    if (raw) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    const now = Date.now();
    localStorage.setItem(scopedKey, String(now));
    localStorage.setItem(GUEST_FIRST_SEEN_STORAGE_KEY, String(now));
    return now;
  } catch {
    return Date.now();
  }
}

export function detectGuestDeviceDetails(): {
  deviceInfo: string;
  deviceBadge: GuestDeviceBadge;
} {
  if (typeof navigator === 'undefined') {
    return { deviceInfo: 'Desktop • Web Browser', deviceBadge: 'PC' };
  }
  const ua = navigator.userAgent || '';
  const isCapacitor =
    typeof window !== 'undefined' &&
    (Boolean((window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.()) ||
      window.location.protocol === 'capacitor:');

  let badge: GuestDeviceBadge = 'PC';
  let osLabel = 'Desktop';

  if (/android/i.test(ua)) {
    badge = 'Android';
    const verMatch = ua.match(/Android\s+([0-9.]+)/i);
    osLabel = verMatch ? `Android ${verMatch[1]}` : 'Android Mobile';
  } else if (
    /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  ) {
    badge = 'iOS';
    osLabel = /iPad/i.test(ua) ? 'iPadOS' : 'iPhone iOS';
  } else if (/Windows/i.test(ua)) {
    osLabel = 'Windows PC';
  } else if (/Mac OS X|Macintosh/i.test(ua)) {
    osLabel = 'macOS';
  } else if (/Linux/i.test(ua)) {
    osLabel = 'Linux PC';
  }

  let runtimeLabel = 'Browser';
  if (isCapacitor || /wv\)/i.test(ua)) {
    runtimeLabel = 'AniVora APK';
  } else if (/Edg\//i.test(ua)) {
    runtimeLabel = 'Edge';
  } else if (/Chrome\//i.test(ua)) {
    runtimeLabel = 'Chrome';
  } else if (/Safari\//i.test(ua)) {
    runtimeLabel = 'Safari';
  } else if (/Firefox\//i.test(ua)) {
    runtimeLabel = 'Firefox';
  }

  const screenTag =
    typeof window !== 'undefined' && window.screen?.width && window.screen?.height
      ? `${window.screen.width}x${window.screen.height}`
      : '';

  const combined = screenTag
    ? `${osLabel} • ${runtimeLabel} (${screenTag})`
    : `${osLabel} • ${runtimeLabel}`;

  return {
    deviceInfo: combined.slice(0, 180),
    deviceBadge: badge,
  };
}

let cachedLocalGuestMap: Map<string, GuestUserRecord> | null = null;
let guestCachePersistTimer: number | null = null;

function ensureLocalGuestMap(): Map<string, GuestUserRecord> {
  if (cachedLocalGuestMap !== null) return cachedLocalGuestMap;
  const map = new Map<string, GuestUserRecord>();
  if (typeof window !== 'undefined') {
    for (const key of [GUEST_LOCAL_CACHE_STORAGE_KEY, GUEST_VAULT_STORAGE_KEY]) {
      try {
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (item && typeof item.guestId === 'string' && isValidRealGuestId(item.guestId)) {
              const gid = item.guestId.trim();
              const sanitized: GuestUserRecord = {
                ...item,
                guestId: gid,
                deviceId: isRealGuestDeviceId(item.deviceId) ? String(item.deviceId).trim() : 'unknown_device',
              };
              const prev = map.get(gid);
              map.set(gid, mergeGuestRecordSafe(prev, sanitized, false));
            }
          }
        }
      } catch {
        // ignore storage parse errors
      }
    }
  }
  cachedLocalGuestMap = map;
  return map;
}

let guestPreferencesPersistTimer: ReturnType<typeof setTimeout> | null = null;

function flushLocalGuestCacheNow(): void {
  guestCachePersistTimer = null;
  if (typeof window === 'undefined' || !cachedLocalGuestMap) return;
  try {
    const merged = Array.from(cachedLocalGuestMap.values())
      .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
      .slice(0, 10000);
    const serialized = JSON.stringify(merged);
    localStorage.setItem(GUEST_LOCAL_CACHE_STORAGE_KEY, serialized);
    localStorage.setItem(GUEST_VAULT_STORAGE_KEY, serialized);
    if (!guestPreferencesPersistTimer) {
      guestPreferencesPersistTimer = setTimeout(() => {
        guestPreferencesPersistTimer = null;
        try {
          const latest = Array.from(ensureLocalGuestMap().values())
            .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
            .slice(0, 5000);
          if (latest.length === 0) return;
          const latestJson = JSON.stringify(latest);
          void Preferences.set({ key: GUEST_LOCAL_CACHE_STORAGE_KEY, value: latestJson }).catch(() => {});
          void Preferences.set({ key: GUEST_VAULT_STORAGE_KEY, value: latestJson }).catch(() => {});
        } catch {
          // ignore preferences error
        }
      }, 650);
    }
  } catch {
    // ignore storage quota errors
  }
}

function saveLocalGuestCache(record: GuestUserRecord, immediate: boolean = false): void {
  if (typeof window === 'undefined' || !isValidRealGuestId(record?.guestId)) return;
  const map = ensureLocalGuestMap();
  const prev = map.get(record.guestId);
  const merged = mergeGuestRecordSafe(prev, record, false);
  map.set(merged.guestId, merged);
  if (immediate) {
    if (guestCachePersistTimer !== null) {
      window.clearTimeout(guestCachePersistTimer);
      guestCachePersistTimer = null;
    }
    flushLocalGuestCacheNow();
    return;
  }
  if (guestCachePersistTimer !== null) {
    window.clearTimeout(guestCachePersistTimer);
  }
  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  };
  guestCachePersistTimer = window.setTimeout(() => {
    if (typeof win.requestIdleCallback === 'function') {
      win.requestIdleCallback(flushLocalGuestCacheNow, { timeout: 1400 });
    } else {
      flushLocalGuestCacheNow();
    }
  }, 180);
}

const SYNTHETIC_GUEST_DEVICE_IDS = new Set([
  'unknown_device',
  'dev_guest_fallback_01',
  'dev_registered_user',
  'dev_unknown',
  'dev_fallback',
  'dev_placeholder',
]);

export function isRealGuestDeviceId(deviceId?: string | null): boolean {
  const clean = String(deviceId || '').trim();
  if (!/^dev_[a-zA-Z0-9_-]{8,60}$/.test(clean)) return false;
  const lower = clean.toLowerCase();
  if (SYNTHETIC_GUEST_DEVICE_IDS.has(lower)) return false;
  if (
    lower.startsWith('dev_guest_fallback') ||
    lower.startsWith('dev_unknown') ||
    lower.startsWith('dev_fallback') ||
    lower.startsWith('dev_placeholder') ||
    lower.startsWith('dev_demo') ||
    lower.startsWith('dev_test')
  ) {
    return false;
  }
  return true;
}

export function isValidRealGuestId(guestId?: string | null): boolean {
  const clean = String(guestId || '').trim();
  if (!clean.startsWith('guest_') || clean.length < 7) return false;
  if (!/^guest_[a-zA-Z0-9_-]{1,}$/.test(clean)) return false;
  const lower = clean.toLowerCase();
  if (
    lower.startsWith('guest_demo') ||
    lower.startsWith('guest_fake') ||
    lower.startsWith('guest_test') ||
    lower.startsWith('guest_placeholder') ||
    lower.startsWith('guest_mock') ||
    lower.startsWith('guest_sample') ||
    lower.startsWith('guest_seed') ||
    lower.startsWith('guest_sim') ||
    lower.startsWith('guest_bot')
  ) {
    return false;
  }
  return true;
}

export function mergeGuestRecordSafe(
  prev: GuestUserRecord | undefined,
  incoming: GuestUserRecord,
  allowOlderFlags: boolean = false
): GuestUserRecord {
  const safeIncomingDeviceId = isRealGuestDeviceId(incoming.deviceId)
    ? incoming.deviceId.trim()
    : 'unknown_device';
  if (!prev) {
    return {
      ...incoming,
      deviceId: safeIncomingDeviceId,
    };
  }

  const prevBeat = Math.max(Number(prev.lastHeartbeat || 0), Number(prev.lastActiveAt || 0));
  const incomingBeat = Math.max(
    Number(incoming.lastHeartbeat || 0),
    Number(incoming.lastActiveAt || 0)
  );
  const incomingIsNewer = incomingBeat >= prevBeat;

  const resolvedDeviceId = isRealGuestDeviceId(incoming.deviceId)
    ? incoming.deviceId.trim()
    : isRealGuestDeviceId(prev.deviceId)
      ? prev.deviceId.trim()
      : 'unknown_device';

  const prevBlockedAt = Number(prev.blockedAt || 0);
  const incomingBlockedAt = Number(incoming.blockedAt || 0);
  const mergedBlocked =
    incoming.isBlocked !== undefined &&
    (allowOlderFlags || incomingIsNewer || incomingBlockedAt >= prevBlockedAt)
      ? Boolean(incoming.isBlocked)
      : Boolean(prev.isBlocked);
  const mergedBlockedAt = mergedBlocked ? Math.max(prevBlockedAt, incomingBlockedAt) : 0;
  const mergedRevokedAt = Math.max(
    Number(prev.sessionRevokedAt || 0),
    Number(incoming.sessionRevokedAt || 0)
  );
  const mergedLastActiveAt = Math.max(
    Number(prev.lastActiveAt || 0),
    Number(incoming.lastActiveAt || 0)
  );
  const mergedLastBeat = Math.max(prevBeat, incomingBeat, mergedLastActiveAt);

  const resolvedOnline =
    mergedBlocked || (mergedRevokedAt > 0 && mergedRevokedAt >= mergedLastBeat)
      ? false
      : incomingBeat > prevBeat
        ? Boolean(incoming.isOnline)
        : prevBeat > incomingBeat
          ? Boolean(prev.isOnline)
          : incoming.isOnline === false || prev.isOnline === false
            ? false
            : Boolean(prev.isOnline && incoming.isOnline);

  const incomingInfo = String(incoming.deviceInfo || '').trim();
  const prevInfo = String(prev.deviceInfo || '').trim();
  const resolvedDeviceInfo =
    incomingInfo && incomingInfo !== 'Mobile Device'
      ? incomingInfo
      : prevInfo || incomingInfo || 'Mobile Device';

  const resolvedPassUntil = allowOlderFlags && incomingIsNewer
    ? Number(incoming.passUnlockedUntil || 0)
    : Math.max(Number(prev.passUnlockedUntil || 0), Number(incoming.passUnlockedUntil || 0));

  const prevTierAt = Number(prev.membershipUpdatedAt || 0);
  const incomingTierAt = Number(incoming.membershipUpdatedAt || 0);
  const mergedTier: MembershipTier =
    incomingTierAt > prevTierAt
      ? normalizeMembershipTier(incoming.membershipTier)
      : prevTierAt > incomingTierAt
        ? normalizeMembershipTier(prev.membershipTier)
        : incoming.membershipTier && incoming.membershipTier !== 'free'
          ? incoming.membershipTier
          : prev.membershipTier || incoming.membershipTier || 'free';
  const mergedTierAt = Math.max(prevTierAt, incomingTierAt);

  return {
    ...prev,
    ...incoming,
    guestId: prev.guestId || incoming.guestId,
    deviceId: resolvedDeviceId,
    deviceInfo: resolvedDeviceInfo.slice(0, 180),
    deviceBadge: incoming.deviceBadge || prev.deviceBadge || 'Android',
    firstSeenAt: Math.min(
      prev.firstSeenAt > 0 ? prev.firstSeenAt : incoming.firstSeenAt,
      incoming.firstSeenAt > 0 ? incoming.firstSeenAt : prev.firstSeenAt
    ),
    lastActiveAt: mergedLastActiveAt,
    lastHeartbeat: mergedLastBeat,
    passUnlockedUntil: resolvedPassUntil,
    currentScreen: incomingIsNewer
      ? incoming.currentScreen || prev.currentScreen
      : prev.currentScreen || incoming.currentScreen,
    isBlocked: mergedBlocked,
    blockedAt: mergedBlockedAt || undefined,
    blockedReason: mergedBlocked ? incoming.blockedReason || prev.blockedReason : undefined,
    sessionRevokedAt: mergedRevokedAt || undefined,
    membershipTier: mergedTier,
    ...(mergedTierAt > 0 ? { membershipUpdatedAt: mergedTierAt } : {}),
    isOnline: resolvedOnline,
    ipAddress: incoming.ipAddress || prev.ipAddress,
    platform: incoming.platform || prev.platform,
    appVersion: incoming.appVersion || prev.appVersion,
  };
}

export function deduplicateGuestRecords(
  records: Iterable<GuestUserRecord>,
  options?: {
    deletedGuestIds?: ReadonlySet<string>;
    excludeUids?: ReadonlySet<string>;
    nowMs?: number;
  }
): GuestUserRecord[] {
  const nowMs = options?.nowMs ?? Date.now();
  const deletedGuestIds = options?.deletedGuestIds;
  const excludeUids = options?.excludeUids;

  // Step 1: Consolidate all records by exact guestId first so every guestId gets its best real deviceId
  const byGuestId = new Map<string, GuestUserRecord>();
  for (const rec of records) {
    if (!rec || !isValidRealGuestId(rec.guestId)) continue;
    const gid = rec.guestId.trim();
    if (deletedGuestIds?.has(gid) || excludeUids?.has(gid)) continue;
    const prev = byGuestId.get(gid);
    byGuestId.set(gid, mergeGuestRecordSafe(prev, { ...rec, guestId: gid }, false));
  }

  // Step 2: Collapse multiple guest_* sessions that share the exact same verified hardware deviceId (`dev_*`)
  // while NEVER collapsing guests that lack a real hardware deviceId.
  const byCanonicalKey = new Map<string, GuestUserRecord>();
  for (const g of byGuestId.values()) {
    const cleanDev = String(g.deviceId || '').trim();
    const canonicalKey = isRealGuestDeviceId(cleanDev) ? `dev:${cleanDev}` : `guest:${g.guestId}`;
    const existing = byCanonicalKey.get(canonicalKey);
    if (!existing) {
      byCanonicalKey.set(canonicalKey, g);
      continue;
    }

    const gBeat = Math.max(Number(g.lastHeartbeat || 0), Number(g.lastActiveAt || 0));
    const exBeat = Math.max(Number(existing.lastHeartbeat || 0), Number(existing.lastActiveAt || 0));
    const primary = gBeat >= exBeat ? g : existing;
    const secondary = gBeat >= exBeat ? existing : g;
    const merged = mergeGuestRecordSafe(secondary, primary, false);
    // Keep the most recently active guestId label for clarity
    byCanonicalKey.set(canonicalKey, {
      ...merged,
      guestId: primary.guestId,
    });
  }

  return Array.from(byCanonicalKey.values()).sort((a, b) => {
    const aOnline = isGuestCurrentlyOnline(a, nowMs) ? 1 : 0;
    const bOnline = isGuestCurrentlyOnline(b, nowMs) ? 1 : 0;
    if (aOnline !== bOnline) return bOnline - aOnline;
    const aBeat = Math.max(Number(a.lastHeartbeat || 0), Number(a.lastActiveAt || 0));
    const bBeat = Math.max(Number(b.lastHeartbeat || 0), Number(b.lastActiveAt || 0));
    if (bBeat !== aBeat) return bBeat - aBeat;
    return a.guestId.localeCompare(b.guestId);
  });
}

export function readLocalGuestCache(): GuestUserRecord[] {
  if (typeof window === 'undefined') return [];
  return deduplicateGuestRecords(ensureLocalGuestMap().values());
}

export function isGuestCurrentlyOnline(guest: GuestUserRecord, nowMs: number = Date.now()): boolean {
  if (!guest.isOnline) return false;
  const beat = Number(guest.lastHeartbeat || guest.lastActiveAt || 0);
  if (beat <= 0) return false;
  const revokedAt = Number(guest.sessionRevokedAt || 0);
  if (revokedAt > 0 && revokedAt >= beat) return false;
  return nowMs - beat < GUEST_ONLINE_WINDOW_MS;
}

export function formatGuestPassStatus(passUnlockedUntil: number, nowMs: number = Date.now()): {
  isUnlocked: boolean;
  label: string;
} {
  if (!Number.isFinite(passUnlockedUntil) || passUnlockedUntil <= nowMs) {
    return { isUnlocked: false, label: 'Pass Locked' };
  }
  const remMs = passUnlockedUntil - nowMs;
  const hrs = Math.floor(remMs / (1000 * 60 * 60));
  const mins = Math.floor((remMs % (1000 * 60 * 60)) / (1000 * 60));
  return {
    isUnlocked: true,
    label: hrs > 0 ? `24h Pass (${hrs}h ${mins}m left)` : `24h Pass (${Math.max(1, mins)}m left)`,
  };
}

const mirroredGuestIdsToBackend = new Set<string>();

function batchMirrorDiscoveredGuestsToBackend(records: GuestUserRecord[]): void {
  if (typeof window === 'undefined' || typeof fetch === 'undefined') return;
  const unmirrored = records.filter(
    (g) => g && isValidRealGuestId(g.guestId) && !mirroredGuestIdsToBackend.has(g.guestId)
  );
  if (unmirrored.length === 0) return;
  for (const g of unmirrored) {
    mirroredGuestIdsToBackend.add(g.guestId);
  }
  const chunkSize = 500;
  for (let i = 0; i < unmirrored.length; i += chunkSize) {
    const chunk = unmirrored.slice(i, i + chunkSize);
    try {
      void fetch(resolveBackendApiUrl('/api/telemetry/user-session'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guests: chunk }),
      }).catch(() => {});
    } catch {
      // ignore background fetch errors
    }
  }
}

function mirrorGuestRecordToBackend(record: GuestUserRecord): void {
  if (typeof window === 'undefined') return;
  const endpoint = resolveBackendApiUrl('/api/telemetry/user-session');
  const payload = JSON.stringify({
    kind: 'guest',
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

function hasActiveSignedInRegisteredAccount(): boolean {
  const user = auth.currentUser;
  if (!user || user.isAnonymous) return false;
  const uid = String(user.uid || '').trim();
  return Boolean(uid && !uid.startsWith('guest_'));
}

function hasActiveGuestSessionBackup(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = localStorage.getItem('anivora_user');
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { uid?: string; email?: string };
    const uid = String(parsed?.uid || '').trim();
    const email = String(parsed?.email || '').trim().toLowerCase();
    return uid.startsWith('guest_') || email.endsWith('@anivora.local') || email.endsWith('@guest.anivora.local');
  } catch {
    return false;
  }
}

/**
 * Registers or updates this device's unique individual guest record in Firestore `guest_users/{guestId}`
 * and mirrors to the backend session registry & local cache.
 * Preserves immutable `firstSeenAt` and `deviceId` once created.
 */
export async function registerOrHeartbeatGuestUser(options?: {
  currentScreen?: string;
  isOnline?: boolean;
  passUnlockedUntil?: number;
  forceGuest?: boolean;
}): Promise<GuestUserRecord | null> {
  if (typeof window === 'undefined') return null;
  if (
    !options?.forceGuest &&
    options?.isOnline !== false &&
    hasActiveSignedInRegisteredAccount() &&
    !hasActiveGuestSessionBackup()
  ) {
    return null;
  }

  try {
    const guestId = getActiveGuestSessionId() || getOrCreateStableGuestUid();
    const deviceId = getOrCreateDeviceId();

    if (!/^guest_[a-zA-Z0-9_-]{4,58}$/.test(guestId) || !/^dev_[a-zA-Z0-9_-]{8,60}$/.test(deviceId)) {
      return null;
    }

    if (options?.currentScreen && options.currentScreen.trim()) {
      guestCurrentScreen = options.currentScreen.trim().slice(0, 120);
    }

    let cachedMeta = remoteGuestMetaByGuestId.get(guestId);
    if ((!cachedMeta || !cachedMeta.syncedFromRemote) && !isFirestoreUsersQuotaPaused()) {
      try {
        const snap = await getDoc(doc(db, 'guest_users', guestId));
        if (snap.exists()) {
          const existing = snap.data() as Partial<GuestUserRecord>;
          const remoteFirstSeen =
            typeof existing.firstSeenAt === 'number' && existing.firstSeenAt > 0
              ? existing.firstSeenAt
              : getOrCreateGuestFirstSeenAt(guestId);
          const remoteDeviceId =
            typeof existing.deviceId === 'string' && /^dev_[a-zA-Z0-9_-]{8,60}$/.test(existing.deviceId)
              ? existing.deviceId
              : deviceId;
          cachedMeta = {
            firstSeenAt: remoteFirstSeen,
            deviceId: remoteDeviceId,
            syncedFromRemote: true,
          };
          remoteGuestMetaByGuestId.set(guestId, cachedMeta);
          try {
            localStorage.setItem(`${GUEST_FIRST_SEEN_STORAGE_KEY}:${guestId}`, String(remoteFirstSeen));
          } catch {
            // ignore
          }
        } else {
          cachedMeta = {
            firstSeenAt: getOrCreateGuestFirstSeenAt(guestId),
            deviceId,
            syncedFromRemote: true,
          };
          remoteGuestMetaByGuestId.set(guestId, cachedMeta);
        }
      } catch (err) {
        if (isFirestoreQuotaError(err)) {
          markFirestoreUsersQuotaExceeded('Firestore quota exceeded reading guest_users doc');
        }
        if (!cachedMeta) {
          cachedMeta = {
            firstSeenAt: getOrCreateGuestFirstSeenAt(guestId),
            deviceId,
            syncedFromRemote: false,
          };
          remoteGuestMetaByGuestId.set(guestId, cachedMeta);
        }
      }
    } else if (!cachedMeta) {
      cachedMeta = {
        firstSeenAt: getOrCreateGuestFirstSeenAt(guestId),
        deviceId,
        syncedFromRemote: false,
      };
      remoteGuestMetaByGuestId.set(guestId, cachedMeta);
    }

    const now = Date.now();
    const firstSeenAt = Math.min(cachedMeta.firstSeenAt || getOrCreateGuestFirstSeenAt(guestId), now);
    const effectiveDeviceId = cachedMeta.deviceId || deviceId;
    const safeNow = Math.max(now, firstSeenAt);
    const { deviceInfo, deviceBadge } = detectGuestDeviceDetails();

    const passStatus = getTimedAdGateUnlockStatus(`guest:${guestId}`);
    const resolvedPassUntil =
      typeof options?.passUnlockedUntil === 'number' && options.passUnlockedUntil >= 0
        ? options.passUnlockedUntil
        : passStatus.isUnlocked
          ? passStatus.unlockUntilMs
          : 0;

    const record: GuestUserRecord = {
      guestId,
      deviceId: effectiveDeviceId,
      deviceInfo,
      deviceBadge,
      firstSeenAt,
      lastActiveAt: safeNow,
      lastHeartbeat: safeNow,
      isOnline: options?.isOnline !== undefined ? options.isOnline : true,
      passUnlockedUntil: resolvedPassUntil,
      currentScreen: guestCurrentScreen.slice(0, 120),
    };

    saveLocalGuestCache(record, options?.isOnline === false);
    mirrorGuestRecordToBackend(record);

    try {
      getGuestBroadcastChannel()?.postMessage({
        type: 'ANIVORA_GUEST_USER_UPSERT',
        guest: record,
      });
      window.dispatchEvent(new CustomEvent('anivora-guest-user-upsert', { detail: record }));
    } catch {
      // ignore broadcast errors
    }

    if (isFirestoreUsersQuotaPaused()) {
      return record;
    }

    const writeGuestToUsersCollection = async (target: GuestUserRecord) => {
      if (isFirestoreUsersQuotaPaused()) return;
      const shortTag = target.guestId.slice(-6).toUpperCase();
      const guestUserPayload = {
        uid: target.guestId,
        email: `${target.guestId}@guest.anivora.local`,
        guestLabel: `Guest • ${target.deviceBadge}`,
        displayName: `Guest ${shortTag}`,
        username: `Guest ${shortTag}`,
        photoURL: '/anivora-logo.png',
        avatar: '/anivora-logo.png',
        avatarUrl: '/anivora-logo.png',
        authProvider: 'guest',
        loginMethod: 'Guest',
        deviceId: target.deviceId,
        deviceInfo: target.deviceInfo,
        deviceBadge: target.deviceBadge,
        isGuest: true,
        role: 'user',
        createdAt: new Date(target.firstSeenAt).toISOString(),
        firstSeenAt: target.firstSeenAt,
        lastActive: serverTimestamp(),
        lastActiveAt: target.lastActiveAt,
        lastHeartbeat: target.lastHeartbeat,
        isOnline: target.isOnline,
        passUnlockedUntil: target.passUnlockedUntil,
        passExpiresAt: target.passUnlockedUntil,
        currentScreen: target.currentScreen || 'Home Hub',
      };
      try {
        await setDoc(doc(db, 'users', target.guestId), guestUserPayload, { merge: true });
      } catch (usersErr) {
        if (isFirestoreQuotaError(usersErr)) {
          markFirestoreUsersQuotaExceeded('Firestore quota exceeded writing guest users doc');
          return;
        }
        logGuestFirestoreError(usersErr, OperationType.WRITE, `users/${target.guestId}`);
      }
    };

    try {
      await setDoc(doc(db, 'guest_users', guestId), record, { merge: true });
      await writeGuestToUsersCollection(record);
    } catch (err) {
      if (isFirestoreQuotaError(err)) {
        markFirestoreUsersQuotaExceeded('Firestore quota exceeded writing guest_users doc');
        return record;
      }
      // If update failed because an existing Firestore doc had a different immutable firstSeenAt/deviceId, re-sync and retry once
      try {
        const snap = await getDoc(doc(db, 'guest_users', guestId));
        if (snap.exists()) {
          const existing = snap.data() as Partial<GuestUserRecord>;
          const fixedFirstSeen =
            typeof existing.firstSeenAt === 'number' && existing.firstSeenAt > 0
              ? existing.firstSeenAt
              : record.firstSeenAt;
          const fixedDeviceId =
            typeof existing.deviceId === 'string' && /^dev_[a-zA-Z0-9_-]{8,60}$/.test(existing.deviceId)
              ? existing.deviceId
              : record.deviceId;
          remoteGuestMetaByGuestId.set(guestId, {
            firstSeenAt: fixedFirstSeen,
            deviceId: fixedDeviceId,
            syncedFromRemote: true,
          });
          const fixedRecord: GuestUserRecord = {
            ...record,
            firstSeenAt: fixedFirstSeen,
            deviceId: fixedDeviceId,
            lastActiveAt: Math.max(record.lastActiveAt, fixedFirstSeen),
          };
          saveLocalGuestCache(fixedRecord, true);
          await setDoc(doc(db, 'guest_users', guestId), fixedRecord, { merge: true });
          await writeGuestToUsersCollection(fixedRecord);
          return fixedRecord;
        }
      } catch (retryErr) {
        if (isFirestoreQuotaError(retryErr)) {
          markFirestoreUsersQuotaExceeded('Firestore quota exceeded retrying guest_users write');
          return record;
        }
        logGuestFirestoreError(retryErr || err, OperationType.WRITE, `guest_users/${guestId}`);
      }
      await writeGuestToUsersCollection(record);
    }

    return record;
  } catch {
    return null;
  }
}

export function updateGuestCurrentScreen(screenLabel: string): void {
  const clean = String(screenLabel || '').trim().slice(0, 120);
  if (!clean || clean === guestCurrentScreen) return;
  guestCurrentScreen = clean;
  void registerOrHeartbeatGuestUser({ currentScreen: clean, isOnline: true });
}

/**
 * Starts individual guest tracking & 15s heartbeat on app open.
 */
export function initGuestUserTracker(initialScreen: string = 'Home Hub'): () => void {
  if (typeof window === 'undefined') return () => {};

  const GUEST_OFFLINE_GRACE_MS = 5_000;
  let offlineGraceTimer: ReturnType<typeof setTimeout> | null = null;
  let disposedTracker = false;

  const cancelPendingOffline = () => {
    if (offlineGraceTimer !== null) {
      clearTimeout(offlineGraceTimer);
      offlineGraceTimer = null;
    }
  };

  const pulseOnline = (extra?: { passUnlockedUntil?: number }) => {
    if (disposedTracker) return;
    cancelPendingOffline();
    if (hasActiveSignedInRegisteredAccount() && !hasActiveGuestSessionBackup()) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    void registerOrHeartbeatGuestUser({
      currentScreen: guestCurrentScreen,
      isOnline: true,
      ...(hasActiveGuestSessionBackup() ? { forceGuest: true } : {}),
      ...(extra?.passUnlockedUntil ? { passUnlockedUntil: extra.passUnlockedUntil } : {}),
    });
  };

  const scheduleGracefulOffline = () => {
    if (disposedTracker || offlineGraceTimer !== null) return;
    offlineGraceTimer = setTimeout(() => {
      offlineGraceTimer = null;
      if (disposedTracker) return;
      if (
        (!hasActiveSignedInRegisteredAccount() || hasActiveGuestSessionBackup()) &&
        typeof document !== 'undefined' &&
        document.visibilityState === 'visible' &&
        (typeof navigator === 'undefined' || navigator.onLine !== false)
      ) {
        pulseOnline();
        return;
      }
      void registerOrHeartbeatGuestUser({
        currentScreen: guestCurrentScreen,
        isOnline: false,
        forceGuest: true,
      });
    }, GUEST_OFFLINE_GRACE_MS);
  };

  guestCurrentScreen = initialScreen.slice(0, 120);
  pulseOnline();

  if (guestHeartbeatTimer) {
    clearInterval(guestHeartbeatTimer);
  }

  guestHeartbeatTimer = setInterval(() => {
    if (hasActiveSignedInRegisteredAccount() && !hasActiveGuestSessionBackup()) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return;
    }
    void registerOrHeartbeatGuestUser({
      currentScreen: guestCurrentScreen,
      isOnline: true,
      ...(hasActiveGuestSessionBackup() ? { forceGuest: true } : {}),
    });
  }, GUEST_HEARTBEAT_INTERVAL_MS);

  const handleVisibility = () => {
    if (typeof document === 'undefined') return;
    if (document.visibilityState === 'visible') {
      pulseOnline();
    } else {
      scheduleGracefulOffline();
    }
  };

  const handleFocusOrOnline = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    pulseOnline();
  };

  const handlePassUnlocked = (event: Event) => {
    const customEvent = event as CustomEvent<{ unlockUntilMs?: number }>;
    const unlockUntilMs = Number(customEvent?.detail?.unlockUntilMs || 0);
    pulseOnline({ passUnlockedUntil: unlockUntilMs > 0 ? unlockUntilMs : undefined });
  };

  const handlePageHide = () => {
    cancelPendingOffline();
    if (hasActiveSignedInRegisteredAccount() && !hasActiveGuestSessionBackup()) return;
    void registerOrHeartbeatGuestUser({
      currentScreen: guestCurrentScreen,
      isOnline: false,
      forceGuest: true,
    });
  };

  document.addEventListener('visibilitychange', handleVisibility);
  window.addEventListener('focus', handleFocusOrOnline);
  window.addEventListener('online', handleFocusOrOnline);
  window.addEventListener('offline', handlePageHide);
  window.addEventListener('anivora-24h-ad-gate-updated', handlePassUnlocked);
  window.addEventListener('pagehide', handlePageHide);
  window.addEventListener('beforeunload', handlePageHide);

  let nativeAppStateHandle: { remove: () => Promise<void> } | null = null;
  if (Capacitor.isNativePlatform()) {
    void CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (disposedTracker) return;
      if (isActive) {
        pulseOnline();
      } else {
        scheduleGracefulOffline();
      }
    })
      .then((handle) => {
        if (disposedTracker) {
          void handle.remove().catch(() => {});
        } else {
          nativeAppStateHandle = handle;
        }
      })
      .catch(() => {});
  }

  return () => {
    disposedTracker = true;
    cancelPendingOffline();
    if (guestHeartbeatTimer) {
      clearInterval(guestHeartbeatTimer);
      guestHeartbeatTimer = null;
    }
    if (nativeAppStateHandle) {
      void nativeAppStateHandle.remove().catch(() => {});
      nativeAppStateHandle = null;
    }
    document.removeEventListener('visibilitychange', handleVisibility);
    window.removeEventListener('focus', handleFocusOrOnline);
    window.removeEventListener('online', handleFocusOrOnline);
    window.removeEventListener('offline', handlePageHide);
    window.removeEventListener('anivora-24h-ad-gate-updated', handlePassUnlocked);
    window.removeEventListener('pagehide', handlePageHide);
    window.removeEventListener('beforeunload', handlePageHide);
  };
}

function parseGuestEpochMs(val: unknown, fallback = 0): number {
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

function decodeGuestRestValue(val: any): any {
  if (!val || typeof val !== 'object') return undefined;
  if ('stringValue' in val) return val.stringValue;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('timestampValue' in val) return val.timestampValue;
  if ('nullValue' in val) return null;
  return undefined;
}

async function fetchFirestoreGuestUsersViaRest(): Promise<GuestUserRecord[]> {
  if (!firebaseProjectId || !primaryFirestoreDbId || typeof fetch === 'undefined') {
    return [];
  }
  if (isFirestoreUsersQuotaPaused()) {
    return [];
  }
  const byGuestId = new Map<string, GuestUserRecord>();
  const ingestRestDoc = (docId: string, raw: Record<string, any>) => {
    const norm = normalizeGuestDoc(docId, {
      ...raw,
      guestId: String(raw.guestId || raw.uid || docId),
    });
    if (norm) {
      byGuestId.set(norm.guestId, mergeGuestRecordSafe(byGuestId.get(norm.guestId), norm, false));
    }
  };
  const idToken = await getValidOwnerIdToken(false).catch(() => null);
  let pageToken = '';
  let pageCount = 0;

  while (pageCount < 50) {
    const url = new URL(
      `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
        firebaseProjectId
      )}/databases/${encodeURIComponent(primaryFirestoreDbId)}/documents/guest_users`
    );
    url.searchParams.set('pageSize', '300');
    if (firebaseApiKey) url.searchParams.set('key', firebaseApiKey);
    if (pageToken) url.searchParams.set('pageToken', pageToken);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const headers: Record<string, string> = {};
      if (idToken) headers.Authorization = `Bearer ${idToken}`;
      const res = await fetch(url.toString(), {
        method: 'GET',
        cache: 'no-store',
        headers,
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.status === 429) {
        markFirestoreUsersQuotaExceeded('Firestore REST 429 quota exceeded reading guest_users');
        break;
      }
      if (!res.ok) break;
      const json = await res.json();
      const docs = Array.isArray(json?.documents) ? json.documents : [];
      for (const docObj of docs) {
        const docId = String(docObj?.name || '').split('/').pop() || '';
        const fields = docObj?.fields || {};
        const decoded: Record<string, any> = {};
        for (const [k, v] of Object.entries(fields)) {
          decoded[k] = decodeGuestRestValue(v);
        }
        ingestRestDoc(docId, decoded);
      }
      pageToken = typeof json?.nextPageToken === 'string' ? json.nextPageToken : '';
      pageCount += 1;
      if (!pageToken) break;
    } catch {
      clearTimeout(timer);
      break;
    }
  }

  // Also query `users` where `isGuest == true` via Firestore REST structuredQuery if quota allows
  if (!isFirestoreUsersQuotaPaused()) {
    const runQueryUrl = new URL(
      `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
        firebaseProjectId
      )}/databases/${encodeURIComponent(primaryFirestoreDbId)}/documents:runQuery`
    );
    if (firebaseApiKey) runQueryUrl.searchParams.set('key', firebaseApiKey);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (idToken) headers.Authorization = `Bearer ${idToken}`;
      const res = await fetch(runQueryUrl.toString(), {
        method: 'POST',
        cache: 'no-store',
        headers,
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: 'users' }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'isGuest' },
                op: 'EQUAL',
                value: { booleanValue: true },
              },
            },
          },
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.status === 429) {
        markFirestoreUsersQuotaExceeded('Firestore REST 429 quota exceeded querying users(isGuest==true)');
      } else if (res.ok) {
        const rows = await res.json();
        if (Array.isArray(rows)) {
          for (const row of rows) {
            const docObj = row?.document;
            if (!docObj?.name) continue;
            const docId = String(docObj.name).split('/').pop() || '';
            const fields = docObj.fields || {};
            const decoded: Record<string, any> = {};
            for (const [k, v] of Object.entries(fields)) {
              decoded[k] = decodeGuestRestValue(v);
            }
            ingestRestDoc(docId, decoded);
          }
        }
      }
    } catch {
      clearTimeout(timer);
    }
  }

  return Array.from(byGuestId.values());
}

function normalizeGuestDoc(id: string, raw: Record<string, any>): GuestUserRecord | null {
  const guestId = String(raw.guestId || id || '').trim();
  if (!isValidRealGuestId(guestId)) return null;

  const firstSeenAt =
    parseGuestEpochMs(raw.firstSeenAt, 0) ||
    parseGuestEpochMs(raw.createdAt, 0) ||
    parseGuestEpochMs(raw.lastActiveAt, 0) ||
    parseGuestEpochMs(raw.lastActive, 0);
  const rawLastBeat = Math.max(
    parseGuestEpochMs(raw.lastHeartbeat, 0),
    parseGuestEpochMs(raw.lastActiveAt, 0),
    parseGuestEpochMs(raw.lastActive, 0)
  );
  const lastActiveAt = Math.max(rawLastBeat, firstSeenAt);
  const lastHeartbeat = rawLastBeat;
  const badgeRaw = String(raw.deviceBadge || '');
  const deviceBadge: GuestDeviceBadge =
    badgeRaw === 'Android' || badgeRaw === 'iOS' || badgeRaw === 'PC' ? badgeRaw : 'Android';

  const rawDeviceId = String(raw.deviceId || '').trim();
  const deviceId = isRealGuestDeviceId(rawDeviceId) ? rawDeviceId : 'unknown_device';

  const isBlocked = Boolean(raw.isBlocked);
  const blockedAt = parseGuestEpochMs(raw.blockedAt, 0);
  const blockedReason = raw.blockedReason ? String(raw.blockedReason).slice(0, 200) : undefined;
  const sessionRevokedAt = parseGuestEpochMs(raw.sessionRevokedAt, 0);
  const membershipTier: MembershipTier =
    raw.membershipTier !== undefined ? normalizeMembershipTier(raw.membershipTier) : 'free';
  const membershipUpdatedAt = parseGuestEpochMs(raw.membershipUpdatedAt, 0);
  const ipAddress = String(raw.ipAddress || raw.ip || raw.lastIp || '').trim().slice(0, 80) || undefined;
  const platform = String(raw.platform || raw.os || '').trim().slice(0, 80) || undefined;
  const appVersion = String(raw.appVersion || raw.versionName || '').trim().slice(0, 40) || undefined;

  const nowMs = Date.now();
  const revokedSession = sessionRevokedAt > 0 && sessionRevokedAt >= lastHeartbeat;
  const withinActiveWindow =
    lastHeartbeat > 0 && nowMs - lastHeartbeat < GUEST_ONLINE_WINDOW_MS;
  const normalizedIsOnline =
    !revokedSession &&
    raw.isOnline !== false &&
    withinActiveWindow;

  return {
    guestId,
    deviceId,
    deviceInfo: String(raw.deviceInfo || 'Mobile Device').slice(0, 180),
    deviceBadge,
    firstSeenAt,
    lastActiveAt,
    lastHeartbeat,
    isOnline: normalizedIsOnline,
    passUnlockedUntil: Number(raw.passUnlockedUntil ?? raw.passExpiresAt ?? 0) || 0,
    currentScreen: raw.currentScreen ? String(raw.currentScreen).slice(0, 120) : undefined,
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

export function ingestDiscoveredGuestFromUsersCollection(
  id: string,
  raw: Record<string, any>
): GuestUserRecord | null {
  const normalized = normalizeGuestDoc(id, {
    ...raw,
    guestId: String(raw?.uid || raw?.guestId || id || '').trim(),
  });
  if (!normalized || !isValidRealGuestId(normalized.guestId)) return null;
  const map = ensureLocalGuestMap();
  const prev = map.get(normalized.guestId);
  const merged = mergeGuestRecordSafe(prev, normalized, true);
  saveLocalGuestCache(merged);
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent('anivora-guest-user-upsert', { detail: merged }));
    } catch {
      // ignore dispatch failure
    }
  }
  return merged;
}

/**
 * Subscribes Admin Panel to real-time individual `guest_users` records across
 * Firestore + backend `/api/telemetry/user-sessions` + local device cache & BroadcastChannel.
 */
export function subscribeToGuestUsers(
  onUpdate: (guests: GuestUserRecord[]) => void
): () => void {
  const guestMap = new Map<string, GuestUserRecord>();

  // 1. Seed with local cached entries immediately for 0ms paint
  for (const localItem of readLocalGuestCache()) {
    guestMap.set(localItem.guestId, localItem);
  }

  // Never fabricate a fake guest record when Admin Panel subscribes
  const removeGuestFromMap = (guestId: string) => {
    if (!guestId) return;
    if (guestMap.delete(guestId)) {
      removeGuestFromLocalCache(guestId);
    }
  };

  const mergeGuestItem = (normalized: GuestUserRecord | null, allowOlderUpdate: boolean = false) => {
    if (!normalized || !isValidRealGuestId(normalized.guestId)) return false;
    const prev = guestMap.get(normalized.guestId);
    const merged = mergeGuestRecordSafe(prev, normalized, allowOlderUpdate);
    guestMap.set(merged.guestId, merged);
    saveLocalGuestCache(merged);
    return true;
  };

  let emitDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const emitSortedNow = () => {
    if (disposed) return;
    if (emitDebounceTimer !== null) {
      clearTimeout(emitDebounceTimer);
      emitDebounceTimer = null;
    }
    const now = Date.now();
    const canonicalList = deduplicateGuestRecords(guestMap.values(), { nowMs: now });
    batchMirrorDiscoveredGuestsToBackend(canonicalList);
    onUpdate(canonicalList);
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

  // Hydrate persistent Capacitor Preferences guest vault so APK updates never shrink historical guest counts
  void Promise.allSettled([
    Preferences.get({ key: GUEST_LOCAL_CACHE_STORAGE_KEY }),
    Preferences.get({ key: GUEST_VAULT_STORAGE_KEY }),
  ]).then((results) => {
    if (disposed) return;
    let changed = false;
    for (const res of results) {
      if (res.status !== 'fulfilled' || !res.value?.value) continue;
      try {
        const parsed = JSON.parse(res.value.value);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            const norm = normalizeGuestDoc(
              String(item?.guestId || ''),
              (item || {}) as Record<string, any>
            );
            if (mergeGuestItem(norm)) changed = true;
          }
        }
      } catch {
        // ignore malformed Preferences cache
      }
    }
    if (changed) emitSorted();
  });

  let unsubSnapshot = () => {};
  let unsubUsersGuests = () => {};
  let guestsListenerBroken = false;
  let usersGuestsListenerBroken = false;
  let guestsQuotaPaused = false;

  const attachRealtime = () => {
    unsubSnapshot();
    unsubSnapshot = () => {};
    unsubUsersGuests();
    unsubUsersGuests = () => {};
    if (isFirestoreUsersQuotaPaused()) {
      guestsQuotaPaused = true;
      guestsListenerBroken = false;
      usersGuestsListenerBroken = false;
      return;
    }
    guestsQuotaPaused = false;
    guestsListenerBroken = false;
    usersGuestsListenerBroken = false;

    try {
      const colGuests = collection(db, 'guest_users');
      unsubSnapshot = onSnapshot(
        colGuests,
        (snap) => {
          guestsListenerBroken = false;
          // Non-destructive merge: never evict persisted historical guests on query/snapshot churn
          snap.forEach((docSnap) => {
            const normalized = normalizeGuestDoc(docSnap.id, docSnap.data() as Record<string, any>);
            mergeGuestItem(normalized, true);
          });
          emitSorted();
        },
        (err) => {
          if (isFirestoreQuotaError(err)) {
            markFirestoreUsersQuotaExceeded('Firestore quota exceeded listening to guest_users');
            guestsQuotaPaused = true;
            unsubSnapshot();
            unsubSnapshot = () => {};
            unsubUsersGuests();
            unsubUsersGuests = () => {};
            guestsListenerBroken = false;
            usersGuestsListenerBroken = false;
            return;
          }
          guestsListenerBroken = true;
          logGuestFirestoreError(err, OperationType.LIST, 'guest_users');
          // Only fall back to paginated REST if the realtime stream itself failed
          void fetchFirestoreGuestUsersViaRest()
            .then((restGuests) => {
              if (disposed || restGuests.length === 0) return;
              let changed = false;
              for (const g of restGuests) {
                if (mergeGuestItem(g)) changed = true;
              }
              if (changed) emitSorted();
            })
            .catch(() => {});
        }
      );
    } catch (err) {
      if (isFirestoreQuotaError(err)) {
        markFirestoreUsersQuotaExceeded('Firestore quota exceeded attaching guest_users listener');
        guestsQuotaPaused = true;
        return;
      }
      guestsListenerBroken = true;
      logGuestFirestoreError(err, OperationType.LIST, 'guest_users');
    }

    try {
      const usersGuestQuery = query(
        collection(db, 'users'),
        where('isGuest', '==', true)
      );
      unsubUsersGuests = onSnapshot(
        usersGuestQuery,
        (snap) => {
          usersGuestsListenerBroken = false;
          // Non-destructive merge: only explicit admin deletion removes a guest
          snap.forEach((docSnap) => {
            const raw = docSnap.data() as Record<string, any>;
            if (!docSnap.id.startsWith('guest_') && raw.isGuest !== true) return;
            const normalized = normalizeGuestDoc(docSnap.id, {
              ...raw,
              guestId: String(raw.uid || raw.guestId || docSnap.id),
            });
            mergeGuestItem(normalized, true);
          });
          emitSorted();
        },
        (err) => {
          if (isFirestoreQuotaError(err)) {
            markFirestoreUsersQuotaExceeded('Firestore quota exceeded listening to users(isGuest==true)');
            guestsQuotaPaused = true;
            unsubSnapshot();
            unsubSnapshot = () => {};
            unsubUsersGuests();
            unsubUsersGuests = () => {};
            guestsListenerBroken = false;
            usersGuestsListenerBroken = false;
            return;
          }
          usersGuestsListenerBroken = true;
          logGuestFirestoreError(err, OperationType.LIST, 'users(isGuest==true)');
          void fetchFirestoreGuestUsersViaRest()
            .then((restGuests) => {
              if (disposed || restGuests.length === 0) return;
              let changed = false;
              for (const g of restGuests) {
                if (mergeGuestItem(g)) changed = true;
              }
              if (changed) emitSorted();
            })
            .catch(() => {});
        }
      );
    } catch (err) {
      if (isFirestoreQuotaError(err)) {
        markFirestoreUsersQuotaExceeded('Firestore quota exceeded attaching users(isGuest==true) listener');
        guestsQuotaPaused = true;
        return;
      }
      usersGuestsListenerBroken = true;
      logGuestFirestoreError(err, OperationType.LIST, 'users(isGuest==true)');
    }
  };

  attachRealtime();

  // 2. Sync from backend /api/telemetry/user-sessions so zero guest sessions are ever missed
  const syncFromBackend = async () => {
    if (typeof window === 'undefined' || typeof fetch === 'undefined') return;
    try {
      const res = await fetch(resolveBackendApiUrl('/api/telemetry/user-sessions'), {
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data?.guestUsers)) {
        let changed = false;
        for (const item of data.guestUsers) {
          const normalized = normalizeGuestDoc(String(item?.guestId || ''), item as Record<string, any>);
          if (mergeGuestItem(normalized)) {
            changed = true;
          }
        }
        if (changed) emitSorted();
      }
    } catch {
      // ignore network errors
    }
  };
  void syncFromBackend();

  const bc = getGuestBroadcastChannel();
  const handleBc = (event: MessageEvent) => {
    if (event.data?.type === 'ANIVORA_GUEST_USER_UPSERT' && event.data.guest) {
      const normalized = normalizeGuestDoc(
        event.data.guest.guestId,
        event.data.guest as Record<string, any>
      );
      if (mergeGuestItem(normalized)) {
        emitSorted();
      }
    }
  };
  bc?.addEventListener('message', handleBc);

  const handleWindowEvent = (event: Event) => {
    const custom = event as CustomEvent<GuestUserRecord>;
    if (custom?.detail?.guestId) {
      const normalized = normalizeGuestDoc(
        custom.detail.guestId,
        custom.detail as unknown as Record<string, any>
      );
      if (mergeGuestItem(normalized)) {
        emitSorted();
      }
    }
  };
  const handleGuestDeleted = (event: Event) => {
    const custom = event as CustomEvent<{ guestId?: string }>;
    const gid = String(custom?.detail?.guestId || '').trim();
    if (gid) {
      removeGuestFromMap(gid);
      emitSorted(true);
    }
  };
  const handleGuestsSyncedEvent = (event: Event) => {
    if (disposed) return;
    const custom = event as CustomEvent<GuestUserRecord[]>;
    const list = Array.isArray(custom?.detail) ? custom.detail : [];
    let changed = false;
    for (const g of list) {
      if (mergeGuestItem(g)) changed = true;
    }
    if (changed) emitSorted();
  };
  const handleForceGuestRefresh = () => {
    if (disposed) return;
    if (!isFirestoreUsersQuotaPaused()) {
      attachRealtime();
    }
    void syncFromBackend();
  };
  const handleGuestResume = () => {
    if (disposed) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (
      guestsListenerBroken ||
      usersGuestsListenerBroken ||
      (guestsQuotaPaused && !isFirestoreUsersQuotaPaused())
    ) {
      attachRealtime();
    }
    void syncFromBackend();
    emitSorted();
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('anivora-guest-user-upsert', handleWindowEvent);
    window.addEventListener('anivora-admin-guest-deleted', handleGuestDeleted);
    window.addEventListener('anivora-guest-users-synced', handleGuestsSyncedEvent);
    window.addEventListener('anivora-guest-users-force-refresh', handleForceGuestRefresh);
    window.addEventListener('anivora-registered-users-force-refresh', handleForceGuestRefresh);
    window.addEventListener('online', handleGuestResume);
    document.addEventListener('visibilitychange', handleGuestResume);
  }

  // Refresh online/offline sorting every 5s and backend sync every 30s
  let tickCount = 0;
  const onlineTick = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    tickCount += 1;
    if (
      guestsListenerBroken ||
      usersGuestsListenerBroken ||
      (guestsQuotaPaused && !isFirestoreUsersQuotaPaused())
    ) {
      attachRealtime();
    }
    if (tickCount % 6 === 0) {
      void syncFromBackend();
    }
    emitSorted();
  }, 5_000);

  return () => {
    disposed = true;
    if (emitDebounceTimer !== null) {
      clearTimeout(emitDebounceTimer);
      emitDebounceTimer = null;
    }
    unsubSnapshot();
    unsubUsersGuests();
    bc?.removeEventListener('message', handleBc);
    if (typeof window !== 'undefined') {
      window.removeEventListener('anivora-guest-user-upsert', handleWindowEvent);
      window.removeEventListener('anivora-admin-guest-deleted', handleGuestDeleted);
      window.removeEventListener('anivora-guest-users-synced', handleGuestsSyncedEvent);
      window.removeEventListener('anivora-guest-users-force-refresh', handleForceGuestRefresh);
      window.removeEventListener('anivora-registered-users-force-refresh', handleForceGuestRefresh);
      window.removeEventListener('online', handleGuestResume);
      document.removeEventListener('visibilitychange', handleGuestResume);
    }
    clearInterval(onlineTick);
  };
}

/**
 * Performs an explicit full non-destructive sync of all real guest sessions across
 * Firestore `guest_users`, `users(isGuest==true)`, paginated Firestore REST, and backend telemetry.
 */
export async function syncAllFirebaseGuestUsers(options?: {
  force?: boolean;
}): Promise<GuestUserRecord[]> {
  if (options?.force) {
    clearFirestoreUsersQuotaPause();
  }

  const mergedMap = new Map<string, GuestUserRecord>();
  for (const localItem of readLocalGuestCache()) {
    mergedMap.set(localItem.guestId, localItem);
  }

  const ingest = (norm: GuestUserRecord | null) => {
    if (!norm || !isValidRealGuestId(norm.guestId)) return;
    const merged = mergeGuestRecordSafe(mergedMap.get(norm.guestId), norm, false);
    mergedMap.set(merged.guestId, merged);
    saveLocalGuestCache(merged);
  };

  for (const prefKey of [GUEST_LOCAL_CACHE_STORAGE_KEY, GUEST_VAULT_STORAGE_KEY]) {
    try {
      const { value } = await Preferences.get({ key: prefKey });
      if (!value) continue;
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          ingest(normalizeGuestDoc(String(item?.guestId || ''), (item || {}) as Record<string, any>));
        }
      }
    } catch {
      // ignore Preferences read error
    }
  }

  const doFullFirestoreRead =
    Boolean(options?.force) || Date.now() - lastFullGuestReadAt >= FULL_GUEST_READ_MIN_INTERVAL_MS;
  if (doFullFirestoreRead) lastFullGuestReadAt = Date.now();
  const quotaPaused = isFirestoreUsersQuotaPaused() || !doFullFirestoreRead;
  const [guestsSnapRes, usersGuestsRes, restGuestsRes, backendRes] = await Promise.allSettled([
    quotaPaused
      ? Promise.reject(new Error('quota_paused'))
      : getDocs(collection(db, 'guest_users')),
    quotaPaused
      ? Promise.reject(new Error('quota_paused'))
      : getDocs(query(collection(db, 'users'), where('isGuest', '==', true))),
    quotaPaused ? Promise.resolve([] as GuestUserRecord[]) : fetchFirestoreGuestUsersViaRest(),
    typeof fetch !== 'undefined'
      ? fetch(resolveBackendApiUrl('/api/telemetry/user-sessions'), { cache: 'no-store' }).then(
          (r) => (r.ok ? r.json() : null)
        )
      : Promise.resolve(null),
  ]);

  if (guestsSnapRes.status === 'fulfilled') {
    guestsSnapRes.value.forEach((docSnap) => {
      ingest(normalizeGuestDoc(docSnap.id, docSnap.data() as Record<string, any>));
    });
  } else if (isFirestoreQuotaError(guestsSnapRes.reason)) {
    markFirestoreUsersQuotaExceeded('Firestore quota exceeded syncing guest_users');
  }
  if (usersGuestsRes.status === 'fulfilled') {
    usersGuestsRes.value.forEach((docSnap) => {
      const raw = docSnap.data() as Record<string, any>;
      if (!docSnap.id.startsWith('guest_') && raw.isGuest !== true) return;
      ingest(
        normalizeGuestDoc(docSnap.id, {
          ...raw,
          guestId: String(raw.uid || raw.guestId || docSnap.id),
        })
      );
    });
  } else if (isFirestoreQuotaError(usersGuestsRes.reason)) {
    markFirestoreUsersQuotaExceeded('Firestore quota exceeded syncing users(isGuest==true)');
  }
  if (restGuestsRes.status === 'fulfilled' && Array.isArray(restGuestsRes.value)) {
    for (const g of restGuestsRes.value) {
      ingest(g);
    }
  }
  if (backendRes.status === 'fulfilled' && Array.isArray(backendRes.value?.guestUsers)) {
    for (const raw of backendRes.value.guestUsers) {
      ingest(normalizeGuestDoc(String(raw?.guestId || ''), (raw || {}) as Record<string, any>));
    }
  }

  flushLocalGuestCacheNow();
  const canonical = deduplicateGuestRecords(mergedMap.values());
  batchMirrorDiscoveredGuestsToBackend(canonical);
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent('anivora-guest-users-synced', { detail: canonical }));
      if (options?.force) {
        window.dispatchEvent(new CustomEvent('anivora-guest-users-force-refresh'));
      }
    } catch {
      // ignore
    }
  }
  return canonical;
}

export function removeGuestFromLocalCache(guestId: string): void {
  const cleanId = String(guestId || '').trim();
  if (!cleanId) return;
  const map = ensureLocalGuestMap();
  map.delete(cleanId);
  flushLocalGuestCacheNow();
}

export async function deleteGuestUserRecord(guestId: string): Promise<void> {
  const cleanId = String(guestId || '').trim();
  if (!cleanId || !cleanId.startsWith('guest_')) {
    throw new Error('Invalid guest ID.');
  }
  const activeUser = auth.currentUser;
  if (!activeUser || !isCurrentUserVerifiedAdmin(activeUser)) {
    throw new Error(`Unauthorized: Active sign-in as ${VERIFIED_OWNER_EMAIL} is required.`);
  }
  const results = await Promise.allSettled([
    deleteDoc(doc(db, 'guest_users', cleanId)),
    deleteDoc(doc(db, 'users', cleanId)),
    ...(typeof fetch !== 'undefined'
      ? [
          authorizedAdminFetch(`/api/admin/users/${encodeURIComponent(cleanId)}`, {
            method: 'DELETE',
          }).catch(() => null),
        ]
      : []),
  ]);
  const allRejected = results.slice(0, 2).every((r) => r.status === 'rejected');
  if (allRejected) {
    const firstErr = results[0].status === 'rejected' ? results[0].reason : null;
    throw firstErr instanceof Error ? firstErr : new Error('Failed to delete guest session from Firestore.');
  }
  removeGuestFromLocalCache(cleanId);
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(
        new CustomEvent('anivora-admin-guest-deleted', { detail: { guestId: cleanId } })
      );
    } catch {
      // ignore
    }
  }
}

export async function revokeGuestPassRecord(guestId: string, deviceId?: string): Promise<void> {
  const cleanId = String(guestId || '').trim();
  if (!cleanId || !cleanId.startsWith('guest_')) {
    throw new Error('Invalid guest ID.');
  }
  const activeUser = auth.currentUser;
  if (!activeUser || !isCurrentUserVerifiedAdmin(activeUser)) {
    throw new Error(`Unauthorized: Active sign-in as ${VERIFIED_OWNER_EMAIL} is required.`);
  }
  const ops: Promise<unknown>[] = [
    setDoc(
      doc(db, 'users', cleanId),
      { passUnlockedUntil: 0, passExpiresAt: 0 },
      { merge: true }
    ),
    setDoc(
      doc(db, 'guest_users', cleanId),
      { passUnlockedUntil: 0 },
      { merge: true }
    ),
  ];
  const cleanDeviceId = String(deviceId || '').trim();
  if (cleanDeviceId && /^dev_[a-zA-Z0-9_-]{8,60}$/.test(cleanDeviceId)) {
    ops.push(deleteDoc(doc(db, 'device_passes', cleanDeviceId)));
  }
  const results = await Promise.allSettled(ops);
  const allRejected = results.every((r) => r.status === 'rejected');
  if (allRejected) {
    throw new Error('Failed to revoke guest 24-hour pass in Firestore.');
  }
  const map = ensureLocalGuestMap();
  const cached = map.get(cleanId);
  if (cached) {
    map.set(cleanId, { ...cached, passUnlockedUntil: 0 });
    flushLocalGuestCacheNow();
  }
}

export async function grantGuestPassRecord(
  guestId: string,
  durationHours: number = 24
): Promise<number> {
  const cleanId = String(guestId || '').trim();
  if (!cleanId || !cleanId.startsWith('guest_')) {
    throw new Error('Invalid guest ID.');
  }
  const activeUser = auth.currentUser;
  if (!activeUser || !isCurrentUserVerifiedAdmin(activeUser)) {
    throw new Error(`Unauthorized: Active sign-in as ${VERIFIED_OWNER_EMAIL} is required.`);
  }
  const unlockUntil = Date.now() + Math.max(1, durationHours) * 60 * 60 * 1000;
  const results = await Promise.allSettled([
    setDoc(
      doc(db, 'users', cleanId),
      { passUnlockedUntil: unlockUntil, passExpiresAt: unlockUntil },
      { merge: true }
    ),
    setDoc(
      doc(db, 'guest_users', cleanId),
      { passUnlockedUntil: unlockUntil },
      { merge: true }
    ),
  ]);
  if (results.every((r) => r.status === 'rejected')) {
    throw new Error('Failed to grant guest 24-hour pass in Firestore.');
  }
  const map = ensureLocalGuestMap();
  const cached = map.get(cleanId);
  if (cached) {
    map.set(cleanId, { ...cached, passUnlockedUntil: unlockUntil });
    flushLocalGuestCacheNow();
  }
  return unlockUntil;
}

export async function setGuestUserBlockedStatus(
  guestId: string,
  blocked: boolean,
  reason: string = 'Access restricted by Master Admin.'
): Promise<void> {
  const cleanId = String(guestId || '').trim();
  if (!cleanId || !cleanId.startsWith('guest_')) {
    throw new Error('Invalid guest ID.');
  }
  const activeUser = auth.currentUser;
  if (!activeUser || !isCurrentUserVerifiedAdmin(activeUser)) {
    throw new Error(`Unauthorized: Active sign-in as ${VERIFIED_OWNER_EMAIL} is required.`);
  }
  const now = Date.now();
  await setDoc(
    doc(db, 'users', cleanId),
    {
      uid: cleanId,
      isGuest: true,
      isBlocked: blocked,
      blockedAt: blocked ? now : 0,
      blockedReason: blocked ? String(reason || '').trim().slice(0, 200) : '',
      ...(blocked ? { isOnline: false, sessionRevokedAt: now } : {}),
    },
    { merge: true }
  );
  const map = ensureLocalGuestMap();
  const cached = map.get(cleanId);
  if (cached) {
    map.set(cleanId, {
      ...cached,
      isBlocked: blocked,
      blockedAt: blocked ? now : 0,
      blockedReason: blocked ? String(reason || '').trim().slice(0, 200) : undefined,
      isOnline: blocked ? false : cached.isOnline,
      ...(blocked ? { sessionRevokedAt: now } : {}),
    });
    flushLocalGuestCacheNow();
  }
}

export async function revokeGuestUserSession(guestId: string): Promise<number> {
  const cleanId = String(guestId || '').trim();
  if (!cleanId || !cleanId.startsWith('guest_')) {
    throw new Error('Invalid guest ID.');
  }
  const activeUser = auth.currentUser;
  if (!activeUser || !isCurrentUserVerifiedAdmin(activeUser)) {
    throw new Error(`Unauthorized: Active sign-in as ${VERIFIED_OWNER_EMAIL} is required.`);
  }
  const revokedAt = Date.now();
  await Promise.allSettled([
    setDoc(
      doc(db, 'users', cleanId),
      {
        uid: cleanId,
        isGuest: true,
        isOnline: false,
        sessionRevokedAt: revokedAt,
      },
      { merge: true }
    ),
    setDoc(
      doc(db, 'guest_users', cleanId),
      {
        isOnline: false,
      },
      { merge: true }
    ),
  ]);
  const map = ensureLocalGuestMap();
  const cached = map.get(cleanId);
  if (cached) {
    const updatedGuest: GuestUserRecord = {
      ...cached,
      isOnline: false,
      sessionRevokedAt: revokedAt,
    };
    map.set(cleanId, updatedGuest);
    flushLocalGuestCacheNow();
    mirrorGuestRecordToBackend(updatedGuest);
  }
  return revokedAt;
}

export async function setGuestUserMembershipTier(
  guestId: string,
  tier: MembershipTier
): Promise<MembershipTier> {
  const cleanId = String(guestId || '').trim();
  if (!cleanId || !cleanId.startsWith('guest_')) {
    throw new Error('Invalid guest ID.');
  }
  const savedTier = await setAccountMembershipTier(cleanId, tier, true);
  const now = Date.now();
  const map = ensureLocalGuestMap();
  const cached = map.get(cleanId);
  if (cached) {
    map.set(cleanId, {
      ...cached,
      membershipTier: savedTier,
      membershipUpdatedAt: now,
    });
    flushLocalGuestCacheNow();
  }
  return savedTier;
}
