import { useCallback, useEffect, useRef, useState } from 'react';
import { collection, doc, query, orderBy, limit, onSnapshot, setDoc, getDocs } from 'firebase/firestore';
import { getMessaging, getToken, isSupported as isFcmSupported, onMessage } from 'firebase/messaging';
import { auth, db, firebaseApp } from '../firebase';
import { PERMANENT_VAULT_STORAGE_KEY } from '../services/youtubeService';
import { getEffectiveNotificationLogoUrl } from '../services/cmsConfigService';
import { isCurrentUserVerifiedAdmin } from '../services/adminAuthService';
import { isValidJsonResponse, resolveBackendApiUrl } from '../utils/apiBaseUrl';

export const OFFICIAL_TELEGRAM_URL = 'https://t.me/mond56869';
export const ANIVORA_LOGO_URL = '/logo192.png';
export const BROADCAST_PUSH_TOPIC = 'anivora_broadcasts';
export const AUTOPILOT_STATE_KEY = 'anivora_autopilot_state';
export const AUTOPILOT_CONFIG_KEY = 'anivora_autopilot_config_v1';
export const DEFAULT_AUTOPILOT_INTERVAL_MS = 300000; // Every 5 Minutes (300,000 ms)

export interface SystemNotificationResult {
  delivered: boolean;
  channel:
    | 'native-android'
    | 'service-worker'
    | 'web-notification'
    | 'permission-needed'
    | 'blocked'
    | 'unsupported';
}

export interface AppNotificationPayload {
  id: string;
  title: string;
  message: string;
  target?: string;
  sender?: string;
  createdAt?: string;
  actionUrl?: string;
  url?: string;
  animeId?: string;
  itemId?: string;
  mediaTitle?: string;
  posterUrl?: string;
  image?: string;
  imageUrl?: string;
  icon?: string;
  isAutoPilot?: boolean;
  textOnly?: boolean;
}

export interface AutoPilotConfig {
  enabled: boolean;
  autoPilotEnabled: boolean;
  intervalMinutes: number;
  intervalMs: number;
  lastSentTimestamp: number;
  lastFiredAt?: string;
  broadcastCount: number;
  includeTelegramAlerts: boolean;
}

export const DEFAULT_AUTOPILOT_CONFIG: AutoPilotConfig = {
  enabled: true,
  autoPilotEnabled: true,
  intervalMinutes: 5,
  intervalMs: DEFAULT_AUTOPILOT_INTERVAL_MS,
  lastSentTimestamp: 0,
  broadcastCount: 0,
  includeTelegramAlerts: true,
};

export interface VaultMediaCandidate {
  id: string;
  title: string;
  type?: string;
  category?: string;
  posterUrl: string;
  bannerUrl?: string;
}

/**
 * Loads all valid movies & anime with HD posters from `anivora_permanent_vault_v1` (with SEED_ANIME fallback).
 */
export function getVaultNotificationCandidates(extraPool?: any[]): VaultMediaCandidate[] {
  const candidates: VaultMediaCandidate[] = [];
  const seenIds = new Set<string>();

  const pushItem = (raw: any) => {
    if (!raw || typeof raw !== 'object') return;
    const id = String(raw.id || '').trim();
    const title = String(raw.title || '').trim();
    if (!id || !title || seenIds.has(id)) return;
    if (raw.published === false) return;
    if (id.startsWith('seed_an_') || id.startsWith('seed_')) return;
    const lowerTitle = title.toLowerCase();
    if (
      lowerTitle.includes('immortal sword sovereign') ||
      lowerTitle.includes('dragoncrest sanctum') ||
      lowerTitle.includes('cyberpunk tokyo ronin') ||
      lowerTitle.includes('eclipse exorcist corps')
    ) {
      return;
    }

    const poster = String(raw.posterUrl || raw.poster_url || raw.bannerUrl || raw.backdropUrl || '').trim();
    const banner = String(raw.bannerUrl || raw.backdropUrl || poster).trim();
    if (!poster.startsWith('http') || poster.includes('placeholder') || poster.includes('via.placeholder')) return;

    seenIds.add(id);
    candidates.push({
      id,
      title,
      type: raw.type || 'Movie',
      category: raw.category || '',
      posterUrl: poster,
      bannerUrl: banner || poster,
    });
  };

  if (typeof window !== 'undefined') {
    try {
      const vaultRaw = localStorage.getItem(PERMANENT_VAULT_STORAGE_KEY);
      if (vaultRaw) {
        const parsed = JSON.parse(vaultRaw);
        if (Array.isArray(parsed)) {
          parsed.forEach(pushItem);
        } else if (parsed && typeof parsed === 'object') {
          if (Array.isArray(parsed.movies)) parsed.movies.forEach(pushItem);
          if (Array.isArray(parsed.animeSeries)) parsed.animeSeries.forEach(pushItem);
          if (Array.isArray(parsed.allItems)) parsed.allItems.forEach(pushItem);
        }
      }
    } catch {
      // ignore parse errors
    }
  }

  if (Array.isArray(extraPool)) {
    extraPool.forEach(pushItem);
  }

  return candidates;
}

/**
 * Picks a featured/trending movie or anime series from `anivora_permanent_vault_v1`
 * so every notification includes a real HD poster image (`options.image = item.posterUrl`) and deep-link ID.
 */
export function pickFeaturedVaultItemForNotification(
  preferredItemId?: string,
  extraPool?: any[],
  rotationIndex?: number
): VaultMediaCandidate | null {
  const candidates = getVaultNotificationCandidates(extraPool);
  if (candidates.length === 0) return null;

  if (preferredItemId) {
    const cleanId = preferredItemId.trim().toLowerCase();
    const exact = candidates.find((c) => c.id.toLowerCase() === cleanId);
    if (exact) return exact;
  }

  if (typeof rotationIndex === 'number' && rotationIndex >= 0) {
    return candidates[rotationIndex % candidates.length];
  }

  const topPool = candidates.slice(0, Math.min(candidates.length, 30));
  return topPool[Math.floor(Math.random() * topPool.length)] || candidates[0];
}

export function loadAutoPilotConfig(): AutoPilotConfig {
  if (typeof window === 'undefined') return DEFAULT_AUTOPILOT_CONFIG;
  try {
    const stateRaw = localStorage.getItem(AUTOPILOT_STATE_KEY);
    if (stateRaw) {
      const parsed = JSON.parse(stateRaw);
      const enabled =
        typeof parsed.autoPilotEnabled === 'boolean'
          ? parsed.autoPilotEnabled
          : typeof parsed.enabled === 'boolean'
          ? parsed.enabled
          : true;
      const intervalMinutes =
        typeof parsed.intervalMinutes === 'number' && parsed.intervalMinutes >= 1
          ? parsed.intervalMinutes
          : 5;
      const intervalMs =
        typeof parsed.intervalMs === 'number' && parsed.intervalMs >= 60000
          ? parsed.intervalMs
          : intervalMinutes * 60 * 1000;
      const lastSentTimestamp =
        typeof parsed.lastSentTimestamp === 'number'
          ? parsed.lastSentTimestamp
          : parsed.lastFiredAt
          ? new Date(parsed.lastFiredAt).getTime() || 0
          : 0;

      return {
        ...DEFAULT_AUTOPILOT_CONFIG,
        ...parsed,
        enabled,
        autoPilotEnabled: enabled,
        intervalMinutes,
        intervalMs,
        lastSentTimestamp,
        lastFiredAt: lastSentTimestamp > 0 ? new Date(lastSentTimestamp).toISOString() : undefined,
      };
    }

    // Legacy fallback migration to new 5-minute `anivora_autopilot_state`
    const legacyRaw = localStorage.getItem(AUTOPILOT_CONFIG_KEY);
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw);
      const enabled = typeof legacy.enabled === 'boolean' ? legacy.enabled : true;
      const lastSentTimestamp = legacy.lastFiredAt ? new Date(legacy.lastFiredAt).getTime() || 0 : 0;
      const migrated: AutoPilotConfig = {
        ...DEFAULT_AUTOPILOT_CONFIG,
        enabled,
        autoPilotEnabled: enabled,
        intervalMinutes: 5,
        intervalMs: DEFAULT_AUTOPILOT_INTERVAL_MS,
        lastSentTimestamp,
        lastFiredAt: lastSentTimestamp > 0 ? new Date(lastSentTimestamp).toISOString() : undefined,
        broadcastCount: Number(legacy.broadcastCount) || 0,
        includeTelegramAlerts:
          typeof legacy.includeTelegramAlerts === 'boolean' ? legacy.includeTelegramAlerts : true,
      };
      localStorage.setItem(AUTOPILOT_STATE_KEY, JSON.stringify(migrated));
      return migrated;
    }

    return DEFAULT_AUTOPILOT_CONFIG;
  } catch {
    return DEFAULT_AUTOPILOT_CONFIG;
  }
}

export function ensureServiceWorkerReady(
  timeoutMs: number = 3000
): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return Promise.resolve(null);
  }

  const resolveReg = async (): Promise<ServiceWorkerRegistration | null> => {
    try {
      const existing =
        (await navigator.serviceWorker.getRegistration('/')) ||
        (await navigator.serviceWorker.getRegistration());
      if (existing?.active) return existing;
      if (!existing) {
        await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' });
      }
      const ready = await navigator.serviceWorker.ready;
      if (ready?.active) return ready;
      return existing?.active ? existing : null;
    } catch {
      return null;
    }
  };

  return new Promise((resolve) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, Math.max(600, timeoutMs));

    resolveReg()
      .then((reg) => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          resolve(reg);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          resolve(null);
        }
      });
  });
}

let lastFcmSyncedKey: string | null = null;

/**
 * Registers Firebase Cloud Messaging (FCM) Web Push subscription & topic metadata
 * onto the signed-in user's Firestore record (`cultivated-rigging-rcb1c`) when granted.
 */
export async function syncFcmPushSubscription(): Promise<{
  ready: boolean;
  token: string | null;
  topic: string;
}> {
  if (typeof window === 'undefined') {
    return { ready: false, token: null, topic: BROADCAST_PUSH_TOPIC };
  }
  const hasNativeBridge = Boolean(
    (window as unknown as { AniVoraNative?: { showLocalNotification?: unknown } }).AniVoraNative
      ?.showLocalNotification
  );
  const webGranted = 'Notification' in window && Notification.permission === 'granted';
  if (!webGranted && !hasNativeBridge) {
    return { ready: false, token: null, topic: BROADCAST_PUSH_TOPIC };
  }

  let fcmToken: string | null = null;
  try {
    const supported = await isFcmSupported().catch(() => false);
    if (supported) {
      const swReg = await ensureServiceWorkerReady(1800);
      const vapidKey =
        (import.meta as unknown as { env?: Record<string, string | undefined> }).env
          ?.VITE_FIREBASE_VAPID_KEY || '';
      if (swReg && vapidKey) {
        const messaging = getMessaging(firebaseApp);
        const token = await getToken(messaging, {
          vapidKey,
          serviceWorkerRegistration: swReg,
        }).catch(() => '');
        if (token && token.trim()) {
          fcmToken = token.trim();
        }
      }
    }
  } catch {
    // Non-blocking fallback when VAPID / PushManager is not available in preview/sandbox
  }

  const currentUser = auth.currentUser;
  if (currentUser && !currentUser.isAnonymous && currentUser.uid) {
    const syncKey = `${currentUser.uid}:${fcmToken || 'shade-only'}`;
    if (lastFcmSyncedKey !== syncKey) {
      lastFcmSyncedKey = syncKey;
      try {
        await setDoc(
          doc(db, 'users', currentUser.uid),
          {
            uid: currentUser.uid,
            pushEnabled: true,
            pushTopic: BROADCAST_PUSH_TOPIC,
            ...(fcmToken ? { fcmToken } : {}),
            pushUpdatedAt: Date.now(),
          },
          { merge: true }
        );
      } catch {
        // Non-blocking Firestore preference sync
      }
    }
  }

  return { ready: true, token: fcmToken, topic: BROADCAST_PUSH_TOPIC };
}

export function syncAutoPilotWithServiceWorker(config: AutoPilotConfig, extraPool?: any[]): void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  const vaultItems = getVaultNotificationCandidates(extraPool).slice(0, 30);
  const msg = {
    type: 'ANIVORA_SYNC_AUTOPILOT',
    payload: {
      autoPilotEnabled: config.autoPilotEnabled,
      intervalMs: config.intervalMs || DEFAULT_AUTOPILOT_INTERVAL_MS,
      lastSentTimestamp: config.lastSentTimestamp || 0,
      broadcastCount: config.broadcastCount || 0,
      includeTelegramAlerts: config.includeTelegramAlerts,
      vaultItems,
    },
  };

  try {
    if (navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage(msg);
    }
  } catch {
    // ignore postMessage errors
  }

  ensureServiceWorkerReady()
    .then((reg) => {
      reg?.active?.postMessage(msg);
    })
    .catch(() => {});
}

export function saveAutoPilotConfig(config: AutoPilotConfig, extraPool?: any[]): void {
  if (typeof window === 'undefined') return;
  try {
    const enabled =
      typeof config.autoPilotEnabled === 'boolean'
        ? config.autoPilotEnabled
        : Boolean(config.enabled);
    const intervalMinutes = Math.max(1, Number(config.intervalMinutes) || 5);
    const intervalMs = intervalMinutes * 60 * 1000;
    const lastSentTimestamp =
      typeof config.lastSentTimestamp === 'number' && config.lastSentTimestamp > 0
        ? config.lastSentTimestamp
        : config.lastFiredAt
        ? new Date(config.lastFiredAt).getTime() || 0
        : 0;

    const normalized: AutoPilotConfig = {
      ...config,
      enabled,
      autoPilotEnabled: enabled,
      intervalMinutes,
      intervalMs,
      lastSentTimestamp,
      lastFiredAt: lastSentTimestamp > 0 ? new Date(lastSentTimestamp).toISOString() : undefined,
    };

    localStorage.setItem(AUTOPILOT_STATE_KEY, JSON.stringify(normalized));
    localStorage.setItem(AUTOPILOT_CONFIG_KEY, JSON.stringify(normalized));
    window.dispatchEvent(new CustomEvent('anivora-autopilot-config-updated', { detail: normalized }));
    syncAutoPilotWithServiceWorker(normalized, extraPool);

    if (auth.currentUser && isCurrentUserVerifiedAdmin(auth.currentUser)) {
      const firestorePayload = {
        enabled: normalized.enabled,
        autoPilotEnabled: normalized.autoPilotEnabled,
        intervalMinutes: normalized.intervalMinutes,
        intervalMs: normalized.intervalMs,
        lastSentTimestamp: normalized.lastSentTimestamp,
        lastFiredAt: normalized.lastFiredAt || '',
        broadcastCount: Number(normalized.broadcastCount) || 0,
        includeTelegramAlerts: Boolean(normalized.includeTelegramAlerts),
        updatedAt: new Date().toISOString(),
      };
      void setDoc(doc(db, 'app_settings', 'autopilot_config'), firestorePayload, { merge: true }).catch(
        async () => {
          try {
            if (auth.currentUser) {
              await auth.currentUser.getIdToken(true);
              await setDoc(doc(db, 'app_settings', 'autopilot_config'), firestorePayload, {
                merge: true,
              });
            }
          } catch {
            // Non-blocking remote sync fallback
          }
        }
      );
    }
  } catch {
    // ignore storage errors
  }
}

export async function saveAutoPilotConfigWithSync(
  config: AutoPilotConfig,
  extraPool?: any[]
): Promise<{ config: AutoPilotConfig; syncedRemote: boolean }> {
  saveAutoPilotConfig(config, extraPool);
  const normalized = loadAutoPilotConfig();
  if (!auth.currentUser || !isCurrentUserVerifiedAdmin(auth.currentUser)) {
    return { config: normalized, syncedRemote: false };
  }
  const firestorePayload = {
    enabled: normalized.enabled,
    autoPilotEnabled: normalized.autoPilotEnabled,
    intervalMinutes: normalized.intervalMinutes,
    intervalMs: normalized.intervalMs,
    lastSentTimestamp: normalized.lastSentTimestamp,
    lastFiredAt: normalized.lastFiredAt || '',
    broadcastCount: Number(normalized.broadcastCount) || 0,
    includeTelegramAlerts: Boolean(normalized.includeTelegramAlerts),
    updatedAt: new Date().toISOString(),
  };
  try {
    await setDoc(doc(db, 'app_settings', 'autopilot_config'), firestorePayload, { merge: true });
    return { config: normalized, syncedRemote: true };
  } catch {
    try {
      await auth.currentUser.getIdToken(true);
      await setDoc(doc(db, 'app_settings', 'autopilot_config'), firestorePayload, { merge: true });
      return { config: normalized, syncedRemote: true };
    } catch {
      return { config: normalized, syncedRemote: false };
    }
  }
}

function normalizeNotifTimestamp(val: any): string {
  if (!val) return new Date().toISOString();
  if (typeof val === 'string') return val;
  if (typeof val?.toDate === 'function') return val.toDate().toISOString();
  if (typeof val?.seconds === 'number') return new Date(val.seconds * 1000).toISOString();
  return new Date().toISOString();
}

export type RichNotificationOptions = NotificationOptions & {
  image?: string;
  vibrate?: number[];
  renotify?: boolean;
  actions?: Array<{ action: string; title: string; icon?: string }>;
  data?: {
    broadcastId?: string;
    url?: string;
    itemId?: string;
    actionUrl?: string;
    animeId?: string;
    mediaTitle?: string;
    posterUrl?: string;
    image?: string;
    imageUrl?: string;
    autoPlay?: boolean;
    textOnly?: boolean;
  };
};

let lastShownTag: { tag: string; ts: number } | null = null;
const dispatchedSystemNotifIds = new Set<string>();
const inFlightSystemNotifIds = new Set<string>();
const DISPATCHED_NOTIF_SESSION_KEY = 'anivora_dispatched_shade_notifs_v1';
const SHADE_SEEN_BROADCASTS_KEY = 'anivora_seen_shade_broadcasts_v1';
const DISMISSED_BROADCAST_IDS_KEY = 'anivora_dismissed_broadcast_ids_v1';
const BROADCAST_HIDDEN_AT_KEY = 'anivora_broadcast_hidden_at_v1';
const BROADCAST_QUEUE_CACHE_KEY = 'anivora_broadcast_queue_v1';
const BROADCAST_QUEUE_EVENT = 'anivora-broadcast-queue-updated';
const BROADCAST_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export interface QueuedBroadcastAlert {
  id: string;
  broadcastId: string;
  title: string;
  message: string;
  tone: 'crimson' | 'emerald' | 'amber' | 'sky';
  ctaLabel: string;
  ctaUrl: string;
  createdAtMs: number;
  createdAt: string;
}

export function createCanonicalBroadcastId(nowMs: number = Date.now()): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `bc_${nowMs}_${rand}`;
}

function readStoredIdList(storage: Storage | undefined, key: string): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

function writeStoredIdList(storage: Storage | undefined, key: string, nextId: string, cap = 120): void {
  const clean = String(nextId || '').trim();
  if (!storage || !clean) return;
  try {
    const existing = readStoredIdList(storage, key).filter((item) => item !== clean);
    existing.push(clean);
    const trimmed = existing.slice(-cap);
    storage.setItem(key, JSON.stringify(trimmed));
  } catch {
    // ignore storage errors
  }
}

function readDispatchedNotifSet(): Set<string> {
  if (typeof window === 'undefined') return dispatchedSystemNotifIds;
  for (const id of readStoredIdList(window.sessionStorage, DISPATCHED_NOTIF_SESSION_KEY)) {
    dispatchedSystemNotifIds.add(id);
  }
  for (const id of readStoredIdList(window.localStorage, SHADE_SEEN_BROADCASTS_KEY)) {
    dispatchedSystemNotifIds.add(id);
  }
  return dispatchedSystemNotifIds;
}

export function markSystemNotificationDispatched(id?: string | null): void {
  const clean = String(id || '').trim();
  if (!clean) return;
  const set = readDispatchedNotifSet();
  set.add(clean);
  if (set.size > 160) {
    const trimmed = Array.from(set).slice(-120);
    set.clear();
    trimmed.forEach((k) => set.add(k));
  }
  if (typeof window !== 'undefined') {
    writeStoredIdList(window.sessionStorage, DISPATCHED_NOTIF_SESSION_KEY, clean, 120);
    writeStoredIdList(window.localStorage, SHADE_SEEN_BROADCASTS_KEY, clean, 120);
  }
}

function hasSystemNotificationBeenDispatched(id?: string | null): boolean {
  const clean = String(id || '').trim();
  if (!clean) return false;
  return readDispatchedNotifSet().has(clean);
}

export function isBroadcastBannerDismissed(idOrKey?: string | null): boolean {
  const clean = String(idOrKey || '').trim();
  if (!clean || typeof window === 'undefined') return false;
  return readStoredIdList(window.localStorage, DISMISSED_BROADCAST_IDS_KEY).includes(clean);
}

export function markBroadcastBannerDismissed(idOrKey?: string | null): void {
  const clean = String(idOrKey || '').trim();
  if (!clean || typeof window === 'undefined') return;
  writeStoredIdList(window.localStorage, DISMISSED_BROADCAST_IDS_KEY, clean, 120);
  window.dispatchEvent(new CustomEvent(BROADCAST_QUEUE_EVENT));
}

export function readAdminBroadcastHiddenAt(): number {
  if (typeof window === 'undefined') return 0;
  try {
    return Number(localStorage.getItem(BROADCAST_HIDDEN_AT_KEY) || 0) || 0;
  } catch {
    return 0;
  }
}

export function recordAdminBroadcastHiddenAt(ts: number): void {
  if (typeof window === 'undefined') return;
  const clean = Number(ts) || 0;
  if (clean <= 0) return;
  try {
    const current = readAdminBroadcastHiddenAt();
    if (clean > current) {
      localStorage.setItem(BROADCAST_HIDDEN_AT_KEY, String(clean));
      window.dispatchEvent(new CustomEvent(BROADCAST_QUEUE_EVENT));
    }
  } catch {
    // ignore storage errors
  }
}

function readQueuedBroadcastsCache(): QueuedBroadcastAlert[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(BROADCAST_QUEUE_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const cutoff = Date.now() - BROADCAST_RETENTION_MS;
    return parsed.filter(
      (b: any) =>
        b &&
        typeof b.broadcastId === 'string' &&
        typeof b.message === 'string' &&
        Number(b.createdAtMs) >= cutoff
    );
  } catch {
    return [];
  }
}

export function enqueueBroadcastAlert(alert: QueuedBroadcastAlert): void {
  if (typeof window === 'undefined' || !alert?.broadcastId || !alert?.message?.trim()) return;
  try {
    const cutoff = Date.now() - BROADCAST_RETENTION_MS;
    const existing = readQueuedBroadcastsCache().filter(
      (item) => item.broadcastId !== alert.broadcastId && item.createdAtMs >= cutoff
    );
    const next = [alert, ...existing]
      .sort((a, b) => b.createdAtMs - a.createdAtMs)
      .slice(0, 30);
    localStorage.setItem(BROADCAST_QUEUE_CACHE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(BROADCAST_QUEUE_EVENT, { detail: next }));
  } catch {
    // ignore storage errors
  }
}

function canDeliverOutsideShadeSilently(): boolean {
  if (typeof window === 'undefined') return false;
  const hasNative = Boolean(
    (window as unknown as { AniVoraNative?: { showLocalNotification?: unknown } }).AniVoraNative
      ?.showLocalNotification
  );
  if (hasNative) return true;
  return 'Notification' in window && Notification.permission === 'granted';
}

function pickPendingUnseenQueuedBroadcasts(): QueuedBroadcastAlert[] {
  const hiddenAt = readAdminBroadcastHiddenAt();
  const cutoff = Date.now() - BROADCAST_RETENTION_MS;
  return readQueuedBroadcastsCache()
    .filter(
      (item) =>
        item.createdAtMs >= cutoff &&
        item.createdAtMs > hiddenAt &&
        !hasSystemNotificationBeenDispatched(item.broadcastId) &&
        !isBroadcastBannerDismissed(item.broadcastId) &&
        !isBroadcastBannerDismissed(`${item.createdAtMs}:${item.title}:${item.message}`)
    )
    .sort((a, b) => b.createdAtMs - a.createdAtMs);
}

export async function flushPendingQueuedBroadcastsToShade(): Promise<void> {
  if (!canDeliverOutsideShadeSilently()) return;
  const pending = pickPendingUnseenQueuedBroadcasts();
  if (pending.length === 0) return;

  const newest = pending[0];
  const res = await showSystemNotificationBanner(newest.title, newest.message, newest.broadcastId, {
    broadcastId: newest.broadcastId,
    url: newest.ctaUrl || undefined,
    actionUrl: newest.ctaUrl || undefined,
    textOnly: true,
  });

  if (res.delivered) {
    for (let i = 1; i < pending.length; i += 1) {
      markSystemNotificationDispatched(pending[i].broadcastId);
    }
  }
}

export function normalizeTelegramBroadcastUrl(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (/^tg:\/\//i.test(trimmed)) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^@[a-zA-Z0-9_]{3,}$/.test(trimmed)) {
    return `https://t.me/${trimmed.slice(1)}`;
  }
  if (/^(?:www\.)?(?:t\.me|telegram\.me|telegram\.dog)\//i.test(trimmed)) {
    return `https://${trimmed.replace(/^www\./i, '')}`;
  }
  return '';
}

export function openExternalTelegramLink(rawUrl?: string | null): boolean {
  if (typeof window === 'undefined') return false;
  const trimmedRaw = String(rawUrl || '').trim();
  const safeUrl = /^tg:\/\//i.test(trimmedRaw)
    ? trimmedRaw.slice(0, 500)
    : normalizeTelegramBroadcastUrl(trimmedRaw);
  if (!safeUrl) return false;

  // 1. Native Android / Capacitor bridge (launches Telegram app or external browser outside the APK immediately)
  try {
    const winAny = window as unknown as {
      AniVoraNative?: { openExternalUrl?: (url: string) => boolean | void };
      Android?: { openExternalUrl?: (url: string) => void; openUrl?: (url: string) => void };
      AndroidBridge?: { openExternalUrl?: (url: string) => void };
      Capacitor?: {
        Plugins?: {
          Browser?: { open?: (opts: { url: string; windowName?: string }) => Promise<void> };
        };
      };
    };
    if (typeof winAny.AniVoraNative?.openExternalUrl === 'function') {
      const opened = winAny.AniVoraNative.openExternalUrl(safeUrl);
      if (opened !== false) return true;
    }
    if (typeof winAny.Capacitor?.Plugins?.Browser?.open === 'function' && /^https?:\/\//i.test(safeUrl)) {
      void winAny.Capacitor.Plugins.Browser.open({ url: safeUrl }).catch(() => {});
      return true;
    }
    if (typeof winAny.Android?.openExternalUrl === 'function') {
      winAny.Android.openExternalUrl(safeUrl);
      return true;
    }
    if (typeof winAny.Android?.openUrl === 'function') {
      winAny.Android.openUrl(safeUrl);
      return true;
    }
    if (typeof winAny.AndroidBridge?.openExternalUrl === 'function') {
      winAny.AndroidBridge.openExternalUrl(safeUrl);
      return true;
    }
  } catch {
    // Fall through to standard external tab open
  }

  // 2. Direct external open without blocking or hijacking the app frame
  try {
    const opened = window.open(safeUrl, '_blank', 'noopener,noreferrer');
    if (opened) {
      return true;
    }
  } catch {
    // Fall through to anchor click fallback
  }

  // 3. Synthetic anchor click fallback (reliable across WebViews and pop-up constrained browsers)
  try {
    const a = document.createElement('a');
    a.href = safeUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    return true;
  } catch {
    return false;
  }
}

export function handleNotificationNavigation(payload?: {
  url?: string;
  itemId?: string;
  actionUrl?: string;
  animeId?: string;
  mediaTitle?: string;
  autoPlay?: boolean;
}) {
  if (typeof window === 'undefined' || !payload) return;
  const resolvedItemId = payload.itemId || payload.animeId;
  const resolvedActionUrl = payload.url || payload.actionUrl;
  const { mediaTitle } = payload;

  // If external Telegram or external URL without media itemId, open directly in external tab/app
  if (
    !resolvedItemId &&
    !mediaTitle &&
    resolvedActionUrl &&
    (/^(?:https?:|tg:)\/\//i.test(resolvedActionUrl) || /^(?:t\.me|telegram\.me)\//i.test(resolvedActionUrl)) &&
    !resolvedActionUrl.includes(window.location.origin)
  ) {
    openExternalTelegramLink(resolvedActionUrl);
    return;
  }

  if (resolvedItemId || mediaTitle) {
    window.dispatchEvent(
      new CustomEvent('anivora-open-media', {
        detail: {
          itemId: resolvedItemId,
          animeId: resolvedItemId,
          mediaTitle,
          actionUrl: resolvedActionUrl,
          url: resolvedActionUrl,
          autoPlay: payload.autoPlay !== false,
        },
      })
    );
    return;
  }

  if (resolvedActionUrl) {
    if (resolvedActionUrl.includes('openMedia=')) {
      try {
        const parsedUrl = new URL(resolvedActionUrl, window.location.origin);
        const mediaId = parsedUrl.searchParams.get('openMedia');
        if (mediaId) {
          window.dispatchEvent(
            new CustomEvent('anivora-open-media', {
              detail: {
                itemId: mediaId,
                animeId: mediaId,
                autoPlay: true,
              },
            })
          );
          return;
        }
      } catch {
        // ignore URL parse error
      }
    }

    if (
      (/^(?:https?:|tg:)\/\//i.test(resolvedActionUrl) || /^(?:t\.me|telegram\.me)\//i.test(resolvedActionUrl)) &&
      !resolvedActionUrl.includes(window.location.origin)
    ) {
      openExternalTelegramLink(resolvedActionUrl);
    } else if (resolvedActionUrl.startsWith('/')) {
      window.history.pushState(null, '', resolvedActionUrl);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }
  }
}

async function dispatchOutsideAppSystemNotification(
  title: string,
  options: RichNotificationOptions,
  notifData: {
    broadcastId?: string;
    url?: string;
    itemId?: string;
    actionUrl?: string;
    animeId?: string;
    mediaTitle?: string;
    posterUrl?: string;
    image?: string;
    imageUrl?: string;
    autoPlay?: boolean;
    textOnly?: boolean;
  }
): Promise<SystemNotificationResult> {
  if (typeof window === 'undefined') {
    return { delivered: false, channel: 'unsupported' };
  }

  const resolvedUrl = String(notifData.url || notifData.actionUrl || '').trim();
  const hasExternalUrl =
    /^(?:https?:|tg:)\/\//i.test(resolvedUrl) && !resolvedUrl.includes(window.location.origin);

  // 1. Prefer Service Worker registration.showNotification(...) for Android & Desktop OS top notification shade
  if ('serviceWorker' in navigator) {
    try {
      const registration = await ensureServiceWorkerReady(3000);
      if (registration && registration.active && typeof registration.showNotification === 'function') {
        const supportsActions =
          typeof Notification !== 'undefined' && 'maxActions' in Notification;
        const swOptions: RichNotificationOptions =
          hasExternalUrl && supportsActions
            ? {
                ...options,
                actions: [{ action: 'open-link', title: 'Open Link' }],
              }
            : options;
        try {
          await registration.showNotification(title, swOptions);
          return { delivered: true, channel: 'service-worker' };
        } catch {
          if (swOptions.actions) {
            await registration.showNotification(title, options);
            return { delivered: true, channel: 'service-worker' };
          }
        }
      }
      if (navigator.serviceWorker.controller) {
        navigator.serviceWorker.controller.postMessage({
          type: 'ANIVORA_SHOW_NOTIFICATION',
          payload: {
            title,
            body: options.body,
            icon: options.icon,
            badge: options.badge,
            ...(notifData.textOnly ? {} : { image: options.image }),
            tag: options.tag,
            textOnly: Boolean(notifData.textOnly),
            data: notifData,
          },
        });
        return { delivered: true, channel: 'service-worker' };
      }
    } catch {
      // Fall through cleanly to Web Notification constructor fallback
    }
  }

  // 2. Clean fallback to standard OS/Browser Web Notification API
  if ('Notification' in window) {
    try {
      const { actions: _omitActions, ...webOptions } = options;
      const nativeNotif = new Notification(title, webOptions);
      nativeNotif.onclick = () => {
        try {
          window.focus();
        } catch {
          // ignore focus restriction
        }
        handleNotificationNavigation(notifData);
        nativeNotif.close();
      };
      return { delivered: true, channel: 'web-notification' };
    } catch {
      return { delivered: false, channel: 'unsupported' };
    }
  }

  return { delivered: false, channel: 'unsupported' };
}

export async function showSystemNotificationBanner(
  title: string,
  body: string,
  tag?: string,
  extraData?: {
    broadcastId?: string;
    url?: string;
    itemId?: string;
    actionUrl?: string;
    animeId?: string;
    mediaTitle?: string;
    posterUrl?: string;
    image?: string;
    imageUrl?: string;
    icon?: string;
    textOnly?: boolean;
  }
): Promise<SystemNotificationResult> {
  const canonicalId = String(extraData?.broadcastId || tag || '').trim();
  const normalizedTag = String(canonicalId || `${title}:${body}`).trim();
  const now = Date.now();
  if (
    (canonicalId &&
      (hasSystemNotificationBeenDispatched(canonicalId) ||
        inFlightSystemNotifIds.has(canonicalId))) ||
    (lastShownTag && lastShownTag.tag === normalizedTag && now - lastShownTag.ts < 2500)
  ) {
    return { delivered: true, channel: 'service-worker' };
  }
  lastShownTag = { tag: normalizedTag, ts: now };
  if (canonicalId) {
    inFlightSystemNotifIds.add(canonicalId);
  }

  try {
    const isTextOnly = Boolean(extraData?.textOnly);
    const requestedItemId = extraData?.itemId || extraData?.animeId || '';
    const resolvedItemId = requestedItemId || '';
    const resolvedMediaTitle = extraData?.mediaTitle || '';
    const resolvedUrl =
      extraData?.url ||
      extraData?.actionUrl ||
      (resolvedItemId ? `/?openMedia=${encodeURIComponent(resolvedItemId)}&autoPlay=1` : '/');

    const resolvedImage = isTextOnly
      ? undefined
      : extraData?.image?.trim() ||
        extraData?.posterUrl?.trim() ||
        extraData?.imageUrl?.trim() ||
        undefined;

    const effectiveLogo = getEffectiveNotificationLogoUrl();
    const resolvedIcon = isTextOnly
      ? effectiveLogo || ANIVORA_LOGO_URL
      : extraData?.icon?.trim() || resolvedImage || effectiveLogo || ANIVORA_LOGO_URL;

    const notifData = {
      ...(canonicalId ? { broadcastId: canonicalId } : {}),
      url: resolvedUrl,
      itemId: resolvedItemId,
      actionUrl: resolvedUrl,
      animeId: resolvedItemId,
      mediaTitle: resolvedMediaTitle,
      ...(isTextOnly
        ? { textOnly: true }
        : {
            posterUrl: resolvedImage,
            image: resolvedImage,
            imageUrl: resolvedImage,
          }),
      autoPlay: Boolean(resolvedItemId),
    };

    let deliveredNativeAndroid = false;

    if (typeof window !== 'undefined') {
      // Trigger Native Android Notification Bar & Lock Screen Notification outside the app when wrapped in APK/WebView
      try {
        const winAny = window as unknown as {
          AniVoraNative?: {
            showLocalNotification?: (
              t: string,
              b: string,
              imageUrl?: string,
              actionUrl?: string,
              mediaId?: string,
              mediaTitle?: string
            ) => boolean;
            postSystemNotification?: (t: string, b: string, imageUrl?: string) => boolean;
          };
          Android?: {
            showNotification?: (
              t: string,
              b: string,
              imageUrl?: string,
              actionUrl?: string,
              mediaId?: string,
              mediaTitle?: string
            ) => void;
            showLocalNotification?: (
              t: string,
              b: string,
              imageUrl?: string,
              actionUrl?: string,
              mediaId?: string,
              mediaTitle?: string
            ) => void;
          };
          AndroidBridge?: {
            showNotification?: (
              t: string,
              b: string,
              imageUrl?: string,
              actionUrl?: string,
              mediaId?: string,
              mediaTitle?: string
            ) => void;
          };
        };
        const absoluteImage = isTextOnly
          ? ''
          : resolvedImage && resolvedImage.startsWith('/')
          ? `${window.location.origin}${resolvedImage}`
          : resolvedImage || '';

        const resolvedMediaId = resolvedItemId || '';
        const nativeActionUrl =
          resolvedUrl ||
          (resolvedMediaId ? `/?openMedia=${encodeURIComponent(resolvedMediaId)}&autoPlay=1` : '');

        if (winAny.AniVoraNative && typeof winAny.AniVoraNative.showLocalNotification === 'function') {
          try {
            winAny.AniVoraNative.showLocalNotification(
              title,
              body,
              absoluteImage,
              nativeActionUrl,
              resolvedMediaId,
              resolvedMediaTitle
            );
          } catch {
            try {
              winAny.AniVoraNative.showLocalNotification(title, body, absoluteImage, nativeActionUrl);
            } catch {
              try {
                winAny.AniVoraNative.showLocalNotification(title, body, absoluteImage);
              } catch {
                winAny.AniVoraNative.showLocalNotification(title, body);
              }
            }
          }
          deliveredNativeAndroid = true;
        } else if (winAny.AniVoraNative && typeof winAny.AniVoraNative.postSystemNotification === 'function') {
          winAny.AniVoraNative.postSystemNotification(title, body, absoluteImage);
          deliveredNativeAndroid = true;
        } else if (winAny.Android && typeof winAny.Android.showNotification === 'function') {
          try {
            (winAny.Android as any).showNotification(
              title,
              body,
              absoluteImage,
              nativeActionUrl,
              resolvedMediaId,
              resolvedMediaTitle
            );
          } catch {
            winAny.Android.showNotification(title, body, absoluteImage);
          }
          deliveredNativeAndroid = true;
        } else if (winAny.Android && typeof winAny.Android.showLocalNotification === 'function') {
          try {
            (winAny.Android as any).showLocalNotification(
              title,
              body,
              absoluteImage,
              nativeActionUrl,
              resolvedMediaId,
              resolvedMediaTitle
            );
          } catch {
            winAny.Android.showLocalNotification(title, body, absoluteImage);
          }
          deliveredNativeAndroid = true;
        } else if (winAny.AndroidBridge && typeof winAny.AndroidBridge.showNotification === 'function') {
          try {
            (winAny.AndroidBridge as any).showNotification(
              title,
              body,
              absoluteImage,
              nativeActionUrl,
              resolvedMediaId,
              resolvedMediaTitle
            );
          } catch {
            winAny.AndroidBridge.showNotification(title, body, absoluteImage);
          }
          deliveredNativeAndroid = true;
        }
      } catch {
        // Non-fatal on web browsers
      }
    }

    if (deliveredNativeAndroid) {
      if (canonicalId) {
        markSystemNotificationDispatched(canonicalId);
      }
      return { delivered: true, channel: 'native-android' };
    }

    if (typeof window === 'undefined' || !('Notification' in window)) {
      return { delivered: false, channel: 'unsupported' };
    }

    const notifTag = resolvedItemId
      ? `anivora-media-${resolvedItemId}`
      : canonicalId
      ? `anivora-broadcast-${canonicalId}`
      : `anivora-alert-${Date.now()}`;

    const options: RichNotificationOptions = {
      body,
      icon: resolvedIcon,
      badge: ANIVORA_LOGO_URL,
      ...(isTextOnly ? {} : { image: resolvedImage }),
      vibrate: [250, 100, 250],
      tag: notifTag,
      renotify: true,
      requireInteraction: false,
      data: notifData,
    };

    if (Notification.permission === 'granted') {
      const result = await dispatchOutsideAppSystemNotification(title, options, notifData);
      if (result.delivered && canonicalId) {
        markSystemNotificationDispatched(canonicalId);
      }
      return result;
    }

    if (Notification.permission === 'denied') {
      return { delivered: false, channel: 'blocked' };
    }

    const perm = await requestNotificationPermission();
    if (perm === 'granted') {
      const result = await dispatchOutsideAppSystemNotification(title, options, notifData);
      if (result.delivered && canonicalId) {
        markSystemNotificationDispatched(canonicalId);
      }
      return result;
    }

    return {
      delivered: false,
      channel: perm === 'denied' ? 'blocked' : 'permission-needed',
    };
  } finally {
    if (canonicalId) {
      inFlightSystemNotifIds.delete(canonicalId);
    }
  }
}

export function triggerBrowserPush(notifData: AppNotificationPayload) {
  const formattedTitle = notifData.title || 'AniVora';
  const rawImg =
    notifData.posterUrl || notifData.image || notifData.imageUrl || notifData.icon;
  const isTextOnly = Boolean(
    notifData.textOnly ||
      (!notifData.isAutoPilot && !isRenderableNotificationImageUrl(rawImg))
  );
  const resolvedImg = isTextOnly ? undefined : rawImg;
  const canonicalId = (notifData as { broadcastId?: string }).broadcastId || notifData.id;
  void showSystemNotificationBanner(formattedTitle, notifData.message, canonicalId, {
    broadcastId: canonicalId,
    url: notifData.url || notifData.actionUrl,
    itemId: notifData.itemId || notifData.animeId,
    actionUrl: notifData.actionUrl || notifData.url,
    animeId: notifData.animeId || notifData.itemId,
    mediaTitle: notifData.mediaTitle,
    posterUrl: resolvedImg,
    image: resolvedImg,
    imageUrl: resolvedImg,
    icon: isTextOnly ? undefined : notifData.icon,
    textOnly: isTextOnly,
  });
}

// Request browser or Android APK runtime notification permission and ensure Service Worker is registered & ready
export async function requestNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (typeof window === 'undefined') return 'unsupported';

  // 1. Trigger Native Android 13+ (API 33+) runtime POST_NOTIFICATIONS bridge if inside APK
  try {
    const nativeBridge = (window as unknown as {
      AniVoraNative?: { requestNotificationPermission?: () => boolean };
    }).AniVoraNative;
    if (nativeBridge && typeof nativeBridge.requestNotificationPermission === 'function') {
      const granted = nativeBridge.requestNotificationPermission();
      if (granted) {
        try {
          localStorage.setItem('anivora_apk_notif_granted', 'true');
        } catch {
          // ignore
        }
        return 'granted';
      }
    }
  } catch {
    // ignore native bridge error
  }

  // 2. Standard Web Notification API
  if ('Notification' in window) {
    try {
      void ensureServiceWorkerReady();
      const permission = await Notification.requestPermission();
      if (permission === 'granted') {
        try {
          localStorage.setItem('anivora_apk_notif_granted', 'true');
        } catch {
          // ignore
        }
        syncAutoPilotWithServiceWorker(loadAutoPilotConfig());
        void syncFcmPushSubscription();
        void ensureServiceWorkerReady(1200).then(() => flushPendingQueuedBroadcastsToShade());
      }
      return permission;
    } catch {
      // Fallback for Android Capacitor WebView
    }
  }

  // 3. Capacitor Android APK fallback (AndroidManifest POST_NOTIFICATIONS + MainActivity runtime prompt)
  try {
    const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
    const isAndroidWebView = Boolean(
      cap?.isNativePlatform?.() || /Android|wv\)/i.test(navigator.userAgent || '')
    );
    if (isAndroidWebView) {
      localStorage.setItem('anivora_apk_notif_granted', 'true');
      return 'granted';
    }
  } catch {
    // ignore
  }

  return 'unsupported';
}

function isRenderableNotificationImageUrl(val?: string): boolean {
  if (!val) return false;
  const trimmed = val.trim();
  return (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('data:image/')
  );
}

function enrichNotificationWithPoster(item: AppNotificationPayload): AppNotificationPayload {
  if (item.textOnly) {
    return {
      ...item,
      textOnly: true,
      posterUrl: undefined,
      image: undefined,
      imageUrl: undefined,
      icon: undefined,
    };
  }
  const existingPoster = (
    item.posterUrl ||
    item.image ||
    item.imageUrl ||
    item.icon ||
    ''
  ).trim();
  if (isRenderableNotificationImageUrl(existingPoster)) {
    return {
      ...item,
      posterUrl: existingPoster,
      image: existingPoster,
      imageUrl: existingPoster,
      itemId: item.itemId || item.animeId,
      animeId: item.animeId || item.itemId,
    };
  }
  // Custom/manual notifications without an explicit media item or image stay clean text-only
  if (!item.isAutoPilot && !item.itemId && !item.animeId) {
    return {
      ...item,
      textOnly: true,
      posterUrl: undefined,
      image: undefined,
      imageUrl: undefined,
      icon: undefined,
    };
  }
  const candidate = pickFeaturedVaultItemForNotification(item.itemId || item.animeId);
  if (!candidate) return item;
  return {
    ...item,
    posterUrl: candidate.posterUrl,
    image: candidate.posterUrl,
    imageUrl: candidate.posterUrl,
    itemId: item.itemId || item.animeId || candidate.id,
    animeId: item.animeId || item.itemId || candidate.id,
    mediaTitle: item.mediaTitle || candidate.title,
  };
}

export function useAppNotifications(): AppNotificationPayload | null {
  const [latestNotification, setLatestNotification] = useState<AppNotificationPayload | null>(null);
  const initialSnapshotHandled = useRef(false);

  useEffect(() => {
    void ensureServiceWorkerReady().then(() => {
      if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
        syncAutoPilotWithServiceWorker(loadAutoPilotConfig());
        void syncFcmPushSubscription();
      }
    });

    // Automatically request outside-the-app system notification permission on first user interaction
    // (or immediately if running inside an Android APK/WebView with native bridge)
    let permissionListenerAttached = false;
    const handleFirstUserGestureForPush = () => {
      if (permissionListenerAttached) {
        window.removeEventListener('pointerdown', handleFirstUserGestureForPush);
        window.removeEventListener('touchstart', handleFirstUserGestureForPush);
        window.removeEventListener('click', handleFirstUserGestureForPush);
        window.removeEventListener('keydown', handleFirstUserGestureForPush);
        permissionListenerAttached = false;
      }
      void requestNotificationPermission();
    };

    if (typeof window !== 'undefined') {
      const hasNativeBridge = Boolean(
        (window as unknown as { AniVoraNative?: { requestNotificationPermission?: () => boolean } })
          .AniVoraNative?.requestNotificationPermission
      );
      if (hasNativeBridge) {
        void requestNotificationPermission();
      } else if ('Notification' in window && Notification.permission === 'default') {
        permissionListenerAttached = true;
        window.addEventListener('pointerdown', handleFirstUserGestureForPush, { once: true, passive: true });
        window.addEventListener('touchstart', handleFirstUserGestureForPush, { once: true, passive: true });
        window.addEventListener('click', handleFirstUserGestureForPush, { once: true, passive: true });
        window.addEventListener('keydown', handleFirstUserGestureForPush, { once: true, passive: true });
      }
    }

    // Check if native Android bridge has a pending notification payload from cold start or wake
    let nativeCheckTimer: ReturnType<typeof setTimeout> | null = null;
    const checkNativeStartupNotification = () => {
      try {
        const winAny = window as unknown as {
          AniVoraNative?: { getPendingNotificationPayload?: () => string };
        };
        const payloadStr = winAny.AniVoraNative?.getPendingNotificationPayload?.();
        if (payloadStr) {
          const parsed = JSON.parse(payloadStr);
          if (parsed && (parsed.mediaId || parsed.actionUrl)) {
            handleNotificationNavigation({
              itemId: parsed.mediaId,
              animeId: parsed.mediaId,
              actionUrl: parsed.actionUrl,
              url: parsed.actionUrl,
              mediaTitle: parsed.mediaTitle,
              autoPlay: true,
            });
          }
        }
      } catch {
        // ignore native bridge check error
      }
    };
    checkNativeStartupNotification();
    nativeCheckTimer = setTimeout(checkNativeStartupNotification, 1200);

    // Wire Firebase Cloud Messaging (FCM) foreground messages to outside-the-app system notifications
    let fcmUnsubscribe: (() => void) | null = null;
    void isFcmSupported()
      .then((supported) => {
        if (!supported) return;
        const messaging = getMessaging(firebaseApp);
        fcmUnsubscribe = onMessage(messaging, (payload) => {
          const rawNotif = payload.notification || {};
          const rawData = (payload.data || {}) as Record<string, string>;
          const canonicalBroadcastId = String(rawData.broadcastId || '').trim();
          const notifItem = enrichNotificationWithPoster({
            id: canonicalBroadcastId || payload.messageId || `fcm-${Date.now()}`,
            title: rawNotif.title || rawData.title || 'AniVora Streaming Alert',
            message: rawNotif.body || rawData.message || rawData.body || 'New drop available on AniVora!',
            target: 'all',
            sender: 'FCM Push',
            createdAt: new Date().toISOString(),
            actionUrl: rawData.actionUrl || rawData.url || undefined,
            url: rawData.url || rawData.actionUrl || undefined,
            animeId: rawData.animeId || rawData.itemId || undefined,
            itemId: rawData.itemId || rawData.animeId || undefined,
            mediaTitle: rawData.mediaTitle || undefined,
            posterUrl: rawNotif.image || rawData.posterUrl || rawData.image || rawData.imageUrl || undefined,
            image: rawNotif.image || rawData.image || rawData.posterUrl || undefined,
            icon: rawNotif.icon || rawData.icon || undefined,
            textOnly: rawData.textOnly === 'true' || undefined,
          });
          if (canonicalBroadcastId) {
            (notifItem as AppNotificationPayload & { broadcastId?: string }).broadcastId =
              canonicalBroadcastId;
          }
          setLatestNotification(notifItem);
          triggerBrowserPush(notifItem);
        });
      })
      .catch(() => {
        // Ignore environments without FCM PushManager support
      });

    const canTriggerShadeSilently = () => canDeliverOutsideShadeSilently();

    const isAdminPushBroadcastDoc = (raw: Record<string, any>): boolean => {
      if (!raw || raw.isAutoPilot) return false;
      return Boolean(
        raw.sender === 'Admin' ||
          raw.deliveryMode === 'system_shade_and_banner' ||
          raw.topic === BROADCAST_PUSH_TOPIC ||
          raw.broadcastId
      );
    };

    const processAdminBroadcastCandidate = (
      docId: string,
      raw: Record<string, any>,
      allowShadeTrigger: boolean
    ): QueuedBroadcastAlert | null => {
      const msgText = String(raw.message || '').trim();
      if (!msgText || !isAdminPushBroadcastDoc(raw)) return null;
      const broadcastId = String(raw.broadcastId || docId || '').trim();
      if (!broadcastId) return null;
      const createdAtIso = normalizeNotifTimestamp(raw.createdAtIso || raw.createdAt);
      const createdAtMs =
        Number(raw.createdAtMs) || new Date(createdAtIso).getTime() || Date.now();
      const hiddenAtMs = readAdminBroadcastHiddenAt();
      if (createdAtMs < Date.now() - BROADCAST_RETENTION_MS) return null;
      if (hiddenAtMs > 0 && createdAtMs <= hiddenAtMs) return null;

      const linkUrl = String(raw.actionUrl || raw.url || '').trim();
      const normalizedLink = linkUrl === '/' ? '' : normalizeTelegramBroadcastUrl(linkUrl) || linkUrl;
      const toneRaw = String(raw.tone || 'crimson').toLowerCase();
      const tone: QueuedBroadcastAlert['tone'] =
        toneRaw === 'emerald' || toneRaw === 'amber' || toneRaw === 'sky' ? toneRaw : 'crimson';

      const queued: QueuedBroadcastAlert = {
        id: broadcastId,
        broadcastId,
        title: String(raw.title || 'AniVora').trim() || 'AniVora',
        message: msgText,
        tone,
        ctaLabel: normalizedLink ? String(raw.ctaLabel || 'Open').trim() || 'Open' : '',
        ctaUrl: normalizedLink,
        createdAtMs,
        createdAt: createdAtIso,
      };
      enqueueBroadcastAlert(queued);

      if (
        allowShadeTrigger &&
        canTriggerShadeSilently() &&
        !hasSystemNotificationBeenDispatched(broadcastId) &&
        !isBroadcastBannerDismissed(broadcastId)
      ) {
        const notifData = enrichNotificationWithPoster({
          id: broadcastId,
          title: queued.title,
          message: queued.message,
          target: 'all',
          sender: 'Admin',
          createdAt: queued.createdAt,
          actionUrl: queued.ctaUrl || undefined,
          url: queued.ctaUrl || undefined,
          isAutoPilot: false,
          textOnly: true,
        });
        setLatestNotification(notifData);
        triggerBrowserPush(notifData);
      }

      return queued;
    };

    const syncServerBroadcastQueue = async (allowShadeTrigger: boolean) => {
      if (typeof window === 'undefined') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      try {
        const res = await fetch(resolveBackendApiUrl('/api/broadcasts/recent'), {
          cache: 'no-store',
        });
        if (!isValidJsonResponse(res)) return;
        const data = await res.json();
        if (typeof data?.hiddenAtMs === 'number' && data.hiddenAtMs > 0) {
          recordAdminBroadcastHiddenAt(data.hiddenAtMs);
        }
        const list = Array.isArray(data?.broadcasts) ? data.broadcasts : [];
        let firedNewest = false;
        const sorted = [...list].sort(
          (a: any, b: any) => (Number(b?.createdAtMs) || 0) - (Number(a?.createdAtMs) || 0)
        );
        for (const row of sorted) {
          const id = String(row?.broadcastId || row?.id || '').trim();
          if (!id) continue;
          const shouldFire = allowShadeTrigger && !firedNewest;
          const processed = processAdminBroadcastCandidate(id, row, shouldFire);
          if (processed) {
            if (shouldFire) firedNewest = true;
            else markSystemNotificationDispatched(id);
          }
        }
      } catch {
        // Non-blocking fallback when offline or static host
      }
    };

    void syncServerBroadcastQueue(true);

    const q = query(collection(db, 'notifications'), orderBy('createdAt', 'desc'), limit(10));

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const isInitial = !initialSnapshotHandled.current;
        initialSnapshotHandled.current = true;

        if (isInitial) {
          // Deliver queued broadcasts missed while user was offline/closed without spamming old alerts
          const adminDocs: Array<{ id: string; raw: Record<string, any>; ms: number }> = [];
          snapshot.docs.forEach((d) => {
            const raw = d.data() as Record<string, any>;
            if (isAdminPushBroadcastDoc(raw)) {
              const ms =
                Number(raw.createdAtMs) ||
                new Date(normalizeNotifTimestamp(raw.createdAtIso || raw.createdAt)).getTime() ||
                0;
              adminDocs.push({ id: d.id, raw, ms });
            }
          });
          adminDocs.sort((a, b) => b.ms - a.ms);
          adminDocs.forEach((entry, idx) => {
            const processed = processAdminBroadcastCandidate(entry.id, entry.raw, idx === 0);
            if (processed && idx > 0) {
              markSystemNotificationDispatched(processed.broadcastId);
            }
          });
          return;
        }

        snapshot.docChanges().forEach((change) => {
          if (change.type === 'added') {
            const raw = change.doc.data() as Record<string, any>;
            const canonicalId = String(raw.broadcastId || change.doc.id).trim();
            if (isAdminPushBroadcastDoc(raw)) {
              processAdminBroadcastCandidate(canonicalId, raw, true);
              return;
            }
            const notifData = enrichNotificationWithPoster({
              id: canonicalId,
              title: raw.title || 'New Update',
              message: raw.message || '',
              target: raw.target || 'all',
              sender: raw.sender || 'Admin',
              createdAt: normalizeNotifTimestamp(raw.createdAt),
              actionUrl: raw.actionUrl || raw.url || undefined,
              url: raw.url || raw.actionUrl || undefined,
              animeId: raw.animeId || raw.itemId || undefined,
              itemId: raw.itemId || raw.animeId || undefined,
              mediaTitle: raw.mediaTitle || undefined,
              posterUrl: raw.posterUrl || raw.image || raw.imageUrl || raw.icon || undefined,
              image: raw.image || raw.posterUrl || raw.imageUrl || raw.icon || undefined,
              imageUrl: raw.imageUrl || raw.image || raw.posterUrl || undefined,
              icon: raw.icon || undefined,
              isAutoPilot: Boolean(raw.isAutoPilot),
              textOnly: Boolean(raw.textOnly),
            });
            setLatestNotification(notifData);
            triggerBrowserPush(notifData);
          }
        });
      },
      () => {
        // Silent listener fallback
      }
    );

    const runBroadcastCatchup = (isNetworkOnlineEvent: boolean) => {
      if (!isNetworkOnlineEvent && typeof document !== 'undefined' && document.hidden) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

      void flushPendingQueuedBroadcastsToShade();
      void syncServerBroadcastQueue(true);
      void getDocs(q)
        .then((snap) => {
          const adminDocs: Array<{ id: string; raw: Record<string, any>; ms: number }> = [];
          snap.docs.forEach((d) => {
            const raw = d.data() as Record<string, any>;
            if (isAdminPushBroadcastDoc(raw)) {
              const ms =
                Number(raw.createdAtMs) ||
                new Date(normalizeNotifTimestamp(raw.createdAtIso || raw.createdAt)).getTime() ||
                0;
              adminDocs.push({ id: d.id, raw, ms });
            }
          });
          adminDocs.sort((a, b) => b.ms - a.ms);
          adminDocs.forEach((entry, idx) => {
            const processed = processAdminBroadcastCandidate(entry.id, entry.raw, idx === 0);
            if (processed && idx > 0) {
              markSystemNotificationDispatched(processed.broadcastId);
            }
          });
        })
        .catch(() => {});
    };

    const handleBackOnline = () => runBroadcastCatchup(true);
    const handleVisibilityResume = () => runBroadcastCatchup(false);
    window.addEventListener('online', handleBackOnline);
    document.addEventListener('visibilitychange', handleVisibilityResume);

    const handleLocalBroadcast = (e: Event) => {
      const customEvent = e as CustomEvent<AppNotificationPayload>;
      if (customEvent.detail) {
        const enriched = enrichNotificationWithPoster(customEvent.detail);
        setLatestNotification(enriched);
        triggerBrowserPush(enriched);
      }
    };

    const handleSwMessage = (event: MessageEvent) => {
      if (!event.data) return;
      if (event.data.type === 'ANIVORA_NOTIFICATION_CLICK') {
        handleNotificationNavigation(event.data.data);
      } else if (event.data.type === 'ANIVORA_AUTOPILOT_FIRED_BY_SW' && event.data.payload) {
        const swNotif = enrichNotificationWithPoster(event.data.payload as AppNotificationPayload);
        const cfg = loadAutoPilotConfig();
        const firedTs = Number(event.data.lastSentTimestamp) || Date.now();
        saveAutoPilotConfig({
          ...cfg,
          lastSentTimestamp: firedTs,
          lastFiredAt: new Date(firedTs).toISOString(),
          broadcastCount: (cfg.broadcastCount || 0) + 1,
        });
        try {
          const existingRaw = localStorage.getItem('anivora_notifications');
          const existing: AppNotificationPayload[] = existingRaw ? JSON.parse(existingRaw) : [];
          if (!existing.some((x) => x.id === swNotif.id)) {
            localStorage.setItem('anivora_notifications', JSON.stringify([swNotif, ...existing.slice(0, 49)]));
          }
        } catch {
          // ignore
        }
        setLatestNotification(swNotif);
        window.dispatchEvent(new CustomEvent('anivora-sw-notification-synced', { detail: swNotif }));
      }
    };

    const unsubAutoPilotRemote = onSnapshot(
      doc(db, 'app_settings', 'autopilot_config'),
      (snap) => {
        if (!snap.exists()) return;
        const data = snap.data() as Record<string, any>;
        const currentLocal = loadAutoPilotConfig();
        const remoteEnabled =
          typeof data.autoPilotEnabled === 'boolean'
            ? data.autoPilotEnabled
            : typeof data.enabled === 'boolean'
              ? data.enabled
              : currentLocal.enabled;
        const remoteIntervalMins =
          typeof data.intervalMinutes === 'number' && data.intervalMinutes >= 1
            ? data.intervalMinutes
            : currentLocal.intervalMinutes;
        const nextMerged: AutoPilotConfig = {
          ...currentLocal,
          enabled: remoteEnabled,
          autoPilotEnabled: remoteEnabled,
          intervalMinutes: remoteIntervalMins,
          intervalMs: remoteIntervalMins * 60 * 1000,
          includeTelegramAlerts:
            typeof data.includeTelegramAlerts === 'boolean'
              ? data.includeTelegramAlerts
              : currentLocal.includeTelegramAlerts,
          broadcastCount: Math.max(
            currentLocal.broadcastCount || 0,
            Number(data.broadcastCount) || 0
          ),
          lastSentTimestamp: Math.max(
            currentLocal.lastSentTimestamp || 0,
            Number(data.lastSentTimestamp) || 0
          ),
        };
        if (
          nextMerged.enabled !== currentLocal.enabled ||
          nextMerged.intervalMinutes !== currentLocal.intervalMinutes ||
          nextMerged.includeTelegramAlerts !== currentLocal.includeTelegramAlerts
        ) {
          try {
            localStorage.setItem(AUTOPILOT_STATE_KEY, JSON.stringify(nextMerged));
            localStorage.setItem(AUTOPILOT_CONFIG_KEY, JSON.stringify(nextMerged));
            window.dispatchEvent(
              new CustomEvent('anivora-autopilot-config-updated', { detail: nextMerged })
            );
            syncAutoPilotWithServiceWorker(nextMerged);
          } catch {
            // ignore storage errors
          }
        }
      },
      () => {
        // Silent listener fallback
      }
    );

    window.addEventListener('anivora-local-notification', handleLocalBroadcast);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleSwMessage);
    }

    return () => {
      if (nativeCheckTimer) {
        clearTimeout(nativeCheckTimer);
      }
      unsubscribe();
      unsubAutoPilotRemote();
      fcmUnsubscribe?.();
      if (permissionListenerAttached) {
        window.removeEventListener('pointerdown', handleFirstUserGestureForPush);
        window.removeEventListener('touchstart', handleFirstUserGestureForPush);
        window.removeEventListener('click', handleFirstUserGestureForPush);
        window.removeEventListener('keydown', handleFirstUserGestureForPush);
      }
      window.removeEventListener('online', handleBackOnline);
      document.removeEventListener('visibilitychange', handleVisibilityResume);
      window.removeEventListener('anivora-local-notification', handleLocalBroadcast);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleSwMessage);
      }
    };
  }, []);

  return latestNotification;
}

export function useNotificationsFeed(maxItems: number = 15): AppNotificationPayload[] {
  const [items, setItems] = useState<AppNotificationPayload[]>([]);

  useEffect(() => {
    const q = query(collection(db, 'notifications'), orderBy('createdAt', 'desc'), limit(maxItems));

    const loadWithLocalMerge = (remote: AppNotificationPayload[]) => {
      const merged = remote.map(enrichNotificationWithPoster);
      try {
        const localRaw = localStorage.getItem('anivora_notifications');
        if (localRaw) {
          const localList = JSON.parse(localRaw) as AppNotificationPayload[];
          for (const item of localList) {
            if (!merged.some((m) => m.id === item.id)) {
              merged.push(enrichNotificationWithPoster(item));
            }
          }
        }
      } catch {
        // ignore localStorage errors
      }
      merged.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
      setItems(merged.slice(0, maxItems));
    };

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const list: AppNotificationPayload[] = snapshot.docs.map((d) => {
          const raw = d.data() as Record<string, any>;
          return enrichNotificationWithPoster({
            id: raw.id || d.id,
            title: raw.title || '',
            message: raw.message || '',
            target: raw.target || 'all',
            sender: raw.sender || 'Admin',
            createdAt: normalizeNotifTimestamp(raw.createdAt),
            actionUrl: raw.actionUrl || raw.url || undefined,
            url: raw.url || raw.actionUrl || undefined,
            animeId: raw.animeId || raw.itemId || undefined,
            itemId: raw.itemId || raw.animeId || undefined,
            mediaTitle: raw.mediaTitle || undefined,
            posterUrl: raw.posterUrl || raw.image || raw.imageUrl || raw.icon || undefined,
            image: raw.image || raw.posterUrl || raw.imageUrl || raw.icon || undefined,
            imageUrl: raw.imageUrl || raw.image || raw.posterUrl || undefined,
            icon: raw.icon || undefined,
            isAutoPilot: Boolean(raw.isAutoPilot),
            textOnly: Boolean(raw.textOnly),
          });
        });
        loadWithLocalMerge(list);
      },
      () => {
        loadWithLocalMerge([]);
      }
    );

    const handleLocalUpdate = () => loadWithLocalMerge([]);
    window.addEventListener('anivora-local-notification', handleLocalUpdate);
    window.addEventListener('anivora-sw-notification-synced', handleLocalUpdate);

    return () => {
      unsubscribe();
      window.removeEventListener('anivora-local-notification', handleLocalUpdate);
      window.removeEventListener('anivora-sw-notification-synced', handleLocalUpdate);
    };
  }, [maxItems]);

  return items;
}

function pickNewestUnseenQueuedBroadcast(): QueuedBroadcastAlert | null {
  const hiddenAt = readAdminBroadcastHiddenAt();
  const cutoff = Date.now() - BROADCAST_RETENTION_MS;
  const list = readQueuedBroadcastsCache()
    .filter(
      (item) =>
        item.createdAtMs >= cutoff &&
        item.createdAtMs > hiddenAt &&
        !isBroadcastBannerDismissed(item.broadcastId) &&
        !isBroadcastBannerDismissed(`${item.createdAtMs}:${item.title}:${item.message}`)
    )
    .sort((a, b) => b.createdAtMs - a.createdAtMs);
  return list[0] || null;
}

export function useQueuedBroadcastAlerts(): {
  activeQueuedAlert: QueuedBroadcastAlert | null;
  dismissQueuedAlert: (idOrKey?: string | null, alsoMarkAllOlder?: boolean) => void;
} {
  const [activeQueuedAlert, setActiveQueuedAlert] = useState<QueuedBroadcastAlert | null>(() =>
    pickNewestUnseenQueuedBroadcast()
  );

  useEffect(() => {
    const refresh = () => {
      setActiveQueuedAlert(pickNewestUnseenQueuedBroadcast());
    };
    refresh();
    window.addEventListener(BROADCAST_QUEUE_EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(BROADCAST_QUEUE_EVENT, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  const dismissQueuedAlert = useCallback((idOrKey?: string | null, alsoMarkAllOlder: boolean = false) => {
    if (idOrKey) {
      markBroadcastBannerDismissed(idOrKey);
    }
    if (alsoMarkAllOlder) {
      for (const item of readQueuedBroadcastsCache()) {
        markBroadcastBannerDismissed(item.broadcastId);
      }
    }
    setActiveQueuedAlert(pickNewestUnseenQueuedBroadcast());
  }, []);

  return { activeQueuedAlert, dismissQueuedAlert };
}
