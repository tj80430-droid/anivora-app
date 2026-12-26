// ==========================================================
// DIRECT-ONLY STREAM ADAPTERS (NO THIRD-PARTY EMBEDS)
// Only plays configured direct storage, Render streams, Archive.org MP4s,
// and authorized direct HTTP stream files.
// ==========================================================

import {
  ProviderConnectivityTestResult,
  ResolvedStreamCandidate,
  StreamFormat,
  StreamProviderConfig,
  StreamResolutionRequest,
} from './types';
import {
  cleanDirectStreamUrl,
  isRenderStreamUrl,
  parseArchiveOrgVideoLink,
  pingRenderKeepAlive,
  resolveArchiveOrgDirectStreamUrl,
} from '../../utils/streamBufferEngine';
import {
  isBlockedScraperUrl,
  isContaminatedSharedStreamUrl,
  isFakeDemoStreamUrl,
  isLegacyInjectedFallbackVideo,
} from '../firestoreService';
import { isSameOriginAppUrl } from '../../utils/apiBaseUrl';
import { TMDB_API_KEY } from '../tmdbService';

export function detectStreamFormat(url: string, explicitType?: string): StreamFormat {
  const lower = String(url || '').toLowerCase();
  if (explicitType === 'hls' || lower.includes('.m3u8')) return 'hls';
  if (lower.includes('.mpd')) return 'dash';
  return 'mp4';
}

export function extractQualityLabel(url: string, hint?: string): string {
  const joined = `${hint || ''} ${url || ''}`.toLowerCase();
  if (/\b(2160p|4k|uhd)\b/.test(joined)) return '4K';
  if (/\b1080p?\b/.test(joined)) return '1080p';
  if (/\b720p?\b/.test(joined)) return '720p';
  if (/\b480p?\b/.test(joined)) return '480p';
  if (/\b360p?\b/.test(joined)) return '360p';
  return 'Auto';
}

export function extractLanguageLabel(url: string, hint?: string): string {
  const joined = `${hint || ''} ${url || ''}`.toLowerCase();
  if (/\b(dual\s*audio|multi\s*audio)\b/.test(joined)) return 'Dual Audio';
  if (/\bhindi\b/.test(joined)) return 'Hindi Dub';
  if (/\b(japanese|jpn|subbed)\b/.test(joined)) return 'Japanese';
  if (/\b(tamil|telugu)\b/.test(joined)) return 'Regional Dub';
  if (/\benglish\b/.test(joined)) return 'English';
  return hint && hint.trim() ? hint.trim() : 'Original Audio';
}

export function isPlayableCandidateUrl(rawUrl?: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return false;
  if (isSameOriginAppUrl(trimmed)) return false;
  if (
    isFakeDemoStreamUrl(trimmed) ||
    isLegacyInjectedFallbackVideo(trimmed) ||
    isBlockedScraperUrl(trimmed) ||
    isContaminatedSharedStreamUrl(trimmed)
  ) {
    return false;
  }
  return true;
}

async function fetchWithTimeout(
  url: string,
  timeoutMs: number,
  init?: RequestInit,
  outerSignal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onOuterAbort = () => controller.abort();
  if (outerSignal) {
    if (outerSignal.aborted) {
      clearTimeout(timer);
      throw new DOMException('Aborted', 'AbortError');
    }
    outerSignal.addEventListener('abort', onOuterAbort, { once: true });
  }
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    if (outerSignal) outerSignal.removeEventListener('abort', onOuterAbort);
  }
}

// ==========================================================
// Adapter 1: Direct Storage & Configured Catalog URLs
// ==========================================================
export async function extractDirectStorageCandidates(
  req: StreamResolutionRequest,
  provider: StreamProviderConfig
): Promise<ResolvedStreamCandidate[]> {
  const startedAt = Date.now();
  const out: ResolvedStreamCandidate[] = [];
  const configured = Array.isArray(req.configuredUrls) ? req.configuredUrls : [];

  for (let i = 0; i < configured.length; i++) {
    const entry = configured[i];
    const cleanUrl = cleanDirectStreamUrl(entry?.url || '') || (entry?.url || '').trim();
    if (!isPlayableCandidateUrl(cleanUrl)) continue;
    if (parseArchiveOrgVideoLink(cleanUrl)) continue;

    const format = detectStreamFormat(cleanUrl, entry.streamType);

    if (isRenderStreamUrl(cleanUrl)) {
      pingRenderKeepAlive(cleanUrl);
    }

    out.push({
      id: `${provider.id}-${i}-${cleanUrl.slice(-16)}`,
      providerId: provider.id,
      providerName:
        entry.name?.trim() || (isRenderStreamUrl(cleanUrl) ? 'Direct Render HD' : provider.name),
      providerKind: provider.kind,
      url: cleanUrl,
      format,
      playerMode: 'native',
      quality: extractQualityLabel(cleanUrl, entry.quality),
      language: extractLanguageLabel(cleanUrl, entry.language),
      latencyMs: Math.max(15, Date.now() - startedAt),
      priority: provider.priority,
      score: 0,
      isFallbackEmbed: false,
      status: 'ready',
    });
  }

  return out;
}

// ==========================================================
// Adapter 2: Archive.org Direct MP4 / HLS Resolver (Direct Only)
// ==========================================================
export async function extractArchiveOrgCandidates(
  req: StreamResolutionRequest,
  provider: StreamProviderConfig
): Promise<ResolvedStreamCandidate[]> {
  const configured = Array.isArray(req.configuredUrls) ? req.configuredUrls : [];
  const archiveInputs = configured
    .map((c) => ({ entry: c, info: parseArchiveOrgVideoLink(c.url) }))
    .filter((x) => Boolean(x.info));

  if (archiveInputs.length === 0) return [];

  const startedAt = Date.now();
  const out: ResolvedStreamCandidate[] = [];

  for (let i = 0; i < archiveInputs.length; i++) {
    const { entry, info } = archiveInputs[i];
    if (!info) continue;
    const directUrl =
      (await resolveArchiveOrgDirectStreamUrl(entry.url, req.signal, false).catch(() => null)) ||
      info.directDownloadUrl;

    if (directUrl && isPlayableCandidateUrl(directUrl)) {
      out.push({
        id: `${provider.id}-direct-${i}`,
        providerId: provider.id,
        providerName: entry.name || 'Archive.org Direct MP4',
        providerKind: provider.kind,
        url: directUrl,
        format: detectStreamFormat(directUrl),
        playerMode: 'native',
        quality: extractQualityLabel(directUrl, entry.quality || '720p'),
        language: extractLanguageLabel(directUrl, entry.language),
        latencyMs: Date.now() - startedAt,
        priority: provider.priority,
        score: 0,
        isFallbackEmbed: false,
        status: 'ready',
      });
    }
  }

  return out;
}

// ==========================================================
// Adapter 3: Admin-Configured Custom Direct HTTP/Template Provider
// ==========================================================
export async function extractCustomProviderCandidates(
  req: StreamResolutionRequest,
  provider: StreamProviderConfig,
  exactIds: { tmdbId?: number; imdbId?: string }
): Promise<ResolvedStreamCandidate[]> {
  const template = (provider.streamUrlTemplate || provider.baseUrl || '').trim();
  if (!template || !/^https?:\/\//i.test(template)) return [];
  if (isBlockedScraperUrl(template) || isBlockedScraperUrl(provider.baseUrl)) return [];

  const season = Math.max(1, Number(req.seasonNumber) || 1);
  const episode = Math.max(1, Number(req.episodeNumber) || 1);
  const primaryId = exactIds.imdbId || (exactIds.tmdbId ? String(exactIds.tmdbId) : '');
  if (!primaryId && /\{(?:id|tmdbid|imdbid)\}/i.test(template)) {
    return [];
  }

  const filledUrl = template
    .replace(/\{id\}/gi, encodeURIComponent(primaryId))
    .replace(/\{tmdbId\}/gi, encodeURIComponent(String(exactIds.tmdbId || '')))
    .replace(/\{imdbId\}/gi, encodeURIComponent(String(exactIds.imdbId || '')))
    .replace(/\{title\}/gi, encodeURIComponent(req.title || ''))
    .replace(/\{year\}/gi, encodeURIComponent(String(req.releaseYear || '')))
    .replace(/\{season\}/gi, String(season))
    .replace(/\{episode\}/gi, String(episode));

  if (!isPlayableCandidateUrl(filledUrl)) return [];

  // Direct stream file URL (.mp4 / .m3u8 / .mpd / Render stream)
  if (/\.(mp4|m3u8|mpd|webm)(?:[?#]|$)/i.test(filledUrl) || isRenderStreamUrl(filledUrl)) {
    return [
      {
        id: `${provider.id}-direct`,
        providerId: provider.id,
        providerName: provider.name,
        providerKind: provider.kind,
        url: filledUrl,
        format: detectStreamFormat(filledUrl),
        playerMode: 'native',
        quality: extractQualityLabel(filledUrl),
        language: extractLanguageLabel(filledUrl),
        latencyMs: 120,
        priority: provider.priority,
        score: 0,
        isFallbackEmbed: false,
        status: 'ready',
      },
    ];
  }

  // Otherwise query JSON resolver endpoint for direct playable streams only
  const startedAt = Date.now();
  try {
    const res = await fetchWithTimeout(
      filledUrl,
      provider.timeoutMs || 8000,
      { headers: { Accept: 'application/json' } },
      req.signal
    );
    if (!res.ok) return [];
    const data = await res.json().catch(() => null);
    if (!data) return [];
    const latencyMs = Date.now() - startedAt;

    const rawUrls: Array<{ url: string; quality?: string; language?: string }> = [];
    if (typeof data.url === 'string') {
      rawUrls.push({ url: data.url, quality: data.quality, language: data.language });
    }
    if (typeof data.videoUrl === 'string') {
      rawUrls.push({ url: data.videoUrl, quality: data.quality, language: data.language });
    }
    if (typeof data.streamUrl === 'string') {
      rawUrls.push({ url: data.streamUrl, quality: data.quality, language: data.language });
    }
    if (Array.isArray(data.sources)) {
      for (const s of data.sources) {
        if (typeof s?.url === 'string') {
          rawUrls.push({ url: s.url, quality: s.quality || s.label, language: s.language });
        }
      }
    }

    return rawUrls
      .filter((r) => isPlayableCandidateUrl(r.url))
      .map((r, idx) => {
        const format = detectStreamFormat(r.url);
        return {
          id: `${provider.id}-json-${idx}`,
          providerId: provider.id,
          providerName: provider.name,
          providerKind: provider.kind,
          url: r.url,
          format,
          playerMode: 'native',
          quality: extractQualityLabel(r.url, r.quality),
          language: extractLanguageLabel(r.url, r.language),
          latencyMs,
          priority: provider.priority,
          score: 0,
          isFallbackEmbed: false,
          status: 'ready',
        };
      });
  } catch {
    return [];
  }
}

// ==========================================================
// Live Provider Connectivity Test (Admin Control Center)
// ==========================================================
export async function testProviderConnectivity(
  provider: StreamProviderConfig
): Promise<ProviderConnectivityTestResult> {
  const startedAt = Date.now();
  const checkedAt = new Date().toISOString();
  const timeoutMs = Math.min(provider.timeoutMs || 8000, 9000);

  try {
    if (provider.id === 'meta-tmdb') {
      const res = await fetchWithTimeout(
        `https://api.themoviedb.org/3/configuration?api_key=${TMDB_API_KEY}`,
        timeoutMs
      );
      const latencyMs = Date.now() - startedAt;
      return {
        providerId: provider.id,
        ok: res.ok,
        latencyMs,
        statusCode: res.status,
        message: res.ok ? `TMDB API reachable (${latencyMs}ms)` : `TMDB returned HTTP ${res.status}`,
        checkedAt,
      };
    }

    if (provider.id === 'meta-jikan') {
      const res = await fetchWithTimeout('https://api.jikan.moe/v4/anime?q=bleach&limit=1', timeoutMs);
      const latencyMs = Date.now() - startedAt;
      return {
        providerId: provider.id,
        ok: res.ok,
        latencyMs,
        statusCode: res.status,
        message: res.ok ? `Jikan v4 reachable (${latencyMs}ms)` : `Jikan returned HTTP ${res.status}`,
        checkedAt,
      };
    }

    if (provider.id === 'meta-anilist') {
      const res = await fetchWithTimeout('https://graphql.anilist.co', timeoutMs, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: '{ Page(page:1,perPage:1){ media(type:ANIME){ id } } }' }),
      });
      const latencyMs = Date.now() - startedAt;
      return {
        providerId: provider.id,
        ok: res.ok,
        latencyMs,
        statusCode: res.status,
        message: res.ok ? `AniList GraphQL reachable (${latencyMs}ms)` : `AniList returned HTTP ${res.status}`,
        checkedAt,
      };
    }

    if (provider.id === 'meta-cinemeta') {
      const res = await fetchWithTimeout('https://v3-cinemeta.strem.io/meta/movie/tt0133093.json', timeoutMs);
      const latencyMs = Date.now() - startedAt;
      return {
        providerId: provider.id,
        ok: res.ok,
        latencyMs,
        statusCode: res.status,
        message: res.ok ? `Cinemeta reachable (${latencyMs}ms)` : `Cinemeta returned HTTP ${res.status}`,
        checkedAt,
      };
    }

    if (provider.id === 'meta-imdb') {
      const res = await fetchWithTimeout('/api/discovery/imdb?q=inception', timeoutMs).catch(() =>
        fetchWithTimeout('https://v3.sg.media-imdb.com/suggestion/x/inception.json', timeoutMs)
      );
      const latencyMs = Date.now() - startedAt;
      return {
        providerId: provider.id,
        ok: res.ok,
        latencyMs,
        statusCode: res.status,
        message: res.ok ? `IMDb suggestion API reachable (${latencyMs}ms)` : `IMDb returned HTTP ${res.status}`,
        checkedAt,
      };
    }

    const rawProbe = (provider.baseUrl || provider.streamUrlTemplate || '').trim();
    if (!rawProbe || !/^https?:\/\//i.test(rawProbe) || isBlockedScraperUrl(rawProbe)) {
      return {
        providerId: provider.id,
        ok: false,
        latencyMs: 0,
        message: 'No valid direct HTTP(S) baseUrl configured',
        checkedAt,
      };
    }

    const probeUrl = rawProbe
      .replace(/\{(?:id|tmdbid)\}/gi, '385687')
      .replace(/\{imdbid\}/gi, 'tt0133093')
      .replace(/\{season\}/gi, '1')
      .replace(/\{episode\}/gi, '1');

    try {
      const res = await fetchWithTimeout(probeUrl, timeoutMs, { method: 'GET' });
      const latencyMs = Date.now() - startedAt;
      const ok = res.status >= 200 && res.status < 500;
      return {
        providerId: provider.id,
        ok,
        latencyMs,
        statusCode: res.status,
        message: ok
          ? `Server responded HTTP ${res.status} (${latencyMs}ms)`
          : `Server returned HTTP ${res.status}`,
        checkedAt,
      };
    } catch {
      await fetchWithTimeout(probeUrl, timeoutMs, { method: 'GET', mode: 'no-cors' });
      const latencyMs = Date.now() - startedAt;
      return {
        providerId: provider.id,
        ok: true,
        latencyMs,
        message: `Endpoint reachable (opaque CORS response, ${latencyMs}ms)`,
        checkedAt,
      };
    }
  } catch (err: any) {
    const latencyMs = Date.now() - startedAt;
    const isAbort = err?.name === 'AbortError';
    return {
      providerId: provider.id,
      ok: false,
      latencyMs,
      message: isAbort
        ? `Timed out after ${timeoutMs}ms`
        : err?.message || 'Connection failed',
      checkedAt,
    };
  }
}
