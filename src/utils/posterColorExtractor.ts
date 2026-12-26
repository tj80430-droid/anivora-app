import { Capacitor } from '@capacitor/core';
import type { Anime } from '../types';

export interface AmbientPalette {
  primary: [number, number, number];
  secondary: [number, number, number];
  source: 'extracted' | 'fallback';
  key: string;
}

const PALETTE_STORAGE_KEY = 'anivora_poster_palette_v3';
const LEGACY_PALETTE_STORAGE_KEY = 'anivora_poster_palette_v2';
const memoryCache = new Map<string, AmbientPalette>();
const inFlightExtractions = new Map<string, Promise<AmbientPalette>>();
const failedExtractionUrls = new Set<string>();

let lastGlobalScrollAt = 0;
let lastGlobalScrollDateNow = 0;
let scrollTrackerInstalled = false;

export function ensureGlobalScrollTracker(): void {
  if (scrollTrackerInstalled || typeof window === 'undefined') return;
  scrollTrackerInstalled = true;
  const markScrolling = () => {
    const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (nowPerf - lastGlobalScrollAt < 64) return;
    lastGlobalScrollAt = nowPerf;
    lastGlobalScrollDateNow = Date.now();
  };
  window.addEventListener('scroll', markScrolling, { passive: true, capture: true });
  window.addEventListener('touchmove', markScrolling, { passive: true, capture: true });
  window.addEventListener('wheel', markScrolling, { passive: true, capture: true });
}

export function getLastGlobalScrollAt(): number {
  return lastGlobalScrollDateNow;
}

function scheduleWhenScrollIdle(task: () => void, retriesLeft = 4): void {
  if (typeof window === 'undefined') {
    task();
    return;
  }
  const idleThreshold = Capacitor.isNativePlatform() ? 360 : 280;
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const sinceScroll = now - lastGlobalScrollAt;
  if (sinceScroll < idleThreshold && retriesLeft > 0) {
    window.setTimeout(
      () => scheduleWhenScrollIdle(task, retriesLeft - 1),
      Math.max(90, idleThreshold + 20 - sinceScroll)
    );
    return;
  }
  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  };
  if (typeof win.requestIdleCallback === 'function') {
    win.requestIdleCallback(task, { timeout: 240 });
  } else {
    window.setTimeout(task, 32);
  }
}

function rememberFailedExtraction(url: string): void {
  if (!url) return;
  failedExtractionUrls.add(url);
  if (failedExtractionUrls.size > 400) {
    const oldest = failedExtractionUrls.values().next().value;
    if (oldest) failedExtractionUrls.delete(oldest);
  }
}

const CURATED_CINEMA_PALETTES: Array<{
  primary: [number, number, number];
  secondary: [number, number, number];
}> = [
  { primary: [232, 46, 74], secondary: [245, 145, 38] }, // Crimson Amber
  { primary: [32, 168, 224], secondary: [88, 101, 242] }, // Sapphire Cyan
  { primary: [16, 185, 129], secondary: [56, 189, 248] }, // Emerald Mist
  { primary: [234, 138, 36], secondary: [214, 48, 72] }, // Solar Gold
  { primary: [139, 92, 246], secondary: [236, 72, 153] }, // Mystic Violet Rose
  { primary: [14, 165, 164], secondary: [99, 102, 241] }, // Frontier Teal Indigo
  { primary: [239, 68, 68], secondary: [168, 85, 247] }, // Scarlet Dusk
  { primary: [59, 130, 246], secondary: [45, 212, 191] }, // Cobalt Aurora
  { primary: [217, 119, 6], secondary: [16, 185, 129] }, // Amber Forest
  { primary: [225, 29, 116], secondary: [99, 102, 241] }, // Neon Magenta Indigo
];

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      default:
        h = (rn - gn) / d + 4;
        break;
    }
    h /= 6;
  }
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, tInput: number) => {
    let t = tInput;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, h) * 255),
    Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
}

function normalizeVibrantCinemaRgb(
  rgb: [number, number, number],
  targetLightMin = 0.45,
  targetLightMax = 0.60
): [number, number, number] {
  const [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
  const boostedS = Math.max(0.64, Math.min(0.90, s < 0.25 ? 0.68 : s * 1.18));
  const boostedL = Math.max(targetLightMin, Math.min(targetLightMax, l));
  return hslToRgb(h, boostedS, boostedL);
}

function deriveComplementaryRgb(rgb: [number, number, number]): [number, number, number] {
  const [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
  const shiftedH = (h + 0.11) % 1;
  return hslToRgb(shiftedH, Math.max(0.62, Math.min(0.86, s)), Math.max(0.42, Math.min(0.56, l)));
}

let sessionCacheHydrated = false;
function hydrateSessionCache(): void {
  if (sessionCacheHydrated || typeof window === 'undefined') return;
  sessionCacheHydrated = true;
  const readFrom = (raw: string | null) => {
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, AmbientPalette>;
    if (parsed && typeof parsed === 'object') {
      Object.entries(parsed).forEach(([k, val]) => {
        if (val && Array.isArray(val.primary) && Array.isArray(val.secondary)) {
          memoryCache.set(k, val);
        }
      });
    }
  };
  try {
    readFrom(localStorage.getItem(PALETTE_STORAGE_KEY));
    if (memoryCache.size === 0) {
      readFrom(sessionStorage.getItem(LEGACY_PALETTE_STORAGE_KEY));
    }
  } catch {
    // ignore storage parse errors
  }
}

let palettePersistTimer: number | null = null;

function flushPaletteCacheToStorage(): void {
  palettePersistTimer = null;
  if (typeof window === 'undefined') return;
  try {
    const obj: Record<string, AmbientPalette> = {};
    let count = 0;
    memoryCache.forEach((v, k) => {
      if (v.source === 'extracted' && count < 180) {
        obj[k] = v;
        count += 1;
      }
    });
    localStorage.setItem(PALETTE_STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // ignore quota issues
  }
}

function persistPaletteToCache(cacheKey: string, palette: AmbientPalette): void {
  memoryCache.set(cacheKey, palette);
  if (memoryCache.size > 400) {
    const firstKey = memoryCache.keys().next().value;
    if (firstKey) memoryCache.delete(firstKey);
  }
  if (typeof window === 'undefined') return;
  if (palettePersistTimer !== null) {
    window.clearTimeout(palettePersistTimer);
  }
  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  };
  if (typeof win.requestIdleCallback === 'function') {
    palettePersistTimer = window.setTimeout(() => {
      win.requestIdleCallback(flushPaletteCacheToStorage, { timeout: 1400 });
    }, 500);
  } else {
    palettePersistTimer = window.setTimeout(flushPaletteCacheToStorage, 650);
  }
}

export function buildSmartFallbackPalette(anime?: Partial<Anime> | null, imageUrl?: string): AmbientPalette {
  const customPalette = (anime as any)?.neonPalette;
  if (
    customPalette &&
    Array.isArray(customPalette.primary) &&
    customPalette.primary.length === 3 &&
    Array.isArray(customPalette.secondary) &&
    customPalette.secondary.length === 3
  ) {
    return {
      primary: customPalette.primary,
      secondary: customPalette.secondary,
      source: 'fallback',
      key: `neon:${anime?.id || anime?.title || ''}`,
    };
  }

  const seed = `${anime?.id || ''}::${anime?.title || ''}::${imageUrl || ''}`;
  const genresText = Array.isArray(anime?.genres) ? anime.genres.join(' ').toLowerCase() : '';
  const titleText = String(anime?.title || '').toLowerCase();
  const combined = `${titleText} ${genresText}`;

  let palettePool = CURATED_CINEMA_PALETTES;
  if (/iron man|spider-man|avengers|deadpool|wolverine|thor|captain|marvel|superman|flash/i.test(combined)) {
    palettePool = [
      CURATED_CINEMA_PALETTES[0], // Crimson Amber
      CURATED_CINEMA_PALETTES[6], // Scarlet Dusk
      CURATED_CINEMA_PALETTES[3], // Solar Gold
      CURATED_CINEMA_PALETTES[1], // Sapphire Cyan
    ];
  } else if (/batman|dark knight|venom|joker|gotham|black/i.test(combined)) {
    palettePool = [
      CURATED_CINEMA_PALETTES[4], // Mystic Violet Rose
      CURATED_CINEMA_PALETTES[7], // Cobalt Aurora
      CURATED_CINEMA_PALETTES[0], // Crimson Amber
    ];
  } else if (/fantasy|isekai|frontier|lord|magic|adventure|dragon|demon slayer|jujutsu|solo leveling/i.test(combined)) {
    palettePool = [
      CURATED_CINEMA_PALETTES[5], // Frontier Teal Indigo
      CURATED_CINEMA_PALETTES[2], // Emerald Mist
      CURATED_CINEMA_PALETTES[8], // Amber Forest
      CURATED_CINEMA_PALETTES[3], // Solar Gold
      CURATED_CINEMA_PALETTES[4], // Mystic Violet Rose
    ];
  } else if (/sci-fi|cyber|space|future|mecha|tech|dune|interstellar|matrix|inception|avatar/i.test(combined)) {
    palettePool = [
      CURATED_CINEMA_PALETTES[1],
      CURATED_CINEMA_PALETTES[7],
      CURATED_CINEMA_PALETTES[5],
    ];
  } else if (/romance|slice|comedy|music|drama|bollywood|jawan|pathaan|pushpa|kgf|kalki/i.test(combined)) {
    palettePool = [
      CURATED_CINEMA_PALETTES[9],
      CURATED_CINEMA_PALETTES[4],
      CURATED_CINEMA_PALETTES[3],
    ];
  } else if (/horror|thriller|crime|dark|demon|stree|squid game|stranger things/i.test(combined)) {
    palettePool = [
      CURATED_CINEMA_PALETTES[0],
      CURATED_CINEMA_PALETTES[6],
      CURATED_CINEMA_PALETTES[4],
    ];
  }

  const chosen = palettePool[hashString(seed) % palettePool.length];
  return {
    primary: chosen.primary,
    secondary: chosen.secondary,
    source: 'fallback',
    key: `fallback:${hashString(seed)}`,
  };
}

export function getImmediatePosterPalette(
  imageUrl?: string,
  anime?: Partial<Anime> | null
): AmbientPalette {
  hydrateSessionCache();
  const cleanUrl = (imageUrl || '').trim();
  if (cleanUrl && memoryCache.has(cleanUrl)) {
    return memoryCache.get(cleanUrl)!;
  }
  return buildSmartFallbackPalette(anime, cleanUrl);
}

let sharedSampleCanvas: HTMLCanvasElement | null = null;
let sharedSampleCtx: CanvasRenderingContext2D | null = null;
const NUM_HUE_BINS = 24;
const reusableBinWeight = new Float32Array(NUM_HUE_BINS);
const reusableBinR = new Float32Array(NUM_HUE_BINS);
const reusableBinG = new Float32Array(NUM_HUE_BINS);
const reusableBinB = new Float32Array(NUM_HUE_BINS);

function sampleImageToPalette(img: HTMLImageElement, cacheKey: string): AmbientPalette | null {
  try {
    const size = 16;
    if (!sharedSampleCanvas) {
      sharedSampleCanvas = document.createElement('canvas');
      sharedSampleCanvas.width = size;
      sharedSampleCanvas.height = size;
      sharedSampleCtx = sharedSampleCanvas.getContext('2d', { willReadFrequently: true });
    }
    const ctx = sharedSampleCtx;
    if (!ctx) return null;

    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(img, 0, 0, size, size);
    const { data } = ctx.getImageData(0, 0, size, size);

    reusableBinWeight.fill(0);
    reusableBinR.fill(0);
    reusableBinG.fill(0);
    reusableBinB.fill(0);

    let fallbackR = 0;
    let fallbackG = 0;
    let fallbackB = 0;
    let fallbackCount = 0;

    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a < 140) continue;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];

      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      if (max < 28 || min > 236) continue;

      fallbackR += r;
      fallbackG += g;
      fallbackB += b;
      fallbackCount += 1;

      const [h, s, l] = rgbToHsl(r, g, b);
      if (s < 0.14 || l < 0.10 || l > 0.88) continue;

      const binIdx = Math.min(NUM_HUE_BINS - 1, Math.floor(h * NUM_HUE_BINS));
      const chromaBoost = 0.6 + s * 2.4;
      const lumaScore = 1 - Math.abs(l - 0.52) * 0.9;
      const weight = Math.max(0.2, chromaBoost * lumaScore);

      reusableBinWeight[binIdx] += weight;
      reusableBinR[binIdx] += r * weight;
      reusableBinG[binIdx] += g * weight;
      reusableBinB[binIdx] += b * weight;
    }

    let topIdx = -1;
    let topWeight = 0;
    for (let idx = 0; idx < NUM_HUE_BINS; idx += 1) {
      if (reusableBinWeight[idx] > topWeight) {
        topWeight = reusableBinWeight[idx];
        topIdx = idx;
      }
    }

    if (topIdx < 0 || topWeight <= 0) {
      if (fallbackCount === 0) return null;
      const avg: [number, number, number] = [
        Math.round(fallbackR / fallbackCount),
        Math.round(fallbackG / fallbackCount),
        Math.round(fallbackB / fallbackCount),
      ];
      const primary = normalizeVibrantCinemaRgb(avg);
      return {
        primary,
        secondary: deriveComplementaryRgb(primary),
        source: 'extracted',
        key: `extracted:${cacheKey}`,
      };
    }

    const topRgb: [number, number, number] = [
      Math.round(reusableBinR[topIdx] / topWeight),
      Math.round(reusableBinG[topIdx] / topWeight),
      Math.round(reusableBinB[topIdx] / topWeight),
    ];
    const primary = normalizeVibrantCinemaRgb(topRgb);

    let secondIdx = -1;
    let secondWeight = topWeight * 0.22;
    for (let idx = 0; idx < NUM_HUE_BINS; idx += 1) {
      const w = reusableBinWeight[idx];
      if (w < secondWeight) continue;
      const dist = Math.min(Math.abs(idx - topIdx), NUM_HUE_BINS - Math.abs(idx - topIdx));
      if (dist >= 3 && w > secondWeight) {
        secondWeight = w;
        secondIdx = idx;
      }
    }

    const secondary =
      secondIdx >= 0
        ? normalizeVibrantCinemaRgb(
            [
              Math.round(reusableBinR[secondIdx] / reusableBinWeight[secondIdx]),
              Math.round(reusableBinG[secondIdx] / reusableBinWeight[secondIdx]),
              Math.round(reusableBinB[secondIdx] / reusableBinWeight[secondIdx]),
            ],
            0.42,
            0.56
          )
        : deriveComplementaryRgb(primary);

    return {
      primary,
      secondary,
      source: 'extracted',
      key: `extracted:${cacheKey}`,
    };
  } catch {
    return null;
  }
}

function loadCorsImageAndExtract(loadSrc: string, cacheKey: string): Promise<AmbientPalette | null> {
  return new Promise((resolve) => {
    if (typeof Image === 'undefined') {
      resolve(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';
    img.decoding = 'async';
    img.fetchPriority = 'low';
    let settled = false;

    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, 2400);

    img.onload = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      scheduleWhenScrollIdle(() => resolve(sampleImageToPalette(img, cacheKey)));
    };

    img.onerror = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(null);
    };

    img.src = loadSrc;
  });
}

export async function extractPosterAmbientPalette(
  imageUrl?: string,
  anime?: Partial<Anime> | null
): Promise<AmbientPalette> {
  hydrateSessionCache();
  ensureGlobalScrollTracker();
  const cleanUrl = (imageUrl || '').trim();
  if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) {
    return buildSmartFallbackPalette(anime, cleanUrl);
  }

  const cached = memoryCache.get(cleanUrl);
  if (cached) {
    return cached;
  }

  if (failedExtractionUrls.has(cleanUrl)) {
    const fallback = buildSmartFallbackPalette(anime, cleanUrl);
    memoryCache.set(cleanUrl, fallback);
    return fallback;
  }

  const existingJob = inFlightExtractions.get(cleanUrl);
  if (existingJob) return existingJob;

  const job = (async (): Promise<AmbientPalette> => {
    const sampleUrl = cleanUrl.includes('image.tmdb.org/t/p/')
      ? cleanUrl.replace(/\/t\/p\/(?:w185|w300|w342|w500|w780|w1280|original)\//i, '/t/p/w92/')
      : cleanUrl;

    const isWebHttp =
      !Capacitor.isNativePlatform() &&
      typeof window !== 'undefined' &&
      /^https?:/i.test(window.location.protocol);

    if (isWebHttp) {
      let hostname = '';
      try {
        hostname = new URL(sampleUrl).hostname;
      } catch {
        return buildSmartFallbackPalette(anime, cleanUrl);
      }

      const isSameOrigin = sampleUrl.startsWith(window.location.origin);
      const isAllowedProxyHost =
        /(?:^|\.)(?:drive\.google\.com|googleusercontent\.com|image\.tmdb\.org|ytimg\.com|archive\.org|anilist\.co|myanimelist\.net|kitsu\.io|imgur\.com|media-amazon\.com|imdb\.com)$/i.test(
          hostname
        );

      // Use same-origin Express poster proxy first on Web so cached non-CORS <img> tags never trigger red CORS console errors
      if (isSameOrigin) {
        const extracted = await loadCorsImageAndExtract(sampleUrl, cleanUrl);
        if (extracted) {
          persistPaletteToCache(cleanUrl, extracted);
          return extracted;
        }
      } else if (isAllowedProxyHost) {
        const proxiedUrl = `${window.location.origin}/api/media/poster-proxy?url=${encodeURIComponent(sampleUrl)}`;
        const extracted = await loadCorsImageAndExtract(proxiedUrl, cleanUrl);
        if (extracted) {
          persistPaletteToCache(cleanUrl, extracted);
          return extracted;
        }
      }

      rememberFailedExtraction(cleanUrl);
      const fallback = buildSmartFallbackPalette(anime, cleanUrl);
      memoryCache.set(cleanUrl, fallback);
      return fallback;
    }

    // Native WebView / APK direct extraction: only extract hosts known to allow CORS pixel reads
    // so non-CORS image hosts (ytimg, myanimelist, drive, imdb) never spawn failing Image() allocations
    let nativeHost = '';
    try {
      nativeHost = new URL(sampleUrl).hostname;
    } catch {
      nativeHost = '';
    }
    const isCorsFriendlyNativeHost =
      /(?:^|\.)(?:image\.tmdb\.org|media\.themoviedb\.org|anilist\.co|s4\.anilist\.co|imgur\.com|wsrv\.nl)$/i.test(
        nativeHost
      ) ||
      (typeof window !== 'undefined' && sampleUrl.startsWith(window.location.origin));

    if (isCorsFriendlyNativeHost) {
      const directExtracted = await loadCorsImageAndExtract(sampleUrl, cleanUrl);
      if (directExtracted) {
        persistPaletteToCache(cleanUrl, directExtracted);
        return directExtracted;
      }
    }

    rememberFailedExtraction(cleanUrl);
    const fallback = buildSmartFallbackPalette(anime, cleanUrl);
    memoryCache.set(cleanUrl, fallback);
    return fallback;
  })();

  inFlightExtractions.set(cleanUrl, job);
  try {
    return await job;
  } finally {
    inFlightExtractions.delete(cleanUrl);
  }
}

let throttledExtractTimer: number | null = null;
let throttledExtractSeq = 0;
let lastThrottledExtractAt = 0;

/**
 * Debounced + throttled ambient palette scheduler so rapid carousel swipes or scrolling
 * never queue overlapping Image() downloads or canvas getImageData() decodes.
 * Returns a cancel function safe to call from React useEffect cleanup.
 */
export function scheduleThrottledPosterPaletteExtraction(
  imageUrl: string | undefined,
  anime: Partial<Anime> | null | undefined,
  onExtracted: (palette: AmbientPalette) => void,
  debounceMs = 300
): () => void {
  hydrateSessionCache();
  ensureGlobalScrollTracker();
  const cleanUrl = (imageUrl || '').trim();
  if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) {
    return () => {};
  }

  const cached = memoryCache.get(cleanUrl);
  if (cached) {
    if (cached.source === 'extracted') {
      onExtracted(cached);
    }
    return () => {};
  }

  if (failedExtractionUrls.has(cleanUrl)) {
    return () => {};
  }

  const token = ++throttledExtractSeq;
  if (throttledExtractTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(throttledExtractTimer);
    throttledExtractTimer = null;
  }

  let cancelled = false;
  let idleHandle: number | null = null;
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const minCooldownGap = Math.max(0, 260 - (now - lastThrottledExtractAt));
  const waitMs = Math.max(debounceMs, minCooldownGap);

  const run = () => {
    if (cancelled || token !== throttledExtractSeq) return;
    if (typeof document !== 'undefined' && document.documentElement.dataset.scrolling === 'true') {
      throttledExtractTimer = window.setTimeout(run, 360);
      return;
    }
    lastThrottledExtractAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    void extractPosterAmbientPalette(cleanUrl, anime).then((palette) => {
      if (!cancelled && token === throttledExtractSeq && palette.source === 'extracted') {
        onExtracted(palette);
      }
    });
  };

  if (typeof window !== 'undefined') {
    throttledExtractTimer = window.setTimeout(() => {
      throttledExtractTimer = null;
      if (cancelled || token !== throttledExtractSeq) return;
      const win = window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      };
      if (typeof win.requestIdleCallback === 'function') {
        idleHandle = win.requestIdleCallback(run, { timeout: 950 });
      } else {
        run();
      }
    }, waitMs);
  }

  return () => {
    cancelled = true;
    if (token === throttledExtractSeq && throttledExtractTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(throttledExtractTimer);
      throttledExtractTimer = null;
    }
    if (idleHandle !== null && typeof window !== 'undefined') {
      const win = window as Window & { cancelIdleCallback?: (id: number) => void };
      win.cancelIdleCallback?.(idleHandle);
    }
  };
}
