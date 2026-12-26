import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import Hls, { type LoaderContext, type LoaderCallbacks, type LoaderConfiguration } from 'hls.js';
import {
  isRenderStreamUrl,
  pingRenderKeepAlive,
  resolveRenderPlayableStreamUrl,
} from '../utils/streamBufferEngine';
import { resolveBackendApiUrl } from '../utils/apiBaseUrl';

export const OFFLINE_DOWNLOADS_KEY = 'anivora_offline_downloads';
const DOWNLOADS_EVENT = 'anivora-downloads-updated';
const IDB_NAME = 'anivora_offline_media_db';
const IDB_STORE = 'videos';
const IDB_PARTIAL_STORE = 'partial_chunks';
const IDB_HLS_STORE = 'hls_assets';
const IDB_META_STORE = 'metadata';
const IDB_VERSION = 3;
const IN_APP_CACHE_NAME = 'anivora-in-app-downloads-v1';
const OFFLINE_HLS_ORIGIN = 'https://anivora.offline/hls/';
const MIN_VALID_VIDEO_BYTES = 16 * 1024; // 16 KB minimum to reject HTML/JSON error stubs
const MAX_IN_MEMORY_BLOB_BYTES = 600 * 1024 * 1024; // Safety guard against mobile WebView OOM (~600 MB)
const PARTIAL_FLUSH_INTERVAL_BYTES = 2 * 1024 * 1024; // Persist partial progress every 2 MB for Pause/Resume

export type DownloadStatus = 'downloading' | 'paused' | 'completed' | 'failed';
export type DownloadStorageMode =
  | 'android_gallery'
  | 'app_indexeddb'
  | 'app_hls_cache'
  | 'in_app_stream'
  | 'none';

export interface OfflineDownloadItem {
  id: string;
  animeId?: string;
  episodeId?: string;
  tmdbId?: number;
  mediaType?: 'movie' | 'tv';
  title: string;
  episodeTitle?: string;
  posterUrl?: string;
  videoUrl: string;
  fileName: string;
  savedAt: number;
  status: DownloadStatus;
  progress: number; // 0..100
  downloadedBytes?: number;
  sizeBytes?: number;
  completedSegments?: number;
  totalSegments?: number;
  mimeType?: string;
  savedToGallery: boolean;
  storageMode: DownloadStorageMode;
  hasLocalBlob: boolean;
  nativeUri?: string;
  nativeFilePath?: string;
  errorMessage?: string;
  statusNote?: string;
}

export interface StartDownloadRequest {
  id?: string;
  animeId?: string;
  episodeId?: string;
  tmdbId?: number;
  mediaType?: 'movie' | 'tv';
  title: string;
  episodeTitle?: string;
  posterUrl?: string;
  videoUrl?: string;
  candidateUrls?: Array<string | undefined | null>;
  resolveDynamicUrl?: () => Promise<string | null | undefined>;
  allowStreamingSaveFallback?: boolean;
  resumeExisting?: boolean;
  onToast?: (message: string) => void;
}

interface PartialChunkState {
  chunks: Blob[];
  downloadedBytes: number;
  sizeBytes: number;
  videoUrl: string;
  mimeType: string;
}

interface HlsOfflineMetadata {
  manifest: string;
  mediaUrl: string;
  totalSegments: number;
  completedSegments: number;
  downloadedBytes: number;
  segmentUrls: string[];
}

interface AniVoraNativeDownloadBridge {
  startNativeVideoDownload?: (
    downloadId: string,
    url: string,
    fileName: string,
    title: string
  ) => boolean;
  cancelNativeVideoDownload?: (downloadId: string) => boolean;
  deleteNativeVideoDownload?: (contentUri: string, filePath: string) => boolean;
  openNativeVideo?: (contentUri: string, filePath: string) => boolean;
}

declare global {
  interface Window {
    AniVoraNative?: AniVoraNativeDownloadBridge & Record<string, any>;
  }
}

const activeWebControllers = new Map<string, AbortController>();
const activeNativeDownloadIds = new Set<string>();
const activeToastCallbacks = new Map<string, (msg: string) => void>();
const activeNativeFallbackRecords = new Map<string, { record: OfflineDownloadItem; allowFallback: boolean }>();
const activeRequestConfigs = new Map<string, StartDownloadRequest>();
const pausedDownloadIds = new Set<string>();
const cancelledDownloadIds = new Set<string>();
const deletedIdsInSession = new Set<string>();
let inMemoryDownloads: OfflineDownloadItem[] | null = null;
let hasReconciledBootStale = false;
let hasHydratedIdbMeta = false;
let nativeListenerAttached = false;

function safeInvokeNativeStartDownload(
  downloadId: string,
  url: string,
  fileName: string,
  title: string
): boolean {
  try {
    const bridge = typeof window !== 'undefined' ? window.AniVoraNative : undefined;
    if (bridge && typeof bridge.startNativeVideoDownload === 'function') {
      return Boolean(bridge.startNativeVideoDownload(downloadId, url, fileName, title));
    }
  } catch {
    // Fall back safely to in-app web download pipeline without throwing
  }
  return false;
}

function safeInvokeNativeCancelDownload(downloadId: string): void {
  try {
    const bridge = typeof window !== 'undefined' ? window.AniVoraNative : undefined;
    if (bridge && typeof bridge.cancelNativeVideoDownload === 'function') {
      bridge.cancelNativeVideoDownload(downloadId);
    }
  } catch {
    // Non-blocking
  }
}

export function isNativeAndroidGallerySupported(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(
    Capacitor.isNativePlatform() &&
      window.AniVoraNative &&
      typeof window.AniVoraNative.startNativeVideoDownload === 'function'
  );
}

export function formatBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function getDownloadStatusLabel(item: OfflineDownloadItem): string {
  const sizeStr =
    item.sizeBytes && item.sizeBytes >= MIN_VALID_VIDEO_BYTES
      ? ` · ${formatBytes(item.sizeBytes)}`
      : '';
  if (item.status === 'paused') {
    const segStr =
      item.totalSegments && item.completedSegments !== undefined
        ? ` · ${item.completedSegments}/${item.totalSegments} parts`
        : item.downloadedBytes
          ? ` · ${formatBytes(item.downloadedBytes)}`
          : '';
    return item.progress > 0
      ? `Paused (${item.progress}%${segStr}) · Tap Resume`
      : 'Paused · Tap Resume';
  }
  if (
    item.storageMode === 'android_gallery' &&
    item.savedToGallery &&
    (item.nativeUri || item.nativeFilePath)
  ) {
    return `Saved Offline & Gallery${sizeStr}`;
  }
  if (item.storageMode === 'app_hls_cache' && item.hasLocalBlob) {
    return `Saved Offline in App${sizeStr}`;
  }
  if (item.storageMode === 'app_indexeddb' && item.hasLocalBlob) {
    return `Saved Offline in App${sizeStr}`;
  }
  if (item.storageMode === 'in_app_stream') {
    return item.statusNote || 'Stream Saved · Watch in App (Online)';
  }
  return item.statusNote || `Saved in App Downloads${sizeStr}`;
}

export function sanitizeDownloadFileName(title: string, episodeTitle?: string): string {
  const combined =
    episodeTitle && episodeTitle.toLowerCase() !== 'full movie'
      ? `${title}_${episodeTitle}`
      : title;
  const cleaned = (combined || 'AniVora_Video')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 72);
  const base = cleaned || 'AniVora_Video';
  return /\.(mp4|mkv|webm|mov)$/i.test(base) ? base : `${base}.mp4`;
}

function isNonDownloadableEmbedUrl(url: string): boolean {
  const lower = url.toLowerCase();
  if (
    lower.includes('youtube.com/embed') ||
    lower.includes('youtu.be/') ||
    lower.includes('youtube.com/watch') ||
    lower.includes('t.me/') ||
    lower.includes('telegram.me/') ||
    lower.includes('vidsrc.') ||
    lower.includes('vidsrcme.') ||
    lower.includes('vidsrc-embed.') ||
    lower.includes('2embed.') ||
    lower.includes('superembed.') ||
    lower.includes('multiembed.') ||
    lower.includes('autoembed.') ||
    lower.includes('embedsu.') ||
    lower.includes('embed.su') ||
    lower.includes('vidrift.') ||
    lower.includes('vidnest.') ||
    lower.includes('viduki.') ||
    lower.includes('vidrock.') ||
    lower.includes('vidprime.') ||
    lower.includes('videasy.') ||
    lower.includes('vidplus.') ||
    lower.includes('vidking.') ||
    lower.includes('vidlink.') ||
    lower.includes('vidfast.') ||
    lower.includes('cloudnestra.') ||
    lower.includes('moviesapi.') ||
    lower.includes('smashystream.') ||
    lower.includes('rivestream.') ||
    lower.includes('nontongo.') ||
    lower.includes('player.vimeo.com') ||
    /\/embed\//i.test(lower)
  ) {
    return true;
  }
  return false;
}

function isHlsPlaylistUrl(url: string): boolean {
  return /\.m3u8(\?|$|#)/i.test(url) || /format=m3u8|playlist\.m3u8/i.test(url);
}

function isDirectFetchableMediaUrl(url: string): boolean {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  return !isNonDownloadableEmbedUrl(url) && !isHlsPlaylistUrl(url);
}

export function normalizeDownloadableUrl(rawUrl?: string | null): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  let trimmed = rawUrl.trim();
  if (!trimmed) return '';

  // Unwrap local /api/stream/render-stream?url=... or /api/companion/proxy?url=... wrappers (up to 2 hops)
  for (let hop = 0; hop < 2; hop++) {
    if (
      trimmed.includes('/api/stream/render-stream') ||
      trimmed.includes('/api/companion/proxy') ||
      trimmed.includes('/api/stream/proxy') ||
      trimmed.includes('/api/stream/blob-proxy') ||
      trimmed.includes('/api/stream/extract')
    ) {
      try {
        const parsed = new URL(
          trimmed,
          typeof window !== 'undefined' ? window.location.origin : 'https://localhost'
        );
        const inner = parsed.searchParams.get('url');
        if (inner && /^https?:\/\//i.test(inner)) {
          trimmed = inner.trim();
          continue;
        }
      } catch {
        // keep trimmed
      }
    }
    break;
  }

  // Normalize bare Render Telegram /stream/... path
  if (/^\/?stream\/[^/]+\/[^/\s]+/i.test(trimmed)) {
    const cleanPath = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
    return `https://movies-storag.onrender.com${cleanPath}`;
  }

  // Normalize Google Drive links to direct download endpoint
  const driveMatch =
    trimmed.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i) ||
    trimmed.match(/drive\.google\.com\/(?:open|uc)\?(?:[^#]*&)?id=([a-zA-Z0-9_-]+)/i) ||
    trimmed.match(/docs\.google\.com\/uc\?(?:[^#]*&)?id=([a-zA-Z0-9_-]+)/i);
  if (driveMatch?.[1]) {
    return `https://drive.usercontent.google.com/download?id=${encodeURIComponent(driveMatch[1])}&export=download&authuser=0&confirm=t`;
  }

  // Resolve relative /api/... routes against configured backend origin if present
  if (trimmed.startsWith('/api/')) {
    const resolvedApi = resolveBackendApiUrl(trimmed);
    if (/^https?:\/\//i.test(resolvedApi)) {
      return resolvedApi;
    }
    if (typeof window !== 'undefined' && window.location?.origin?.startsWith('http')) {
      return `${window.location.origin}${trimmed}`;
    }
  }

  if (!/^https?:\/\//i.test(trimmed)) return '';
  return trimmed;
}

export function resolveBestDownloadUrl(
  primaryUrl?: string | null,
  candidates: Array<string | undefined | null> = []
): string {
  const all = [primaryUrl, ...candidates];
  const valid: string[] = [];
  for (const raw of all) {
    const normalized = normalizeDownloadableUrl(raw);
    if (normalized && !valid.includes(normalized)) {
      valid.push(normalized);
    }
  }
  if (valid.length === 0) return '';

  // 1. Prefer direct Render /stream/, Google Drive, or direct MP4/MKV/WebM/MOV files
  const directFile = valid.find(
    (u) =>
      isDirectFetchableMediaUrl(u) &&
      (/movies-storag\.onrender\.com\/stream\//i.test(u) ||
        /onrender\.com\/stream\//i.test(u) ||
        /drive\.usercontent\.google\.com/i.test(u) ||
        /\.(mp4|mkv|webm|mov)(\?|$)/i.test(u))
  );
  if (directFile) return directFile;

  // 2. Otherwise any non-embed / non-HLS direct URL
  const anyDirect = valid.find((u) => isDirectFetchableMediaUrl(u));
  if (anyDirect) return anyDirect;

  // 3. Otherwise HLS (.m3u8) playlist URL (cached segment-by-segment strictly in-app!)
  const hlsUrl = valid.find((u) => isHlsPlaylistUrl(u));
  if (hlsUrl) return hlsUrl;

  // 4. Otherwise preserve active stream URL for strict in-app My Downloads playback
  return valid[0];
}

function isLikelyHtmlOrJsonChunk(bytes: Uint8Array): boolean {
  if (!bytes || bytes.byteLength === 0) return false;
  try {
    const sample = new TextDecoder('utf-8', { fatal: false })
      .decode(bytes.subarray(0, Math.min(256, bytes.byteLength)))
      .trim()
      .toLowerCase();
    return (
      sample.startsWith('<!doctype html') ||
      sample.startsWith('<html') ||
      sample.startsWith('<?xml') ||
      sample.startsWith('{"error"')
    );
  } catch {
    return false;
  }
}

function isLikelyHlsManifestChunk(bytes: Uint8Array): boolean {
  if (!bytes || bytes.byteLength === 0) return false;
  try {
    const sample = new TextDecoder('utf-8', { fatal: false })
      .decode(bytes.subarray(0, Math.min(128, bytes.byteLength)))
      .trimStart();
    return sample.startsWith('#EXTM3U');
  } catch {
    return false;
  }
}

// ============================================================================
// IndexedDB + Cache API Offline Storage (Strictly In-App, Resumable & Clean)
// ============================================================================
function openOfflineDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
      if (!db.objectStoreNames.contains(IDB_PARTIAL_STORE)) {
        db.createObjectStore(IDB_PARTIAL_STORE);
      }
      if (!db.objectStoreNames.contains(IDB_HLS_STORE)) {
        db.createObjectStore(IDB_HLS_STORE);
      }
      if (!db.objectStoreNames.contains(IDB_META_STORE)) {
        db.createObjectStore(IDB_META_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open offline media DB'));
  });
}

async function idbPut<T>(storeName: string, key: string, value: T): Promise<boolean> {
  try {
    const db = await openOfflineDb();
    return await new Promise<boolean>((resolve) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value, key);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
    });
  } catch {
    return false;
  }
}

async function idbGet<T>(storeName: string, key: string): Promise<T | null> {
  try {
    const db = await openOfflineDb();
    return await new Promise<T | null>((resolve) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => {
        db.close();
        resolve((req.result as T) ?? null);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    });
  } catch {
    return null;
  }
}

async function idbDelete(storeName: string, key: string): Promise<void> {
  try {
    const db = await openOfflineDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    });
  } catch {
    // ignore
  }
}

async function idbDeleteByPrefix(storeName: string, prefix: string): Promise<void> {
  try {
    const db = await openOfflineDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const req = store.openKeyCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        const k = String(cursor.key || '');
        if (k === prefix || k.startsWith(`${prefix}::`)) {
          store.delete(cursor.key);
        }
        cursor.continue();
      };
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    });
  } catch {
    // ignore
  }
}

async function saveBlobToIndexedDb(id: string, blob: Blob): Promise<boolean> {
  return idbPut(IDB_STORE, id, blob);
}

export async function getOfflineVideoBlob(id: string): Promise<Blob | null> {
  const fromIdb = await idbGet<Blob>(IDB_STORE, id);
  if (fromIdb instanceof Blob) return fromIdb;

  // Fallback check Cache API
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(IN_APP_CACHE_NAME);
      const match = await cache.match(`https://anivora.offline/downloads/${encodeURIComponent(id)}/video`);
      if (match) {
        const blob = await match.blob();
        if (blob && blob.size >= MIN_VALID_VIDEO_BYTES) return blob;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

async function putInAppCache(cachePath: string, body: BodyInit, contentType: string): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    const cache = await caches.open(IN_APP_CACHE_NAME);
    const url = cachePath.startsWith('http') ? cachePath : `https://anivora.offline/${cachePath}`;
    await cache.put(
      url,
      new Response(body, {
        status: 200,
        headers: { 'Content-Type': contentType },
      })
    );
  } catch {
    // Cache API quota or private mode fallback; IndexedDB already persists it
  }
}

async function getFromInAppCacheArrayBuffer(cacheUrl: string): Promise<ArrayBuffer | null> {
  if (typeof caches === 'undefined') return null;
  try {
    const cache = await caches.open(IN_APP_CACHE_NAME);
    const res = await cache.match(cacheUrl);
    if (!res) return null;
    return await res.arrayBuffer();
  } catch {
    return null;
  }
}

async function getFromInAppCacheText(cacheUrl: string): Promise<string | null> {
  if (typeof caches === 'undefined') return null;
  try {
    const cache = await caches.open(IN_APP_CACHE_NAME);
    const res = await cache.match(cacheUrl);
    if (!res) return null;
    return await res.text();
  } catch {
    return null;
  }
}

async function deleteFromInAppCacheById(id: string): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    const cache = await caches.open(IN_APP_CACHE_NAME);
    const keys = await cache.keys();
    const encodedId = encodeURIComponent(id);
    const hlsPrefix = `${OFFLINE_HLS_ORIGIN}${encodedId}/`;
    const filePrefix = `https://anivora.offline/downloads/${encodedId}/`;
    await Promise.all(
      keys
        .filter((req) => req.url.startsWith(hlsPrefix) || req.url.startsWith(filePrefix))
        .map((req) => cache.delete(req))
    );
  } catch {
    // ignore
  }
}

async function cleanupAllStoredMediaForId(id: string): Promise<void> {
  await Promise.all([
    idbDelete(IDB_STORE, id),
    idbDelete(IDB_PARTIAL_STORE, id),
    idbDeleteByPrefix(IDB_HLS_STORE, id),
    deleteFromInAppCacheById(id),
  ]);
}

// ============================================================================
// Metadata Persistence (In-Memory Mirror + localStorage + IndexedDB Metadata)
// ============================================================================
function normalizeDownloadRecords(
  parsed: unknown[],
  reconcileBootStale: boolean
): { items: OfflineDownloadItem[]; changed: boolean } {
  const isNative = Capacitor.isNativePlatform();
  let changed = false;

  const items = parsed
    .filter((item: any) => {
      if (!item || typeof item !== 'object' || !item.id) {
        changed = true;
        return false;
      }
      const idStr = String(item.id);
      if (deletedIdsInSession.has(idStr)) {
        changed = true;
        return false;
      }
      if (reconcileBootStale) {
        const rawErr = item.errorMessage ? String(item.errorMessage) : '';
        if (
          item.status === 'failed' &&
          /Previous download was interrupted|Video file not downloaded yet/i.test(rawErr)
        ) {
          changed = true;
          return false;
        }
        const hasPartialProgress =
          (typeof item.downloadedBytes === 'number' && item.downloadedBytes > 0) ||
          (typeof item.completedSegments === 'number' && item.completedSegments > 0);
        if (
          item.status === 'downloading' &&
          !activeWebControllers.has(idStr) &&
          !isNative &&
          !hasPartialProgress
        ) {
          changed = true;
          return false;
        }
      }
      return true;
    })
    .map((item: any) => {
      const idStr = String(item.id);
      const nativeUri = item.nativeUri ? String(item.nativeUri) : undefined;
      const nativeFilePath = item.nativeFilePath ? String(item.nativeFilePath) : undefined;
      const sizeBytes =
        typeof item.sizeBytes === 'number' && Number.isFinite(item.sizeBytes)
          ? item.sizeBytes
          : undefined;
      const downloadedBytes =
        typeof item.downloadedBytes === 'number' && Number.isFinite(item.downloadedBytes)
          ? item.downloadedBytes
          : undefined;
      const completedSegments =
        typeof item.completedSegments === 'number' && Number.isFinite(item.completedSegments)
          ? item.completedSegments
          : undefined;
      const totalSegments =
        typeof item.totalSegments === 'number' && Number.isFinite(item.totalSegments)
          ? item.totalSegments
          : undefined;
      const hasLocalBlob = Boolean(item.hasLocalBlob);
      const videoUrl = String(item.videoUrl || '');

      const hasRealAndroidGalleryFile = Boolean(
        isNative &&
          item.savedToGallery &&
          (nativeUri || nativeFilePath) &&
          (!sizeBytes || sizeBytes >= MIN_VALID_VIDEO_BYTES)
      );
      const hasRealHlsCache = Boolean(item.storageMode === 'app_hls_cache' && hasLocalBlob);
      const hasRealAppBlob = Boolean(
        hasLocalBlob &&
          item.storageMode !== 'app_hls_cache' &&
          (!sizeBytes || sizeBytes >= MIN_VALID_VIDEO_BYTES)
      );
      const hasInAppStreamSave = Boolean(
        item.storageMode === 'in_app_stream' ||
          item.storageMode === 'direct_fallback' ||
          item.storageMode === 'browser_stream'
      );

      let status: DownloadStatus =
        item.status === 'downloading' ||
        item.status === 'paused' ||
        item.status === 'failed' ||
        item.status === 'completed'
          ? item.status
          : 'failed';

      if (reconcileBootStale && status === 'downloading' && !activeWebControllers.has(idStr) && !isNative) {
        status = 'paused';
        changed = true;
      }

      const progress =
        typeof item.progress === 'number'
          ? Math.max(0, Math.min(100, Math.round(item.progress)))
          : 0;
      const errorMessage = item.errorMessage ? String(item.errorMessage) : undefined;
      const statusNote =
        status === 'paused' && !item.statusNote?.includes('Paused')
          ? 'Paused · Tap Resume'
          : item.statusNote
            ? String(item.statusNote)
            : undefined;

      let storageMode: DownloadStorageMode = 'none';
      if (hasRealAndroidGalleryFile) {
        storageMode = 'android_gallery';
      } else if (hasRealHlsCache) {
        storageMode = 'app_hls_cache';
      } else if (hasRealAppBlob) {
        storageMode = 'app_indexeddb';
      } else if (hasInAppStreamSave) {
        storageMode = 'in_app_stream';
      }

      if (status === 'completed' && storageMode === 'none') {
        storageMode = 'in_app_stream';
      }

      return {
        id: idStr,
        animeId: item.animeId ? String(item.animeId) : idStr,
        episodeId: item.episodeId ? String(item.episodeId) : undefined,
        tmdbId: typeof item.tmdbId === 'number' && item.tmdbId > 0 ? item.tmdbId : undefined,
        mediaType: (item.mediaType === 'tv'
          ? 'tv'
          : item.mediaType === 'movie'
            ? 'movie'
            : undefined) as 'movie' | 'tv' | undefined,
        title: String(item.title || 'AniVora Video'),
        episodeTitle: item.episodeTitle ? String(item.episodeTitle) : undefined,
        posterUrl: item.posterUrl ? String(item.posterUrl) : '',
        videoUrl,
        fileName: String(
          item.fileName || sanitizeDownloadFileName(item.title || 'AniVora_Video', item.episodeTitle)
        ),
        savedAt: Number(item.savedAt) || Date.now(),
        status,
        progress,
        downloadedBytes,
        sizeBytes,
        completedSegments,
        totalSegments,
        mimeType: item.mimeType ? String(item.mimeType) : undefined,
        savedToGallery: hasRealAndroidGalleryFile,
        storageMode,
        hasLocalBlob: hasRealAppBlob || hasRealHlsCache,
        nativeUri,
        nativeFilePath,
        errorMessage,
        statusNote,
      };
    });

  return { items, changed };
}

function hydrateOfflineDownloadsFromIndexedDb(): void {
  if (typeof window === 'undefined' || hasHydratedIdbMeta) return;
  hasHydratedIdbMeta = true;

  void idbGet<OfflineDownloadItem[]>(IDB_META_STORE, 'records').then((stored) => {
    if (!Array.isArray(stored) || stored.length === 0) {
      const current = readOfflineDownloads();
      if (current.length > 0) {
        void idbPut(IDB_META_STORE, 'records', current.slice(0, 60));
      }
      return;
    }

    const { items: idbNormalized } = normalizeDownloadRecords(stored, !hasReconciledBootStale);
    const current = readOfflineDownloads();
    const byId = new Map<string, OfflineDownloadItem>();
    for (const item of current) {
      byId.set(item.id, item);
    }

    let addedFromIdb = false;
    for (const item of idbNormalized) {
      if (deletedIdsInSession.has(item.id)) continue;
      if (!byId.has(item.id)) {
        byId.set(item.id, item);
        addedFromIdb = true;
      }
    }

    if (addedFromIdb) {
      const merged = Array.from(byId.values())
        .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))
        .slice(0, 60);
      inMemoryDownloads = merged;
      try {
        localStorage.setItem(OFFLINE_DOWNLOADS_KEY, JSON.stringify(merged));
      } catch {
        // ignore quota errors
      }
      window.dispatchEvent(new CustomEvent(DOWNLOADS_EVENT));
    }
  });
}

export function readOfflineDownloads(forceRefreshFromStorage = false): OfflineDownloadItem[] {
  if (typeof window === 'undefined') return [];

  if (!forceRefreshFromStorage && inMemoryDownloads !== null) {
    return [...inMemoryDownloads];
  }

  try {
    const raw = localStorage.getItem(OFFLINE_DOWNLOADS_KEY);
    if (!raw) {
      hasReconciledBootStale = true;
      if (inMemoryDownloads === null) inMemoryDownloads = [];
      return [...inMemoryDownloads];
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      hasReconciledBootStale = true;
      if (inMemoryDownloads === null) inMemoryDownloads = [];
      return [...inMemoryDownloads];
    }

    const shouldReconcile = !hasReconciledBootStale;
    hasReconciledBootStale = true;
    const { items, changed } = normalizeDownloadRecords(parsed, shouldReconcile);
    inMemoryDownloads = items;

    if (changed) {
      try {
        localStorage.setItem(OFFLINE_DOWNLOADS_KEY, JSON.stringify(items.slice(0, 60)));
      } catch {
        // ignore quota errors
      }
      void idbPut(IDB_META_STORE, 'records', items.slice(0, 60));
    }
    return [...items];
  } catch {
    hasReconciledBootStale = true;
    return inMemoryDownloads ? [...inMemoryDownloads] : [];
  }
}

function writeOfflineDownloads(items: OfflineDownloadItem[]): void {
  if (typeof window === 'undefined') return;
  const trimmed = items.slice(0, 60);
  inMemoryDownloads = [...trimmed];
  try {
    localStorage.setItem(OFFLINE_DOWNLOADS_KEY, JSON.stringify(trimmed));
  } catch {
    // Even if localStorage is full/blocked in an iframe, in-memory mirror + IndexedDB persist it cleanly
  }
  void idbPut(IDB_META_STORE, 'records', trimmed);
  window.dispatchEvent(new CustomEvent(DOWNLOADS_EVENT));
}

function upsertDownloadRecord(record: OfflineDownloadItem): OfflineDownloadItem {
  deletedIdsInSession.delete(record.id);
  const existing = readOfflineDownloads();
  const idx = existing.findIndex((item) => item.id === record.id);
  const merged = idx >= 0 ? { ...existing[idx], ...record } : record;
  if (idx >= 0) {
    existing[idx] = merged;
  } else {
    existing.unshift(merged);
  }
  writeOfflineDownloads(existing);
  return merged;
}

function patchDownloadRecord(
  id: string,
  patch: Partial<OfflineDownloadItem>,
  fallbackRecord?: OfflineDownloadItem
): OfflineDownloadItem | null {
  const existing = readOfflineDownloads();
  const idx = existing.findIndex((item) => item.id === id);
  if (idx < 0) {
    if (fallbackRecord && !deletedIdsInSession.has(id)) {
      const created: OfflineDownloadItem = { ...fallbackRecord, ...patch, id };
      existing.unshift(created);
      writeOfflineDownloads(existing);
      return created;
    }
    return null;
  }
  const updated = { ...existing[idx], ...patch };
  existing[idx] = updated;
  writeOfflineDownloads(existing);
  return updated;
}

export function getDownloadRecordById(id: string): OfflineDownloadItem | undefined {
  return readOfflineDownloads().find((item) => item.id === id);
}

export function useOfflineDownloads(): OfflineDownloadItem[] {
  const [items, setItems] = useState<OfflineDownloadItem[]>(() => readOfflineDownloads());

  useEffect(() => {
    ensureNativeDownloadListener();
    hydrateOfflineDownloadsFromIndexedDb();
    setItems(readOfflineDownloads());

    const syncLocal = () => setItems(readOfflineDownloads(false));
    const syncCrossTab = (ev: StorageEvent) => {
      if (!ev.key || ev.key === OFFLINE_DOWNLOADS_KEY) {
        setItems(readOfflineDownloads(true));
      }
    };
    window.addEventListener(DOWNLOADS_EVENT, syncLocal);
    window.addEventListener('storage', syncCrossTab);
    return () => {
      window.removeEventListener(DOWNLOADS_EVENT, syncLocal);
      window.removeEventListener('storage', syncCrossTab);
    };
  }, []);

  return items;
}

// ============================================================================
// Android Native Event Listener Bridge (Strictly In-App Fallback, Zero Redirects)
// ============================================================================
function ensureNativeDownloadListener(): void {
  if (typeof window === 'undefined' || nativeListenerAttached) return;
  nativeListenerAttached = true;

  window.addEventListener('anivora-native-download-event', (ev: Event) => {
    const detail = (ev as CustomEvent)?.detail;
    if (!detail || !detail.downloadId) return;

    const id = String(detail.downloadId);
    const status = String(detail.status || '');
    const toastCb = activeToastCallbacks.get(id);

    if (status === 'downloading') {
      const rawPct = Number(detail.progress);
      const safePct = Number.isFinite(rawPct) ? Math.max(0, Math.min(99, Math.round(rawPct))) : 0;
      const dlBytes = Number(detail.downloadedBytes) || 0;
      const totBytes = Number(detail.totalBytes) || undefined;
      patchDownloadRecord(id, {
        status: 'downloading',
        progress: safePct,
        downloadedBytes: dlBytes,
        sizeBytes: totBytes,
        statusNote:
          safePct > 0
            ? totBytes
              ? `Saving to Device · ${formatBytes(dlBytes)} / ${formatBytes(totBytes)}`
              : `Saving to Device · ${formatBytes(dlBytes)}`
            : 'Connecting to media server...',
        errorMessage: undefined,
      });
      return;
    }

    if (status === 'completed') {
      activeNativeDownloadIds.delete(id);
      const pendingFallback = activeNativeFallbackRecords.get(id);
      activeNativeFallbackRecords.delete(id);
      const downloadedBytes = Number(detail.downloadedBytes) || 0;
      const totalBytes = Number(detail.totalBytes) || downloadedBytes;
      const nativeUri = detail.nativeUri ? String(detail.nativeUri) : undefined;
      const nativeFilePath = detail.nativeFilePath ? String(detail.nativeFilePath) : undefined;
      const storageFolder = detail.storageFolder ? String(detail.storageFolder) : '';

      if (downloadedBytes < MIN_VALID_VIDEO_BYTES || (!nativeUri && !nativeFilePath)) {
        if (pendingFallback?.allowFallback) {
          completeAsInAppStreamSave(
            pendingFallback.record,
            'Stream Saved · Watch in App (Online)',
            toastCb,
            'Direct file unavailable · Saved in My Downloads to watch inside AniVora.'
          );
          activeToastCallbacks.delete(id);
          return;
        }
        patchDownloadRecord(id, {
          status: 'failed',
          progress: 0,
          savedToGallery: false,
          storageMode: 'none',
          errorMessage: 'Download produced an empty file — tap Retry.',
        });
        toastCb?.('Download could not be saved — tap Retry.');
        activeToastCallbacks.delete(id);
        return;
      }

      const savedToGallery = Boolean(detail.savedToGallery && (nativeUri || nativeFilePath));
      const folderLabel =
        storageFolder === 'Download/AniVora'
          ? 'Saved to Downloads & My Downloads'
          : savedToGallery
            ? 'Saved Offline & Gallery'
            : 'Saved Offline in App';
      patchDownloadRecord(id, {
        status: 'completed',
        progress: 100,
        downloadedBytes,
        sizeBytes: totalBytes,
        savedToGallery,
        storageMode: savedToGallery ? 'android_gallery' : 'app_indexeddb',
        nativeUri,
        nativeFilePath,
        fileName: detail.fileName ? String(detail.fileName) : undefined,
        savedAt: Date.now(),
        statusNote: `${folderLabel} · ${formatBytes(totalBytes)}`,
        errorMessage: undefined,
      });
      toastCb?.(
        storageFolder === 'Download/AniVora'
          ? `Saved (${formatBytes(totalBytes)}) to Device Downloads & My Downloads!`
          : savedToGallery
            ? `Saved (${formatBytes(totalBytes)}) to Phone Gallery & My Downloads!`
            : `Saved (${formatBytes(totalBytes)}) to My Downloads!`
      );
      activeToastCallbacks.delete(id);
      return;
    }

    if (status === 'cancelled') {
      activeNativeDownloadIds.delete(id);
      activeNativeFallbackRecords.delete(id);
      if (pausedDownloadIds.has(id)) {
        return;
      }
      const remaining = readOfflineDownloads().filter((item) => item.id !== id);
      writeOfflineDownloads(remaining);
      toastCb?.('Download cancelled.');
      activeToastCallbacks.delete(id);
      return;
    }

    if (status === 'hls_fallback') {
      activeNativeDownloadIds.delete(id);
      const pendingFallback = activeNativeFallbackRecords.get(id);
      activeNativeFallbackRecords.delete(id);
      if (pendingFallback?.record?.videoUrl) {
        const ctrl = new AbortController();
        activeWebControllers.set(id, ctrl);
        void runHlsInAppDownloadPipeline(
          pendingFallback.record,
          ctrl,
          pendingFallback.allowFallback,
          toastCb
        ).finally(() => {
          activeWebControllers.delete(id);
          activeToastCallbacks.delete(id);
        });
        return;
      }
      activeToastCallbacks.delete(id);
      return;
    }

    if (status === 'restricted') {
      activeNativeDownloadIds.delete(id);
      const pendingFallback = activeNativeFallbackRecords.get(id);
      activeNativeFallbackRecords.delete(id);
      if (pendingFallback?.record) {
        if (pendingFallback.allowFallback) {
          completeAsInAppStreamSave(
            pendingFallback.record,
            'Stream Saved · Watch in App (Online)',
            toastCb,
            'Protected stream host blocks direct file download · Saved in My Downloads to watch inside AniVora.'
          );
          activeToastCallbacks.delete(id);
          return;
        }
      }
      const reason = String(detail.error || 'Protected stream — watch inside AniVora.');
      patchDownloadRecord(id, {
        status: 'completed',
        progress: 100,
        savedToGallery: false,
        storageMode: 'in_app_stream',
        hasLocalBlob: false,
        statusNote: 'Stream Saved · Watch in App (Online)',
        errorMessage: undefined,
      });
      toastCb?.(reason);
      activeToastCallbacks.delete(id);
      return;
    }

    if (status === 'failed') {
      // Native download failed: show the REAL error with Retry. No misleading "saved" note, no slow web fallback.
      activeNativeDownloadIds.delete(id);
      activeNativeFallbackRecords.delete(id);
      activeWebControllers.delete(id);
      const failMsg = String(detail.error || 'Download failed. Tap Retry.');
      patchDownloadRecord(id, {
        status: 'failed',
        statusNote: failMsg,
        errorMessage: failMsg,
      });
      activeToastCallbacks.delete(id);
      toastCb?.(`Download failed: ${failMsg}`);
    }
  });
}

if (typeof window !== 'undefined') {
  ensureNativeDownloadListener();
}

// ============================================================================
// Local Blob Export Helper (Strictly Local blob: URLs ONLY, Zero External Links)
// ============================================================================
function triggerLocalBlobSave(blobUrl: string, fileName: string): void {
  if (typeof document === 'undefined' || !blobUrl.startsWith('blob:')) return;
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = fileName;
  a.rel = 'noopener noreferrer';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    try {
      document.body.removeChild(a);
    } catch {
      // ignore
    }
  }, 500);
}

function buildBackendProxyDownloadUrl(targetUrl: string, fileName: string): string {
  if (typeof window === 'undefined') return '';
  const path = `/api/download/video?url=${encodeURIComponent(targetUrl)}&filename=${encodeURIComponent(fileName)}`;
  if (Capacitor.isNativePlatform()) {
    const resolved = resolveBackendApiUrl(path);
    return /^https?:\/\//i.test(resolved) ? resolved : '';
  }
  const origin = window.location.origin || '';
  if (!origin || origin.startsWith('file://')) {
    return '';
  }
  return `${origin}${path}`;
}

function buildRenderStreamProxyUrl(targetUrl: string): string {
  if (typeof window === 'undefined') return '';
  if (!/onrender\.com|archive\.org/i.test(targetUrl)) return '';
  const path = `/api/stream/render-stream?url=${encodeURIComponent(targetUrl)}&full=1`;
  if (Capacitor.isNativePlatform()) {
    const resolved = resolveBackendApiUrl(path);
    return /^https?:\/\//i.test(resolved) ? resolved : '';
  }
  const origin = window.location.origin || '';
  if (!origin || origin.startsWith('file://')) {
    return '';
  }
  return `${origin}${path}`;
}

function buildCorsBlobProxyUrl(targetUrl: string): string {
  if (typeof window === 'undefined') return '';
  if (!/^https?:\/\//i.test(targetUrl)) return '';
  const path = `/api/stream/blob-proxy?url=${encodeURIComponent(targetUrl)}`;
  if (Capacitor.isNativePlatform()) {
    const resolved = resolveBackendApiUrl(path);
    return /^https?:\/\//i.test(resolved) ? resolved : '';
  }
  const origin = window.location.origin || '';
  if (!origin || origin.startsWith('file://')) {
    return '';
  }
  return `${origin}${path}`;
}

async function withPromiseTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), timeoutMs);
      }),
    ]);
  } catch {
    return fallback;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function fetchWithHeaderTimeout(
  url: string,
  parentSignal: AbortSignal,
  timeoutMs: number,
  extraHeaders?: Record<string, string>
): Promise<Response> {
  if (parentSignal.aborted) {
    const abortErr = new Error('Download cancelled');
    abortErr.name = 'AbortError';
    throw abortErr;
  }
  const attemptCtrl = new AbortController();
  const onParentAbort = () => attemptCtrl.abort();
  parentSignal.addEventListener('abort', onParentAbort, { once: true });
  const timer = setTimeout(() => attemptCtrl.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method: 'GET',
      signal: attemptCtrl.signal,
      mode: 'cors',
      credentials: 'omit',
      headers: extraHeaders,
    });
  } catch (err: any) {
    if (parentSignal.aborted) {
      const abortErr = new Error('Download cancelled');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    if (err?.name === 'AbortError') {
      throw new Error('Stream server connection timed out');
    }
    throw err;
  } finally {
    clearTimeout(timer);
    parentSignal.removeEventListener('abort', onParentAbort);
  }
}

async function fetchInAppBytesWithCorsFallback(
  url: string,
  signal: AbortSignal,
  timeoutMs = 12000
): Promise<{ ok: boolean; status: number; data: ArrayBuffer | null; text?: string; finalUrl: string; contentType: string }> {
  const proxyUrl = buildCorsBlobProxyUrl(url);
  const attempts = [url, ...(proxyUrl && proxyUrl !== url ? [proxyUrl] : [])];

  for (const target of attempts) {
    if (signal.aborted) {
      throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    }
    try {
      const res = await fetchWithHeaderTimeout(target, signal, timeoutMs);
      if (!res.ok) continue;
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      const buf = await res.arrayBuffer();
      if (!buf || buf.byteLength === 0) continue;
      const probe = new Uint8Array(buf.slice(0, Math.min(256, buf.byteLength)));
      if (isLikelyHtmlOrJsonChunk(probe)) continue;
      return {
        ok: true,
        status: res.status,
        data: buf,
        finalUrl: target === proxyUrl ? url : res.url || url,
        contentType,
      };
    } catch (err: any) {
      if (err?.name === 'AbortError') throw err;
    }
  }
  return { ok: false, status: 0, data: null, finalUrl: url, contentType: '' };
}

async function readChunkWithTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  parentSignal: AbortSignal,
  timeoutMs = 15000
): Promise<ReadableStreamReadResult<Uint8Array>> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          if (parentSignal.aborted) {
            const abortErr = new Error('Download cancelled');
            abortErr.name = 'AbortError';
            reject(abortErr);
          } else {
            reject(new Error('Stream transfer stalled'));
          }
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

function completeAsInAppStreamSave(
  record: OfflineDownloadItem,
  note: string,
  onToast?: (msg: string) => void,
  toastMessage?: string
): OfflineDownloadItem {
  const persisted = upsertDownloadRecord({
    ...record,
    status: 'completed',
    progress: 100,
    savedToGallery: false,
    storageMode: 'in_app_stream',
    hasLocalBlob: false,
    savedAt: Date.now(),
    errorMessage: undefined,
    statusNote: note,
  });
  if (getDownloadRecordById(record.id)) {
    onToast?.(toastMessage || note);
  }
  return persisted;
}

// ============================================================================
// In-App HLS (.m3u8) Segment & Manifest Downloader (Supports Pause / Resume)
// ============================================================================
function resolveRelativeHlsUrl(ref: string, base: string): string {
  try {
    return new URL(ref, base).toString();
  } catch {
    return ref;
  }
}

function pickBestHlsVariantUrl(masterText: string, masterUrl: string): string | null {
  const lines = masterText.split(/\r?\n/).map((l) => l.trim());
  const variants: Array<{ url: string; bandwidth: number; height: number }> = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const bwMatch = line.match(/BANDWIDTH=(\d+)/i);
      const resMatch = line.match(/RESOLUTION=\d+x(\d+)/i);
      const bandwidth = bwMatch ? Number(bwMatch[1]) : 0;
      const height = resMatch ? Number(resMatch[1]) : 0;

      for (let j = i + 1; j < lines.length; j++) {
        const nextLine = lines[j];
        if (!nextLine || nextLine.startsWith('#')) continue;
        variants.push({
          url: resolveRelativeHlsUrl(nextLine, masterUrl),
          bandwidth,
          height,
        });
        break;
      }
    }
  }

  if (variants.length === 0) return null;
  // Prefer crisp 720p/1080p variant cleanly without bloating mobile storage with 4K streams
  const hdPreferred = variants
    .filter((v) => v.height > 0 && v.height <= 1080)
    .sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
  if (hdPreferred.length > 0) return hdPreferred[0].url;

  return variants.sort((a, b) => b.bandwidth - a.bandwidth)[0].url;
}

async function runHlsInAppDownloadPipeline(
  record: OfflineDownloadItem,
  controller: AbortController,
  allowStreamingSaveFallback: boolean,
  onToast?: (msg: string) => void
): Promise<void> {
  const encodedId = encodeURIComponent(record.id);

  try {
    // Check if resuming existing parsed HLS metadata
    let meta = await idbGet<HlsOfflineMetadata>(IDB_HLS_STORE, `${record.id}::meta`);
    const keyItems: Array<{ virtualUrl: string; sourceUrl: string; cacheKey: string }> = [];
    const initItems: Array<{ virtualUrl: string; sourceUrl: string; cacheKey: string }> = [];

    if (!meta || !meta.manifest || !Array.isArray(meta.segmentUrls) || meta.segmentUrls.length === 0) {
      patchDownloadRecord(record.id, {
        status: 'downloading',
        progress: 0,
        statusNote: 'Reading HLS stream playlist...',
      });

      const firstRes = await fetchInAppBytesWithCorsFallback(record.videoUrl, controller.signal, 14000);
      if (!firstRes.ok || !firstRes.data) {
        throw new Error('Unable to read HLS playlist from active server');
      }

      let playlistText = new TextDecoder('utf-8').decode(firstRes.data);
      let mediaUrl = firstRes.finalUrl || record.videoUrl;

      if (!playlistText.includes('#EXTM3U')) {
        throw new Error('Active server did not return a valid HLS playlist');
      }

      if (playlistText.includes('#EXT-X-STREAM-INF')) {
        const variantUrl = pickBestHlsVariantUrl(playlistText, mediaUrl);
        if (variantUrl) {
          const mediaRes = await fetchInAppBytesWithCorsFallback(variantUrl, controller.signal, 14000);
          if (mediaRes.ok && mediaRes.data) {
            const mediaText = new TextDecoder('utf-8').decode(mediaRes.data);
            if (mediaText.includes('#EXTM3U')) {
              playlistText = mediaText;
              mediaUrl = mediaRes.finalUrl || variantUrl;
            }
          }
        }
      }

      const rawLines = playlistText.split(/\r?\n/);
      const segmentUrls: string[] = [];
      const rewrittenLines: string[] = [];
      let hasEndList = false;

      for (const rawLine of rawLines) {
        const line = rawLine.trim();
        if (!line) {
          rewrittenLines.push(rawLine);
          continue;
        }
        if (line === '#EXT-X-ENDLIST') {
          hasEndList = true;
        }
        if (line.startsWith('#EXT-X-KEY:')) {
          const uriMatch = line.match(/URI="([^"]+)"/i);
          if (uriMatch?.[1]) {
            const kIdx = keyItems.length;
            const virtualUrl = `${OFFLINE_HLS_ORIGIN}${encodedId}/key/${kIdx}`;
            const sourceUrl = resolveRelativeHlsUrl(uriMatch[1], mediaUrl);
            keyItems.push({ virtualUrl, sourceUrl, cacheKey: `${record.id}::key::${kIdx}` });
            rewrittenLines.push(line.replace(uriMatch[1], virtualUrl));
            continue;
          }
        }
        if (line.startsWith('#EXT-X-MAP:')) {
          const uriMatch = line.match(/URI="([^"]+)"/i);
          if (uriMatch?.[1]) {
            const mIdx = initItems.length;
            const virtualUrl = `${OFFLINE_HLS_ORIGIN}${encodedId}/init/${mIdx}`;
            const sourceUrl = resolveRelativeHlsUrl(uriMatch[1], mediaUrl);
            initItems.push({ virtualUrl, sourceUrl, cacheKey: `${record.id}::init::${mIdx}` });
            rewrittenLines.push(line.replace(uriMatch[1], virtualUrl));
            continue;
          }
        }
        if (line.startsWith('#')) {
          rewrittenLines.push(line);
          continue;
        }

        // Cap exceptionally massive playlists safely to stay within browser IndexedDB quota
        if (segmentUrls.length >= 2500) {
          break;
        }

        const segIdx = segmentUrls.length;
        const absSegUrl = resolveRelativeHlsUrl(line, mediaUrl);
        segmentUrls.push(absSegUrl);
        rewrittenLines.push(`${OFFLINE_HLS_ORIGIN}${encodedId}/seg/${segIdx}`);
      }

      if (segmentUrls.length === 0) {
        throw new Error('HLS playlist contains zero playable segments');
      }

      if (!hasEndList) {
        rewrittenLines.push('#EXT-X-ENDLIST');
      }

      // Download and store decryption keys & init segments upfront
      for (const kItem of keyItems) {
        const kRes = await fetchInAppBytesWithCorsFallback(kItem.sourceUrl, controller.signal, 10000);
        if (kRes.ok && kRes.data) {
          await idbPut(IDB_HLS_STORE, kItem.cacheKey, kRes.data);
          await putInAppCache(kItem.virtualUrl, kRes.data, 'application/octet-stream');
        }
      }
      for (const iItem of initItems) {
        const iRes = await fetchInAppBytesWithCorsFallback(iItem.sourceUrl, controller.signal, 12000);
        if (iRes.ok && iRes.data) {
          await idbPut(IDB_HLS_STORE, iItem.cacheKey, iRes.data);
          await putInAppCache(iItem.virtualUrl, iRes.data, 'video/mp4');
        }
      }

      meta = {
        manifest: rewrittenLines.join('\n'),
        mediaUrl,
        totalSegments: segmentUrls.length,
        completedSegments: 0,
        downloadedBytes: 0,
        segmentUrls,
      };
      await idbPut(IDB_HLS_STORE, `${record.id}::meta`, meta);
    }

    const totalSegments = meta.segmentUrls.length;
    let completedSegments = 0;
    let downloadedBytes = meta.downloadedBytes || 0;
    let lastEmitAt = 0;

    // Sequential/resumable segment caching directly into IndexedDB + Cache API
    for (let segIdx = 0; segIdx < totalSegments; segIdx++) {
      if (pausedDownloadIds.has(record.id)) {
        meta.completedSegments = completedSegments;
        meta.downloadedBytes = downloadedBytes;
        await idbPut(IDB_HLS_STORE, `${record.id}::meta`, meta);
        const pct = Math.max(1, Math.min(99, Math.round((completedSegments / totalSegments) * 100)));
        patchDownloadRecord(record.id, {
          status: 'paused',
          progress: pct,
          downloadedBytes,
          completedSegments,
          totalSegments,
          statusNote: `Paused (${completedSegments}/${totalSegments} parts) · Tap Resume`,
        });
        return;
      }

      if (cancelledDownloadIds.has(record.id) || controller.signal.aborted) {
        throw Object.assign(new Error('Download cancelled'), { name: 'AbortError' });
      }

      // Skip already-cached segments when resuming
      const existingSeg = await idbGet<ArrayBuffer>(IDB_HLS_STORE, `${record.id}::seg::${segIdx}`);
      if (existingSeg && existingSeg.byteLength > 0) {
        completedSegments++;
        continue;
      }

      const segUrl = meta.segmentUrls[segIdx];
      const segRes = await fetchInAppBytesWithCorsFallback(segUrl, controller.signal, 18000);
      if (!segRes.ok || !segRes.data) {
        throw new Error(`Segment ${segIdx + 1}/${totalSegments} unavailable`);
      }

      await idbPut(IDB_HLS_STORE, `${record.id}::seg::${segIdx}`, segRes.data);
      await putInAppCache(
        `${OFFLINE_HLS_ORIGIN}${encodedId}/seg/${segIdx}`,
        segRes.data,
        'video/mp2t'
      );

      completedSegments++;
      downloadedBytes += segRes.data.byteLength;

      if (downloadedBytes > MAX_IN_MEMORY_BLOB_BYTES) {
        break;
      }

      const now = Date.now();
      if (now - lastEmitAt >= 200 || completedSegments === totalSegments) {
        lastEmitAt = now;
        const pct = Math.max(1, Math.min(99, Math.round((completedSegments / totalSegments) * 100)));
        patchDownloadRecord(record.id, {
          status: 'downloading',
          progress: pct,
          downloadedBytes,
          completedSegments,
          totalSegments,
          statusNote: `Caching offline (${completedSegments}/${totalSegments} parts)`,
        });
      }
    }

    // Store final rewritten manifest for instant offline HLS playback
    const finalManifestUrl = `${OFFLINE_HLS_ORIGIN}${encodedId}/index.m3u8`;
    meta.completedSegments = completedSegments;
    meta.downloadedBytes = downloadedBytes;
    await idbPut(IDB_HLS_STORE, `${record.id}::meta`, meta);
    await putInAppCache(finalManifestUrl, meta.manifest, 'application/vnd.apple.mpegurl');

    patchDownloadRecord(
      record.id,
      {
        status: 'completed',
        progress: 100,
        downloadedBytes,
        sizeBytes: downloadedBytes,
        completedSegments,
        totalSegments,
        savedToGallery: false,
        storageMode: 'app_hls_cache',
        hasLocalBlob: true,
        savedAt: Date.now(),
        errorMessage: undefined,
        statusNote: `Saved Offline in App · ${formatBytes(downloadedBytes)}`,
      },
      record
    );

    if (getDownloadRecordById(record.id)) {
      onToast?.(`Saved Offline (${formatBytes(downloadedBytes)}) in My Downloads!`);
    }
  } catch (err: any) {
    if (pausedDownloadIds.has(record.id)) {
      const currentRec = getDownloadRecordById(record.id);
      patchDownloadRecord(record.id, {
        status: 'paused',
        progress: currentRec?.progress || 0,
        statusNote: 'Paused · Tap Resume',
      });
      return;
    }

    if (cancelledDownloadIds.has(record.id) || err?.name === 'AbortError') {
      await cleanupAllStoredMediaForId(record.id);
      const remaining = readOfflineDownloads().filter((item) => item.id !== record.id);
      writeOfflineDownloads(remaining);
      onToast?.('Download cancelled.');
      return;
    }

    if (allowStreamingSaveFallback) {
      completeAsInAppStreamSave(
        record,
        'Stream Saved · Watch in App (Online)',
        onToast,
        'Direct HLS caching blocked by stream host · Saved in My Downloads to watch in AniVora.'
      );
      return;
    }

    const reason = err?.message || 'Unable to cache HLS stream';
    patchDownloadRecord(record.id, {
      status: 'failed',
      progress: 0,
      storageMode: 'none',
      hasLocalBlob: false,
      errorMessage: `${reason} · Tap Retry`,
    });
    onToast?.(`Download paused/failed: ${reason}`);
  }
}

// ============================================================================
// Core Unified Download Launcher (100% Strictly In-App, Zero External Redirects)
// ============================================================================
export async function startMediaDownload(req: StartDownloadRequest): Promise<OfflineDownloadItem | null> {
  ensureNativeDownloadListener();

  const downloadId =
    req.id ||
    (req.episodeId ? `${req.animeId || 'media'}__${req.episodeId}` : req.animeId || `dl_${Date.now()}`);
  const fileName = sanitizeDownloadFileName(req.title, req.episodeTitle);

  pausedDownloadIds.delete(downloadId);
  cancelledDownloadIds.delete(downloadId);
  activeRequestConfigs.set(downloadId, req);

  // Prevent duplicate concurrent download for same item (web OR native Android)
  const existing = getDownloadRecordById(downloadId);
  if (
    existing?.status === 'downloading' &&
    (activeWebControllers.has(downloadId) || activeNativeDownloadIds.has(downloadId))
  ) {
    req.onToast?.(
      existing.progress > 0
        ? `Already downloading (${existing.progress}%)...`
        : 'Checking active server stream...'
    );
    return existing;
  }

  let resolvedUrl = resolveBestDownloadUrl(req.videoUrl, req.candidateUrls || []);
  const resumeProgress =
    req.resumeExisting && existing?.progress && existing.progress > 0 ? existing.progress : 0;

  const initialRecord: OfflineDownloadItem = {
    id: downloadId,
    animeId: req.animeId || downloadId,
    episodeId: req.episodeId,
    tmdbId: req.tmdbId,
    mediaType: req.mediaType,
    title: req.title || 'AniVora Video',
    episodeTitle: req.episodeTitle,
    posterUrl: req.posterUrl || '',
    videoUrl: resolvedUrl || existing?.videoUrl || '',
    fileName,
    savedAt: Date.now(),
    status: 'downloading',
    progress: resumeProgress,
    downloadedBytes: req.resumeExisting ? existing?.downloadedBytes || 0 : 0,
    sizeBytes: req.resumeExisting ? existing?.sizeBytes : undefined,
    completedSegments: req.resumeExisting ? existing?.completedSegments : undefined,
    totalSegments: req.resumeExisting ? existing?.totalSegments : undefined,
    savedToGallery: false,
    storageMode: 'none',
    hasLocalBlob: false,
    errorMessage: undefined,
    statusNote: req.resumeExisting ? 'Resuming download in App...' : 'Checking active server stream...',
  };

  const controller = new AbortController();
  activeWebControllers.set(downloadId, controller);
  deletedIdsInSession.delete(downloadId);

  upsertDownloadRecord(initialRecord);
  if (req.onToast) {
    activeToastCallbacks.set(downloadId, req.onToast);
  }

  void (async () => {
    try {
      // 1. Optional dynamic resolution (never leaves app or changes servers)
      if (!resolvedUrl && typeof req.resolveDynamicUrl === 'function') {
        patchDownloadRecord(
          downloadId,
          {
            progress: resumeProgress,
            statusNote: 'Resolving active server stream...',
          },
          initialRecord
        );
        const dynamicCandidate = await withPromiseTimeout(req.resolveDynamicUrl(), 7000, null);
        if (pausedDownloadIds.has(downloadId)) {
          patchDownloadRecord(
            downloadId,
            { status: 'paused', statusNote: 'Paused · Tap Resume' },
            initialRecord
          );
          return;
        }
        if (cancelledDownloadIds.has(downloadId) || controller.signal.aborted) {
          throw Object.assign(new Error('Cancelled'), { name: 'AbortError' });
        }
        if (dynamicCandidate) {
          resolvedUrl = resolveBestDownloadUrl(dynamicCandidate, req.candidateUrls || []);
        }
      }

      if (!resolvedUrl && existing?.videoUrl) {
        resolvedUrl = resolveBestDownloadUrl(existing.videoUrl);
      }

      // 2. If still no direct media URL, save strictly inside My Downloads for in-app playback with honest status
      if (!resolvedUrl) {
        if (req.allowStreamingSaveFallback !== false) {
          completeAsInAppStreamSave(
            initialRecord,
            'Stream Saved · Watch in App (Online)',
            req.onToast,
            'No direct downloadable file on active server · Saved in My Downloads to watch in AniVora.'
          );
          return;
        }
        patchDownloadRecord(downloadId, {
          status: 'failed',
          progress: 0,
          storageMode: 'none',
          errorMessage: 'Active stream not ready — start playing or tap Retry.',
        });
        req.onToast?.('Active stream is not ready yet — tap Retry while playing.');
        return;
      }

      // 3. Unwrap Render stream wrapper page if needed
      let finalDownloadUrl = resolvedUrl;
      if (isRenderStreamUrl(resolvedUrl)) {
        patchDownloadRecord(downloadId, {
          progress: resumeProgress,
          videoUrl: resolvedUrl,
          statusNote: 'Connecting to media server...',
        });
        pingRenderKeepAlive(resolvedUrl, true);
        const extracted = await withPromiseTimeout(
          resolveRenderPlayableStreamUrl(resolvedUrl, { preferDownload: true }),
          6000,
          { resolvedUrl, downloadUrl: resolvedUrl, isHtmlPage: false } as any
        );
        if (pausedDownloadIds.has(downloadId)) {
          patchDownloadRecord(downloadId, { status: 'paused', statusNote: 'Paused · Tap Resume' });
          return;
        }
        if (cancelledDownloadIds.has(downloadId) || controller.signal.aborted) {
          throw Object.assign(new Error('Cancelled'), { name: 'AbortError' });
        }
        if (extracted?.downloadUrl || extracted?.resolvedUrl) {
          finalDownloadUrl = extracted.downloadUrl || extracted.resolvedUrl;
        }
      }

      // 4. Non-downloadable iframe embed URL -> NEVER fake byte progress or redirect externally; store honestly in My Downloads!
      if (isNonDownloadableEmbedUrl(finalDownloadUrl)) {
        completeAsInAppStreamSave(
          { ...initialRecord, videoUrl: finalDownloadUrl },
          'Stream Saved · Watch in App (Online)',
          req.onToast,
          'Protected stream host blocks offline file download · Saved in My Downloads to watch inside AniVora.'
        );
        return;
      }

      const activeRecord: OfflineDownloadItem = {
        ...initialRecord,
        videoUrl: finalDownloadUrl,
        progress: resumeProgress,
        statusNote: 'Connecting to media server...',
      };
      patchDownloadRecord(downloadId, {
        videoUrl: finalDownloadUrl,
        progress: activeRecord.progress,
        statusNote: activeRecord.statusNote,
      });

      // 5. HLS (.m3u8) stream -> download playlist & segments directly into IndexedDB + Cache API!
      if (isHlsPlaylistUrl(finalDownloadUrl)) {
        await runHlsInAppDownloadPipeline(
          activeRecord,
          controller,
          req.allowStreamingSaveFallback !== false,
          req.onToast
        );
        return;
      }

      // 6a. Android APK: native downloader (resumable mp4 + HLS) saves the episode to Movies/AniVora
      if (
        !req.resumeExisting &&
        Capacitor.isNativePlatform() &&
        /^https?:\/\//i.test(finalDownloadUrl) &&
        typeof window !== 'undefined' &&
        typeof (window.AniVoraNative as any)?.startHlsVideoDownload === 'function'
      ) {
        activeNativeFallbackRecords.set(downloadId, {
          record: activeRecord,
          allowFallback: req.allowStreamingSaveFallback !== false,
        });
        const hlsStarted = Boolean(
          (window.AniVoraNative as any).startHlsVideoDownload(
            downloadId,
            finalDownloadUrl,
            fileName,
            720,
            'hi'
          )
        );
        if (hlsStarted) {
          activeNativeDownloadIds.add(downloadId);
          activeWebControllers.delete(downloadId);
          req.onToast?.('Downloading to Movies/AniVora...');
          return;
        }
        activeNativeFallbackRecords.delete(downloadId);
      }

      // 6. PATH A (Android APK): Native background MediaStore / Downloads folder saver for direct video files
      const hasExistingWebPartial = Boolean(
        req.resumeExisting && (await idbGet<PartialChunkState>(IDB_PARTIAL_STORE, downloadId))
      );
      if (
        !hasExistingWebPartial &&
        isNativeAndroidGallerySupported() &&
        /^https?:\/\//i.test(finalDownloadUrl)
      ) {
        activeNativeFallbackRecords.set(downloadId, {
          record: activeRecord,
          allowFallback: req.allowStreamingSaveFallback !== false,
        });
        const started = safeInvokeNativeStartDownload(
          downloadId,
          finalDownloadUrl,
          fileName,
          req.episodeTitle ? `${req.title} - ${req.episodeTitle}` : req.title
        );
        if (started) {
          activeNativeDownloadIds.add(downloadId);
          activeWebControllers.delete(downloadId);
          req.onToast?.('Saving to Device Downloads & My Downloads...');
          return;
        }
        activeNativeFallbackRecords.delete(downloadId);
      }

      // 7. PATH B: Resumable In-App Chunk Downloader -> IndexedDB + Cache API
      await runWebDownloadPipeline(
        activeRecord,
        controller,
        req.allowStreamingSaveFallback !== false,
        req.onToast
      );
    } catch (err: any) {
      if (pausedDownloadIds.has(downloadId)) {
        const currentRec = getDownloadRecordById(downloadId);
        patchDownloadRecord(downloadId, {
          status: 'paused',
          progress: currentRec?.progress || 0,
          statusNote: 'Paused · Tap Resume',
        });
        return;
      }
      if (cancelledDownloadIds.has(downloadId) || err?.name === 'AbortError') {
        await cleanupAllStoredMediaForId(downloadId);
        const remaining = readOfflineDownloads().filter((item) => item.id !== downloadId);
        writeOfflineDownloads(remaining);
        req.onToast?.('Download cancelled.');
        return;
      }
      // Never leave an unhandled error or stuck downloading spinner on APK or web!
      if (req.allowStreamingSaveFallback !== false) {
        completeAsInAppStreamSave(
          { ...initialRecord, videoUrl: resolvedUrl || initialRecord.videoUrl },
          'Stream Saved · Watch in App (Online)',
          req.onToast,
          'Direct file unavailable · Saved in My Downloads to watch inside AniVora.'
        );
      }
    } finally {
      activeWebControllers.delete(downloadId);
      if (!activeNativeDownloadIds.has(downloadId)) {
        activeToastCallbacks.delete(downloadId);
      }
    }
  })();

  return initialRecord;
}

function parseContentTotalBytes(res: Response, resumeOffset = 0): number {
  const cr = res.headers.get('content-range') || '';
  const crMatch = cr.match(/\/(\d+)\s*$/);
  if (crMatch?.[1]) {
    const parsedCr = Number(crMatch[1]);
    if (Number.isFinite(parsedCr) && parsedCr > 0) return parsedCr;
  }
  const cl = Number(res.headers.get('content-length') || 0);
  if (Number.isFinite(cl) && cl > 0) {
    return res.status === 206 ? resumeOffset + cl : cl;
  }
  return 0;
}

async function runWebDownloadPipeline(
  record: OfflineDownloadItem,
  controller: AbortController,
  allowStreamingSaveFallback: boolean,
  onToast?: (msg: string) => void
): Promise<void> {
  const proxyUrl = buildBackendProxyDownloadUrl(record.videoUrl, record.fileName);
  const renderProxyUrl = buildRenderStreamProxyUrl(record.videoUrl);
  const blobProxyUrl = buildCorsBlobProxyUrl(record.videoUrl);
  const fetchCandidates: Array<{ url: string; timeoutMs: number }> = [];
  if (proxyUrl) fetchCandidates.push({ url: proxyUrl, timeoutMs: 12000 });
  if (renderProxyUrl) fetchCandidates.push({ url: renderProxyUrl, timeoutMs: 11000 });
  if (blobProxyUrl) fetchCandidates.push({ url: blobProxyUrl, timeoutMs: 11000 });
  fetchCandidates.push({ url: record.videoUrl, timeoutMs: 9000 });

  // Load any previously paused chunks from IndexedDB
  const existingPartial = await idbGet<PartialChunkState>(IDB_PARTIAL_STORE, record.id);
  let savedBlobs: Blob[] =
    existingPartial &&
    Array.isArray(existingPartial.chunks) &&
    existingPartial.downloadedBytes > 0 &&
    existingPartial.videoUrl === record.videoUrl
      ? [...existingPartial.chunks]
      : [];
  let resumeOffset = savedBlobs.reduce((sum, b) => sum + b.size, 0);

  const pendingBytes: Uint8Array[] = [];
  let pendingByteLen = 0;
  let downloadedBytes = resumeOffset;
  let totalBytes = existingPartial?.sizeBytes || record.sizeBytes || 0;
  let mimeType = existingPartial?.mimeType || 'video/mp4';

  const flushPendingToIndexedDb = async () => {
    if (pendingByteLen > 0) {
      savedBlobs.push(new Blob(pendingBytes as BlobPart[], { type: mimeType }));
      pendingBytes.length = 0;
      pendingByteLen = 0;
    }
    if (savedBlobs.length > 0) {
      await idbPut<PartialChunkState>(IDB_PARTIAL_STORE, record.id, {
        chunks: savedBlobs,
        downloadedBytes,
        sizeBytes: totalBytes,
        videoUrl: record.videoUrl,
        mimeType,
      });
    }
  };

  try {
    let response: Response | null = null;
    let lastErrorReason = 'Stream source is currently unreachable';

    for (const candidate of fetchCandidates) {
      if (pausedDownloadIds.has(record.id) || cancelledDownloadIds.has(record.id) || controller.signal.aborted) {
        break;
      }
      try {
        const rangeHeaders =
          resumeOffset > 0 ? { Range: `bytes=${resumeOffset}-` } : undefined;
        const res = await fetchWithHeaderTimeout(
          candidate.url,
          controller.signal,
          candidate.timeoutMs,
          rangeHeaders
        );

        if (res.status === 416 && resumeOffset > 0) {
          // Existing partial bytes are already complete
          break;
        }

        if (!res.ok) {
          let serverErr = `Server returned HTTP ${res.status}`;
          try {
            const errJson = await res.clone().json();
            if (errJson?.error) serverErr = String(errJson.error);
          } catch {
            // ignore non-json
          }
          lastErrorReason = serverErr;
          continue;
        }

        const ct = (res.headers.get('content-type') || '').toLowerCase();
        // If server returned an HLS playlist for a generic URL, switch cleanly to in-app HLS cacher!
        if (ct.includes('application/vnd.apple.mpegurl') || ct.includes('mpegurl')) {
          await idbDelete(IDB_PARTIAL_STORE, record.id);
          await runHlsInAppDownloadPipeline(
            record,
            controller,
            allowStreamingSaveFallback,
            onToast
          );
          return;
        }

        if ((ct.includes('text/html') || ct.includes('application/json')) && !ct.includes('video/')) {
          lastErrorReason = 'Stream host returned an embed/player page';
          continue;
        }

        // If upstream ignored Range and returned 200 OK instead of 206, restart cleanly from byte 0
        if (resumeOffset > 0 && res.status !== 206) {
          savedBlobs = [];
          resumeOffset = 0;
          downloadedBytes = 0;
          await idbDelete(IDB_PARTIAL_STORE, record.id);
        }

        response = res;
        const rawCt = (res.headers.get('content-type') || 'video/mp4').split(';')[0];
        mimeType = rawCt.startsWith('video/') ? rawCt : 'video/mp4';
        totalBytes = parseContentTotalBytes(res, resumeOffset) || totalBytes;
        break;
      } catch (err: any) {
        if (err?.name === 'AbortError') throw err;
        lastErrorReason = err?.message || 'Unable to reach media server';
      }
    }

    if (pausedDownloadIds.has(record.id)) {
      await flushPendingToIndexedDb();
      const pct = totalBytes > 0 ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)) : record.progress;
      patchDownloadRecord(record.id, {
        status: 'paused',
        progress: pct,
        downloadedBytes,
        sizeBytes: totalBytes || undefined,
        statusNote: 'Paused · Tap Resume',
      });
      return;
    }

    if (!response) {
      if (allowStreamingSaveFallback) {
        completeAsInAppStreamSave(
          record,
          'Stream Saved · Watch in App (Online)',
          onToast,
          'Direct file blocked by stream host · Saved in My Downloads to watch inside AniVora.'
        );
        return;
      }
      patchDownloadRecord(record.id, {
        status: 'failed',
        progress: 0,
        savedToGallery: false,
        storageMode: 'none',
        hasLocalBlob: false,
        errorMessage: `${lastErrorReason}. Tap Retry or Play in App.`,
      });
      onToast?.(`Download unavailable: ${lastErrorReason}`);
      return;
    }

    const reader = response.body?.getReader();
    let lastEmitAt = 0;
    let verifiedFirstChunk = resumeOffset > 0;

    if (reader) {
      while (true) {
        if (pausedDownloadIds.has(record.id)) {
          try {
            await reader.cancel();
          } catch {
            // ignore
          }
          await flushPendingToIndexedDb();
          const pct =
            totalBytes > 0
              ? Math.min(99, Math.max(1, Math.round((downloadedBytes / totalBytes) * 100)))
              : downloadedBytes > 0
                ? Math.min(95, Math.max(1, Math.round(Math.log10(1 + downloadedBytes / (256 * 1024)) * 35)))
                : 0;
          patchDownloadRecord(record.id, {
            status: 'paused',
            progress: pct,
            downloadedBytes,
            sizeBytes: totalBytes || undefined,
            statusNote: 'Paused · Tap Resume',
          });
          onToast?.(`Paused at ${pct}% (${formatBytes(downloadedBytes)})`);
          return;
        }

        const { done, value } = await readChunkWithTimeout(reader, controller.signal, 15000);
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        if (!verifiedFirstChunk) {
          verifiedFirstChunk = true;
          if (isLikelyHlsManifestChunk(value)) {
            try {
              await reader.cancel();
            } catch {
              // ignore
            }
            await idbDelete(IDB_PARTIAL_STORE, record.id);
            await runHlsInAppDownloadPipeline(
              record,
              controller,
              allowStreamingSaveFallback,
              onToast
            );
            return;
          }
          if (isLikelyHtmlOrJsonChunk(value)) {
            try {
              await reader.cancel();
            } catch {
              // ignore
            }
            throw new Error('Protected stream returned a webpage instead of a direct video file');
          }
        }

        pendingBytes.push(value);
        pendingByteLen += value.byteLength;
        downloadedBytes += value.byteLength;

        if (pendingByteLen >= PARTIAL_FLUSH_INTERVAL_BYTES) {
          await flushPendingToIndexedDb();
        }

        if (downloadedBytes >= MAX_IN_MEMORY_BLOB_BYTES) {
          try {
            await reader.cancel();
          } catch {
            // ignore
          }
          throw new Error('Video exceeds in-app offline browser storage cap');
        }

        const now = Date.now();
        if (now - lastEmitAt >= 180) {
          lastEmitAt = now;
          const pct =
            totalBytes > 0
              ? Math.min(99, Math.max(1, Math.round((downloadedBytes / totalBytes) * 100)))
              : Math.min(95, Math.max(1, Math.round(Math.log10(1 + downloadedBytes / (256 * 1024)) * 35)));
          patchDownloadRecord(record.id, {
            status: 'downloading',
            progress: pct,
            downloadedBytes,
            sizeBytes: totalBytes || undefined,
            statusNote: totalBytes
              ? `Downloading in App · ${formatBytes(downloadedBytes)} / ${formatBytes(totalBytes)}`
              : `Downloading in App · ${formatBytes(downloadedBytes)}`,
          });
        }
      }
    } else {
      const arrBuf = await response.arrayBuffer();
      const uint8 = new Uint8Array(arrBuf);
      if (isLikelyHlsManifestChunk(uint8)) {
        await runHlsInAppDownloadPipeline(
          record,
          controller,
          allowStreamingSaveFallback,
          onToast
        );
        return;
      }
      if (isLikelyHtmlOrJsonChunk(uint8)) {
        throw new Error('Protected stream returned a webpage instead of a direct video file');
      }
      pendingBytes.push(uint8);
      pendingByteLen += uint8.byteLength;
      downloadedBytes += uint8.byteLength;
    }

    if (downloadedBytes < MIN_VALID_VIDEO_BYTES) {
      throw new Error(`Stream returned an incomplete video stub (${downloadedBytes} bytes)`);
    }
    if (totalBytes > 0 && downloadedBytes < totalBytes * 0.98) {
      throw new Error('Download interrupted before reaching 100%');
    }

    if (pendingByteLen > 0) {
      savedBlobs.push(new Blob(pendingBytes as BlobPart[], { type: mimeType }));
      pendingBytes.length = 0;
      pendingByteLen = 0;
    }

    const finalBlob = new Blob(savedBlobs, { type: mimeType });
    const savedOffline = await saveBlobToIndexedDb(record.id, finalBlob);
    await idbDelete(IDB_PARTIAL_STORE, record.id);
    if (savedOffline) {
      await putInAppCache(
        `downloads/${encodeURIComponent(record.id)}/video`,
        finalBlob,
        mimeType
      );
    }

    if (!savedOffline && allowStreamingSaveFallback) {
      completeAsInAppStreamSave(
        record,
        'Stream Saved · Watch in App (Online)',
        onToast,
        'Offline storage quota reached · Saved in My Downloads to watch inside AniVora.'
      );
      return;
    }

    patchDownloadRecord(
      record.id,
      {
        status: 'completed',
        progress: 100,
        downloadedBytes: finalBlob.size,
        sizeBytes: finalBlob.size,
        mimeType,
        savedToGallery: false,
        storageMode: savedOffline ? 'app_indexeddb' : 'in_app_stream',
        hasLocalBlob: savedOffline,
        savedAt: Date.now(),
        errorMessage: undefined,
        statusNote: `Saved Offline in App (${formatBytes(finalBlob.size)})`,
      },
      record
    );

    if (getDownloadRecordById(record.id)) {
      onToast?.(`Saved Offline (${formatBytes(finalBlob.size)}) in My Downloads!`);
    }
  } catch (err: any) {
    if (pausedDownloadIds.has(record.id)) {
      await flushPendingToIndexedDb();
      const pct =
        totalBytes > 0
          ? Math.min(99, Math.max(1, Math.round((downloadedBytes / totalBytes) * 100)))
          : record.progress;
      patchDownloadRecord(record.id, {
        status: 'paused',
        progress: pct,
        downloadedBytes,
        sizeBytes: totalBytes || undefined,
        statusNote: 'Paused · Tap Resume',
      });
      onToast?.(pct > 0 ? `Download paused at ${pct}%` : 'Download paused.');
      return;
    }

    if (cancelledDownloadIds.has(record.id) || err?.name === 'AbortError' || controller.signal.aborted) {
      await cleanupAllStoredMediaForId(record.id);
      const remaining = readOfflineDownloads().filter((item) => item.id !== record.id);
      writeOfflineDownloads(remaining);
      onToast?.('Download cancelled.');
      return;
    }

    if (allowStreamingSaveFallback) {
      await idbDelete(IDB_PARTIAL_STORE, record.id);
      const isCapErr = /storage cap/i.test(String(err?.message || ''));
      completeAsInAppStreamSave(
        record,
        'Stream Saved · Watch in App (Online)',
        onToast,
        isCapErr
          ? 'Video exceeds browser offline cache limit · Saved in My Downloads to watch in AniVora.'
          : 'Direct file blocked by stream host · Saved in My Downloads to watch inside AniVora.'
      );
      return;
    }

    const reason = err?.message || 'Unable to download video stream';
    patchDownloadRecord(record.id, {
      status: 'failed',
      progress: 0,
      savedToGallery: false,
      storageMode: 'none',
      hasLocalBlob: false,
      errorMessage: reason,
    });
    onToast?.(`Download unavailable: ${reason}`);
  }
}

export function pauseMediaDownload(id: string): void {
  const existing = getDownloadRecordById(id);
  if (!existing || existing.status !== 'downloading') return;

  pausedDownloadIds.add(id);
  const webCtrl = activeWebControllers.get(id);
  if (webCtrl) {
    webCtrl.abort();
    activeWebControllers.delete(id);
  }
  if (activeNativeDownloadIds.has(id)) {
    safeInvokeNativeCancelDownload(id);
    activeNativeDownloadIds.delete(id);
    activeNativeFallbackRecords.delete(id);
  }

  patchDownloadRecord(id, {
    status: 'paused',
    statusNote: existing.progress > 0 ? `Paused (${existing.progress}%) · Tap Resume` : 'Paused · Tap Resume',
  });
}

export async function resumeMediaDownload(
  id: string,
  onToast?: (msg: string) => void
): Promise<OfflineDownloadItem | null> {
  const existing = getDownloadRecordById(id);
  if (!existing) return null;

  const savedReq = activeRequestConfigs.get(id);
  return startMediaDownload({
    ...(savedReq || {}),
    id: existing.id,
    animeId: existing.animeId,
    episodeId: existing.episodeId,
    tmdbId: existing.tmdbId,
    mediaType: existing.mediaType,
    title: existing.title,
    episodeTitle: existing.episodeTitle,
    posterUrl: existing.posterUrl,
    videoUrl: existing.videoUrl || savedReq?.videoUrl,
    allowStreamingSaveFallback: savedReq?.allowStreamingSaveFallback ?? true,
    resumeExisting: true,
    onToast: onToast || savedReq?.onToast,
  });
}

export function cancelMediaDownload(id: string): void {
  pausedDownloadIds.delete(id);
  cancelledDownloadIds.add(id);
  deletedIdsInSession.add(id);
  activeRequestConfigs.delete(id);

  const webCtrl = activeWebControllers.get(id);
  if (webCtrl) {
    webCtrl.abort();
    activeWebControllers.delete(id);
  }
  safeInvokeNativeCancelDownload(id);
  activeNativeDownloadIds.delete(id);
  activeNativeFallbackRecords.delete(id);

  void cleanupAllStoredMediaForId(id);
  const remaining = readOfflineDownloads().filter((item) => item.id !== id);
  writeOfflineDownloads(remaining);
  activeToastCallbacks.delete(id);
}

export async function deleteMediaDownload(id: string): Promise<void> {
  const existing = getDownloadRecordById(id);
  cancelMediaDownload(id);
  await cleanupAllStoredMediaForId(id);

  if (existing && (existing.nativeUri || existing.nativeFilePath)) {
    const nativeBridge = typeof window !== 'undefined' ? window.AniVoraNative : undefined;
    if (nativeBridge && typeof nativeBridge.deleteNativeVideoDownload === 'function') {
      try {
        nativeBridge.deleteNativeVideoDownload(existing.nativeUri || '', existing.nativeFilePath || '');
      } catch {
        // non-blocking
      }
    }
  }
}

export async function getOfflinePlayableSource(
  item: OfflineDownloadItem
): Promise<{ src: string; isObjectUrl: boolean; isOffline: boolean; isOfflineHls?: boolean }> {
  // 1. Check cached offline HLS manifest + segments in IndexedDB / Cache API
  if (item.storageMode === 'app_hls_cache' && item.hasLocalBlob) {
    const meta = await idbGet<HlsOfflineMetadata>(IDB_HLS_STORE, `${item.id}::meta`);
    const cachedManifest =
      meta?.manifest ||
      (await getFromInAppCacheText(`${OFFLINE_HLS_ORIGIN}${encodeURIComponent(item.id)}/index.m3u8`));
    if (cachedManifest) {
      return {
        src: `${OFFLINE_HLS_ORIGIN}${encodeURIComponent(item.id)}/index.m3u8`,
        isObjectUrl: false,
        isOffline: true,
        isOfflineHls: true,
      };
    }
  }

  // 2. Check Web IndexedDB / Cache API Blob first (100% offline!)
  if (item.hasLocalBlob) {
    const blob = await getOfflineVideoBlob(item.id);
    if (blob && blob.size >= MIN_VALID_VIDEO_BYTES) {
      return {
        src: URL.createObjectURL(blob),
        isObjectUrl: true,
        isOffline: true,
      };
    }
  }

  // 3. Check Android native downloaded file path via Capacitor.convertFileSrc (100% offline!)
  if (item.nativeFilePath && Capacitor.isNativePlatform()) {
    try {
      const converted = Capacitor.convertFileSrc(item.nativeFilePath);
      if (converted) {
        return {
          src: converted,
          isObjectUrl: false,
          isOffline: true,
        };
      }
    } catch {
      // fall through
    }
  }

  // 4. Fallback to in-app stream URL (strictly inside AniVora, marked isOffline: false)
  if (item.videoUrl) {
    return {
      src: item.videoUrl,
      isObjectUrl: false,
      isOffline: false,
    };
  }

  return { src: '', isObjectUrl: false, isOffline: false };
}

export async function attachOfflineHlsToVideoElement(
  downloadId: string,
  videoEl: HTMLVideoElement
): Promise<() => void> {
  const encodedId = encodeURIComponent(downloadId);
  const meta = await idbGet<HlsOfflineMetadata>(IDB_HLS_STORE, `${downloadId}::meta`);
  const manifestText =
    meta?.manifest ||
    (await getFromInAppCacheText(`${OFFLINE_HLS_ORIGIN}${encodedId}/index.m3u8`)) ||
    '';

  if (!manifestText || !Hls.isSupported()) {
    return () => {};
  }

  const BaseLoader = Hls.DefaultConfig.loader;
  class OfflineIdbHlsLoader extends BaseLoader {
    override load(
      context: LoaderContext,
      config: LoaderConfiguration,
      callbacks: LoaderCallbacks<LoaderContext>
    ): void {
      if (!context.url.startsWith(OFFLINE_HLS_ORIGIN)) {
        super.load(context, config, callbacks);
        return;
      }

      const now = performance.now();
      const cleanPath = context.url.slice(OFFLINE_HLS_ORIGIN.length);

      void (async () => {
        try {
          if (cleanPath.endsWith('/index.m3u8')) {
            const len = manifestText.length;
            this.stats.loaded = len;
            this.stats.total = len;
            this.stats.loading = { start: now, first: now + 1, end: now + 2 };
            callbacks.onSuccess(
              { url: context.url, data: manifestText },
              this.stats,
              context,
              null
            );
            return;
          }

          const segMatch = cleanPath.match(/^([^/]+)\/(seg|key|init)\/(\d+)$/);
          if (segMatch) {
            const [, rawItemEncId, assetType, assetIdx] = segMatch;
            const decodedId = decodeURIComponent(rawItemEncId);
            const idbKey = `${decodedId}::${assetType}::${assetIdx}`;
            const buf =
              (await idbGet<ArrayBuffer>(IDB_HLS_STORE, idbKey)) ||
              (await getFromInAppCacheArrayBuffer(context.url));
            if (buf && buf.byteLength > 0) {
              this.stats.loaded = buf.byteLength;
              this.stats.total = buf.byteLength;
              this.stats.loading = { start: now, first: now + 1, end: now + 2 };
              callbacks.onSuccess(
                { url: context.url, data: buf },
                this.stats,
                context,
                null
              );
              return;
            }
          }

          callbacks.onError(
            { code: 404, text: 'Offline HLS segment missing' },
            context,
            null,
            this.stats
          );
        } catch {
          callbacks.onError(
            { code: 500, text: 'Offline HLS read failed' },
            context,
            null,
            this.stats
          );
        }
      })();
    }
  }

  const hls = new Hls({
    loader: OfflineIdbHlsLoader as any,
    enableWorker: false,
  });
  hls.loadSource(`${OFFLINE_HLS_ORIGIN}${encodedId}/index.m3u8`);
  hls.attachMedia(videoEl);
  hls.on(Hls.Events.MANIFEST_PARSED, () => {
    void videoEl.play().catch(() => {});
  });

  return () => {
    try {
      hls.destroy();
    } catch {
      // ignore
    }
  };
}

export function openInNativeGalleryPlayer(item: OfflineDownloadItem): boolean {
  try {
    const nativeBridge = typeof window !== 'undefined' ? window.AniVoraNative : undefined;
    if (nativeBridge && typeof nativeBridge.openNativeVideo === 'function') {
      if (item.nativeUri || item.nativeFilePath) {
        return Boolean(nativeBridge.openNativeVideo(item.nativeUri || '', item.nativeFilePath || ''));
      }
    }
  } catch {
    // Non-blocking fallback
  }
  return false;
}

export async function saveExistingDownloadToDevice(
  item: OfflineDownloadItem,
  onToast?: (msg: string) => void
): Promise<void> {
  // Export local verified Blob cleanly to device Downloads without ever navigating to external URLs
  if (item.hasLocalBlob && item.storageMode === 'app_indexeddb') {
    const blob = await getOfflineVideoBlob(item.id);
    if (blob && blob.size >= MIN_VALID_VIDEO_BYTES) {
      const url = URL.createObjectURL(blob);
      triggerLocalBlobSave(url, item.fileName);
      setTimeout(() => {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      }, 20000);
      onToast?.(`Exported (${formatBytes(blob.size)}) from My Downloads!`);
      return;
    }
  }

  if (item.storageMode === 'app_hls_cache') {
    onToast?.('Saved Offline inside My Downloads! Tap Play to watch offline.');
    return;
  }

  if (item.storageMode === 'in_app_stream' && !item.videoUrl) {
    onToast?.('Saved in My Downloads — tap Play to watch inside AniVora.');
    return;
  }

  await startMediaDownload({
    id: item.id,
    animeId: item.animeId,
    episodeId: item.episodeId,
    tmdbId: item.tmdbId,
    mediaType: item.mediaType,
    title: item.title,
    episodeTitle: item.episodeTitle,
    posterUrl: item.posterUrl,
    videoUrl: item.videoUrl,
    allowStreamingSaveFallback: true,
    onToast,
  });
}
