import {
  collection,
  doc,
  getDocFromServer,
  limit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
} from 'firebase/firestore';
import {
  auth,
  db,
  firebaseApiKey,
  isFirestoreQuotaError,
  isFirestoreUsersQuotaPaused,
  markFirestoreUsersQuotaExceeded,
} from '../firebase';
import { isCurrentUserVerifiedAdmin } from './adminAuthService';
import { readLocalGuestCache } from './guestTrackingService';
import { resolveBackendApiUrl } from '../utils/apiBaseUrl';

export const VISITOR_ID_STORAGE_KEY = 'anivora_visitor_id';
export const VISITOR_SESSION_ID_KEY = 'anivora_visitor_session_id';
export const VISITOR_JOINED_AT_KEY = 'anivora_visitor_joined_at';
export const ADMIN_RADAR_CHIME_KEY = 'anivora_admin_radar_chime';

const LIVE_SESSIONS_STORAGE_KEY = 'anivora_live_sessions_v2';
const TODAY_VISITORS_STORAGE_KEY = 'anivora_today_visitors_v3';
const PEAK_CONCURRENT_STORAGE_KEY = 'anivora_peak_concurrent_v3';
const PLAYBACK_TELEMETRY_STORAGE_KEY = 'anivora_playback_telemetry_v2';
const SYSTEM_HEALTH_HISTORY_KEY = 'anivora_system_health_history_v2';
const AUDIENCE_TREND_STORAGE_KEY = 'anivora_real_audience_buckets_v2';

export type VisitorDeviceType = 'Android Mobile' | 'iOS Mobile' | 'Desktop';
export type VisitorDeviceBadge = 'Android' | 'iOS' | 'PC';

export type VisitorActivityKind = 'watching' | 'searching' | 'viewing' | 'livetv' | 'browsing';

export interface ParsedVisitorActivity {
  activityType: VisitorActivityKind;
  title: string;
  episodeTag?: string;
  audioLang?: 'HI' | 'EN';
  serverLabel?: 'Server 1' | 'Server 2' | 'Server 3' | 'Server 4' | 'Server 5';
  rawScreen: string;
}

export interface LiveVisitorRecord {
  visitorId: string;
  sessionId?: string;
  deviceType: VisitorDeviceType;
  deviceBadge: VisitorDeviceBadge;
  platformLabel?: string;
  isCapacitorApk?: boolean;
  entryPage: string;
  joinedAt: number;
  lastSeen: number;
  activityType?: VisitorActivityKind;
  mediaTitle?: string;
  episodeTag?: string;
  audioLang?: 'HI' | 'EN';
  serverLabel?: 'Server 1' | 'Server 2' | 'Server 3' | 'Server 4' | 'Server 5';
}

export interface LiveRadarSnapshot {
  activeCount: number;
  watchingCount: number;
  browsingCount: number;
  visitorsToday: number;
  peakConcurrentToday: number;
  visitors: LiveVisitorRecord[];
  updatedAt: number;
}

export type HealthSpeedStatus = 'HEALTHY' | 'DEGRADED' | 'DOWN' | 'UNCHECKED';

export interface EndpointHealthResult {
  id: 'firestore' | 'auth' | 'tmdb' | 'livetv';
  name: string;
  targetLabel: string;
  status: HealthSpeedStatus;
  statusPill: 'HEALTHY' | 'DEGRADED' | 'DOWN' | 'NOT CHECKED';
  latencyMs: number | null;
  uptimePct: number | null;
  errorRatePct: number | null;
  checkedAt: number;
  detail: string;
  checksCount: number;
}

export interface SystemHealthSnapshot {
  overallStatus: HealthSpeedStatus;
  overallPill: 'RUNNING / HEALTHY' | 'DEGRADED' | 'DOWN' | 'NOT CHECKED';
  avgLatencyMs: number | null;
  overallUptimePct: number | null;
  overallErrorRatePct: number | null;
  endpoints: EndpointHealthResult[];
  checkedAt: number;
  isChecking: boolean;
}

export interface PlaybackCrashLogEntry {
  id: string;
  timestamp: number;
  severity: 'INFO' | 'WARN' | 'ERROR' | 'RECOVERED';
  code:
    | 'SERVER1_START'
    | 'SERVER2_START'
    | 'FAILOVER_2S'
    | 'MANUAL_ROTATE'
    | 'AUDIO_SWITCH'
    | 'STREAM_ERROR'
    | 'AUTH_ERROR'
    | 'UNLOCK_PASS'
    | 'UNLOCK_ERROR'
    | 'NETWORK_ERROR'
    | 'RUNTIME_CRASH';
  mediaId?: string;
  mediaTitle: string;
  episodeLabel: string;
  serverSlot: 'Server 1' | 'Server 2' | 'Server 3' | 'Server 4' | 'Server 5' | 'System';
  audioLang: 'HI' | 'EN';
  latencyMs?: number;
  message: string;
}

export interface TopWatchedTitleStat {
  mediaId: string;
  title: string;
  episodeTag: string;
  viewsCount: number;
  watchedMinutes: number;
  avgCompletionPct: number;
  audioLang: 'HI' | 'EN';
  serverSlot: 'Server 1' | 'Server 2' | 'Server 3' | 'Server 4' | 'Server 5';
  lastWatchedAt: number;
}

export interface PlaybackTelemetrySnapshot {
  server1SuccessCount: number;
  server2SuccessCount: number;
  failover1To2Count: number;
  manualSwitchCount: number;
  hiAudioCount: number;
  enAudioCount: number;
  avgStartupLatencyMs: number | null;
  streamErrorCount: number;
  authErrorCount: number;
  unlockErrorCount: number;
  unlockSuccessCount: number;
  totalOpsCount: number;
  errorRatePct: number | null;
  topWatchedTitles: TopWatchedTitleStat[];
  recentLogs: PlaybackCrashLogEntry[];
  trafficTrend: Array<{
    label: string;
    online: number;
    watching: number;
    browsing: number;
    failovers: number;
  }>;
  updatedAt: number;
}

const HEARTBEAT_INTERVAL_MS = 15_000; // Active session heartbeat interval (15s)
const ACTIVE_SESSION_TTL_MS = 55_000; // Strict 55s active heartbeat window

let currentEntryPage = 'Home Hub';
let lastBrowsingPage = 'Home Hub';
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let broadcastChannel: BroadcastChannel | null = null;
let runtimeErrorListenerAttached = false;

function getTodayDateKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getBroadcastChannel(): BroadcastChannel | null {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return null;
  if (!broadcastChannel) {
    try {
      broadcastChannel = new BroadcastChannel('anivora_live_visitor_radar');
    } catch {
      broadcastChannel = null;
    }
  }
  return broadcastChannel;
}

/**
 * Generates or reads a persistent short masked visitor ID (`USR-8492`) matching `firestore.rules`.
 */
export function getOrCreateVisitorId(): string {
  if (typeof window === 'undefined') return 'USR-1001';
  try {
    const existing = localStorage.getItem(VISITOR_ID_STORAGE_KEY);
    if (existing && /^USR-\d{4,6}$/.test(existing.trim())) {
      return existing.trim();
    }
    const randomNum = Math.floor(1000 + Math.random() * 9000);
    const nextId = `USR-${randomNum}`;
    localStorage.setItem(VISITOR_ID_STORAGE_KEY, nextId);
    return nextId;
  } catch {
    return `USR-${Math.floor(1000 + Math.random() * 9000)}`;
  }
}

export function getOrCreateSessionId(): string {
  if (typeof window === 'undefined') return 'SES-1001';
  try {
    const existing = sessionStorage.getItem(VISITOR_SESSION_ID_KEY);
    if (existing && existing.startsWith('SES-')) {
      return existing;
    }
    const next = `SES-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;
    sessionStorage.setItem(VISITOR_SESSION_ID_KEY, next);
    return next;
  } catch {
    return `SES-${Math.floor(1000 + Math.random() * 9000)}`;
  }
}

export function getOrCreateJoinedAt(): number {
  if (typeof window === 'undefined') return Date.now();
  try {
    const raw = sessionStorage.getItem(VISITOR_JOINED_AT_KEY);
    if (raw) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    const now = Date.now();
    sessionStorage.setItem(VISITOR_JOINED_AT_KEY, String(now));
    return now;
  } catch {
    return Date.now();
  }
}

export function detectVisitorDevice(): {
  deviceType: VisitorDeviceType;
  deviceBadge: VisitorDeviceBadge;
  platformLabel: string;
  isCapacitorApk: boolean;
} {
  if (typeof navigator === 'undefined') {
    return {
      deviceType: 'Desktop',
      deviceBadge: 'PC',
      platformLabel: 'Web Desktop',
      isCapacitorApk: false,
    };
  }
  const ua = navigator.userAgent || '';
  const isCapacitor =
    typeof window !== 'undefined' &&
    (Boolean((window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.()) ||
      window.location.protocol === 'capacitor:' ||
      /wv\)/i.test(ua));

  if (/android/i.test(ua)) {
    return {
      deviceType: 'Android Mobile',
      deviceBadge: 'Android',
      platformLabel: isCapacitor ? 'Android Capacitor APK' : 'Android Mobile Web',
      isCapacitorApk: isCapacitor,
    };
  }
  if (/iPad|iPhone|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
    return {
      deviceType: 'iOS Mobile',
      deviceBadge: 'iOS',
      platformLabel: isCapacitor ? 'iOS Native App' : 'iOS Safari / Web',
      isCapacitorApk: isCapacitor,
    };
  }
  return {
    deviceType: 'Desktop',
    deviceBadge: 'PC',
    platformLabel: 'Web Desktop',
    isCapacitorApk: false,
  };
}

export function mapDeviceBadge(deviceType?: string): VisitorDeviceBadge {
  const lower = String(deviceType || '').toLowerCase();
  if (lower.includes('android')) return 'Android';
  if (lower.includes('ios') || lower.includes('iphone') || lower.includes('ipad')) return 'iOS';
  return 'PC';
}

export function formatRelativeTimeAgo(timestampMs: number, nowMs: number = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec <= 5) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  return `${diffHr}h ago`;
}

/**
 * Parses `entryPage` (e.g. `Watching: Solo Leveling · S1·E1 · HI · Server 1`) into structured fields.
 */
export function parseVisitorActivityScreen(rawScreen?: string): ParsedVisitorActivity {
  const clean = String(rawScreen || 'Home Hub').trim() || 'Home Hub';
  const lower = clean.toLowerCase();

  if (lower.startsWith('watching:')) {
    const body = clean.slice('watching:'.length).trim();
    const parts = body.split('·').map((p) => p.trim()).filter(Boolean);
    const title = parts[0] || 'Live Stream';
    let episodeTag = 'S1·E1';
    let audioLang: 'HI' | 'EN' = 'HI';
    let serverLabel: 'Server 1' | 'Server 2' = 'Server 1';

    for (let i = 1; i < parts.length; i++) {
      const p = parts[i];
      const pUp = p.toUpperCase();
      if (/^S\d+/i.test(p) || /E\d+/i.test(p) || pUp === 'MOVIE' || pUp === 'LIVE') {
        episodeTag = p;
      } else if (pUp === 'HI' || pUp === 'HINDI') {
        audioLang = 'HI';
      } else if (pUp === 'EN' || pUp === 'ENGLISH') {
        audioLang = 'EN';
      } else if (pUp.includes('SERVER 2') || pUp === 'S2') {
        serverLabel = 'Server 2';
      } else if (pUp.includes('SERVER 1') || pUp === 'S1') {
        serverLabel = 'Server 1';
      }
    }

    // Also inspect title for embedded S1:E1 if not in separate token
    const epMatch = title.match(/S(\d+)\s*[:·•-]\s*E(\d+)/i);
    const cleanTitle = epMatch
      ? title.replace(/S\d+\s*[:·•-]\s*E\d+\s*[•·-]?\s*/i, '').trim() || title
      : title;
    if (epMatch && episodeTag === 'S1·E1') {
      episodeTag = `S${epMatch[1]}·E${epMatch[2]}`;
    }

    return {
      activityType: 'watching',
      title: cleanTitle,
      episodeTag,
      audioLang,
      serverLabel,
      rawScreen: clean,
    };
  }

  if (lower.startsWith('searching:') || lower.includes('search catalog')) {
    const queryPart = lower.startsWith('searching:')
      ? clean.slice('searching:'.length).trim()
      : 'Search Catalog';
    return {
      activityType: 'searching',
      title: queryPart || 'Search Catalog',
      rawScreen: clean,
    };
  }

  if (lower.startsWith('viewing:')) {
    return {
      activityType: 'viewing',
      title: clean.slice('viewing:'.length).trim() || 'Title Details',
      rawScreen: clean,
    };
  }

  if (lower.includes('live tv')) {
    return {
      activityType: 'livetv',
      title: clean,
      episodeTag: 'LIVE',
      rawScreen: clean,
    };
  }

  return {
    activityType: 'browsing',
    title: clean,
    rawScreen: clean,
  };
}

function enrichVisitorRecord(rec: LiveVisitorRecord): LiveVisitorRecord {
  const parsed = parseVisitorActivityScreen(rec.entryPage);
  return {
    ...rec,
    activityType: parsed.activityType,
    mediaTitle: parsed.title,
    episodeTag: parsed.episodeTag,
    audioLang: parsed.audioLang,
    serverLabel: parsed.serverLabel,
  };
}

/**
 * Plays a subtle, futuristic cyber-radar chime using Web Audio API.
 */
export function playAdminVisitorChime(): void {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const gain = ctx.createGain();

    osc1.type = 'sine';
    osc2.type = 'triangle';

    osc1.frequency.setValueAtTime(659.25, now);
    osc1.frequency.exponentialRampToValueAtTime(987.77, now + 0.14);

    osc2.frequency.setValueAtTime(1318.51, now);
    osc2.frequency.exponentialRampToValueAtTime(1975.53, now + 0.14);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.08, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.32);

    osc1.connect(gain);
    osc2.connect(gain);
    gain.connect(ctx.destination);

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 0.34);
    osc2.stop(now + 0.34);

    setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 450);
  } catch {
    // ignore autoplay restriction
  }
}

export function isRadarChimeEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = localStorage.getItem(ADMIN_RADAR_CHIME_KEY);
    return raw === null ? true : raw === '1';
  } catch {
    return true;
  }
}

export function setRadarChimeEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(ADMIN_RADAR_CHIME_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
}

function readLocalSessionsMap(): Map<string, LiveVisitorRecord> {
  const map = new Map<string, LiveVisitorRecord>();
  if (typeof window === 'undefined') return map;
  try {
    const raw = localStorage.getItem(LIVE_SESSIONS_STORAGE_KEY);
    if (!raw) return map;
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return map;
    const now = Date.now();
    for (const item of list) {
      if (item && typeof item.visitorId === 'string' && typeof item.lastSeen === 'number') {
        if (now - item.lastSeen <= ACTIVE_SESSION_TTL_MS) {
          map.set(item.visitorId, enrichVisitorRecord(item as LiveVisitorRecord));
        }
      }
    }
  } catch {
    // ignore
  }
  return map;
}

let pendingLocalSessionWriteTimer: number | null = null;
let cachedTodayVisitors: { date: string; ids: string[] } | null = null;

function flushLocalSessionRecord(record: LiveVisitorRecord, remove: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    const map = readLocalSessionsMap();
    if (remove) {
      map.delete(record.visitorId);
    } else {
      map.set(record.visitorId, enrichVisitorRecord(record));
    }
    const list = Array.from(map.values())
      .sort((a, b) => b.lastSeen - a.lastSeen)
      .slice(0, 100);
    localStorage.setItem(LIVE_SESSIONS_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
}

function writeLocalSessionRecord(record: LiveVisitorRecord, remove: boolean = false): void {
  if (typeof window === 'undefined') return;
  if (remove) {
    if (pendingLocalSessionWriteTimer !== null) {
      window.clearTimeout(pendingLocalSessionWriteTimer);
      pendingLocalSessionWriteTimer = null;
    }
    flushLocalSessionRecord(record, true);
    return;
  }
  if (pendingLocalSessionWriteTimer !== null) {
    window.clearTimeout(pendingLocalSessionWriteTimer);
  }
  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  };
  pendingLocalSessionWriteTimer = window.setTimeout(() => {
    pendingLocalSessionWriteTimer = null;
    if (typeof win.requestIdleCallback === 'function') {
      win.requestIdleCallback(() => flushLocalSessionRecord(record, false), { timeout: 1200 });
    } else {
      flushLocalSessionRecord(record, false);
    }
  }, 160);
}

function recordTodayVisitorId(visitorId: string): number {
  if (typeof window === 'undefined') return 0;
  try {
    const todayKey = getTodayDateKey();
    if (!cachedTodayVisitors || cachedTodayVisitors.date !== todayKey) {
      let parsed: { date: string; ids: string[] } = { date: todayKey, ids: [] };
      const raw = localStorage.getItem(TODAY_VISITORS_STORAGE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if (p && p.date === todayKey && Array.isArray(p.ids)) {
          parsed = p;
        }
      }
      cachedTodayVisitors = parsed;
    }
    if (visitorId && !cachedTodayVisitors.ids.includes(visitorId)) {
      cachedTodayVisitors.ids.push(visitorId);
      const snapshot = cachedTodayVisitors;
      const persist = () => {
        try {
          localStorage.setItem(TODAY_VISITORS_STORAGE_KEY, JSON.stringify(snapshot));
        } catch {
          // ignore
        }
      };
      const win = window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      };
      if (typeof win.requestIdleCallback === 'function') {
        win.requestIdleCallback(persist, { timeout: 1500 });
      } else {
        window.setTimeout(persist, 250);
      }
    }
    return cachedTodayVisitors.ids.length;
  } catch {
    return 0;
  }
}

function updateAndGetPeakConcurrent(currentActive: number): number {
  if (typeof window === 'undefined') return currentActive;
  try {
    const todayKey = getTodayDateKey();
    const raw = localStorage.getItem(PEAK_CONCURRENT_STORAGE_KEY);
    let peak = Math.max(0, currentActive);
    if (raw) {
      const p = JSON.parse(raw);
      if (p && p.date === todayKey && typeof p.peak === 'number') {
        peak = Math.max(p.peak, currentActive);
      }
    }
    localStorage.setItem(
      PEAK_CONCURRENT_STORAGE_KEY,
      JSON.stringify({ date: todayKey, peak })
    );
    return peak;
  } catch {
    return Math.max(0, currentActive);
  }
}

/**
 * Builds the current visitor's LiveVisitorRecord and syncs to localStorage, BroadcastChannel, and Firestore `live_visitors/{visitorId}`.
 */
export function sendVisitorTelemetryPing(customPage?: string, isOfflineCleanup: boolean = false): void {
  if (typeof window === 'undefined') return;
  if (customPage && customPage.trim()) {
    currentEntryPage = customPage.trim().slice(0, 120);
    if (!currentEntryPage.toLowerCase().startsWith('watching:')) {
      lastBrowsingPage = currentEntryPage;
    }
  }

  const visitorId = getOrCreateVisitorId();
  const sessionId = getOrCreateSessionId();
  const joinedAt = getOrCreateJoinedAt();
  const now = Date.now();
  const { deviceType, deviceBadge, platformLabel, isCapacitorApk } = detectVisitorDevice();
  const entryPage = (currentEntryPage || 'Home Hub').slice(0, 120);

  const localRecord: LiveVisitorRecord = enrichVisitorRecord({
    visitorId,
    sessionId,
    deviceType,
    deviceBadge,
    platformLabel,
    isCapacitorApk,
    entryPage,
    joinedAt: Math.min(joinedAt, now),
    lastSeen: isOfflineCleanup ? Math.max(1, now - ACTIVE_SESSION_TTL_MS - 5000) : now,
  });

  writeLocalSessionRecord(localRecord, isOfflineCleanup);
  recordTodayVisitorId(visitorId);

  try {
    getBroadcastChannel()?.postMessage({
      type: isOfflineCleanup ? 'ANIVORA_VISITOR_LEAVE' : 'ANIVORA_VISITOR_HEARTBEAT',
      visitor: localRecord,
    });
    window.dispatchEvent(new CustomEvent('anivora-live-radar-updated', { detail: localRecord }));
  } catch {
    // ignore broadcast error
  }

  // Sync to Firestore `live_visitors/{visitorId}` strictly adhering to `isValidLiveVisitor` in firestore.rules
  if (/^USR-\d{4,6}$/.test(visitorId)) {
    const firestorePayload = {
      visitorId,
      deviceType,
      deviceBadge,
      entryPage,
      joinedAt: Math.min(joinedAt, now),
      lastSeen: isOfflineCleanup ? Math.max(1, now - 120_000) : now,
    };
    void setDoc(doc(db, 'live_visitors', visitorId), firestorePayload, { merge: true }).catch(() => {
      // non-blocking
    });
  }
}

/**
 * Starts the 15s session heartbeat tracker, visibilitychange sync, and pagehide/beforeunload cleanup.
 */
export function initVisitorTelemetryTracker(initialPage: string = 'Home Hub'): () => void {
  if (typeof window === 'undefined') return () => {};
  currentEntryPage = initialPage.slice(0, 120);
  lastBrowsingPage = currentEntryPage;

  attachGlobalRuntimeTelemetryListeners();
  sendVisitorTelemetryPing(currentEntryPage, false);

  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
  }

  let offlineGraceTimer: ReturnType<typeof setTimeout> | null = null;
  const cancelOfflineGrace = () => {
    if (offlineGraceTimer !== null) {
      clearTimeout(offlineGraceTimer);
      offlineGraceTimer = null;
    }
  };

  heartbeatTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return;
    }
    sendVisitorTelemetryPing(currentEntryPage, false);
  }, HEARTBEAT_INTERVAL_MS);

  const handleVisibilityChange = () => {
    if (typeof document === 'undefined') return;
    if (document.visibilityState === 'visible') {
      cancelOfflineGrace();
      sendVisitorTelemetryPing(currentEntryPage, false);
    } else if (offlineGraceTimer === null) {
      offlineGraceTimer = setTimeout(() => {
        offlineGraceTimer = null;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          sendVisitorTelemetryPing(currentEntryPage, true);
        }
      }, 5_000);
    }
  };

  const handlePageUnload = () => {
    cancelOfflineGrace();
    sendVisitorTelemetryPing(currentEntryPage, true);
  };

  document.addEventListener('visibilitychange', handleVisibilityChange);
  window.addEventListener('pagehide', handlePageUnload);
  window.addEventListener('beforeunload', handlePageUnload);

  return () => {
    cancelOfflineGrace();
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    window.removeEventListener('pagehide', handlePageUnload);
    window.removeEventListener('beforeunload', handlePageUnload);
  };
}

/**
 * Updates the current screen/movie title being viewed by the visitor.
 */
export function updateVisitorCurrentScreen(screenOrMovieTitle: string): void {
  const cleaned = String(screenOrMovieTitle || '').trim().slice(0, 120);
  if (!cleaned) return;
  currentEntryPage = cleaned;
  if (!cleaned.toLowerCase().startsWith('watching:')) {
    lastBrowsingPage = cleaned;
  }
  sendVisitorTelemetryPing(cleaned, false);
}

/**
 * Updates live "Now Watching" session metadata (Title, S1·E1, Audio HI/EN, Server 1/Server 2)
 * or cleans up immediately when the user presses `<` back to close the video player.
 */
export function updateVisitorPlaybackSession(meta: {
  isPlaying: boolean;
  title?: string;
  season?: number;
  episode?: number;
  isSeries?: boolean;
  audio?: string;
  serverSlot?: 'server-1' | 'server-2' | 'Server 1' | 'Server 2' | string;
  fallbackScreen?: string;
}): void {
  if (!meta.isPlaying) {
    const nextScreen = (meta.fallbackScreen || lastBrowsingPage || 'Home Hub').slice(0, 120);
    updateVisitorCurrentScreen(nextScreen);
    return;
  }

  const rawTitle = String(meta.title || 'Live Stream')
    .replace(/S\d+\s*[:·•-]\s*E\d+\s*[•·-]?\s*/i, '')
    .trim()
    .slice(0, 56);
  const sNum = Math.max(1, Number(meta.season) || 1);
  const eNum = Math.max(1, Number(meta.episode) || 1);
  const epLabel = meta.isSeries === false ? 'Movie' : `S${sNum}·E${eNum}`;
  const audioCode = String(meta.audio || 'hi').toLowerCase().startsWith('en') ? 'EN' : 'HI';
  const serverLabel =
    String(meta.serverSlot || '').toLowerCase().includes('2') ? 'Server 2' : 'Server 1';

  const formatted = `Watching: ${rawTitle} · ${epLabel} · ${audioCode} · ${serverLabel}`.slice(0, 120);
  updateVisitorCurrentScreen(formatted);
}

export async function triggerSimulatedVisitorEntry(): Promise<LiveVisitorRecord | null> {
  sendVisitorTelemetryPing(currentEntryPage, false);
  return null;
}

/**
 * Subscribes to real-time active audience presence across:
 * 1. Firestore `live_visitors`
 * 2. Firestore `guest_users`
 * 3. Firestore `users`
 * 4. Same-device / multi-tab `localStorage` & `BroadcastChannel` heartbeats
 */
export function subscribeToLiveVisitorsRadar(
  onSnapshotUpdate: (snapshot: LiveRadarSnapshot) => void,
  onNewVisitorEntered?: (visitor: LiveVisitorRecord) => void
): () => void {
  const liveVisitorsMap = new Map<string, LiveVisitorRecord>();
  const guestPresenceMap = new Map<string, LiveVisitorRecord>();
  const userPresenceMap = new Map<string, LiveVisitorRecord>();
  const knownVisitorIds = new Set<string>();
  let snapshotDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const parseTimestampMs = (val: unknown, fallback: number = 0): number => {
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'string' && val.trim()) {
      const parsed = Date.parse(val);
      if (Number.isFinite(parsed)) return parsed;
      const num = Number(val);
      if (Number.isFinite(num)) return num;
    }
    if (val && typeof val === 'object') {
      const obj = val as Record<string, unknown>;
      if (typeof obj.toMillis === 'function') {
        try {
          return Number((obj.toMillis as () => number)()) || fallback;
        } catch {
          return fallback;
        }
      }
      if (typeof obj.seconds === 'number') {
        return obj.seconds * 1000;
      }
    }
    return fallback;
  };

  const emitSnapshotNow = () => {
    if (disposed) return;
    if (snapshotDebounceTimer !== null) {
      clearTimeout(snapshotDebounceTimer);
      snapshotDebounceTimer = null;
    }
    const now = Date.now();
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const startOfTodayMs = startOfToday.getTime();

    // Read real local & remote active sessions (never invent synthetic floor counts)
    const myVisitorId = getOrCreateVisitorId();
    const localSessions = readLocalSessionsMap();

    // Also merge local guest cache if recent
    for (const g of readLocalGuestCache()) {
      const lastBeat = Number(g.lastHeartbeat || g.lastActiveAt || 0);
      if (g.isOnline && now - lastBeat <= ACTIVE_SESSION_TTL_MS) {
        if (!guestPresenceMap.has(g.guestId)) {
          guestPresenceMap.set(
            g.guestId,
            enrichVisitorRecord({
              visitorId: g.guestId,
              deviceType:
                g.deviceBadge === 'Android'
                  ? 'Android Mobile'
                  : g.deviceBadge === 'iOS'
                    ? 'iOS Mobile'
                    : 'Desktop',
              deviceBadge: g.deviceBadge,
              platformLabel: g.deviceInfo,
              entryPage: g.currentScreen || 'Home Hub',
              joinedAt: g.firstSeenAt || lastBeat,
              lastSeen: lastBeat,
            })
          );
        }
      }
    }

    const mergedByKey = new Map<string, LiveVisitorRecord>();

    // 1. Local & multi-tab sessions
    localSessions.forEach((rec) => {
      if (now - rec.lastSeen <= ACTIVE_SESSION_TTL_MS) {
        recordTodayVisitorId(rec.visitorId);
        mergedByKey.set(rec.visitorId, enrichVisitorRecord(rec));
      }
    });

    // 2. Firestore `live_visitors`
    liveVisitorsMap.forEach((rec) => {
      if (rec.lastSeen >= startOfTodayMs) {
        recordTodayVisitorId(rec.visitorId);
      }
      if (now - rec.lastSeen <= ACTIVE_SESSION_TTL_MS) {
        const existing = mergedByKey.get(rec.visitorId);
        if (!existing || rec.lastSeen >= existing.lastSeen) {
          mergedByKey.set(rec.visitorId, enrichVisitorRecord(rec));
        }
      }
    });

    // 3. Firestore `guest_users` (only add if from a different device than myVisitorId or if richer)
    const myLocalRec = mergedByKey.get(myVisitorId);
    guestPresenceMap.forEach((rec) => {
      if (rec.lastSeen >= startOfTodayMs) {
        recordTodayVisitorId(rec.visitorId);
      }
      if (now - rec.lastSeen <= ACTIVE_SESSION_TTL_MS) {
        const isSameLocalSession =
          myLocalRec &&
          Math.abs(rec.lastSeen - myLocalRec.lastSeen) < 20_000 &&
          rec.deviceBadge === myLocalRec.deviceBadge &&
          rec.entryPage === myLocalRec.entryPage;
        if (!isSameLocalSession) {
          mergedByKey.set(rec.visitorId, enrichVisitorRecord(rec));
        }
      }
    });

    // 4. Firestore `users`
    userPresenceMap.forEach((rec) => {
      if (rec.lastSeen >= startOfTodayMs) {
        recordTodayVisitorId(rec.visitorId);
      }
      if (now - rec.lastSeen <= ACTIVE_SESSION_TTL_MS) {
        const isSameLocalUser =
          myLocalRec &&
          rec.deviceBadge === myLocalRec.deviceBadge &&
          Math.abs(rec.lastSeen - myLocalRec.lastSeen) < 55_000;
        if (!isSameLocalUser) {
          mergedByKey.set(rec.visitorId, enrichVisitorRecord(rec));
        }
      }
    });

    const activeVisitors = Array.from(mergedByKey.values()).sort((a, b) => b.lastSeen - a.lastSeen);
    const activeCount = activeVisitors.length;
    const watchingCount = activeVisitors.filter((v) => v.activityType === 'watching' || v.activityType === 'livetv').length;
    const browsingCount = Math.max(0, activeCount - watchingCount);
    const recordedTodayCount = cachedTodayVisitors?.ids.length || 0;
    const visitorsToday = Math.max(activeCount, recordedTodayCount);
    const peakConcurrentToday = updateAndGetPeakConcurrent(activeCount);

    for (const v of activeVisitors) {
      if (!knownVisitorIds.has(v.visitorId)) {
        knownVisitorIds.add(v.visitorId);
        if (knownVisitorIds.size > 1 && onNewVisitorEntered) {
          onNewVisitorEntered(v);
        }
      }
    }

    onSnapshotUpdate({
      activeCount,
      watchingCount,
      browsingCount,
      visitorsToday,
      peakConcurrentToday,
      visitors: activeVisitors,
      updatedAt: now,
    });
  };

  const emitSnapshot = (immediate: boolean = false) => {
    if (disposed) return;
    if (immediate) {
      emitSnapshotNow();
      return;
    }
    if (snapshotDebounceTimer !== null) {
      clearTimeout(snapshotDebounceTimer);
    }
    snapshotDebounceTimer = setTimeout(() => {
      snapshotDebounceTimer = null;
      emitSnapshotNow();
    }, 250);
  };

  let unsubLiveVisitors = () => {};
  let unsubGuests = () => {};
  let unsubUsers = () => {};

  if (isCurrentUserVerifiedAdmin(auth.currentUser) && !isFirestoreUsersQuotaPaused()) {
    try {
      const qLive = query(collection(db, 'live_visitors'), limit(500));
      unsubLiveVisitors = onSnapshot(
        qLive,
        (snap) => {
          liveVisitorsMap.clear();
          snap.forEach((docSnap) => {
            const raw = docSnap.data() || {};
            const visitorId = String(raw.visitorId || docSnap.id || '').trim();
            if (!visitorId) return;
            const lastSeen = parseTimestampMs(raw.lastSeen, 0);
            if (!lastSeen) return;
            const joinedAt = parseTimestampMs(raw.joinedAt, lastSeen);
            const badge: VisitorDeviceBadge =
              raw.deviceBadge === 'Android' || raw.deviceBadge === 'iOS' || raw.deviceBadge === 'PC'
                ? raw.deviceBadge
                : mapDeviceBadge(String(raw.deviceType || ''));
            const deviceType: VisitorDeviceType =
              badge === 'Android' ? 'Android Mobile' : badge === 'iOS' ? 'iOS Mobile' : 'Desktop';
            const entryPage = String(raw.entryPage || 'Home Hub').trim().slice(0, 120);

            liveVisitorsMap.set(
              visitorId,
              enrichVisitorRecord({
                visitorId,
                deviceType,
                deviceBadge: badge,
                entryPage,
                joinedAt,
                lastSeen,
              })
            );
          });
          emitSnapshot();
        },
        (err) => {
          if (isFirestoreQuotaError(err)) {
            markFirestoreUsersQuotaExceeded('Firestore quota exceeded listening to live_visitors');
          }
          emitSnapshot();
        }
      );
    } catch {
      // ignore
    }

    if (!isFirestoreUsersQuotaPaused()) {
      try {
        const qGuests = query(collection(db, 'guest_users'), orderBy('lastActiveAt', 'desc'), limit(500));
        unsubGuests = onSnapshot(
          qGuests,
          (snap) => {
            guestPresenceMap.clear();
            snap.forEach((docSnap) => {
              const raw = docSnap.data() || {};
              const guestId = String(raw.guestId || docSnap.id || '').trim();
              if (!guestId) return;
              const lastSeen = parseTimestampMs(raw.lastHeartbeat ?? raw.lastActiveAt ?? raw.lastSeen, 0);
              if (!lastSeen || raw.isOnline === false) return;
              const joinedAt = parseTimestampMs(raw.firstSeenAt ?? raw.joinedAt, lastSeen);
              const rawDevice = String(raw.deviceInfo || raw.deviceBadge || 'Android Mobile');
              const badge: VisitorDeviceBadge =
                raw.deviceBadge === 'Android' || raw.deviceBadge === 'iOS' || raw.deviceBadge === 'PC'
                  ? raw.deviceBadge
                  : mapDeviceBadge(rawDevice);
              const deviceType: VisitorDeviceType =
                badge === 'Android' ? 'Android Mobile' : badge === 'iOS' ? 'iOS Mobile' : 'Desktop';
              const entryPage = String(raw.currentScreen || raw.entryPage || 'Home Hub').trim().slice(0, 120);

              guestPresenceMap.set(
                guestId,
                enrichVisitorRecord({
                  visitorId: guestId,
                  deviceType,
                  deviceBadge: badge,
                  platformLabel: rawDevice,
                  entryPage,
                  joinedAt,
                  lastSeen,
                })
              );
            });
            emitSnapshot();
          },
          (err) => {
            if (isFirestoreQuotaError(err)) {
              markFirestoreUsersQuotaExceeded('Firestore quota exceeded listening to guest_users');
            }
            emitSnapshot();
          }
        );
      } catch {
        // ignore
      }
    }

    if (!isFirestoreUsersQuotaPaused()) {
      try {
        const qUsers = query(collection(db, 'users'), limit(2000));
        unsubUsers = onSnapshot(
          qUsers,
          (snap) => {
            userPresenceMap.clear();
            snap.forEach((docSnap) => {
              const raw = docSnap.data() || {};
              const uid = String(raw.uid || docSnap.id || '').trim();
              if (!uid || raw.isBlocked === true || raw.isOnline === false) return;
              const lastSeen = parseTimestampMs(
                raw.lastActiveAt ?? raw.lastActive ?? raw.updatedAt ?? raw.lastLoginAt,
                0
              );
              const revokedAt = parseTimestampMs(raw.sessionRevokedAt, 0);
              if (!lastSeen || (revokedAt > 0 && revokedAt >= lastSeen)) return;
              const joinedAt = parseTimestampMs(raw.createdAt, lastSeen);
              const label = String(raw.displayName || raw.email || uid).trim().slice(0, 32);
              const rawDevice = String(raw.deviceInfo || raw.platform || 'Android Mobile');
              const badge = mapDeviceBadge(rawDevice);
              const deviceType: VisitorDeviceType =
                badge === 'Android' ? 'Android Mobile' : badge === 'iOS' ? 'iOS Mobile' : 'Desktop';

              userPresenceMap.set(
                uid,
                enrichVisitorRecord({
                  visitorId: label,
                  deviceType,
                  deviceBadge: badge,
                  platformLabel: rawDevice,
                  entryPage: String(raw.currentScreen || currentEntryPage || 'Authenticated Session')
                    .trim()
                    .slice(0, 120),
                  joinedAt,
                  lastSeen,
                })
              );
            });
            emitSnapshot();
          },
          (error) => {
            if (isFirestoreQuotaError(error)) {
              markFirestoreUsersQuotaExceeded('Firestore quota exceeded on visitor radar users listener');
              unsubUsers();
              unsubUsers = () => {};
            }
            emitSnapshot();
          }
        );
      } catch (err) {
        if (isFirestoreQuotaError(err)) {
          markFirestoreUsersQuotaExceeded('Firestore quota exceeded on visitor radar users listener');
        }
      }
    }
  }

  emitSnapshot(true);

  const bc = getBroadcastChannel();
  const handleBcMessage = () => {
    emitSnapshot();
  };
  bc?.addEventListener('message', handleBcMessage);

  const handleLocalEvent = () => {
    emitSnapshot();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('anivora-live-radar-updated', handleLocalEvent);
    window.addEventListener('anivora-guest-user-upsert', handleLocalEvent);
    window.addEventListener('storage', handleLocalEvent);
  }

  const refreshTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    emitSnapshot();
  }, 5_000);

  return () => {
    disposed = true;
    if (snapshotDebounceTimer !== null) {
      clearTimeout(snapshotDebounceTimer);
      snapshotDebounceTimer = null;
    }
    clearInterval(refreshTimer);
    bc?.removeEventListener('message', handleBcMessage);
    if (typeof window !== 'undefined') {
      window.removeEventListener('anivora-live-radar-updated', handleLocalEvent);
      window.removeEventListener('anivora-guest-user-upsert', handleLocalEvent);
      window.removeEventListener('storage', handleLocalEvent);
    }
    unsubLiveVisitors();
    unsubGuests();
    unsubUsers();
  };
}

// ============================================================================
// 2. REAL TIMED APP HEALTH, LATENCY (MS), AND UPTIME PROBER (ZERO DEMO DATA)
// ============================================================================

interface StoredEndpointHistory {
  checks: number;
  successes: number;
  lastLatencyMs: number | null;
  lastStatus: HealthSpeedStatus;
  lastCheckedAt: number;
  lastDetail: string;
}

function readHealthHistory(): Record<string, StoredEndpointHistory> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(SYSTEM_HEALTH_HISTORY_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveHealthHistory(history: Record<string, StoredEndpointHistory>): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(SYSTEM_HEALTH_HISTORY_KEY, JSON.stringify(history));
  } catch {
    // ignore
  }
}

function classifyEndpointStatus(
  ok: boolean,
  latencyMs: number | null,
  degradedOverride: boolean = false
): {
  status: HealthSpeedStatus;
  statusPill: 'HEALTHY' | 'DEGRADED' | 'DOWN';
} {
  if (!ok) {
    return { status: 'DOWN', statusPill: 'DOWN' };
  }
  if (degradedOverride || (typeof latencyMs === 'number' && latencyMs >= 750)) {
    return { status: 'DEGRADED', statusPill: 'DEGRADED' };
  }
  return { status: 'HEALTHY', statusPill: 'HEALTHY' };
}

interface ProbeOutcome {
  ok: boolean;
  degraded?: boolean;
  latencyMs: number | null;
  detail: string;
}

async function probeFirestoreServerConnectivity(): Promise<ProbeOutcome> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ok: false, latencyMs: null, detail: 'Device offline (navigator.onLine = false)' };
  }
  const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Firestore timeout (>4500ms)')), 4500);
    });
    const snap = await Promise.race([
      getDocFromServer(doc(db, 'app_config', 'maintenance')),
      timeoutPromise,
    ]);
    const elapsed = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - start));
    return {
      ok: true,
      degraded: elapsed >= 750,
      latencyMs: elapsed,
      detail: snap.exists()
        ? `Server round-trip verified (${elapsed}ms)`
        : `Firestore reachable, doc missing (${elapsed}ms)`,
    };
  } catch (err) {
    const elapsed = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - start));
    const msg = err instanceof Error ? err.message : String(err);
    if (/permission-denied/i.test(msg)) {
      return {
        ok: true,
        degraded: elapsed >= 750,
        latencyMs: elapsed,
        detail: `Server responded (${elapsed}ms)`,
      };
    }
    return {
      ok: false,
      latencyMs: elapsed,
      detail: msg.slice(0, 120) || 'Firestore server read failed',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function probeFirebaseAuthService(): Promise<ProbeOutcome> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ok: false, latencyMs: null, detail: 'Device offline' };
  }
  const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 4500) : null;
  try {
    await auth.authStateReady();
    if (firebaseApiKey && typeof fetch === 'function') {
      const res = await fetch(
        `https://www.googleapis.com/identitytoolkit/v3/relyingparty/getProjectConfig?key=${encodeURIComponent(
          firebaseApiKey
        )}`,
        {
          method: 'GET',
          cache: 'no-store',
          ...(ctrl ? { signal: ctrl.signal } : {}),
        }
      );
      const elapsed = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - start));
      if (!res.ok) {
        return {
          ok: false,
          latencyMs: elapsed,
          detail: `Auth Identity API HTTP ${res.status}`,
        };
      }
      const userLabel = auth.currentUser?.email ? `Signed in: ${auth.currentUser.email}` : 'Auth ready (no active user)';
      return {
        ok: true,
        degraded: elapsed >= 750,
        latencyMs: elapsed,
        detail: `${userLabel} · ${elapsed}ms`,
      };
    }
    const elapsed = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - start));
    return {
      ok: true,
      latencyMs: elapsed,
      detail: auth.currentUser?.email ? `Auth ready (${auth.currentUser.email})` : 'Auth SDK ready',
    };
  } catch (err) {
    const elapsed = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - start));
    const msg = err instanceof Error ? err.message : 'Firebase Auth probe failed';
    return { ok: false, latencyMs: elapsed, detail: msg.slice(0, 120) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function probeMovieTmdbFeed(): Promise<ProbeOutcome> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ok: false, latencyMs: null, detail: 'Device offline' };
  }
  const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 5000) : null;
  try {
    const res = await fetch(
      'https://api.themoviedb.org/3/configuration?api_key=3a9faa0be96dc0e751bac7f6be5c4732',
      {
        method: 'GET',
        cache: 'no-store',
        ...(ctrl ? { signal: ctrl.signal } : {}),
      }
    );
    const elapsed = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - start));
    if (!res.ok) {
      return {
        ok: false,
        latencyMs: elapsed,
        detail: `TMDB API returned HTTP ${res.status}`,
      };
    }
    return {
      ok: true,
      degraded: elapsed >= 900,
      latencyMs: elapsed,
      detail: `TMDB REST API HTTP ${res.status} (${elapsed}ms)`,
    };
  } catch (err) {
    const elapsed = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - start));
    const msg = err instanceof Error ? err.message : 'TMDB feed unreachable';
    return { ok: false, latencyMs: elapsed, detail: msg.slice(0, 120) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function probeLiveTvStreamsReachability(): Promise<ProbeOutcome> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { ok: false, latencyMs: null, detail: 'Device offline' };
  }
  const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 5500) : null;
  const probeUrls = [
    'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
  ];

  try {
    // Prefer real backend server-side HLS reachability check
    const endpoint = resolveBackendApiUrl('/api/livetv/health-check');
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ urls: probeUrls }),
      cache: 'no-store',
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    const elapsed = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - start));
    if (res.ok) {
      const json = (await res.json().catch(() => null)) as {
        success?: boolean;
        results?: Record<string, { ok?: boolean }>;
      } | null;
      const entries = json?.results ? Object.values(json.results) : [];
      const okCount = entries.filter((item) => item?.ok).length;
      if (entries.length > 0 && okCount === 0) {
        return {
          ok: false,
          latencyMs: elapsed,
          detail: `0/${entries.length} test HLS streams reachable`,
        };
      }
      if (entries.length > 0) {
        return {
          ok: true,
          degraded: elapsed >= 1400 || okCount < entries.length,
          latencyMs: elapsed,
          detail: `${okCount}/${entries.length} HLS endpoint verified (${elapsed}ms)`,
        };
      }
    }
  } catch {
    // Fall back to direct CORS fetch test of HLS manifest
  }

  try {
    const directRes = await fetch(probeUrls[0], {
      method: 'GET',
      cache: 'no-store',
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    const elapsed = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - start));
    if (!directRes.ok) {
      return {
        ok: false,
        latencyMs: elapsed,
        detail: `HLS probe HTTP ${directRes.status}`,
      };
    }
    return {
      ok: true,
      degraded: elapsed >= 1200,
      latencyMs: elapsed,
      detail: `HLS .m3u8 manifest reachable (${elapsed}ms)`,
    };
  } catch (err) {
    const elapsed = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - start));
    const msg = err instanceof Error ? err.message : 'Live TV probe unreachable';
    return { ok: false, latencyMs: elapsed, detail: msg.slice(0, 120) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

let latestHealthSnapshot: SystemHealthSnapshot | null = null;
const healthListeners = new Set<(snap: SystemHealthSnapshot) => void>();

export function getInitialSystemHealthSnapshot(): SystemHealthSnapshot {
  if (latestHealthSnapshot) return latestHealthSnapshot;
  const history = readHealthHistory();

  const fromHistory = (
    id: EndpointHealthResult['id'],
    name: string,
    targetLabel: string
  ): EndpointHealthResult => {
    const h = history[id];
    if (!h || !h.checks) {
      return {
        id,
        name,
        targetLabel,
        status: 'UNCHECKED',
        statusPill: 'NOT CHECKED',
        latencyMs: null,
        uptimePct: null,
        errorRatePct: null,
        checkedAt: 0,
        detail: 'Not checked yet',
        checksCount: 0,
      };
    }
    const uptimePct = Number(Math.min(100, Math.max(0, (h.successes / h.checks) * 100)).toFixed(1));
    return {
      id,
      name,
      targetLabel,
      status: h.lastStatus,
      statusPill:
        h.lastStatus === 'HEALTHY'
          ? 'HEALTHY'
          : h.lastStatus === 'DEGRADED'
            ? 'DEGRADED'
            : h.lastStatus === 'DOWN'
              ? 'DOWN'
              : 'NOT CHECKED',
      latencyMs: typeof h.lastLatencyMs === 'number' ? h.lastLatencyMs : null,
      uptimePct,
      errorRatePct: Number(Math.max(0, 100 - uptimePct).toFixed(1)),
      checkedAt: h.lastCheckedAt || 0,
      detail: h.lastDetail || 'Last stored probe',
      checksCount: h.checks,
    };
  };

  const endpoints: EndpointHealthResult[] = [
    fromHistory('firestore', 'Firestore Connectivity', 'Cloud DB Server Round-Trip'),
    fromHistory('auth', 'Firebase Auth Service', 'Identity & Session Verification'),
    fromHistory('tmdb', 'Movie / TMDB Feed', 'Catalog Metadata & Posters'),
    fromHistory('livetv', 'Live TV Streams', 'HLS .m3u8 Reachability'),
  ];

  const checkedEndpoints = endpoints.filter((e) => e.checkedAt > 0);
  if (checkedEndpoints.length === 0) {
    return {
      overallStatus: 'UNCHECKED',
      overallPill: 'NOT CHECKED',
      avgLatencyMs: null,
      overallUptimePct: null,
      overallErrorRatePct: null,
      checkedAt: 0,
      isChecking: false,
      endpoints,
    };
  }

  const latencyValues = checkedEndpoints
    .map((e) => e.latencyMs)
    .filter((v): v is number => typeof v === 'number');
  const uptimeValues = checkedEndpoints
    .map((e) => e.uptimePct)
    .filter((v): v is number => typeof v === 'number');
  const downCount = checkedEndpoints.filter((e) => e.status === 'DOWN').length;
  const degradedCount = checkedEndpoints.filter((e) => e.status === 'DEGRADED').length;

  const overallStatus: HealthSpeedStatus =
    downCount >= 2 || (endpoints[0].status === 'DOWN' && endpoints[1].status === 'DOWN')
      ? 'DOWN'
      : downCount > 0 || degradedCount > 0
        ? 'DEGRADED'
        : 'HEALTHY';

  const overallUptimePct =
    uptimeValues.length > 0
      ? Number((uptimeValues.reduce((a, b) => a + b, 0) / uptimeValues.length).toFixed(1))
      : null;

  return {
    overallStatus,
    overallPill:
      overallStatus === 'DOWN'
        ? 'DOWN'
        : overallStatus === 'DEGRADED'
          ? 'DEGRADED'
          : 'RUNNING / HEALTHY',
    avgLatencyMs:
      latencyValues.length > 0
        ? Math.round(latencyValues.reduce((a, b) => a + b, 0) / latencyValues.length)
        : null,
    overallUptimePct,
    overallErrorRatePct:
      overallUptimePct !== null ? Number(Math.max(0, 100 - overallUptimePct).toFixed(1)) : null,
    endpoints,
    checkedAt: Math.max(...checkedEndpoints.map((e) => e.checkedAt)),
    isChecking: false,
  };
}

let activeHealthCheckPromise: Promise<SystemHealthSnapshot> | null = null;

export async function runLiveSystemHealthChecks(): Promise<SystemHealthSnapshot> {
  if (activeHealthCheckPromise) return activeHealthCheckPromise;

  const current = getInitialSystemHealthSnapshot();
  latestHealthSnapshot = { ...current, isChecking: true };
  healthListeners.forEach((cb) => cb(latestHealthSnapshot!));

  activeHealthCheckPromise = (async () => {
    try {
      const [firestoreRes, authRes, tmdbRes, liveTvRes] = await Promise.all([
        probeFirestoreServerConnectivity(),
        probeFirebaseAuthService(),
        probeMovieTmdbFeed(),
        probeLiveTvStreamsReachability(),
      ]);

      const now = Date.now();
      const history = readHealthHistory();

      const buildEndpoint = (
        id: EndpointHealthResult['id'],
        name: string,
        targetLabel: string,
        probe: ProbeOutcome
      ): EndpointHealthResult => {
        const prev = history[id] || {
          checks: 0,
          successes: 0,
          lastLatencyMs: null,
          lastStatus: 'UNCHECKED' as HealthSpeedStatus,
          lastCheckedAt: 0,
          lastDetail: '',
        };
        const checks = prev.checks + 1;
        const successes = prev.successes + (probe.ok ? 1 : 0);
        const { status, statusPill } = classifyEndpointStatus(
          probe.ok,
          probe.latencyMs,
          Boolean(probe.degraded)
        );
        history[id] = {
          checks,
          successes,
          lastLatencyMs: probe.latencyMs,
          lastStatus: status,
          lastCheckedAt: now,
          lastDetail: probe.detail,
        };
        const uptimePct = Number(Math.min(100, Math.max(0, (successes / checks) * 100)).toFixed(1));
        const errorRatePct = Number(Math.max(0, 100 - uptimePct).toFixed(1));
        return {
          id,
          name,
          targetLabel,
          status,
          statusPill,
          latencyMs: probe.latencyMs,
          uptimePct,
          errorRatePct,
          checkedAt: now,
          detail: probe.detail,
          checksCount: checks,
        };
      };

      const endpoints: EndpointHealthResult[] = [
        buildEndpoint('firestore', 'Firestore Connectivity', 'Cloud DB Server Round-Trip', firestoreRes),
        buildEndpoint('auth', 'Firebase Auth Service', 'Identity & Session Verification', authRes),
        buildEndpoint('tmdb', 'Movie / TMDB Feed', 'Catalog Metadata & Posters', tmdbRes),
        buildEndpoint('livetv', 'Live TV Streams', 'HLS .m3u8 Reachability', liveTvRes),
      ];

      saveHealthHistory(history);

      const latencyValues = endpoints
        .map((e) => e.latencyMs)
        .filter((v): v is number => typeof v === 'number');
      const avgLatencyMs =
        latencyValues.length > 0
          ? Math.round(latencyValues.reduce((acc, n) => acc + n, 0) / latencyValues.length)
          : null;

      const uptimeValues = endpoints
        .map((e) => e.uptimePct)
        .filter((v): v is number => typeof v === 'number');
      const overallUptimePct =
        uptimeValues.length > 0
          ? Number((uptimeValues.reduce((acc, n) => acc + n, 0) / uptimeValues.length).toFixed(1))
          : null;
      const overallErrorRatePct =
        overallUptimePct !== null ? Number(Math.max(0, 100 - overallUptimePct).toFixed(1)) : null;

      const downCount = endpoints.filter((e) => e.status === 'DOWN').length;
      const degradedCount = endpoints.filter((e) => e.status === 'DEGRADED').length;

      const overallStatus: HealthSpeedStatus =
        downCount >= 3 || (!firestoreRes.ok && !authRes.ok)
          ? 'DOWN'
          : downCount > 0 || degradedCount > 0
            ? 'DEGRADED'
            : 'HEALTHY';

      const snapshot: SystemHealthSnapshot = {
        overallStatus,
        overallPill:
          overallStatus === 'DOWN'
            ? 'DOWN'
            : overallStatus === 'DEGRADED'
              ? 'DEGRADED'
              : 'RUNNING / HEALTHY',
        avgLatencyMs,
        overallUptimePct,
        overallErrorRatePct,
        endpoints,
        checkedAt: now,
        isChecking: false,
      };

      latestHealthSnapshot = snapshot;
      healthListeners.forEach((cb) => cb(snapshot));
      return snapshot;
    } finally {
      activeHealthCheckPromise = null;
    }
  })();

  return activeHealthCheckPromise;
}

export function subscribeSystemHealth(
  onUpdate: (snapshot: SystemHealthSnapshot) => void
): () => void {
  healthListeners.add(onUpdate);
  onUpdate(getInitialSystemHealthSnapshot());
  void runLiveSystemHealthChecks();

  const timer = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    void runLiveSystemHealthChecks();
  }, 60_000);

  return () => {
    clearInterval(timer);
    healthListeners.delete(onUpdate);
  };
}

// ============================================================================
// 3. REAL PLAYBACK, AUTH, UNLOCK & ERROR TELEMETRY ENGINE (ZERO DEMO DATA)
// ============================================================================

interface StoredPlaybackTelemetry {
  server1SuccessCount: number;
  server2SuccessCount: number;
  failover1To2Count: number;
  manualSwitchCount: number;
  hiAudioCount: number;
  enAudioCount: number;
  latencySamples: number[];
  streamErrorCount: number;
  authErrorCount: number;
  unlockErrorCount: number;
  unlockSuccessCount: number;
  totalOpsCount: number;
  titleMap: Record<string, TopWatchedTitleStat>;
  recentLogs: PlaybackCrashLogEntry[];
}

interface RealAudienceBucket {
  timestamp: number;
  label: string;
  online: number;
  watching: number;
  browsing: number;
  failovers: number;
}

let cachedPlaybackTelemetry: StoredPlaybackTelemetry | null = null;
let playbackTelemetryFlushTimer: number | null = null;

function createEmptyPlaybackTelemetry(): StoredPlaybackTelemetry {
  return {
    server1SuccessCount: 0,
    server2SuccessCount: 0,
    failover1To2Count: 0,
    manualSwitchCount: 0,
    hiAudioCount: 0,
    enAudioCount: 0,
    latencySamples: [],
    streamErrorCount: 0,
    authErrorCount: 0,
    unlockErrorCount: 0,
    unlockSuccessCount: 0,
    totalOpsCount: 0,
    titleMap: {},
    recentLogs: [],
  };
}

function readStoredPlaybackTelemetry(): StoredPlaybackTelemetry {
  if (cachedPlaybackTelemetry) return cachedPlaybackTelemetry;
  const defaultState = createEmptyPlaybackTelemetry();
  if (typeof window === 'undefined') return defaultState;
  try {
    const raw = localStorage.getItem(PLAYBACK_TELEMETRY_STORAGE_KEY);
    if (!raw) {
      cachedPlaybackTelemetry = defaultState;
      return cachedPlaybackTelemetry;
    }
    const parsed = JSON.parse(raw);
    const resolved: StoredPlaybackTelemetry = {
      ...defaultState,
      ...parsed,
      server1SuccessCount: Number(parsed?.server1SuccessCount) || 0,
      server2SuccessCount: Number(parsed?.server2SuccessCount) || 0,
      failover1To2Count: Number(parsed?.failover1To2Count) || 0,
      manualSwitchCount: Number(parsed?.manualSwitchCount) || 0,
      hiAudioCount: Number(parsed?.hiAudioCount) || 0,
      enAudioCount: Number(parsed?.enAudioCount) || 0,
      streamErrorCount: Number(parsed?.streamErrorCount) || 0,
      authErrorCount: Number(parsed?.authErrorCount) || 0,
      unlockErrorCount: Number(parsed?.unlockErrorCount) || 0,
      unlockSuccessCount: Number(parsed?.unlockSuccessCount) || 0,
      totalOpsCount: Number(parsed?.totalOpsCount) || 0,
      latencySamples: Array.isArray(parsed?.latencySamples) ? parsed.latencySamples.slice(-40) : [],
      titleMap: parsed?.titleMap && typeof parsed.titleMap === 'object' ? parsed.titleMap : {},
      recentLogs: Array.isArray(parsed?.recentLogs) ? parsed.recentLogs.slice(0, 60) : [],
    };
    cachedPlaybackTelemetry = resolved;
    return resolved;
  } catch {
    cachedPlaybackTelemetry = defaultState;
    return defaultState;
  }
}

function writeStoredPlaybackTelemetry(state: StoredPlaybackTelemetry): void {
  cachedPlaybackTelemetry = state;
  if (typeof window === 'undefined') return;
  if (playbackTelemetryFlushTimer !== null) {
    window.clearTimeout(playbackTelemetryFlushTimer);
  }
  const flush = () => {
    playbackTelemetryFlushTimer = null;
    try {
      localStorage.setItem(PLAYBACK_TELEMETRY_STORAGE_KEY, JSON.stringify(state));
      window.dispatchEvent(new CustomEvent('anivora-playback-telemetry-updated'));
      getBroadcastChannel()?.postMessage({ type: 'ANIVORA_PLAYBACK_TELEMETRY_UPDATED' });
    } catch {
      // ignore
    }
  };
  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  };
  playbackTelemetryFlushTimer = window.setTimeout(() => {
    if (typeof win.requestIdleCallback === 'function') {
      win.requestIdleCallback(flush, { timeout: 1200 });
    } else {
      flush();
    }
  }, 240);
}

export function recordServerPlaybackTelemetry(event: {
  type:
    | 'server1_success'
    | 'server2_success'
    | 'failover_1_to_2'
    | 'manual_switch'
    | 'audio_switch'
    | 'stream_error'
    | 'auth_error'
    | 'unlock_success'
    | 'unlock_error'
    | 'network_error'
    | 'runtime_crash';
  mediaId?: string;
  mediaTitle?: string;
  episodeLabel?: string;
  serverSlot?: 'Server 1' | 'Server 2' | 'Server 3' | 'Server 4' | 'Server 5' | 'System' | 'server-1' | 'server-2' | 'server-3' | 'server-4' | 'server-5' | string;
  audioLang?: 'HI' | 'EN' | 'hi' | 'en' | string;
  latencyMs?: number;
  message?: string;
}): void {
  if (typeof window === 'undefined') return;
  const state = readStoredPlaybackTelemetry();
  const now = Date.now();

  const rawSlotStr = String(event.serverSlot || '').toLowerCase();
  const slot: PlaybackCrashLogEntry['serverSlot'] =
    rawSlotStr.includes('system')
      ? 'System'
      : rawSlotStr.includes('5')
        ? 'Server 5'
        : rawSlotStr.includes('4')
          ? 'Server 4'
          : rawSlotStr.includes('3')
            ? 'Server 3'
            : rawSlotStr.includes('2')
              ? 'Server 2'
              : 'Server 1';
  const audio: 'HI' | 'EN' =
    String(event.audioLang || 'HI').toLowerCase().startsWith('en') ? 'EN' : 'HI';
  const cleanTitle = String(event.mediaTitle || 'AniVora Session')
    .replace(/S\d+\s*[:·•-]\s*E\d+\s*[•·-]?\s*/i, '')
    .trim()
    .slice(0, 80) || 'AniVora Session';
  const epTag = String(event.episodeLabel || 'Live').trim().slice(0, 24);
  const mediaKey = String(event.mediaId || cleanTitle).toLowerCase().replace(/[^a-z0-9_-]/g, '_');

  let severity: PlaybackCrashLogEntry['severity'] = 'INFO';
  let code: PlaybackCrashLogEntry['code'] = 'SERVER1_START';
  let defaultMessage = `${slot} initialized`;

  state.totalOpsCount += 1;

  if (event.type === 'server1_success') {
    state.server1SuccessCount += 1;
    if (audio === 'HI') state.hiAudioCount += 1;
    else state.enAudioCount += 1;
    code = 'SERVER1_START';
    severity = 'INFO';
    defaultMessage = `Playback started: "${cleanTitle}" (${epTag} · ${audio})`;
  } else if (event.type === 'server2_success') {
    state.server2SuccessCount += 1;
    if (audio === 'HI') state.hiAudioCount += 1;
    else state.enAudioCount += 1;
    code = 'SERVER2_START';
    severity = 'RECOVERED';
    defaultMessage = `Backup playback active: "${cleanTitle}" (${epTag} · ${audio})`;
  } else if (event.type === 'failover_1_to_2') {
    state.failover1To2Count += 1;
    code = 'FAILOVER_2S';
    severity = 'RECOVERED';
    defaultMessage = `Stream failover recovered playback (${audio})`;
  } else if (event.type === 'manual_switch') {
    state.manualSwitchCount += 1;
    code = 'MANUAL_ROTATE';
    severity = 'INFO';
    defaultMessage = `Source rotated (${audio} Audio)`;
  } else if (event.type === 'audio_switch') {
    if (audio === 'HI') state.hiAudioCount += 1;
    else state.enAudioCount += 1;
    code = 'AUDIO_SWITCH';
    severity = 'INFO';
    defaultMessage = `Audio preference set to ${audio === 'HI' ? 'Hindi (HI)' : 'English (EN)'}`;
  } else if (event.type === 'stream_error') {
    state.streamErrorCount += 1;
    code = 'STREAM_ERROR';
    severity = 'WARN';
    defaultMessage = `Stream stall/error for "${cleanTitle}"`;
  } else if (event.type === 'auth_error') {
    state.authErrorCount += 1;
    code = 'AUTH_ERROR';
    severity = 'ERROR';
    defaultMessage = event.message || 'Authentication check failed';
  } else if (event.type === 'unlock_success') {
    state.unlockSuccessCount += 1;
    code = 'UNLOCK_PASS';
    severity = 'INFO';
    defaultMessage = event.message || '24-hour unlock pass activated';
  } else if (event.type === 'unlock_error') {
    state.unlockErrorCount += 1;
    code = 'UNLOCK_ERROR';
    severity = 'WARN';
    defaultMessage = event.message || '24-hour unlock pass verification failed';
  } else if (event.type === 'network_error') {
    state.streamErrorCount += 1;
    code = 'NETWORK_ERROR';
    severity = 'ERROR';
    defaultMessage = event.message || 'Network request failed';
  } else if (event.type === 'runtime_crash') {
    state.streamErrorCount += 1;
    code = 'RUNTIME_CRASH';
    severity = 'ERROR';
    defaultMessage = event.message || 'Unhandled runtime exception captured';
  }

  if (typeof event.latencyMs === 'number' && event.latencyMs > 0 && event.latencyMs < 15_000) {
    state.latencySamples = [...state.latencySamples, Math.round(event.latencyMs)].slice(-40);
  }

  if (
    event.type === 'server1_success' ||
    event.type === 'server2_success' ||
    event.type === 'manual_switch'
  ) {
    const existing = state.titleMap[mediaKey];
    state.titleMap[mediaKey] = {
      mediaId: event.mediaId || mediaKey,
      title: cleanTitle,
      episodeTag: epTag,
      viewsCount: (existing?.viewsCount || 0) + 1,
      watchedMinutes: existing?.watchedMinutes || 0,
      avgCompletionPct: existing?.avgCompletionPct || 0,
      audioLang: audio,
      serverSlot: slot === 'System' ? 'Server 1' : slot,
      lastWatchedAt: now,
    };
  }

  const logEntry: PlaybackCrashLogEntry = {
    id: `log-${now}-${Math.floor(100 + Math.random() * 900)}`,
    timestamp: now,
    severity,
    code,
    mediaId: event.mediaId,
    mediaTitle: cleanTitle,
    episodeLabel: epTag,
    serverSlot: slot,
    audioLang: audio,
    latencyMs: event.latencyMs,
    message: (event.message || defaultMessage).slice(0, 220),
  };

  state.recentLogs = [logEntry, ...state.recentLogs].slice(0, 60);
  writeStoredPlaybackTelemetry(state);
}

export function clearPlaybackCrashLogs(): void {
  const fresh = createEmptyPlaybackTelemetry();
  writeStoredPlaybackTelemetry(fresh);
}

function attachGlobalRuntimeTelemetryListeners(): void {
  if (typeof window === 'undefined' || runtimeErrorListenerAttached) return;
  runtimeErrorListenerAttached = true;

  window.addEventListener('error', (e) => {
    const msg = String(e?.message || '').trim();
    if (!msg || msg.includes('ResizeObserver') || msg.includes('WebSocket')) return;
    recordServerPlaybackTelemetry({
      type: 'runtime_crash',
      mediaTitle: currentEntryPage || 'App Runtime',
      episodeLabel: 'Runtime',
      serverSlot: 'System',
      audioLang: 'HI',
      message: `Runtime Error: ${msg.slice(0, 160)}`,
    });
  });

  window.addEventListener('unhandledrejection', (e) => {
    const reason = e?.reason;
    const msg = String(reason instanceof Error ? reason.message : reason || '').trim();
    if (!msg || msg.includes('AbortError') || msg.includes('WebSocket')) return;
    recordServerPlaybackTelemetry({
      type: 'runtime_crash',
      mediaTitle: currentEntryPage || 'Async Runtime',
      episodeLabel: 'Promise',
      serverSlot: 'System',
      audioLang: 'HI',
      message: `Unhandled Rejection: ${msg.slice(0, 160)}`,
    });
  });
}

function recordRealAudienceTrendPoint(
  onlineNow: number,
  watchingNow: number,
  browsingNow: number,
  failovers: number
): RealAudienceBucket[] {
  if (typeof window === 'undefined') return [];
  const now = Date.now();
  let buckets: RealAudienceBucket[] = [];
  try {
    const raw = localStorage.getItem(AUDIENCE_TREND_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        buckets = parsed.filter(
          (b) => b && typeof b.timestamp === 'number' && now - b.timestamp <= 3600_000
        );
      }
    }
  } catch {
    buckets = [];
  }

  const label = new Date(now).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const last = buckets[buckets.length - 1];
  if (!last || now - last.timestamp >= 60_000) {
    buckets = [
      ...buckets,
      {
        timestamp: now,
        label,
        online: onlineNow,
        watching: watchingNow,
        browsing: browsingNow,
        failovers,
      },
    ].slice(-8);
    try {
      localStorage.setItem(AUDIENCE_TREND_STORAGE_KEY, JSON.stringify(buckets));
    } catch {
      // ignore
    }
  } else {
    buckets[buckets.length - 1] = {
      timestamp: now,
      label: 'Now',
      online: onlineNow,
      watching: watchingNow,
      browsing: browsingNow,
      failovers,
    };
  }
  return buckets;
}

export function getPlaybackTelemetrySnapshot(
  activeVisitors: LiveVisitorRecord[] = []
): PlaybackTelemetrySnapshot {
  const state = readStoredPlaybackTelemetry();
  const now = Date.now();

  // Merge real local watch time analytics (`anivora_analytics_watch_time`) into Top Watched Titles
  const titleMap = new Map<string, TopWatchedTitleStat>();
  Object.entries(state.titleMap).forEach(([k, v]) => {
    titleMap.set(k, { ...v });
  });

  if (typeof window !== 'undefined') {
    try {
      const rawWatch = localStorage.getItem('anivora_analytics_watch_time');
      if (rawWatch) {
        const list = JSON.parse(rawWatch);
        if (Array.isArray(list)) {
          for (const rec of list) {
            if (!rec || !rec.mediaTitle) continue;
            const rawTitle = String(rec.mediaTitle || '');
            const epMatch = rawTitle.match(/S(\d+)\s*[:·•-]\s*E(\d+)/i);
            const cleanTitle = rawTitle
              .replace(/S\d+\s*[:·•-]\s*E\d+\s*[•·-]?\s*/i, '')
              .split('—')[0]
              .trim();
            if (!cleanTitle) continue;
            const key = cleanTitle.toLowerCase().replace(/[^a-z0-9]/g, '_');
            const prev = titleMap.get(key);
            const mins = Math.max(0, Math.round((Number(rec.watchedSeconds) || 0) / 60));
            const comp = Math.min(100, Math.max(0, Number(rec.completionPercentage) || 0));
            titleMap.set(key, {
              mediaId: String(rec.mediaId || key),
              title: cleanTitle,
              episodeTag: epMatch ? `S${epMatch[1]}·E${epMatch[2]}` : prev?.episodeTag || 'Title',
              viewsCount: (prev?.viewsCount || 0) + 1,
              watchedMinutes: (prev?.watchedMinutes || 0) + mins,
              avgCompletionPct: prev ? Math.round((prev.avgCompletionPct + comp) / 2) : comp,
              audioLang: prev?.audioLang || 'HI',
              serverSlot: prev?.serverSlot || 'Server 1',
              lastWatchedAt: Date.parse(String(rec.lastUpdated || '')) || now,
            });
          }
        }
      }
    } catch {
      // ignore
    }
  }

  for (const v of activeVisitors) {
    if (v.activityType === 'watching' && v.mediaTitle) {
      const key = v.mediaTitle.toLowerCase().replace(/[^a-z0-9]/g, '_');
      const prev = titleMap.get(key);
      titleMap.set(key, {
        mediaId: key,
        title: v.mediaTitle,
        episodeTag: v.episodeTag || 'Live',
        viewsCount: Math.max(1, prev?.viewsCount || 1),
        watchedMinutes: prev?.watchedMinutes || 0,
        avgCompletionPct: prev?.avgCompletionPct || 0,
        audioLang: v.audioLang || 'HI',
        serverSlot: v.serverLabel || 'Server 1',
        lastWatchedAt: v.lastSeen || now,
      });
    }
  }

  const topWatchedTitles = Array.from(titleMap.values())
    .sort((a, b) => b.viewsCount - a.viewsCount || b.watchedMinutes - a.watchedMinutes)
    .slice(0, 8);

  const avgStartupLatencyMs =
    state.latencySamples.length > 0
      ? Math.round(
          state.latencySamples.reduce((acc, n) => acc + n, 0) / state.latencySamples.length
        )
      : null;

  const onlineNow = activeVisitors.length;
  const watchingNow = activeVisitors.filter(
    (v) => v.activityType === 'watching' || v.activityType === 'livetv'
  ).length;
  const browsingNow = Math.max(0, onlineNow - watchingNow);

  const realTrendBuckets = recordRealAudienceTrendPoint(
    onlineNow,
    watchingNow,
    browsingNow,
    state.failover1To2Count
  );

  const totalErrors = state.streamErrorCount + state.authErrorCount + state.unlockErrorCount;
  const totalMeasuredOps = Math.max(
    state.totalOpsCount,
    state.server1SuccessCount +
      state.server2SuccessCount +
      state.unlockSuccessCount +
      totalErrors
  );
  const errorRatePct =
    totalMeasuredOps > 0
      ? Number(Math.min(100, (totalErrors / totalMeasuredOps) * 100).toFixed(1))
      : null;

  return {
    server1SuccessCount: state.server1SuccessCount,
    server2SuccessCount: state.server2SuccessCount,
    failover1To2Count: state.failover1To2Count,
    manualSwitchCount: state.manualSwitchCount,
    hiAudioCount: state.hiAudioCount,
    enAudioCount: state.enAudioCount,
    avgStartupLatencyMs,
    streamErrorCount: state.streamErrorCount,
    authErrorCount: state.authErrorCount,
    unlockErrorCount: state.unlockErrorCount,
    unlockSuccessCount: state.unlockSuccessCount,
    totalOpsCount: totalMeasuredOps,
    errorRatePct,
    topWatchedTitles,
    recentLogs: state.recentLogs,
    trafficTrend: realTrendBuckets.map(({ label, online, watching, browsing, failovers }) => ({
      label,
      online,
      watching,
      browsing,
      failovers,
    })),
    updatedAt: now,
  };
}
