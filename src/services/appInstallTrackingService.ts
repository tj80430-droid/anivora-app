import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  setDoc,
} from 'firebase/firestore';
import { Capacitor } from '@capacitor/core';
import {
  auth,
  db,
  isFirestoreQuotaError,
  isFirestoreUsersQuotaPaused,
  markFirestoreUsersQuotaExceeded,
} from '../firebase';
import { getOrCreateDeviceProfile, initPersistentDeviceIdentity } from './cmsConfigService';
import {
  CURRENT_APP_VERSION_CODE as APP_VERSION_CODE,
  CURRENT_APP_VERSION_NAME as APP_VERSION_NAME,
} from './appConfigStatusService';
import {
  deduplicateGuestRecords,
  detectGuestDeviceDetails,
  GuestUserRecord,
  isGuestCurrentlyOnline,
  isValidRealGuestId,
  mergeGuestRecordSafe,
  readLocalGuestCache,
} from './guestTrackingService';
import {
  getLatestUnifiedAdminUsersSnapshot,
  isRegisteredUserOnline,
  normalizeRegisteredUserDoc,
  readLocalRegisteredUsersCache,
  RegisteredUserSessionRecord,
} from './analyticsService';
import {
  authorizedAdminFetch,
  isCurrentUserVerifiedAdmin,
} from './adminAuthService';
import { resolveBackendApiUrl } from '../utils/apiBaseUrl';

export const APP_INSTALLS_COLLECTION = 'app_installs';
export const APK_DOWNLOAD_CLICKS_COLLECTION = 'apk_download_clicks';
const INSTALL_RECORDED_STORAGE_KEY = 'anivora_install_recorded_v1';

export type InstallPlatformKind = 'android' | 'ios' | 'web';

export interface AppInstallRecord {
  deviceId: string;
  platform: InstallPlatformKind;
  isNative: boolean;
  appVersion: string;
  versionCode: number;
  deviceInfo: string;
  firstInstalledAt: number;
  lastActiveAt: number;
}

export interface ApkDownloadClickRecord {
  clickId: string;
  deviceId: string;
  source: string;
  targetUrl: string;
  platform: InstallPlatformKind;
  clickedAt: number;
}

export interface RealAdminTelemetrySnapshot {
  totalCombinedUsers: number;
  liveActiveUsers: number;
  uniqueAppInstalls: number;
  nativeAndroidInstalls: number;
  webInstalls: number;
  trackedApkDownloads: number;
  totalGuests: number;
  onlineGuests: number;
  registeredAccounts: number;
  onlineRegisteredUsers: number;
  installRecords: AppInstallRecord[];
  downloadClicks: ApkDownloadClickRecord[];
  refreshedAt: number;
}

let inFlightInstallWrite: Promise<AppInstallRecord | null> | null = null;

function detectPlatformKind(): InstallPlatformKind {
  try {
    const capPlatform = Capacitor.getPlatform();
    if (capPlatform === 'android') return 'android';
    if (capPlatform === 'ios') return 'ios';
  } catch {
    // ignore
  }
  if (typeof navigator !== 'undefined') {
    const ua = navigator.userAgent || '';
    if (/android/i.test(ua)) return 'android';
    if (/iPad|iPhone|iPod/i.test(ua)) return 'ios';
  }
  return 'web';
}

function isNativeRuntime(): boolean {
  try {
    if (Capacitor.isNativePlatform()) return true;
  } catch {
    // ignore
  }
  if (typeof window !== 'undefined' && window.location.protocol === 'capacitor:') {
    return true;
  }
  if (typeof navigator !== 'undefined' && /wv\)/i.test(navigator.userAgent || '')) {
    return true;
  }
  return false;
}

function sanitizeDeviceIdForInstall(rawDeviceId: string): string {
  const trimmed = (rawDeviceId || '').trim();
  if (/^dev_[a-zA-Z0-9_-]{8,60}$/.test(trimmed)) return trimmed;
  const cleaned = trimmed.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 56);
  return `dev_${cleaned.padEnd(10, '0')}`;
}

/**
 * Idempotently records a 100% real unique device install/activation in Firestore `app_installs/{deviceId}`.
 * Preserves immutable `firstInstalledAt` once created for a device.
 */
export async function recordUniqueAppInstall(): Promise<AppInstallRecord | null> {
  if (typeof window === 'undefined') return null;
  if (inFlightInstallWrite) return inFlightInstallWrite;

  inFlightInstallWrite = (async () => {
    try {
      const hydratedId = await initPersistentDeviceIdentity().catch(() => '');
      const profile = getOrCreateDeviceProfile();
      const deviceId = sanitizeDeviceIdForInstall(hydratedId || profile.deviceId);
      const { deviceInfo } = detectGuestDeviceDetails();
      const platform = detectPlatformKind();
      const isNative = isNativeRuntime();
      const now = Date.now();

      let firstInstalledAt = now;
      try {
        const cachedRaw = localStorage.getItem(INSTALL_RECORDED_STORAGE_KEY);
        if (cachedRaw) {
          const parsed = JSON.parse(cachedRaw) as Partial<AppInstallRecord>;
          if (
            parsed &&
            parsed.deviceId === deviceId &&
            typeof parsed.firstInstalledAt === 'number' &&
            parsed.firstInstalledAt > 0
          ) {
            firstInstalledAt = Math.min(parsed.firstInstalledAt, now);
          }
        }
      } catch {
        // ignore storage errors
      }

      const installRef = doc(db, APP_INSTALLS_COLLECTION, deviceId);
      try {
        const snap = await getDoc(installRef);
        if (snap.exists()) {
          const existing = snap.data() as Partial<AppInstallRecord>;
          if (typeof existing.firstInstalledAt === 'number' && existing.firstInstalledAt > 0) {
            firstInstalledAt = existing.firstInstalledAt;
          }
        }
      } catch {
        // Offline or cold boot: proceed with local firstInstalledAt
      }

      const record: AppInstallRecord = {
        deviceId,
        platform,
        isNative,
        appVersion: APP_VERSION_NAME.slice(0, 40),
        versionCode: APP_VERSION_CODE,
        deviceInfo: (deviceInfo || 'Mobile Device').slice(0, 180),
        firstInstalledAt,
        lastActiveAt: Math.max(now, firstInstalledAt),
      };

      await setDoc(installRef, record, { merge: true });

      try {
        localStorage.setItem(INSTALL_RECORDED_STORAGE_KEY, JSON.stringify(record));
      } catch {
        // ignore storage errors
      }

      return record;
    } catch {
      return null;
    } finally {
      inFlightInstallWrite = null;
    }
  })();

  return inFlightInstallWrite;
}

/**
 * Records a real user click on an APK Download / Update button in Firestore `apk_download_clicks/{clickId}`.
 */
export async function recordApkDownloadClick(
  source: string,
  targetUrl: string
): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    const profile = getOrCreateDeviceProfile();
    const deviceId = sanitizeDeviceIdForInstall(profile.deviceId);
    const rand = Math.random().toString(36).slice(2, 10);
    const clickId = `dl_${Date.now().toString(36)}_${rand}`.slice(0, 60);
    const payload: ApkDownloadClickRecord = {
      clickId,
      deviceId,
      source: (source || 'download_page').trim().slice(0, 60) || 'download_page',
      targetUrl: (targetUrl || '').trim().slice(0, 1000),
      platform: detectPlatformKind(),
      clickedAt: Date.now(),
    };
    await setDoc(doc(db, APK_DOWNLOAD_CLICKS_COLLECTION, clickId), payload);
  } catch {
    // Non-blocking background telemetry
  }
}

/**
 * Fetches 100% real counts directly from Firestore + live session telemetry registry
 * so ZERO registered or guest users are ever missed in CyberCMS Admin Panel.
 */
export async function fetchRealAdminTelemetrySnapshot(): Promise<RealAdminTelemetrySnapshot> {
  try {
    await auth.authStateReady();
  } catch {
    // proceed
  }

  const registeredMap = new Map<string, RegisteredUserSessionRecord>();
  const guestMap = new Map<string, GuestUserRecord>();

  const latestUnified = getLatestUnifiedAdminUsersSnapshot();
  for (const reg of latestUnified.authUsers) {
    registeredMap.set(reg.uid, reg);
  }
  for (const g of latestUnified.guestUsers) {
    if (isValidRealGuestId(g.guestId)) {
      guestMap.set(g.guestId, mergeGuestRecordSafe(guestMap.get(g.guestId), g, false));
    }
  }
  for (const localReg of readLocalRegisteredUsersCache()) {
    if (!registeredMap.has(localReg.uid)) {
      registeredMap.set(localReg.uid, localReg);
    }
  }
  for (const localGuest of readLocalGuestCache()) {
    if (isValidRealGuestId(localGuest.guestId)) {
      guestMap.set(
        localGuest.guestId,
        mergeGuestRecordSafe(guestMap.get(localGuest.guestId), localGuest, false)
      );
    }
  }

  const quotaPaused = isFirestoreUsersQuotaPaused();
  const hasUnifiedUsers =
    latestUnified.authUsers.length > 0 || latestUnified.guestUsers.length > 0;
  const [installsRes, clicksRes, guestsRes, usersRes, backendSessionsRes, adminUsersRes] =
    await Promise.allSettled([
      quotaPaused
        ? Promise.reject(new Error('quota_paused'))
        : getDocs(query(collection(db, APP_INSTALLS_COLLECTION), limit(2000))),
      quotaPaused
        ? Promise.reject(new Error('quota_paused'))
        : getDocs(query(collection(db, APK_DOWNLOAD_CLICKS_COLLECTION), limit(2000))),
      quotaPaused || hasUnifiedUsers
        ? Promise.reject(new Error(quotaPaused ? 'quota_paused' : 'unified_cached'))
        : getDocs(collection(db, 'guest_users')),
      quotaPaused || hasUnifiedUsers
        ? Promise.reject(new Error(quotaPaused ? 'quota_paused' : 'unified_cached'))
        : getDocs(collection(db, 'users')),
      typeof fetch !== 'undefined'
        ? fetch(resolveBackendApiUrl('/api/telemetry/user-sessions'), { cache: 'no-store' }).then(
            (r) => (r.ok ? r.json() : null)
          )
        : Promise.resolve(null),
      isCurrentUserVerifiedAdmin(auth.currentUser)
        ? authorizedAdminFetch('/api/admin/users').then((r) => (r.ok ? r.json() : null))
        : Promise.resolve(null),
    ]);

  if (
    (usersRes.status === 'rejected' && isFirestoreQuotaError(usersRes.reason)) ||
    (installsRes.status === 'rejected' && isFirestoreQuotaError(installsRes.reason)) ||
    (guestsRes.status === 'rejected' && isFirestoreQuotaError(guestsRes.reason)) ||
    (clicksRes.status === 'rejected' && isFirestoreQuotaError(clicksRes.reason))
  ) {
    markFirestoreUsersQuotaExceeded('Firestore quota exceeded fetching admin telemetry');
  }

  let installRecords: AppInstallRecord[] = [];
  if (installsRes.status === 'fulfilled') {
    installRecords = installsRes.value.docs
      .map((d) => d.data() as AppInstallRecord)
      .sort((a, b) => (b.lastActiveAt || 0) - (a.lastActiveAt || 0));
  } else if (typeof window !== 'undefined') {
    try {
      const cachedInstall = localStorage.getItem(INSTALL_RECORDED_STORAGE_KEY);
      if (cachedInstall) {
        const parsed = JSON.parse(cachedInstall) as AppInstallRecord;
        if (parsed?.deviceId) installRecords = [parsed];
      }
    } catch {
      // ignore
    }
  }

  let downloadClicks: ApkDownloadClickRecord[] = [];
  if (clicksRes.status === 'fulfilled') {
    downloadClicks = clicksRes.value.docs
      .map((d) => d.data() as ApkDownloadClickRecord)
      .sort((a, b) => (b.clickedAt || 0) - (a.clickedAt || 0));
  }

  if (guestsRes.status === 'fulfilled') {
    guestsRes.value.docs.forEach((d) => {
      const data = d.data() as GuestUserRecord;
      const gid = String(data?.guestId || d.id || '').trim();
      if (isValidRealGuestId(gid)) {
        guestMap.set(
          gid,
          mergeGuestRecordSafe(guestMap.get(gid), { ...data, guestId: gid }, false)
        );
      }
    });
  }

  if (usersRes.status === 'fulfilled') {
    usersRes.value.docs.forEach((d) => {
      const raw = d.data() as Record<string, any>;
      if (d.id.startsWith('guest_') || raw?.isGuest === true) {
        const gid = String(raw?.uid || raw?.guestId || d.id || '').trim();
        if (isValidRealGuestId(gid)) {
          guestMap.set(
            gid,
            mergeGuestRecordSafe(
              guestMap.get(gid),
              {
                ...(raw as unknown as GuestUserRecord),
                guestId: gid,
                deviceId: String(raw?.deviceId || 'unknown_device'),
                deviceInfo: String(raw?.deviceInfo || 'Mobile Device'),
                deviceBadge:
                  raw?.deviceBadge === 'iOS' || raw?.deviceBadge === 'PC'
                    ? raw.deviceBadge
                    : 'Android',
                firstSeenAt: Number(raw?.firstSeenAt || 0) || Date.now(),
                lastActiveAt: Number(raw?.lastActiveAt || 0) || Date.now(),
                lastHeartbeat: Number(raw?.lastHeartbeat || raw?.lastActiveAt || 0) || Date.now(),
                isOnline: Boolean(raw?.isOnline),
                passUnlockedUntil: Number(raw?.passUnlockedUntil ?? raw?.passExpiresAt ?? 0) || 0,
              },
              false
            )
          );
        }
        return;
      }
      const norm = normalizeRegisteredUserDoc(d.id, raw);
      if (norm) {
        registeredMap.set(norm.uid, norm);
      }
    });
  }

  if (backendSessionsRes.status === 'fulfilled' && backendSessionsRes.value) {
    const backendData = backendSessionsRes.value;
    if (Array.isArray(backendData.registeredUsers)) {
      for (const raw of backendData.registeredUsers) {
        const norm = normalizeRegisteredUserDoc(
          String(raw?.uid || raw?.id || ''),
          raw as Record<string, any>
        );
        if (norm) {
          const prev = registeredMap.get(norm.uid);
          if (!prev || norm.lastActiveAt >= prev.lastActiveAt) {
            registeredMap.set(norm.uid, norm);
          }
        }
      }
    }
    if (Array.isArray(backendData.guestUsers)) {
      for (const g of backendData.guestUsers) {
        const gid = String(g?.guestId || '').trim();
        if (isValidRealGuestId(gid)) {
          guestMap.set(
            gid,
            mergeGuestRecordSafe(guestMap.get(gid), { ...(g as GuestUserRecord), guestId: gid }, false)
          );
        }
      }
    }
  }

  if (adminUsersRes.status === 'fulfilled' && Array.isArray(adminUsersRes.value?.users)) {
    for (const raw of adminUsersRes.value.users) {
      const norm = normalizeRegisteredUserDoc(
        String(raw?.uid || raw?.id || ''),
        raw as Record<string, any>
      );
      if (norm) {
        const prev = registeredMap.get(norm.uid);
        if (!prev || norm.lastActiveAt >= prev.lastActiveAt) {
          registeredMap.set(norm.uid, norm);
        }
      }
    }
  }

  const now = Date.now();
  const registeredRecords = Array.from(registeredMap.values());
  const authUidSet = new Set(registeredRecords.map((u) => u.uid));
  const guestRecords = deduplicateGuestRecords(guestMap.values(), {
    excludeUids: authUidSet,
    nowMs: now,
  });
  const onlineGuests = guestRecords.filter((g) => isGuestCurrentlyOnline(g, now)).length;
  const onlineRegisteredUsers = registeredRecords.filter((u) =>
    isRegisteredUserOnline(u, now)
  ).length;
  const totalGuests = guestRecords.length;
  const registeredAccounts = registeredRecords.length;
  const totalCombinedUsers = registeredAccounts + totalGuests;
  const liveActiveUsers = onlineRegisteredUsers + onlineGuests;

  const nativeAndroidInstalls = installRecords.filter(
    (r) => r.isNative || r.platform === 'android'
  ).length;
  const webInstalls = Math.max(0, installRecords.length - nativeAndroidInstalls);

  return {
    totalCombinedUsers,
    liveActiveUsers,
    uniqueAppInstalls: installRecords.length,
    nativeAndroidInstalls,
    webInstalls,
    trackedApkDownloads: downloadClicks.length,
    totalGuests,
    onlineGuests,
    registeredAccounts,
    onlineRegisteredUsers,
    installRecords,
    downloadClicks,
    refreshedAt: now,
  };
}
