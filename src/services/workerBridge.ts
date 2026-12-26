/**
 * AniVora Lightweight Web Worker Bridge
 *
 * Bridges UI & service calls to `src/workers/dataEngine.worker.ts` so all heavy
 * TMDB fetching, JSON parsing, catalog filtering/sorting, deduplication, and
 * IndexedDB caching execute off the main thread.
 *
 * Features:
 * - Lazy Worker initialization with automatic main-thread fallback if `Worker` is unavailable.
 * - Clean per-request AbortSignal and group cancellation (`cancelWorkerGroup`) on unmount or `<` back.
 * - Automatic relative URL resolution for Web Preview & Android Capacitor APK WebView compatibility.
 */

import type { Anime } from '../types';
import type {
  DataEngineRequestMessage,
  DataEngineResponseMessage,
  WorkerFetchJsonRequest,
  WorkerFetchJsonResult,
  WorkerFilterCatalogPayload,
  WorkerPrepareMetadataPayload,
  WorkerSearchCatalogPayload,
  WorkerTmdbNormalizeJob,
} from '../workers/dataEngine.worker';

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (reason?: unknown) => void;
  group?: string;
  timeoutId: number;
  cleanupAbort?: () => void;
}

let workerInstance: Worker | null = null;
let workerInitAttempted = false;
let workerHealthy = false;
let nextRequestSeq = 1;
let lastSyncedCatalogVersion = '';

const pendingRequests = new Map<string, PendingRequest>();
const fallbackJsonMemCache = new Map<string, { data: unknown; expiresAt: number }>();

function resolveAbsoluteUrlForWorker(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (typeof window !== 'undefined' && window.location?.href) {
    try {
      return new URL(trimmed, window.location.href).href;
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

function rejectAndClearPending(reason: string): void {
  for (const [id, entry] of pendingRequests.entries()) {
    window.clearTimeout(entry.timeoutId);
    entry.cleanupAbort?.();
    entry.reject(new Error(reason));
    pendingRequests.delete(id);
  }
}

function getOrCreateWorker(): Worker | null {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') {
    return null;
  }
  if (workerInstance && workerHealthy) {
    return workerInstance;
  }
  if (workerInitAttempted && !workerHealthy) {
    return null;
  }

  workerInitAttempted = true;
  try {
    const worker = new Worker(new URL('../workers/dataEngine.worker.ts', import.meta.url), {
      type: 'module',
    });

    worker.onmessage = (event: MessageEvent<DataEngineResponseMessage>) => {
      const msg = event.data;
      if (!msg || !msg.id) return;
      const pending = pendingRequests.get(msg.id);
      if (!pending) return;

      pendingRequests.delete(msg.id);
      window.clearTimeout(pending.timeoutId);
      pending.cleanupAbort?.();

      if (msg.cancelled) {
        pending.resolve(null);
        return;
      }
      if (msg.ok) {
        pending.resolve(msg.data);
      } else {
        pending.reject(new Error(msg.error || 'Worker request failed'));
      }
    };

    worker.onerror = () => {
      workerHealthy = false;
      try {
        worker.terminate();
      } catch {
        // ignore termination error
      }
      workerInstance = null;
      rejectAndClearPending('Worker encountered runtime error; falling back to main thread');
    };

    workerInstance = worker;
    workerHealthy = true;
    return worker;
  } catch {
    workerHealthy = false;
    workerInstance = null;
    return null;
  }
}

export function isDataWorkerActive(): boolean {
  return Boolean(getOrCreateWorker());
}

export function cancelWorkerRequest(requestId: string): void {
  const pending = pendingRequests.get(requestId);
  if (pending) {
    pendingRequests.delete(requestId);
    window.clearTimeout(pending.timeoutId);
    pending.cleanupAbort?.();
    pending.resolve(null);
  }
  if (workerInstance && workerHealthy) {
    try {
      const cancelMsg: DataEngineRequestMessage = {
        id: `cancel-${nextRequestSeq++}`,
        type: 'CANCEL',
        targetId: requestId,
      };
      workerInstance.postMessage(cancelMsg);
    } catch {
      // ignore postMessage errors
    }
  }
}

export function cancelWorkerGroup(group: string): void {
  if (!group) return;
  for (const [id, pending] of pendingRequests.entries()) {
    if (pending.group === group) {
      pendingRequests.delete(id);
      window.clearTimeout(pending.timeoutId);
      pending.cleanupAbort?.();
      pending.resolve(null);
    }
  }
  if (workerInstance && workerHealthy) {
    try {
      const cancelGroupMsg: DataEngineRequestMessage = {
        id: `cancel-group-${nextRequestSeq++}`,
        type: 'CANCEL_GROUP',
        group,
      };
      workerInstance.postMessage(cancelGroupMsg);
    } catch {
      // ignore
    }
  }
}

export function terminateDataWorker(): void {
  rejectAndClearPending('Worker terminated');
  if (workerInstance) {
    try {
      workerInstance.terminate();
    } catch {
      // ignore
    }
  }
  workerInstance = null;
  workerHealthy = false;
  workerInitAttempted = false;
  lastSyncedCatalogVersion = '';
}

function sendWorkerRequest<T>(
  messageFactory: (id: string) => DataEngineRequestMessage,
  options?: { group?: string; timeoutMs?: number; signal?: AbortSignal }
): Promise<T | null> {
  const worker = getOrCreateWorker();
  if (!worker) {
    return Promise.reject(new Error('WORKER_UNAVAILABLE'));
  }
  if (options?.signal?.aborted) {
    return Promise.resolve(null);
  }

  const id = `req-${nextRequestSeq++}`;
  const timeoutMs = Math.max(2000, options?.timeoutMs ?? 12000);

  return new Promise<T | null>((resolve, reject) => {
    const timeoutId = window.setTimeout(() => {
      if (pendingRequests.has(id)) {
        cancelWorkerRequest(id);
      }
    }, timeoutMs);

    let cleanupAbort: (() => void) | undefined;
    if (options?.signal) {
      const onAbort = () => {
        cancelWorkerRequest(id);
      };
      options.signal.addEventListener('abort', onAbort, { once: true });
      cleanupAbort = () => options.signal?.removeEventListener('abort', onAbort);
    }

    pendingRequests.set(id, {
      resolve,
      reject,
      group: options?.group,
      timeoutId,
      cleanupAbort,
    });

    try {
      worker.postMessage(messageFactory(id));
    } catch (err) {
      pendingRequests.delete(id);
      window.clearTimeout(timeoutId);
      cleanupAbort?.();
      reject(err);
    }
  });
}

// ============================================================================
// Main-Thread Fallback Helpers (used automatically when Worker is unavailable)
// ============================================================================
async function fallbackFetchJsonBatch(
  requests: WorkerFetchJsonRequest[],
  signal?: AbortSignal
): Promise<WorkerFetchJsonResult[]> {
  return Promise.all(
    requests.map(async (req) => {
      const now = Date.now();
      if (req.cacheTtlMs && !req.forceRefresh) {
        const hit = fallbackJsonMemCache.get(req.url);
        if (hit && hit.expiresAt > now) {
          return { ok: true, fromCache: true, data: hit.data };
        }
      }
      if (signal?.aborted) {
        return { ok: false, fromCache: false, data: null };
      }

      const controller = new AbortController();
      const onOuterAbort = () => controller.abort();
      signal?.addEventListener('abort', onOuterAbort, { once: true });
      const timer = window.setTimeout(() => controller.abort(), req.timeoutMs ?? 5000);

      try {
        const res = await fetch(req.url, { signal: controller.signal });
        if (!res.ok) return { ok: false, fromCache: false, data: null };
        const ct = res.headers.get('content-type') || '';
        if (ct.includes('text/html')) return { ok: false, fromCache: false, data: null };
        const data = await res.json();
        if (req.cacheTtlMs && data !== null && data !== undefined) {
          fallbackJsonMemCache.set(req.url, { data, expiresAt: now + req.cacheTtlMs });
        }
        return { ok: true, fromCache: false, data };
      } catch {
        return { ok: false, fromCache: false, data: null };
      } finally {
        window.clearTimeout(timer);
        signal?.removeEventListener('abort', onOuterAbort);
      }
    })
  );
}

// ============================================================================
// Public Bridge API
// ============================================================================

/**
 * Fetches and parses one or more JSON URLs (TMDB API or static catalog JSON)
 * completely off the main thread, with automatic L1/IndexedDB caching and fallback.
 */
export async function workerFetchJsonBatch<T = unknown>(
  requests: WorkerFetchJsonRequest[],
  options?: { group?: string; timeoutMs?: number; signal?: AbortSignal }
): Promise<Array<{ ok: boolean; fromCache: boolean; data: T | null }>> {
  if (!Array.isArray(requests) || requests.length === 0) return [];

  const normalizedReqs = requests.map((req) => ({
    ...req,
    url: resolveAbsoluteUrlForWorker(req.url),
  }));

  try {
    const res = await sendWorkerRequest<{ results: WorkerFetchJsonResult[] }>(
      (id) => ({
        id,
        group: options?.group,
        type: 'FETCH_JSON_BATCH',
        payload: { requests: normalizedReqs },
      }),
      {
        group: options?.group,
        timeoutMs: options?.timeoutMs ?? 12000,
        signal: options?.signal,
      }
    );
    if (res && Array.isArray(res.results)) {
      return res.results as Array<{ ok: boolean; fromCache: boolean; data: T | null }>;
    }
    if (options?.signal?.aborted) {
      return normalizedReqs.map(() => ({ ok: false, fromCache: false, data: null }));
    }
    const fb = await fallbackFetchJsonBatch(normalizedReqs, options?.signal);
    return fb as Array<{ ok: boolean; fromCache: boolean; data: T | null }>;
  } catch {
    const fb = await fallbackFetchJsonBatch(normalizedReqs, options?.signal);
    return fb as Array<{ ok: boolean; fromCache: boolean; data: T | null }>;
  }
}

/**
 * Convenience wrapper for fetching a single JSON endpoint off the main thread.
 */
export async function workerFetchJson<T = unknown>(
  url: string,
  options?: {
    timeoutMs?: number;
    cacheTtlMs?: number;
    forceRefresh?: boolean;
    group?: string;
    signal?: AbortSignal;
  }
): Promise<T | null> {
  const [result] = await workerFetchJsonBatch<T>(
    [
      {
        url,
        timeoutMs: options?.timeoutMs ?? 5000,
        cacheTtlMs: options?.cacheTtlMs ?? 0,
        forceRefresh: options?.forceRefresh,
      },
    ],
    {
      group: options?.group,
      timeoutMs: (options?.timeoutMs ?? 5000) + 2500,
      signal: options?.signal,
    }
  );
  return result?.ok ? result.data : null;
}

/**
 * Fetches & normalizes TMDB discover/search/trending pages completely off the main thread.
 */
export async function workerFetchAndNormalizeTmdb(
  jobs: WorkerTmdbNormalizeJob[],
  options?: { blockedTmdbIds?: number[]; group?: string; timeoutMs?: number; signal?: AbortSignal }
): Promise<{ items: Anime[]; pageMeta: Array<{ totalPages: number; rawCount: number }> } | null> {
  if (!Array.isArray(jobs) || jobs.length === 0) {
    return { items: [], pageMeta: [] };
  }

  const normalizedJobs = jobs.map((j) => ({
    ...j,
    url: resolveAbsoluteUrlForWorker(j.url),
  }));

  try {
    return await sendWorkerRequest<{
      items: Anime[];
      pageMeta: Array<{ totalPages: number; rawCount: number }>;
    }>(
      (id) => ({
        id,
        group: options?.group,
        type: 'FETCH_AND_NORMALIZE_TMDB',
        payload: {
          jobs: normalizedJobs,
          blockedTmdbIds: options?.blockedTmdbIds,
        },
      }),
      {
        group: options?.group,
        timeoutMs: options?.timeoutMs ?? 12000,
        signal: options?.signal,
      }
    );
  } catch {
    return null;
  }
}

/**
 * Syncs the current catalog snapshot into the worker's in-memory search/filter index.
 * Skips redundant structured clones when `versionKey` has not changed.
 */
export async function workerSyncCatalogIndex(items: Anime[], versionKey: string): Promise<boolean> {
  if (!Array.isArray(items) || items.length === 0) return false;
  if (versionKey && versionKey === lastSyncedCatalogVersion) return true;
  if (!isDataWorkerActive()) return false;

  try {
    const res = await sendWorkerRequest<{ count: number; versionKey: string }>(
      (id) => ({
        id,
        group: 'catalog-index',
        type: 'INDEX_CATALOG',
        payload: { versionKey, items },
      }),
      { group: 'catalog-index', timeoutMs: 8000 }
    );
    if (res && res.count > 0) {
      lastSyncedCatalogVersion = versionKey;
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Runs search filtering, Hindi alias matching, TMDB+Admin enrichment, deduplication,
 * and relevance ranking off the main thread. Returns `null` if cancelled or worker unavailable.
 */
export async function workerSearchCatalog(
  payload: WorkerSearchCatalogPayload,
  options?: { group?: string; signal?: AbortSignal }
): Promise<{ items: Anime[]; totalMatched: number } | null> {
  if (!isDataWorkerActive()) return null;
  try {
    return await sendWorkerRequest<{ items: Anime[]; totalMatched: number }>(
      (id) => ({
        id,
        group: options?.group || 'search',
        type: 'SEARCH_CATALOG',
        payload,
      }),
      {
        group: options?.group || 'search',
        timeoutMs: 6000,
        signal: options?.signal,
      }
    );
  } catch {
    return null;
  }
}

/**
 * Runs category/platform filtering, deduplication, and freshness sorting off the main thread.
 */
export async function workerFilterCatalogSlice(
  payload: WorkerFilterCatalogPayload,
  options?: { group?: string; signal?: AbortSignal }
): Promise<Anime[] | null> {
  if (!isDataWorkerActive()) return null;
  try {
    const res = await sendWorkerRequest<{ items: Anime[] }>(
      (id) => ({
        id,
        group: options?.group || 'home',
        type: 'FILTER_CATALOG_SLICE',
        payload,
      }),
      {
        group: options?.group || 'home',
        timeoutMs: 6000,
        signal: options?.signal,
      }
    );
    return res && Array.isArray(res.items) ? res.items : null;
  } catch {
    return null;
  }
}

/**
 * Fetches & caches metadata/credits JSON off-thread with automatic fallback URL retry.
 */
export async function workerPrepareMetadata<T = unknown>(
  payload: WorkerPrepareMetadataPayload,
  options?: { group?: string; signal?: AbortSignal }
): Promise<T | null> {
  const normalizedPayload: WorkerPrepareMetadataPayload = {
    ...payload,
    url: resolveAbsoluteUrlForWorker(payload.url),
    fallbackUrl: payload.fallbackUrl ? resolveAbsoluteUrlForWorker(payload.fallbackUrl) : undefined,
  };

  try {
    return await sendWorkerRequest<T>(
      (id) => ({
        id,
        group: options?.group || 'details',
        type: 'PREPARE_METADATA',
        payload: normalizedPayload,
      }),
      {
        group: options?.group || 'details',
        timeoutMs: (payload.timeoutMs ?? 5500) + 3000,
        signal: options?.signal,
      }
    );
  } catch {
    const [primary] = await fallbackFetchJsonBatch(
      [{ url: normalizedPayload.url, timeoutMs: payload.timeoutMs, cacheTtlMs: payload.cacheTtlMs }],
      options?.signal
    );
    if (primary?.ok && primary.data) return primary.data as T;
    if (normalizedPayload.fallbackUrl) {
      const [secondary] = await fallbackFetchJsonBatch(
        [
          {
            url: normalizedPayload.fallbackUrl,
            timeoutMs: payload.timeoutMs,
            cacheTtlMs: payload.cacheTtlMs,
          },
        ],
        options?.signal
      );
      if (secondary?.ok && secondary.data) return secondary.data as T;
    }
    return null;
  }
}

/**
 * Stores a cached payload inside the worker's IndexedDB + L1 memory cache off-thread.
 */
export function workerCacheSet(key: string, value: unknown, ttlMs: number = 15 * 60 * 1000): void {
  if (!key || !isDataWorkerActive()) return;
  void sendWorkerRequest<boolean>(
    (id) => ({
      id,
      group: 'cache',
      type: 'CACHE_SET',
      payload: { key, value, ttlMs },
    }),
    { group: 'cache', timeoutMs: 5000 }
  ).catch(() => {
    // non-fatal cache write
  });
}

/**
 * Reads a cached payload from the worker's IndexedDB + L1 memory cache off-thread.
 */
export async function workerCacheGet<T = unknown>(key: string): Promise<T | null> {
  if (!key || !isDataWorkerActive()) return null;
  try {
    return await sendWorkerRequest<T>(
      (id) => ({
        id,
        group: 'cache',
        type: 'CACHE_GET',
        payload: { key },
      }),
      { group: 'cache', timeoutMs: 4000 }
    );
  } catch {
    return null;
  }
}
