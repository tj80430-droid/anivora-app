// ==========================================================
// STREAM PROVIDER REGISTRY, FIRESTORE CONFIG & REAL PLAYBACK HEALTH
// Single shared Firestore onSnapshot subscriber (no Target ID collisions)
// ==========================================================

import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  onSnapshot,
  setDoc,
  Unsubscribe,
} from 'firebase/firestore';
import { auth, db } from '../../firebase';
import { isCurrentUserVerifiedAdmin } from '../adminAuthService';
import { isContaminatedSharedStreamUrl } from '../firestoreService';
import {
  ProviderErrorEntry,
  ProviderHealthStats,
  StreamProviderConfig,
} from './types';

const PROVIDERS_COLLECTION = 'stream_providers';
const LOCAL_PROVIDERS_KEY = 'anivora_stream_providers_cache_v1';
const LOCAL_HEALTH_KEY = 'anivora_provider_health_local_v1';
const WORKING_HISTORY_KEY = 'anivora_working_stream_history_v2';
const FAILURE_COOLDOWN_MS = 3 * 60 * 1000; // 3-minute cooldown for a broken stream URL

function emptyStats(): ProviderHealthStats {
  return {
    successCount: 0,
    failureCount: 0,
    avgResponseMs: 0,
    recentErrors: [],
  };
}

export function getDefaultStreamProviders(): StreamProviderConfig[] {
  const nowIso = new Date().toISOString();
  return [
    {
      id: 'direct-storage',
      name: 'Direct Storage & Catalog CDN',
      kind: 'direct-storage',
      enabled: true,
      priority: 1,
      timeoutMs: 12000,
      baseUrl: '',
      streamUrlTemplate: '',
      playerMode: 'native',
      supportsMovies: true,
      supportsSeries: true,
      supportsAnime: true,
      supportsLiveTv: true,
      description: 'Primary direct MP4 / HLS streams configured in Cloud Firestore and authorized catalog.',
      updatedAt: nowIso,
      stats: emptyStats(),
    },
    {
      id: 'meta-tmdb',
      name: 'TMDB Discovery API',
      kind: 'metadata-discovery',
      enabled: true,
      priority: 20,
      timeoutMs: 5000,
      baseUrl: 'https://api.themoviedb.org/3',
      playerMode: 'native',
      supportsMovies: true,
      supportsSeries: true,
      supportsAnime: true,
      supportsLiveTv: false,
      description: 'Primary movies, TV shows, seasons, cast, posters & external IMDb IDs.',
      updatedAt: nowIso,
      stats: emptyStats(),
    },
    {
      id: 'meta-imdb',
      name: 'IMDb Suggestion & ID Resolver',
      kind: 'metadata-discovery',
      enabled: true,
      priority: 21,
      timeoutMs: 4500,
      baseUrl: 'https://v3.sg.media-imdb.com/suggestion/x/',
      playerMode: 'native',
      supportsMovies: true,
      supportsSeries: true,
      supportsAnime: false,
      supportsLiveTv: false,
      description: 'Exact IMDb tt-ID resolution and search suggestions.',
      updatedAt: nowIso,
      stats: emptyStats(),
    },
    {
      id: 'meta-jikan',
      name: 'Jikan (MyAnimeList v4)',
      kind: 'metadata-discovery',
      enabled: true,
      priority: 22,
      timeoutMs: 5000,
      baseUrl: 'https://api.jikan.moe/v4',
      playerMode: 'native',
      supportsMovies: false,
      supportsSeries: false,
      supportsAnime: true,
      supportsLiveTv: false,
      description: 'Anime metadata, voice cast, MAL scores and episode lists.',
      updatedAt: nowIso,
      stats: emptyStats(),
    },
    {
      id: 'meta-anilist',
      name: 'AniList GraphQL API',
      kind: 'metadata-discovery',
      enabled: true,
      priority: 23,
      timeoutMs: 5000,
      baseUrl: 'https://graphql.anilist.co',
      playerMode: 'native',
      supportsMovies: false,
      supportsSeries: false,
      supportsAnime: true,
      supportsLiveTv: false,
      description: 'Anime discovery, genres, studio credits and MAL cross-IDs.',
      updatedAt: nowIso,
      stats: emptyStats(),
    },
    {
      id: 'meta-cinemeta',
      name: 'Cinemeta (Stremio Meta)',
      kind: 'metadata-discovery',
      enabled: true,
      priority: 24,
      timeoutMs: 4500,
      baseUrl: 'https://v3-cinemeta.strem.io/meta',
      playerMode: 'native',
      supportsMovies: true,
      supportsSeries: true,
      supportsAnime: true,
      supportsLiveTv: false,
      description: 'Canonical seasons, episode lists, cast & artwork for IMDb IDs.',
      updatedAt: nowIso,
      stats: emptyStats(),
    },
  ];
}

// ==========================================================
// Shared Module-Level State & Single Firestore Listener
// ==========================================================
let cachedProviders: StreamProviderConfig[] = loadCachedProvidersFromLocal();
let firestoreUnsub: Unsubscribe | null = null;
const subscriberCallbacks = new Set<(providers: StreamProviderConfig[]) => void>();
const failedUrlCooldowns = new Map<string, { failedAt: number; reason: string; providerId?: string }>();
const pendingHealthFlushTimers = new Map<string, ReturnType<typeof setTimeout>>();

function readLocalHealthMap(): Record<string, ProviderHealthStats> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(LOCAL_HEALTH_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeLocalHealthMap(map: Record<string, ProviderHealthStats>): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(LOCAL_HEALTH_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

function loadCachedProvidersFromLocal(): StreamProviderConfig[] {
  const defaults = getDefaultStreamProviders();
  const localHealth = readLocalHealthMap();
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = localStorage.getItem(LOCAL_PROVIDERS_KEY);
    if (!raw) {
      return defaults.map((p) => mergeHealth(p, localHealth[p.id]));
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return defaults.map((p) => mergeHealth(p, localHealth[p.id]));
    }
    return normalizeProviderList(parsed, localHealth);
  } catch {
    return defaults.map((p) => mergeHealth(p, localHealth[p.id]));
  }
}

function mergeHealth(
  provider: StreamProviderConfig,
  localStats?: ProviderHealthStats
): StreamProviderConfig {
  const base = provider.stats || emptyStats();
  if (!localStats) return { ...provider, stats: base };
  const mergedSuccess = Math.max(Number(base.successCount) || 0, Number(localStats.successCount) || 0);
  const mergedFailure = Math.max(Number(base.failureCount) || 0, Number(localStats.failureCount) || 0);
  const avgResponseMs =
    Number(localStats.avgResponseMs) > 0
      ? Number(localStats.avgResponseMs)
      : Number(base.avgResponseMs) || 0;
  const recentErrors = [
    ...(Array.isArray(localStats.recentErrors) ? localStats.recentErrors : []),
    ...(Array.isArray(base.recentErrors) ? base.recentErrors : []),
  ].slice(0, 8);

  return {
    ...provider,
    stats: {
      successCount: mergedSuccess,
      failureCount: mergedFailure,
      avgResponseMs,
      lastCheckedAt: localStats.lastCheckedAt || base.lastCheckedAt,
      lastSuccessAt: localStats.lastSuccessAt || base.lastSuccessAt,
      lastError: localStats.lastError || base.lastError,
      recentErrors,
    },
  };
}

function normalizeProviderList(
  rawList: any[],
  localHealthMap: Record<string, ProviderHealthStats>
): StreamProviderConfig[] {
  const defaults = getDefaultStreamProviders();
  const byId = new Map<string, StreamProviderConfig>();

  for (const def of defaults) {
    byId.set(def.id, mergeHealth(def, localHealthMap[def.id]));
  }

  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object' || !raw.id) continue;
    const id = String(raw.id).trim();
    if (!id) continue;
    const rawBase = String(raw.baseUrl || '').toLowerCase();
    const rawTemplateLower = String(raw.streamUrlTemplate || '').toLowerCase();
    // Filter out all deprecated third-party embed providers and legacy backends
    if (
      id === 'anivora-backend' ||
      id === 'vidsrc-embed' ||
      id === 'multiembed-embed' ||
      raw.kind === 'anivora-backend' ||
      raw.kind === 'vidsrc-embed' ||
      /(?:anivora-backend-r5zw\.onrender\.com|movies-storag\.onrender\.com|vidprime\.top|proton(?:movies|embed|stream|video|player)?\.|protonmovies|protonembed|protonstream|embedwave\.cc|cinesrc\.st|cinemaos\.(?:tech|live)|123embed\.net|vsembed\.ru|vidsrcme\.ru|vidlink\.|vidnest\.|vidrock\.|streamingnow\.|superembed\.|primesrc\.me|anyembed\.xyz|moviesapi\.to|vidcore\.|vidsrc\.|flixer\.cx|vidup\.to|111movies\.|vidmario\.|rivestream\.|multiembed\.|embed\.su|autoembed\.|2embed\.|smashystream\.|vidbinge\.)/i.test(
        `${rawBase} ${rawTemplateLower}`
      )
    ) {
      continue;
    }
    const fallback = byId.get(id);

    const merged: StreamProviderConfig = {
      id,
      name: String(raw.name || fallback?.name || id).trim(),
      kind: raw.kind || fallback?.kind || 'custom-http',
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : fallback?.enabled ?? true,
      priority: Number.isFinite(Number(raw.priority))
        ? Number(raw.priority)
        : fallback?.priority ?? 15,
      timeoutMs: Number.isFinite(Number(raw.timeoutMs))
        ? Math.max(2000, Math.min(30000, Number(raw.timeoutMs)))
        : fallback?.timeoutMs ?? 9000,
      baseUrl: String(raw.baseUrl || fallback?.baseUrl || '').trim(),
      streamUrlTemplate:
        typeof raw.streamUrlTemplate === 'string'
          ? raw.streamUrlTemplate.trim()
          : fallback?.streamUrlTemplate,
      playerMode: 'native',
      supportsMovies:
        typeof raw.supportsMovies === 'boolean'
          ? raw.supportsMovies
          : fallback?.supportsMovies ?? true,
      supportsSeries:
        typeof raw.supportsSeries === 'boolean'
          ? raw.supportsSeries
          : fallback?.supportsSeries ?? true,
      supportsAnime:
        typeof raw.supportsAnime === 'boolean'
          ? raw.supportsAnime
          : fallback?.supportsAnime ?? false,
      supportsLiveTv:
        typeof raw.supportsLiveTv === 'boolean' ? raw.supportsLiveTv : fallback?.supportsLiveTv ?? false,
      description:
        typeof raw.description === 'string' ? raw.description.trim() : fallback?.description || '',
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
      updatedBy: typeof raw.updatedBy === 'string' ? raw.updatedBy : undefined,
      stats: {
        successCount: Number(raw.stats?.successCount) || 0,
        failureCount: Number(raw.stats?.failureCount) || 0,
        avgResponseMs: Number(raw.stats?.avgResponseMs) || 0,
        lastCheckedAt: typeof raw.stats?.lastCheckedAt === 'string' ? raw.stats.lastCheckedAt : undefined,
        lastSuccessAt: typeof raw.stats?.lastSuccessAt === 'string' ? raw.stats.lastSuccessAt : undefined,
        lastError: typeof raw.stats?.lastError === 'string' ? raw.stats.lastError : undefined,
        recentErrors: Array.isArray(raw.stats?.recentErrors) ? raw.stats.recentErrors.slice(0, 8) : [],
      },
    };
    byId.set(id, mergeHealth(merged, localHealthMap[id]));
  }

  return Array.from(byId.values()).sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
}

function notifyAllSubscribers(): void {
  try {
    if (typeof window !== 'undefined') {
      localStorage.setItem(LOCAL_PROVIDERS_KEY, JSON.stringify(cachedProviders));
    }
  } catch {
    // ignore storage quota errors
  }
  const snapshot = [...cachedProviders];
  subscriberCallbacks.forEach((cb) => {
    try {
      cb(snapshot);
    } catch {
      // ignore subscriber callback error
    }
  });
}

function ensureSharedFirestoreListener(): void {
  if (firestoreUnsub) return;
  try {
    firestoreUnsub = onSnapshot(
      collection(db, PROVIDERS_COLLECTION),
      (snap) => {
        const docs = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
        const localHealth = readLocalHealthMap();
        cachedProviders = normalizeProviderList(docs, localHealth);
        notifyAllSubscribers();
      },
      () => {
        // Silent fallback to local/default providers
      }
    );
  } catch {
    // offline or uninitialized fallback
  }
}

export function subscribeToStreamProviders(
  callback: (providers: StreamProviderConfig[]) => void
): () => void {
  subscriberCallbacks.add(callback);
  callback([...cachedProviders]);
  ensureSharedFirestoreListener();

  return () => {
    subscriberCallbacks.delete(callback);
    if (subscriberCallbacks.size === 0 && firestoreUnsub) {
      firestoreUnsub();
      firestoreUnsub = null;
    }
  };
}

export function getCachedStreamProviders(): StreamProviderConfig[] {
  ensureSharedFirestoreListener();
  return [...cachedProviders];
}

export function getEnabledMetadataSources(): {
  tmdb: boolean;
  imdb: boolean;
  jikan: boolean;
  anilist: boolean;
  cinemeta: boolean;
} {
  const list = getCachedStreamProviders();
  const isOn = (id: string) => {
    const found = list.find((p) => p.id === id);
    return found ? found.enabled : true;
  };
  return {
    tmdb: isOn('meta-tmdb'),
    imdb: isOn('meta-imdb'),
    jikan: isOn('meta-jikan'),
    anilist: isOn('meta-anilist'),
    cinemeta: isOn('meta-cinemeta'),
  };
}

// ==========================================================
// Admin CRUD for Firestore stream_providers/{providerId}
// ==========================================================
function sanitizeProviderDocForFirestore(provider: StreamProviderConfig): Record<string, any> {
  const cleanErrors: ProviderErrorEntry[] = (provider.stats?.recentErrors || [])
    .slice(0, 6)
    .map((e) => ({
      at: String(e.at || new Date().toISOString()).slice(0, 64),
      reason: String(e.reason || 'Error').slice(0, 240),
      ...(e.url ? { url: String(e.url).slice(0, 500) } : {}),
    }));

  const docData: Record<string, any> = {
    id: String(provider.id).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64),
    name: String(provider.name || provider.id).trim().slice(0, 100),
    kind: provider.kind,
    enabled: Boolean(provider.enabled),
    priority: Math.max(1, Math.min(999, Number(provider.priority) || 10)),
    timeoutMs: Math.max(2000, Math.min(30000, Number(provider.timeoutMs) || 9000)),
    baseUrl: String(provider.baseUrl || '').trim().slice(0, 500),
    playerMode: 'native',
    supportsMovies: Boolean(provider.supportsMovies),
    supportsSeries: Boolean(provider.supportsSeries),
    supportsAnime: Boolean(provider.supportsAnime),
    supportsLiveTv: Boolean(provider.supportsLiveTv),
    description: String(provider.description || '').trim().slice(0, 320),
    updatedAt: new Date().toISOString(),
    updatedBy: String(auth.currentUser?.email || provider.updatedBy || 'admin').slice(0, 120),
    stats: {
      successCount: Math.max(0, Math.round(Number(provider.stats?.successCount) || 0)),
      failureCount: Math.max(0, Math.round(Number(provider.stats?.failureCount) || 0)),
      avgResponseMs: Math.max(0, Math.round(Number(provider.stats?.avgResponseMs) || 0)),
      ...(provider.stats?.lastCheckedAt ? { lastCheckedAt: String(provider.stats.lastCheckedAt).slice(0, 64) } : {}),
      ...(provider.stats?.lastSuccessAt ? { lastSuccessAt: String(provider.stats.lastSuccessAt).slice(0, 64) } : {}),
      ...(provider.stats?.lastError ? { lastError: String(provider.stats.lastError).slice(0, 240) } : {}),
      recentErrors: cleanErrors,
    },
  };

  if (provider.streamUrlTemplate && provider.streamUrlTemplate.trim()) {
    docData.streamUrlTemplate = provider.streamUrlTemplate.trim().slice(0, 600);
  }
  return docData;
}

export async function saveStreamProviderConfig(provider: StreamProviderConfig): Promise<void> {
  const cleanId = String(provider.id || `custom_${Date.now()}`)
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 64);
  const payload = sanitizeProviderDocForFirestore({ ...provider, id: cleanId });

  // Optimistic local update
  const idx = cachedProviders.findIndex((p) => p.id === cleanId);
  const nextEntry = payload as StreamProviderConfig;
  if (idx >= 0) {
    cachedProviders = cachedProviders.map((p) => (p.id === cleanId ? nextEntry : p));
  } else {
    cachedProviders = [...cachedProviders, nextEntry];
  }
  cachedProviders.sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
  notifyAllSubscribers();

  await setDoc(doc(db, PROVIDERS_COLLECTION, cleanId), payload, { merge: false });
}

export async function deleteStreamProviderConfig(providerId: string): Promise<void> {
  const cleanId = String(providerId || '').trim();
  if (!cleanId) return;
  cachedProviders = cachedProviders.filter((p) => p.id !== cleanId);
  notifyAllSubscribers();
  await deleteDoc(doc(db, PROVIDERS_COLLECTION, cleanId));
}

export async function seedDefaultStreamProvidersToFirestore(): Promise<number> {
  if (!isCurrentUserVerifiedAdmin(auth.currentUser)) return 0;
  const existingSnap = await getDocs(collection(db, PROVIDERS_COLLECTION));
  const existingIds = new Set(existingSnap.docs.map((d) => d.id));
  const defaults = getDefaultStreamProviders();
  let created = 0;
  for (const def of defaults) {
    if (!existingIds.has(def.id)) {
      await setDoc(doc(db, PROVIDERS_COLLECTION, def.id), sanitizeProviderDocForFirestore(def));
      created++;
    }
  }
  return created;
}

// ==========================================================
// Real Playback Verification, Failure Cooldown & Working History
// ==========================================================
function normalizeUrlKey(rawUrl: string): string {
  return String(rawUrl || '')
    .trim()
    .toLowerCase()
    .replace(/[?&](?:_av_retry|retry|_t)=\d+/g, '');
}

export function isUrlInFailureCooldown(url: string): boolean {
  const key = normalizeUrlKey(url);
  if (!key) return false;
  const entry = failedUrlCooldowns.get(key);
  if (!entry) return false;
  if (Date.now() - entry.failedAt > FAILURE_COOLDOWN_MS) {
    failedUrlCooldowns.delete(key);
    return false;
  }
  return true;
}

export function clearUrlFailureCooldown(url?: string): void {
  if (!url) {
    failedUrlCooldowns.clear();
    return;
  }
  failedUrlCooldowns.delete(normalizeUrlKey(url));
}

export interface WorkingSourceRecord {
  contentKey: string;
  providerId: string;
  url: string;
  playerMode: 'native' | 'web';
  verifiedAt: number;
}

function readWorkingHistoryMap(): Record<string, WorkingSourceRecord> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(WORKING_HISTORY_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function getWorkingHistoryForContent(contentKey: string): WorkingSourceRecord | null {
  if (!contentKey) return null;
  const map = readWorkingHistoryMap();
  const entry = map[contentKey];
  if (
    !entry ||
    !entry.url ||
    isContaminatedSharedStreamUrl(entry.url) ||
    /archive\.org/i.test(entry.url)
  ) {
    return null;
  }
  if (Date.now() - entry.verifiedAt > 14 * 24 * 60 * 60 * 1000) return null;
  return entry;
}

function recordWorkingHistory(record: WorkingSourceRecord): void {
  if (
    typeof window === 'undefined' ||
    !record.contentKey ||
    !record.url ||
    isContaminatedSharedStreamUrl(record.url) ||
    /archive\.org/i.test(record.url)
  ) {
    return;
  }
  try {
    const map = readWorkingHistoryMap();
    map[record.contentKey] = record;
    const keys = Object.keys(map);
    if (keys.length > 150) {
      keys
        .sort((a, b) => (map[a]?.verifiedAt || 0) - (map[b]?.verifiedAt || 0))
        .slice(0, keys.length - 150)
        .forEach((k) => delete map[k]);
    }
    localStorage.setItem(WORKING_HISTORY_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

function scheduleHealthPersistenceIfAdmin(provider: StreamProviderConfig): void {
  if (!isCurrentUserVerifiedAdmin(auth.currentUser)) return;
  const existingTimer = pendingHealthFlushTimers.get(provider.id);
  if (existingTimer) clearTimeout(existingTimer);
  const timer = setTimeout(() => {
    pendingHealthFlushTimers.delete(provider.id);
    const latest = cachedProviders.find((p) => p.id === provider.id);
    if (!latest) return;
    setDoc(
      doc(db, PROVIDERS_COLLECTION, latest.id),
      sanitizeProviderDocForFirestore(latest),
      { merge: false }
    ).catch(() => {
      // non-fatal telemetry write error
    });
  }, 1200);
  pendingHealthFlushTimers.set(provider.id, timer);
}

/**
 * Called ONLY after actual verified media playback starts (HTML5 `onPlaying`/`onCanPlay`
 * or verified Web Player load) — NEVER merely on an HTTP 200 search response.
 */
export function reportPlaybackSuccess(params: {
  providerId: string;
  url: string;
  latencyMs: number;
  contentKey?: string;
  playerMode?: 'native' | 'web';
}): void {
  const { providerId, url, latencyMs, contentKey, playerMode = 'native' } = params;
  if (!providerId) return;
  clearUrlFailureCooldown(url);

  if (contentKey && url) {
    recordWorkingHistory({
      contentKey,
      providerId,
      url,
      playerMode,
      verifiedAt: Date.now(),
    });
  }

  const nowIso = new Date().toISOString();
  const safeLatency = Math.max(20, Math.min(30000, Math.round(latencyMs || 250)));

  const localMap = readLocalHealthMap();
  const provider = cachedProviders.find((p) => p.id === providerId);
  const currentStats = provider?.stats || localMap[providerId] || emptyStats();
  const prevTotal = currentStats.successCount;
  const nextSuccess = prevTotal + 1;
  const nextAvg =
    prevTotal > 0 && currentStats.avgResponseMs > 0
      ? Math.round((currentStats.avgResponseMs * Math.min(prevTotal, 20) + safeLatency) / (Math.min(prevTotal, 20) + 1))
      : safeLatency;

  const updatedStats: ProviderHealthStats = {
    ...currentStats,
    successCount: nextSuccess,
    avgResponseMs: nextAvg,
    lastCheckedAt: nowIso,
    lastSuccessAt: nowIso,
  };

  localMap[providerId] = updatedStats;
  writeLocalHealthMap(localMap);

  if (provider) {
    const updatedProvider = { ...provider, stats: updatedStats };
    cachedProviders = cachedProviders.map((p) => (p.id === providerId ? updatedProvider : p));
    notifyAllSubscribers();
    scheduleHealthPersistenceIfAdmin(updatedProvider);
  }
}

export function reportPlaybackFailure(params: {
  providerId: string;
  url?: string;
  reason: string;
  latencyMs?: number;
}): void {
  const { providerId, url, reason, latencyMs } = params;
  if (url) {
    failedUrlCooldowns.set(normalizeUrlKey(url), {
      failedAt: Date.now(),
      reason,
      providerId,
    });
  }
  if (!providerId) return;

  const nowIso = new Date().toISOString();
  const localMap = readLocalHealthMap();
  const provider = cachedProviders.find((p) => p.id === providerId);
  const currentStats = provider?.stats || localMap[providerId] || emptyStats();

  const errEntry: ProviderErrorEntry = {
    at: nowIso,
    reason: String(reason || 'Playback failed').slice(0, 220),
    url: url ? String(url).slice(0, 420) : undefined,
  };

  const updatedStats: ProviderHealthStats = {
    ...currentStats,
    failureCount: (Number(currentStats.failureCount) || 0) + 1,
    avgResponseMs:
      latencyMs && latencyMs > 0 && currentStats.avgResponseMs === 0
        ? Math.round(latencyMs)
        : currentStats.avgResponseMs,
    lastCheckedAt: nowIso,
    lastError: errEntry.reason,
    recentErrors: [errEntry, ...(currentStats.recentErrors || [])].slice(0, 8),
  };

  localMap[providerId] = updatedStats;
  writeLocalHealthMap(localMap);

  if (provider) {
    const updatedProvider = { ...provider, stats: updatedStats };
    cachedProviders = cachedProviders.map((p) => (p.id === providerId ? updatedProvider : p));
    notifyAllSubscribers();
    scheduleHealthPersistenceIfAdmin(updatedProvider);
  }
}

export function getProviderSuccessRate(provider: StreamProviderConfig): number {
  const s = Number(provider.stats?.successCount) || 0;
  const f = Number(provider.stats?.failureCount) || 0;
  if (s + f === 0) return 0.75; // neutral baseline for untested authorized provider
  return s / (s + f);
}
