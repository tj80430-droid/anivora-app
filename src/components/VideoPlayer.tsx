import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  ChevronLeft,
  ChevronDown,
  RotateCcw,
  AlertTriangle,
  X,
  SkipForward,
  Server,
  Check,
} from 'lucide-react';
import { App as CapacitorApp } from '@capacitor/app';
import Hls from 'hls.js';
import { bindCastVideoElementListeners, setActiveCastMedia } from '../services/castService';
import { Anime, Episode } from '../types';
import {
  reportBrokenMovieId,
  reportBrokenMovieTmdbId,
} from '../services/blockedMoviesService';
import {
  isNativeCapacitorApk,
  isSameOriginAppUrl,
  isValidJsonResponse,
  resolveBackendApiUrl,
} from '../utils/apiBaseUrl';
import { getSeedEpisodes } from '../data/seedAnime';
import { buildBiggBossSeasonEpisodes, isBiggBossItem } from '../data/biggBossCatalog';
import {
  getEpisodesForAnime,
  fetchMovieVideoUrlFromFirestore,
  isFakeDemoStreamUrl,
  isLegacyInjectedFallbackVideo,
  isBlockedScraperUrl,
  isContaminatedSharedStreamUrl,
  isYoutubeUrl,
  validateVideoUrl,
  saveWatchHistory,
} from '../services/firestoreService';
import { auth } from '../firebase';
import { trackWatchProgress } from '../services/analyticsService';
import {
  fetchExternalMovieStream,
  prewarmExternalStreamBackend,
} from '../services/externalStreamApiService';
import { PosterArtwork } from './PosterArtwork';
import {
  type ServerCacheBucket,
  type ServerSlotId,
  type VideoQualityOption,
  getSavedPrefAudio,
  getSavedPrefSubtitle,
  getSavedCaptionsEnabled,
  getSavedVideoQuality,
  saveVideoQuality,
  getWorkingServerForVideo,
  saveWorkingServerForVideo,
  clearWorkingServerForVideo,
  getLastWorkingServerSlotId,
  inferFastServerSlotId,
  saveLastWorkingServerSlotId,
  getPinnedEmbedHost,
  setPinnedEmbedHost,
  clearPinnedEmbedHost,
  clearFastestServerIfMatches,
  saveFastestServerEntry,
  savePlaybackPreferences,
} from '../services/playbackPreferences';
import {
  loadAvailableSubtitles,
  SubtitleTrackItem,
} from '../services/subtitleService';
import {
  type CompanionMultiSourceTrack,
  type EmbedCatalogOverrides,
  type EmbedServerOption,
  ANIVORA_SANDBOX_DETECTED_EVENT,
  REMOVED_OR_POISONED_EMBED_HOST_REGEX,
  applyLanguageParamsToEmbedUrl,
  buildAlternateWorkerStreamUrl,
  buildEmbedServerCatalog,
  buildSandboxSafeEmbedMirrors,
  clearEmbedHostCooldown,
  clearServerSlotSessionHealthy,
  extractCleanHostname,
  extractServerMatchKey,
  findAdminTitleStreamOverride,
  findExactVerifiedDirectStreamForTitle,
  getNextSequentialServerSlot,
  getQualityScoreForUrl,
  isAnimeMediaItem,
  isCompanionMultiHindiUrl,
  isDirectMediaFileTemplate,
  isHostContextSandboxed,
  isOnlyHindiServerSlotId,
  isSafeExternalEmbedUrl,
  isSandboxSensitiveEmbedHost,
  isSensitiveSignedDirectUrl,
  isServerSlotSessionUnhealthy,
  markEmbedHostTemporarilyFailed,
  markServerSlotSessionUnhealthy,
  preconnectFastStreamingServers,
  probeEmbedServerAvailability,
  resolveCompanionMultiSourceStreams,
  resolvePlayableShowcaseTmdbId,
  wrapCompanionCorsProxyUrl,
} from '../services/streamingServerConfig';
import {
  isVideoServerLockedForClient,
  redactServerDetailsIfLocked,
  useVideoServerLock,
} from '../services/videoServerLockService';
import {
  isFullscreenActive,
  enterFullscreenWithLandscape,
  exitFullscreenAndUnlock,
  unlockOrientation,
} from '../utils/fullscreenLandscape';
import {
  type ArchiveOrgVideoInfo,
  PRIMARY_RENDER_STREAM_HOST,
  SmartStreamBufferEngine,
  attachHlsAggressivePrefetch,
  buildReconnectUrl,
  cleanDirectStreamUrl,
  createOptimizedHlsConfig,
  getBufferedMetrics,
  getCachedArchiveOrgStreamUrl,
  getCachedResolvedRenderStreamUrl,
  isAndroidNativeWebView,
  isRenderStreamUrl,
  localStreamMediaCache,
  parseArchiveOrgVideoLink,
  pingRenderKeepAlive,
  prewarmNextEpisodeFirstSegment,
  prewarmStreamUrl,
  releasePrewarmedVideoElement,
  resolveArchiveOrgDirectStreamUrl,
  resolveDirectRenderStreamUrl,
  resolveRenderPlayableStreamUrl,
} from '../utils/streamBufferEngine';
import {
  TMDB_API_KEY,
  TMDB_BASE_URL,
  fetchTmdbTvSeasonEpisodes,
  resolveInstantTmdbIdSync,
  resolveTmdbIdForAnime,
} from '../services/tmdbService';
import {
  buildContentResolutionKey,
  clearStreamResolutionCache,
  resolveAutoStreams,
} from '../services/streamProviders/autoStreamResolver';
import {
  findVerifiedExpandedStreamMatch,
  resolveOnDemandTmdbMovieStream,
} from '../services/expandedCatalogService';
import {
  clearUrlFailureCooldown,
  reportPlaybackFailure,
  reportPlaybackSuccess,
} from '../services/streamProviders/providerRegistryService';
import type {
  ResolvedStreamCandidate,
  StreamPlayerMode,
} from '../services/streamProviders/types';
import {
  isSuspiciousNonTmdbId,
  resolveExactContentIds,
} from '../services/contentDiscoveryService';
import { InfinityLoader } from './InfinityLoader';

import {
  fetchYoutubePlaylistEpisodes,
  cleanDisplayTitle,
  extractEpisodeMetaFromTitle,
  sortEpisodesAscending,
} from '../services/youtubeService';

import { extractYoutubeVideoId } from '../utils/youtubePlayerApi';
import { parseMegaVideoLink, type MegaVideoLinkInfo } from '../utils/megaStreamParser';
import { useI18n } from '../i18n/I18nContext';

import {
  classifyEmbedPostMessageSignal,
  convertWebPageToEmbedUrl,
  extractIframeSrc,
  isDedicatedDirectMediaUrl,
  isFetchingShellEmbedHost,
  isTelemetryGatedEmbedHost,
  shouldPreferIframeEmbed,
} from '../utils/externalStreamEmbed';

export { extractYoutubeVideoId, parseMegaVideoLink, type MegaVideoLinkInfo };

function isDirectMediaStreamUrl(rawUrl?: string): boolean {
  const clean = extractIframeSrc(rawUrl);
  if (!clean) return false;
  const lower = clean.toLowerCase();
  if (lower.startsWith('blob:') || lower.includes('/api/')) return true;
  if (isDedicatedDirectMediaUrl(clean)) return true;
  if (!/^https?:\/\//i.test(clean)) return false;
  if (/(?:youtube\.com|youtu\.be|t\.me\/|telegram\.me\/)/i.test(lower)) {
    return false;
  }
  if (isSafeExternalEmbedUrl(clean) && !isDirectMediaFileTemplate(clean)) {
    return false;
  }
  if (convertWebPageToEmbedUrl(clean).isKnownEmbedOrWebHost) {
    return false;
  }
  return true;
}

function normalizeCandidateKey(rawUrl?: string): string {
  const cleaned = cleanDirectStreamUrl(rawUrl || '') || (rawUrl || '').trim();
  if (!cleaned) return '';
  try {
    const parsed = new URL(
      cleaned,
      typeof window !== 'undefined' ? window.location.origin : 'https://anivora.local'
    );
    parsed.searchParams.delete('_av_retry');
    parsed.searchParams.delete('retry');
    parsed.searchParams.delete('_t');
    parsed.hash = '';
    return parsed.toString().toLowerCase();
  } catch {
    return cleaned.toLowerCase();
  }
}

function isHindiAudioHint(raw?: string): boolean {
  if (!raw) return false;
  return /\b(hindi|hin|hi-in|dual[\s_-]*audio|multi[\s_-]*audio|ind)\b|हिंदी|हिन्दी|[?&](?:lang|audio|dub)=hi(?:ndi|n)?\b/i.test(
    raw
  );
}

function isEnglishAudioHint(raw?: string): boolean {
  if (!raw) return false;
  return /\b(english|eng|en-us|en-gb|en-in)\b|[?&](?:lang|audio|dub)=en(?:g|glish)?\b/i.test(
    raw
  );
}

const VIDRIFT_ORIGIN_PATTERN = /^https:\/\/(?:[^/]+\.)?vidrift\.in$/i;

function isVidriftServer1Url(rawUrl?: string | null): boolean {
  const val = String(rawUrl || '').trim();
  if (!val) return false;
  try {
    const host = new URL(val).hostname.toLowerCase();
    return host === 'vidrift.in' || host.endsWith('.vidrift.in');
  } catch {
    return /vidrift\.in/i.test(val);
  }
}

function matchesVidriftHindiLabel(label?: string | null): boolean {
  const txt = String(label || '').trim();
  if (!txt) return false;
  return /\b(hindi|hin|hi-in|hi|ind|india)\b|हिंदी|हिन्दी|हिन्दि/i.test(txt);
}

function getVidriftOptionSearchText(entry: Record<string, any> | null | undefined): string {
  if (!entry || typeof entry !== 'object') return '';
  return [
    entry.label,
    entry.name,
    entry.title,
    entry.lang,
    entry.language,
    entry.code,
    entry.value,
  ]
    .filter((v) => v !== undefined && v !== null)
    .map((v) => String(v).trim())
    .filter(Boolean)
    .join(' ');
}

function scoreVidriftHindiOption(entry: Record<string, any> | null | undefined): number {
  const text = getVidriftOptionSearchText(entry);
  if (!text) return 0;
  if (/\bhindi\b|हिंदी|हिन्दी|हिन्दि/i.test(text)) return 3;
  if (/\b(hin|hi-in|hi|ind|india)\b/i.test(text)) return 2;
  if (/\bdual[\s_-]*audio\b/i.test(text)) return 1;
  return 0;
}

function findBestVidriftHindiOption<T extends Record<string, any>>(entries: T[]): T | undefined {
  let best: T | undefined;
  let bestScore = 0;
  for (const entry of entries) {
    const score = scoreVidriftHindiOption(entry);
    if (score > bestScore) {
      best = entry;
      bestScore = score;
    }
  }
  return best;
}

function isNarutoMediaTitle(anime?: Anime | null, episode?: Episode | null): boolean {
  const tid = Number(anime?.tmdbId || (episode as any)?.resolvedTmdbId || 0);
  if (tid === 46260 || tid === 31910) return true;
  const combined = `${anime?.title || ''} ${anime?.originalTitle || ''} ${episode?.title || ''}`;
  return /\bnaruto\b|ナルト/i.test(combined);
}

function matchesVidriftEnglishLabel(label?: string | null): boolean {
  const txt = String(label || '').trim();
  if (!txt) return false;
  return /\b(english|eng|en-us|en-gb|en-in|en)\b/i.test(txt);
}

function matchesVidriftOriginalLabel(label?: string | null): boolean {
  const txt = String(label || '').trim();
  if (!txt) return false;
  return /\b(original|default)\b/i.test(txt);
}

function selectPreferredHindiAudioTrack(
  video: HTMLVideoElement | null,
  hlsInstance?: Hls | null,
  preferredAudioPref?: string
): boolean {
  const effectivePref = (preferredAudioPref || getSavedPrefAudio() || 'hi').toLowerCase().trim();
  const wantsEnglish =
    (effectivePref === 'en' || /\benglish\b/i.test(effectivePref)) && !isHindiAudioHint(effectivePref);
  const wantsJapanese =
    (effectivePref === 'ja' || /\bjapanese\b/i.test(effectivePref)) && !isHindiAudioHint(effectivePref);
  const targetLang: 'hi' | 'en' | 'ja' = wantsEnglish ? 'en' : wantsJapanese ? 'ja' : 'hi';

  const matchesLangTrack = (
    lang: string,
    name: string,
    groupId: string,
    desired: 'hi' | 'en' | 'ja'
  ): boolean => {
    const l = lang.trim().toLowerCase();
    const n = name.trim().toLowerCase();
    const g = groupId.trim().toLowerCase();
    if (desired === 'en') {
      return (
        l === 'en' ||
        l === 'eng' ||
        l.startsWith('en-') ||
        n.includes('english') ||
        /\beng\b/i.test(n) ||
        g.includes('english')
      );
    }
    if (desired === 'ja') {
      return (
        l === 'ja' ||
        l === 'jpn' ||
        l.startsWith('ja-') ||
        n.includes('japanese') ||
        /\bjpn\b/i.test(n) ||
        g.includes('japanese')
      );
    }
    return (
      l === 'hi' ||
      l === 'hin' ||
      l === 'hindi' ||
      l === 'ind' ||
      l.startsWith('hi-') ||
      n.includes('hindi') ||
      n.includes('हिंदी') ||
      n.includes('हिन्दी') ||
      /\bhin\b/i.test(n) ||
      g.includes('hindi')
    );
  };

  // When Hindi is preferred, fall back to English if Hindi is unavailable (leaving default if neither exists)
  const fallbackOrder: Array<'hi' | 'en' | 'ja'> =
    targetLang === 'hi' ? ['hi', 'en'] : [targetLang];

  let selected = false;

  // 1. Check HLS.js multi-audio tracks
  if (hlsInstance && Array.isArray(hlsInstance.audioTracks) && hlsInstance.audioTracks.length > 1) {
    const tracks = hlsInstance.audioTracks;
    let targetIdx = -1;
    for (const desired of fallbackOrder) {
      targetIdx = tracks.findIndex((t) =>
        matchesLangTrack(
          String(t?.lang || ''),
          String(t?.name || ''),
          String((t as any)?.groupId || ''),
          desired
        )
      );
      if (targetIdx >= 0) break;
    }
    if (targetIdx >= 0) {
      if (hlsInstance.audioTrack !== targetIdx) {
        try {
          hlsInstance.audioTrack = targetIdx;
        } catch {
          // ignore track switch error
        }
      }
      selected = true;
    }
  }

  // 2. Check native HTML5 video.audioTracks (Safari / Android WebView / Chrome with audioTracks)
  if (video) {
    try {
      const nativeTracks = (video as any).audioTracks;
      if (nativeTracks && Number(nativeTracks.length) > 1) {
        let targetNativeIdx = -1;
        for (const desired of fallbackOrder) {
          for (let i = 0; i < nativeTracks.length; i++) {
            const tr = nativeTracks[i];
            if (matchesLangTrack(String(tr?.language || ''), String(tr?.label || ''), '', desired)) {
              targetNativeIdx = i;
              break;
            }
          }
          if (targetNativeIdx >= 0) break;
        }
        if (targetNativeIdx >= 0) {
          for (let i = 0; i < nativeTracks.length; i++) {
            nativeTracks[i].enabled = i === targetNativeIdx;
          }
          selected = true;
        }
      }
    } catch {
      // ignore native audioTracks access error
    }
  }

  return selected;
}

function extractExplicitTmdbIdFromRecord(
  anime?: Anime | null,
  episode?: Episode | null
): number {
  const epTid = Number((episode as any)?.resolvedTmdbId) || 0;
  if (epTid > 0) return epTid;
  const animeTid = Number(anime?.tmdbId) || 0;
  if (animeTid > 0) return animeTid;
  const rawId = String(anime?.id || '').trim();
  const idMatch = rawId.match(
    /(?:^|[-_])tmdb[-_](?:(?:tv|movie|spotlight|auto|featured|anime-movie|srk|crowd(?:-[a-z0-9]+)*|ep)[-_])?(\d+)$/i
  );
  const parsed = idMatch?.[1] ? Number(idMatch[1]) : 0;
  if (parsed > 0) return parsed;
  const syncLookupTitle = cleanDisplayTitle(
    String(anime?.title || anime?.originalTitle || episode?.title || '').trim()
  );
  if (syncLookupTitle) {
    const syncId = resolveInstantTmdbIdSync(
      syncLookupTitle,
      !isSeriesMedia(anime, episode),
      undefined,
      rawId
    );
    if (syncId > 0) return syncId;
  }
  return 0;
}

function isSlowArchiveDirectUrl(rawUrl?: string): boolean {
  return /(?:^|\.|\/\/)archive\.org\b/i.test(String(rawUrl || ''));
}

function isEmbedUrlCompatibleWithTarget(
  rawUrl: string | undefined,
  targetTmdbId: number,
  isSeries: boolean,
  epSeason: number,
  epNumber: number
): boolean {
  const clean = String(rawUrl || '').trim();
  if (!clean) return false;
  const effectivePlayableTarget =
    targetTmdbId > 0 ? resolvePlayableShowcaseTmdbId(targetTmdbId, isSeries) : 0;
  const matchesTargetTmdb = (candidateId: number): boolean =>
    candidateId === targetTmdbId ||
    (effectivePlayableTarget > 0 && candidateId === effectivePlayableTarget);

  const tvPathMatch = clean.match(/\/tv\/(\d+)(?:\/(\d+)(?:\/(\d+))?)?(?:[/?#]|$)/i);
  if (tvPathMatch) {
    if (!isSeries) return false;
    const urlTmdb = Number(tvPathMatch[1]) || 0;
    if (urlTmdb <= 0 && targetTmdbId > 0) return false;
    if (targetTmdbId > 0 && urlTmdb > 0 && !matchesTargetTmdb(urlTmdb)) return false;
    const urlSeason = tvPathMatch[2] ? Number(tvPathMatch[2]) : 0;
    const urlEpisode = tvPathMatch[3] ? Number(tvPathMatch[3]) : 0;
    if (urlSeason > 0 && urlSeason !== epSeason) return false;
    if (urlEpisode > 0 && urlEpisode !== epNumber) return false;
  }

  const moviePathMatch = clean.match(/\/movie\/(\d+)(?:[/?#]|$)/i);
  if (moviePathMatch) {
    if (isSeries) return false;
    const urlTmdb = Number(moviePathMatch[1]) || 0;
    if (urlTmdb <= 0 && targetTmdbId > 0) return false;
    if (targetTmdbId > 0 && urlTmdb > 0 && !matchesTargetTmdb(urlTmdb)) return false;
  }

  try {
    const parsed = new URL(clean);
    const paramTmdb = Number(
      parsed.searchParams.get('tmdb') || parsed.searchParams.get('tmdb_id') || 0
    );
    if (parsed.searchParams.has('tmdb') || parsed.searchParams.has('tmdb_id')) {
      if (paramTmdb <= 0 && targetTmdbId > 0) return false;
      if (targetTmdbId > 0 && paramTmdb > 0 && !matchesTargetTmdb(paramTmdb)) return false;
    }
    const paramType = String(
      parsed.searchParams.get('type') || parsed.searchParams.get('media_type') || ''
    )
      .trim()
      .toLowerCase();
    if (paramType === 'tv' && !isSeries) return false;
    if (paramType === 'movie' && isSeries) return false;
    if (isSeries) {
      const pSeason = Number(
        parsed.searchParams.get('s') || parsed.searchParams.get('season') || 0
      );
      const pEpisode = Number(
        parsed.searchParams.get('e') || parsed.searchParams.get('episode') || 0
      );
      if (pSeason > 0 && pSeason !== epSeason) return false;
      if (pEpisode > 0 && pEpisode !== epNumber) return false;
    }
  } catch {
    // ignore URL parse failure
  }

  return true;
}

function isSeriesMedia(anime?: Anime | null, episode?: Episode | null): boolean {
  if (!anime) return false;
  const epMediaType = String((episode as any)?.resolvedMediaType || '')
    .trim()
    .toLowerCase();
  if (epMediaType === 'movie') return false;
  if (epMediaType === 'tv' || epMediaType === 'series') return true;

  const rawId = String(anime.id || '').trim().toLowerCase();
  const rawType = String(anime.type || '').trim().toLowerCase();
  const rawCategory = String(anime.category || '').trim().toLowerCase();
  const hasMulti = Boolean(
    (anime.totalSeasons && anime.totalSeasons > 1) ||
      (anime.totalEpisodes && anime.totalEpisodes > 1) ||
      anime.youtubePlaylistId
  );

  if (
    (rawType === 'movie' ||
      rawType === 'film' ||
      rawType === 'feature film' ||
      rawType === 'anime movie' ||
      rawType === 'anime film' ||
      rawType === 'animated movie') &&
    !hasMulti
  ) {
    return false;
  }

  if (rawId.startsWith('tmdb-tv-') || rawId.startsWith('series-')) {
    return true;
  }

  if (
    (rawId.startsWith('tmdb-movie-') ||
      rawId.startsWith('tmdb-anime-movie-') ||
      rawId.startsWith('tmdb-featured-') ||
      rawId.startsWith('tmdb-spotlight-') ||
      rawId.startsWith('tmdb-crowd-') ||
      rawId.startsWith('tmdb-auto-') ||
      rawId.startsWith('tmdb-srk-')) &&
    !hasMulti &&
    rawType !== 'tv series' &&
    rawType !== 'series' &&
    rawType !== 'tv' &&
    rawType !== 'web series' &&
    rawType !== 'anime series'
  ) {
    return false;
  }

  if (
    rawType === 'tv series' ||
    rawType === 'web series' ||
    rawType === 'webseries' ||
    rawType === 'anime series' ||
    rawType === 'series' ||
    rawType === 'tv' ||
    rawType === 'anime' ||
    rawType === 'ova' ||
    rawType === 'ona' ||
    rawType === 'special' ||
    rawType === 'show' ||
    rawType === 'cartoon' ||
    rawType === 'donghua' ||
    rawType === 'kdrama' ||
    rawType === 'k-drama' ||
    rawCategory.includes('web series') ||
    rawCategory.includes('tv series') ||
    rawCategory.includes('anime')
  ) {
    return true;
  }
  if (Number(anime.durationSeconds || 0) >= 3900 && !hasMulti) {
    return false;
  }
  return hasMulti;
}

interface VideoPlayerProps {
  anime: Anime;
  episode: Episode;
  userId?: string | null;
  onClose: () => void;
  onSelectEpisode: (ep: Episode) => void;
}

interface TelegramPostMetadata {
  channel: string;
  postId: string;
  authorName: string;
  text: string;
  duration: string;
  thumbnailUrl: string;
  directVideoUrl: string;
  embedUrl: string;
  canonicalUrl: string;
}

export const parseTelegramLink = (
  rawUrl?: string
): { channel: string; postId: string; embedUrl: string; tgDeepLink: string } | null => {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const match = rawUrl.trim().match(/(?:t\.me|telegram\.me)\/(?:s\/)?([a-zA-Z0-9_]+)\/(\d+)/i);
  if (!match) return null;
  const channel = match[1];
  const postId = match[2];
  return {
    channel,
    postId,
    embedUrl: `https://t.me/${channel}/${postId}?embed=1&mode=tme&dark=1`,
    tgDeepLink: `tg://resolve?domain=${channel}&post=${postId}`,
  };
};



export interface GoogleDriveVideoLinkInfo {
  fileId: string;
  directDownloadUrl: string;
  driveDirectUrl: string;
  usercontentDownloadUrl: string;
  proxyStreamUrl: string;
  blobProxyUrl: string;
  extractProxyUrl: string;
  previewEmbedUrl: string;
  fallbackChain: string[];
}

export const parseGoogleDriveVideoLink = (rawUrl?: string): GoogleDriveVideoLinkInfo | null => {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  let fileId = '';

  if (trimmed.includes('/api/stream/gdrive') || trimmed.includes('/api/stream/blob-proxy')) {
    try {
      const parsed = new URL(trimmed, origin || 'http://localhost:3000');
      fileId = (parsed.searchParams.get('id') || '').trim();
      if (!fileId) {
        const innerUrl = parsed.searchParams.get('url') || '';
        const match =
          innerUrl.match(/(?:drive|docs)\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i) ||
          innerUrl.match(/(?:drive|docs)\.google\.com\/open\?id=([a-zA-Z0-9_-]+)/i) ||
          innerUrl.match(/(?:drive|docs)\.google\.com\/uc\?(?:[^#]*&)?id=([a-zA-Z0-9_-]+)/i) ||
          innerUrl.match(/drive\.usercontent\.google\.com\/download\?(?:[^#]*&)?id=([a-zA-Z0-9_-]+)/i);
        if (match?.[1]) fileId = match[1];
      }
    } catch {
      // fall through
    }
  }

  if (!fileId && trimmed.includes('/api/stream/extract')) {
    try {
      const parsed = new URL(trimmed, origin || 'http://localhost:3000');
      const inner = parsed.searchParams.get('url') || '';
      const match =
        inner.match(/(?:drive|docs)\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i) ||
        inner.match(/(?:drive|docs)\.google\.com\/open\?id=([a-zA-Z0-9_-]+)/i) ||
        inner.match(/(?:drive|docs)\.google\.com\/uc\?(?:[^#]*&)?id=([a-zA-Z0-9_-]+)/i) ||
        inner.match(/drive\.usercontent\.google\.com\/download\?(?:[^#]*&)?id=([a-zA-Z0-9_-]+)/i);
      if (match?.[1]) fileId = match[1];
    } catch {
      // fall through
    }
  }

  if (!fileId) {
    const match =
      trimmed.match(/(?:drive|docs)\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i) ||
      trimmed.match(/(?:drive|docs)\.google\.com\/open\?id=([a-zA-Z0-9_-]+)/i) ||
      trimmed.match(/(?:drive|docs)\.google\.com\/uc\?(?:[^#]*&)?id=([a-zA-Z0-9_-]+)/i) ||
      trimmed.match(/drive\.usercontent\.google\.com\/download\?(?:[^#]*&)?id=([a-zA-Z0-9_-]+)/i) ||
      (/[?&]id=([a-zA-Z0-9_-]{20,})/i.test(trimmed) && /google\.com/i.test(trimmed)
        ? trimmed.match(/[?&]id=([a-zA-Z0-9_-]{20,})/i)
        : null);
    if (match && match[1]) {
      fileId = match[1];
    }
  }

  if (!fileId) return null;

  const directDownloadUrl = `https://docs.google.com/uc?export=download&id=${encodeURIComponent(fileId)}&confirm=t`;
  const driveDirectUrl = `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}&confirm=t`;
  const usercontentDownloadUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&authuser=0&confirm=t`;
  const previewEmbedUrl = `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/preview`;

  return {
    fileId,
    directDownloadUrl,
    driveDirectUrl,
    usercontentDownloadUrl,
    proxyStreamUrl: directDownloadUrl,
    blobProxyUrl: usercontentDownloadUrl,
    extractProxyUrl: driveDirectUrl,
    previewEmbedUrl,
    fallbackChain: [
      directDownloadUrl,
      usercontentDownloadUrl,
      driveDirectUrl,
    ],
  };
};

export const convertDriveShareLinkToDirectDownload = (rawUrl?: string): string => {
  const parsed = parseGoogleDriveVideoLink(rawUrl);
  return parsed ? parsed.directDownloadUrl : (rawUrl || '').trim();
};

const MAX_CLIENT_BLOB_BYTES = 80 * 1024 * 1024; // 80 MB safety cap so 2.5GB+ movies never crash JS memory

export const fetchBlobStreamWithFallback = async (
  candidateUrls: string[],
  signal?: AbortSignal
): Promise<string | null> => {
  // Never buffer multi-MB video blobs into JS RAM inside Android Capacitor WebView
  if (isAndroidNativeWebView()) return null;
  for (const targetUrl of candidateUrls) {
    if (!targetUrl || signal?.aborted) continue;
    try {
      const res = await fetch(targetUrl, {
        method: 'GET',
        signal,
        headers: {
          Accept: 'video/*,application/octet-stream,*/*',
        },
      });
      if (!res.ok && res.status !== 206) continue;
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('text/html') || ct.includes('application/json')) continue;

      const contentLength = Number(res.headers.get('content-length') || 0);
      if (contentLength > MAX_CLIENT_BLOB_BYTES) {
        try {
          await res.body?.cancel();
        } catch {
          // ignore
        }
        continue;
      }

      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const chunks: BlobPart[] = [];
        let received = 0;
        let overflowed = false;

        try {
          while (true) {
            if (signal?.aborted) {
              await reader.cancel().catch(() => {});
              overflowed = true;
              break;
            }
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              received += value.byteLength;
              if (received > MAX_CLIENT_BLOB_BYTES) {
                overflowed = true;
                await reader.cancel().catch(() => {});
                break;
              }
              chunks.push(value);
            }
          }
        } catch {
          overflowed = true;
        }

        if (!overflowed && received > 1024) {
          const blob = new Blob(chunks, { type: ct || 'video/mp4' });
          return URL.createObjectURL(blob);
        }
        continue;
      }

      const blob = await res.blob();
      if (blob && blob.size > 1024 && blob.size <= MAX_CLIENT_BLOB_BYTES) {
        return URL.createObjectURL(blob);
      }
    } catch {
      // try next candidate URL
    }
  }
  return null;
};

export const fetchGoogleDriveBlobStream = async (
  targetUrl: string,
  signal?: AbortSignal
): Promise<string | null> => {
  const gdrive = parseGoogleDriveVideoLink(targetUrl);
  const candidates = gdrive
    ? [
        gdrive.directDownloadUrl,
        gdrive.usercontentDownloadUrl,
        gdrive.driveDirectUrl,
      ]
    : [targetUrl];
  return fetchBlobStreamWithFallback(candidates, signal);
};

export {
  type CompanionMultiSourceTrack,
  type EmbedCatalogOverrides,
  type EmbedServerOption,
  REMOVED_OR_POISONED_EMBED_HOST_REGEX,
  applyLanguageParamsToEmbedUrl,
  buildEmbedServerCatalog,
  buildSandboxSafeEmbedMirrors,
  extractCleanHostname,
  extractServerMatchKey,
  isAnimeMediaItem,
  isCompanionMultiHindiUrl,
  isHostContextSandboxed,
  isSafeExternalEmbedUrl,
  isSandboxSensitiveEmbedHost,
  resolveCompanionMultiSourceStreams,
};

export const PURE_BLACK_VIDEO_POSTER =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'%3E%3Crect width='1' height='1' fill='%23000000'/%3E%3C/svg%3E";

export const isWebEmbedHostUrl = (rawUrl?: string): boolean => {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  return REMOVED_OR_POISONED_EMBED_HOST_REGEX.test(rawUrl.trim());
};

export const isDeadCatalogSeedStreamUrl = (rawUrl?: string): boolean => {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const lower = rawUrl.trim().toLowerCase();
  // Block broken legacy sijjhub-media-* seed uploads and 404 pushpa-2 archive entry
  return (
    lower.includes('sijjhub-media-') ||
    lower.includes('pushpa-2-the-rule-2024-hindi-dubbed-full-movie-1080p')
  );
};

export const isIncompleteEmbedTemplateUrl = (rawUrl?: string): boolean => {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (/\{(?:id|tmdbid|imdbid|season|episode)\}/i.test(trimmed)) return true;
  if (/vidsrc\.cc/i.test(trimmed)) return true;
  return false;
};

export const normalizeDirectVideoUrl = (rawUrl?: string): string => {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  let url = extractIframeSrc(rawUrl);
  if (!url) return '';
  const allowVerifiedSafeEmbed = isSafeExternalEmbedUrl(url);
  if (
    isFakeDemoStreamUrl(url) ||
    isDeadCatalogSeedStreamUrl(url) ||
    isLegacyInjectedFallbackVideo(url) ||
    REMOVED_OR_POISONED_EMBED_HOST_REGEX.test(url) ||
    (isBlockedScraperUrl(url) && !allowVerifiedSafeEmbed) ||
    /(?:vidsrc\.cc|onrender\.com)/i.test(url) ||
    isContaminatedSharedStreamUrl(url) ||
    isIncompleteEmbedTemplateUrl(url)
  ) {
    return '';
  }

  if (url.startsWith('blob:')) {
    return url;
  }

  // Resolve MEGA.nz / MEGA.io / /api/stream/mega cloud links FIRST to our AES-128-CTR decrypting stream endpoint
  const megaInfo = parseMegaVideoLink(url);
  if (megaInfo) {
    return megaInfo.proxyStreamUrl;
  }
  if (/mega(?:\.co)?\.(?:nz|io)/i.test(url) || url.includes('/api/stream/mega')) {
    return '';
  }

  // Support relative or cross-host uploaded video URLs by resolving against backend API origin (never https://localhost on APK)
  if (url.startsWith('/api/stream/uploaded-video/')) {
    return resolveBackendApiUrl(url);
  }
  const uploadedMatch = url.match(/\/api\/stream\/uploaded-video\/([^?#\s]+)/i);
  if (uploadedMatch && uploadedMatch[1]) {
    return resolveBackendApiUrl(`/api/stream/uploaded-video/${uploadedMatch[1]}`);
  }

  // Strip any legacy Google Drive / extract proxy wrapper back to its direct Google CDN URL
  if (
    url.includes('/api/stream/extract') ||
    url.includes('/api/stream/blob-proxy') ||
    url.includes('/api/stream/gdrive')
  ) {
    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
      const parsed = new URL(url, origin);
      const inner = parsed.searchParams.get('url');
      const driveId = parsed.searchParams.get('id');
      if (inner && /^https?:\/\//i.test(inner)) {
        url = inner.trim();
      } else if (driveId) {
        url = `https://docs.google.com/uc?export=download&id=${encodeURIComponent(driveId.trim())}&confirm=t`;
      } else {
        return '';
      }
    } catch {
      return '';
    }
  }

  // Convert Google Drive links directly to high-performance direct stream URL for zero buffering
  const gdriveInfo = parseGoogleDriveVideoLink(url);
  if (gdriveInfo) {
    return gdriveInfo.directDownloadUrl || gdriveInfo.previewEmbedUrl || url;
  }

  // Allow verified direct Archive.org Hindi/English MP4 streams while blocking dead sijjhub-media-* seed uploads
  const archiveInfo = parseArchiveOrgVideoLink(url);
  if (archiveInfo) {
    if (isDeadCatalogSeedStreamUrl(url) || isDeadCatalogSeedStreamUrl(archiveInfo.identifier)) {
      return '';
    }
    return archiveInfo.isDirectFile ? url : archiveInfo.directDownloadUrl || url;
  }

  // Block all YouTube video / trailer embeds completely
  if (/(?:youtube\.com|youtu\.be|youtube-nocookie\.com)/i.test(url)) {
    return '';
  }

  // Rewrite Dropbox share links directly to raw CDN bytes without server proxy hopping
  if (url.includes('dropbox.com')) {
    let directDropbox = url.replace('www.dropbox.com', 'dl.dropboxusercontent.com').replace('://dropbox.com', '://dl.dropboxusercontent.com');
    directDropbox = directDropbox.replace(/[?&]dl=[01]/gi, '');
    if (!directDropbox.includes('raw=1')) {
      directDropbox += (directDropbox.includes('?') ? '&' : '?') + 'raw=1';
    }
    return directDropbox;
  }

  // Strip/exclude any legacy Render or blocked scraper host while passing valid HTTPS CDN/media URLs cleanly
  if (
    url.startsWith('/api/stream/render-stream') ||
    /\/api\/stream\/render-stream\?/i.test(url) ||
    /^\/?(?:stream|watch)\/[^/]+\/[^/\s]+/i.test(url) ||
    /^https?:\/\/[^/]*\.onrender\.com\//i.test(url)
  ) {
    const cleanedRender = cleanDirectStreamUrl(url);
    return /(?:vidsrc\.cc|onrender\.com)/i.test(cleanedRender) ? '' : cleanedRender;
  }

  // Telegram links resolve via Telegram metadata direct extractor
  if (/(?:t\.me|telegram\.me)\//i.test(url)) {
    return url;
  }

  // Known multi-provider & web watch links converted cleanly to embeddable URLs
  const convertedEmbed = convertWebPageToEmbedUrl(url);
  if (convertedEmbed.url) {
    return /(?:vidsrc\.cc|onrender\.com)/i.test(convertedEmbed.url) ? '' : convertedEmbed.url;
  }

  // Pass direct external HTTP(S) CDN/video URLs straight through clean
  const finalDirect = cleanDirectStreamUrl(url);
  return /(?:vidsrc\.cc|onrender\.com)/i.test(finalDirect) ? '' : finalDirect;
};

const formatStreamStatusLabel = (_rawUrl?: string): string => '';

export const VideoPlayer: React.FC<VideoPlayerProps> = ({
  anime,
  episode,
  userId,
  onClose,
  onSelectEpisode,
}) => {
  const hasValidAnime = Boolean(anime && typeof anime === 'object');
  const safeAnime = (hasValidAnime
    ? anime
    : {
        id: 'unknown-stream',
        title: 'AniVora Stream',
        posterUrl: '',
        genres: [],
        releaseYear: new Date().getFullYear(),
        rating: 8.0,
        type: 'Movie',
      }) as Anime;

  const safeEpisode: Episode =
    episode && typeof episode === 'object'
      ? episode
      : {
          id: `${safeAnime.id || 'stream'}-ep-1`,
          animeId: safeAnime.id || 'unknown-stream',
          seasonNumber: 1,
          episodeNumber: 1,
          title: safeAnime.title || 'Full Stream',
          duration: safeAnime.duration || 'Full Stream',
          thumbnailUrl: safeAnime.posterUrl || '',
          videoUrl: safeAnime.videoUrl || '',
          streamType: 'embed',
          published: true,
        };

  const {
    t,
    preferredAudio,
    setPreferredAudio,
    preferredSubtitles,
    setPreferredSubtitles,
    autoPlayNext,
  } = useI18n();

  const playerContainerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const externalEmbedIframeRef = useRef<HTMLIFrameElement | null>(null);
  const vidriftAudioSyncRef = useRef<{
    sessionKey: string;
    startedAt: number;
    lastAudioTarget: string;
    lastSourceTarget: string;
    hindiAudioAttempts: number;
    hindiSourceAttempts: number;
    fallbackSent: boolean;
    settled: boolean;
  }>({
    sessionKey: '',
    startedAt: 0,
    lastAudioTarget: '',
    lastSourceTarget: '',
    hindiAudioAttempts: 0,
    hindiSourceAttempts: 0,
    fallbackSent: false,
    settled: false,
  });
  const isNarutoPlaybackRef = useRef<boolean>(false);
  isNarutoPlaybackRef.current = isNarutoMediaTitle(safeAnime, safeEpisode);
  const hlsRef = useRef<Hls | null>(null);
  const smartBufferRef = useRef<SmartStreamBufferEngine | null>(null);
  const pendingResumeTimeRef = useRef<number | null>(null);
  const pendingResumePlayRef = useRef<boolean>(true);
  const autoRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const streamResolveAbortRef = useRef<AbortController | null>(null);
  const resolvedRenderPlayableUrlRef = useRef<string>('');
  const prevMediaKeyRef = useRef<string>('');
  const recoverFromFailureRef = useRef<
    (failedUrl: string, opts?: { fromTimeout?: boolean; fromCodecUnsupported?: boolean; manual?: boolean }) => Promise<void>
  >(async () => {});
  const autoExternalLaunchedUrlsRef = useRef<Set<string>>(new Set());
  const lastTrackedSecondRef = useRef<number>(0);
  const playbackStateRef = useRef({ isMuted: false, volume: 1 });
  const isUnmountedRef = useRef<boolean>(false);
  const initialConnectStartedAtRef = useRef<number>(Date.now());
  const startupTimedOutRef = useRef<boolean>(false);
  const startupGraceExtendedRef = useRef<boolean>(false);
  const startupDeadlineTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isResolvingStreamRef = useRef<boolean>(false);
  const isAdvancingFallbackRef = useRef<boolean>(false);
  const isSourceSwitchingRef = useRef<boolean>(false);
  const sourceSwitchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasPlaybackStartedRef = useRef<boolean>(false);
  const autoMutedPlaybackRef = useRef<boolean>(false);
  const autoUnmuteAttemptedRef = useRef<boolean>(false);
  const userExplicitlyMutedRef = useRef<boolean>(false);
  const failedCandidateUrlsRef = useRef<Set<string>>(new Set());
  const activeUrlRef = useRef<string>('');
  const syncWatchProgressRef = useRef<(force?: boolean) => void>(() => {});

  const rawEpYoutubeId: string | null = null;
  const rawAnimeYoutubeId: string | null = null;

  const perVideoStorageId = useMemo(() => {
    const epId = String(safeEpisode?.id || '').trim();
    const anId = String(safeAnime?.id || '').trim();
    const tId = extractExplicitTmdbIdFromRecord(safeAnime, safeEpisode);
    const sNum = Math.max(1, Number(safeEpisode?.seasonNumber) || 1);
    const eNum = Math.max(1, Number(safeEpisode?.episodeNumber) || 1);
    const seSuffix = `s${sNum}e${eNum}`;
    const baseKey = anId || tId || 'video';
    if (!epId) return `${baseKey}:${seSuffix}`;
    return epId.toLowerCase().includes(seSuffix) ? `${baseKey}:${epId}` : `${baseKey}:${epId}:${seSuffix}`;
  }, [safeAnime?.id, safeAnime?.tmdbId, (safeEpisode as any)?.resolvedTmdbId, safeEpisode?.id, safeEpisode?.seasonNumber, safeEpisode?.episodeNumber]);

  const computeInitialStreamUrl = (): string => {
    const savedAudio = (getSavedPrefAudio() || 'hi').trim().toLowerCase();
    const wantsEnglish = savedAudio === 'en';
    const initSeriesFlag = isSeriesMedia(safeAnime, safeEpisode);
    const initSeason = Math.max(1, Number(safeEpisode?.seasonNumber) || 1);
    const initEpNum = Math.max(1, Number(safeEpisode?.episodeNumber) || 1);
    const initTmdbCandidate = extractExplicitTmdbIdFromRecord(safeAnime, safeEpisode);
    const savedVideoServer = getWorkingServerForVideo(perVideoStorageId, savedAudio);
    // Always start fresh playback attempts from Server 1 first (never skip Server 1 via cached alternate servers)
    if (
      savedVideoServer?.url &&
      inferFastServerSlotId(savedVideoServer.slotId || savedVideoServer.url) === 'server-1' &&
      !isServerSlotSessionUnhealthy(savedVideoServer.url) &&
      isEmbedUrlCompatibleWithTarget(
        savedVideoServer.url,
        initTmdbCandidate,
        initSeriesFlag,
        initSeason,
        initEpNum
      )
    ) {
      const normalizedSaved =
        normalizeDirectVideoUrl(savedVideoServer.url) ||
        (isSafeExternalEmbedUrl(savedVideoServer.url)
          ? applyLanguageParamsToEmbedUrl(
              savedVideoServer.url,
              savedAudio,
              getSavedPrefSubtitle() || 'hi',
              getSavedCaptionsEnabled()
            )
          : '');
      if (normalizedSaved) return normalizedSaved;
    }

    const adminOv = findAdminTitleStreamOverride({
      tmdbId: initTmdbCandidate,
      title: cleanDisplayTitle(safeAnime?.title || safeEpisode?.title || ''),
      videoId: perVideoStorageId,
    });
    if (adminOv) {
      const ovCandidates = wantsEnglish
        ? [adminOv.server1EnUrl, adminOv.server2EnUrl, adminOv.server1HiUrl, adminOv.server2HiUrl]
        : [adminOv.server1HiUrl, adminOv.server2HiUrl, adminOv.server1EnUrl, adminOv.server2EnUrl];
      const normList = ovCandidates
        .map((u) => normalizeDirectVideoUrl(u) || (isSafeExternalEmbedUrl(u) ? u : ''))
        .filter(Boolean);
      const healthyOv = normList.find((u) => !isServerSlotSessionUnhealthy(u));
      if (healthyOv) return healthyOv;
      if (normList[0]) return normList[0];
    }

    const initAnilistCandidate = Number(safeAnime?.anilistId) || 0;
    const initMalCandidate = Number(safeAnime?.malId) || 0;
    const hasInitFastCatalogIds =
      !isBiggBossItem(safeAnime) &&
      (initTmdbCandidate > 0 || initAnilistCandidate > 0 || initMalCandidate > 0);
    const allowInitialDirectCandidate = (raw?: string): string => {
      const norm = normalizeDirectVideoUrl(raw);
      if (!norm || isWebEmbedHostUrl(norm)) return '';
      if (hasInitFastCatalogIds && isSlowArchiveDirectUrl(norm)) return '';
      return norm;
    };

    const epServers = Array.isArray(safeEpisode?.servers) ? safeEpisode.servers : [];
    const englishEpServer = epServers.find(
      (s) =>
        isEnglishAudioHint(`${s?.language || ''} ${s?.name || ''} ${s?.url || ''}`) &&
        !isHindiAudioHint(`${s?.language || ''} ${s?.name || ''}`) &&
        Boolean(allowInitialDirectCandidate(s?.url))
    );
    const hindiEpServer = epServers.find(
      (s) =>
        (isHindiAudioHint(s?.language) || isHindiAudioHint(s?.name) || isHindiAudioHint(s?.url)) &&
        Boolean(allowInitialDirectCandidate(s?.url))
    );

    if (wantsEnglish) {
      if (englishEpServer) {
        const normalized = allowInitialDirectCandidate(englishEpServer.url);
        if (normalized) return normalized;
      }
      const rawEpEnFirst =
        allowInitialDirectCandidate(safeEpisode?.primaryStreamUrl) ||
        allowInitialDirectCandidate(safeEpisode?.videoUrl);
      if (rawEpEnFirst) return rawEpEnFirst;
    } else {
      const epHindiDirect = allowInitialDirectCandidate(safeEpisode?.hindiStreamUrl);
      if (epHindiDirect) return epHindiDirect;
      if (hindiEpServer) {
        const normalized = allowInitialDirectCandidate(hindiEpServer.url);
        if (normalized) return normalized;
      }
    }

    const rawEpUrl =
      allowInitialDirectCandidate(safeEpisode?.primaryStreamUrl) ||
      allowInitialDirectCandidate(safeEpisode?.videoUrl);
    if (rawEpUrl) return rawEpUrl;

    if (Array.isArray(safeEpisode?.backupStreamUrls)) {
      for (const bUrl of safeEpisode.backupStreamUrls) {
        const normB = allowInitialDirectCandidate(bUrl);
        if (normB) return normB;
      }
    }

    const animeServers = Array.isArray(safeAnime?.servers) ? safeAnime.servers : [];
    const englishAnimeServer = animeServers.find(
      (s) =>
        isEnglishAudioHint(`${s?.language || ''} ${s?.name || ''} ${s?.url || ''}`) &&
        !isHindiAudioHint(`${s?.language || ''} ${s?.name || ''}`) &&
        Boolean(allowInitialDirectCandidate(s?.url))
    );
    const hindiAnimeServer = animeServers.find(
      (s) =>
        (isHindiAudioHint(s?.language) || isHindiAudioHint(s?.name) || isHindiAudioHint(s?.url)) &&
        Boolean(allowInitialDirectCandidate(s?.url))
    );

    if (wantsEnglish) {
      if (englishAnimeServer) {
        const normalized = allowInitialDirectCandidate(englishAnimeServer.url);
        if (normalized) return normalized;
      }
    } else {
      const animeHindiDirect = allowInitialDirectCandidate(safeAnime?.hindiStreamUrl);
      if (animeHindiDirect) return animeHindiDirect;
      if (hindiAnimeServer) {
        const normalized = allowInitialDirectCandidate(hindiAnimeServer.url);
        if (normalized) return normalized;
      }
    }

    const rawAnimeUrl =
      allowInitialDirectCandidate(safeAnime?.primaryStreamUrl) ||
      allowInitialDirectCandidate(safeAnime?.videoUrl) ||
      allowInitialDirectCandidate((safeAnime as any)?.streamUrl);
    if (rawAnimeUrl) return rawAnimeUrl;

    if (Array.isArray(safeAnime?.backupStreamUrls)) {
      for (const bUrl of safeAnime.backupStreamUrls) {
        const normB = allowInitialDirectCandidate(bUrl);
        if (normB) return normB;
      }
    }

    // Verified local movie direct-stream registry (only used as initial stream when no TMDB/AniList ID exists)
    const initTmdbId = initTmdbCandidate;
    const initAnilistId = Number(safeAnime?.anilistId) || 0;
    const initTitle = cleanDisplayTitle(safeAnime?.title || safeEpisode?.title || '');
    const seriesFlag = initSeriesFlag;
    if (!seriesFlag && initTmdbId <= 0 && initAnilistId <= 0 && initTitle.length >= 2 && !isBiggBossItem(safeAnime)) {
      const exactVerified = findExactVerifiedDirectStreamForTitle({
        tmdbId: initTmdbId,
        title: initTitle,
        isSeries: false,
      });
      if (exactVerified?.primaryUrl) {
        const orderedVerified =
          savedVideoServer?.slotId === 'server-2' && exactVerified.backupUrl
            ? [exactVerified.backupUrl, exactVerified.primaryUrl]
            : [exactVerified.primaryUrl, exactVerified.backupUrl];
        const normList = orderedVerified
          .map((u) => normalizeDirectVideoUrl(u))
          .filter(Boolean);
        const healthyVerified = normList.find((u) => !isServerSlotSessionUnhealthy(u));
        if (healthyVerified) {
          return healthyVerified;
        }
      }
    }

    if ((initTmdbId > 0 || initAnilistId > 0 || initTitle.length >= 2) && !isBiggBossItem(safeAnime)) {
      const epSeason = Math.max(1, Number(safeEpisode?.seasonNumber) || 1);
      const epNumber = Math.max(1, Number(safeEpisode?.episodeNumber) || 1);
      const primaryHiddenSource = buildSandboxSafeEmbedMirrors(
        initTmdbId,
        seriesFlag,
        epSeason,
        epNumber,
        {
          videoId: perVideoStorageId,
          isAnime: isAnimeMediaItem(safeAnime),
          anilistId: initAnilistId || undefined,
          malId: Number(safeAnime?.malId) || undefined,
          title: initTitle,
          originalLanguage:
            (safeAnime as any)?.originalLanguage ||
            (safeAnime as any)?.original_language ||
            (safeAnime as any)?.language,
          audioPref: savedAudio || 'hi',
          subPref: getSavedPrefSubtitle() || 'hi',
          captionsOn: getSavedCaptionsEnabled(),
        }
      )[0];
      if (primaryHiddenSource) return primaryHiddenSource;
    }
    return '';
  };

  const normalizeVideoServerSlotId = (raw?: string | null): ServerSlotId => {
    const inferred = inferFastServerSlotId(raw);
    if (inferred) return inferred;
    const s = String(raw || '').trim().toLowerCase();
    if (s === 'server-5' || s === 's5' || /\b5\b/.test(s)) return 'server-5';
    if (s === 'server-4' || s === 's4' || /\b4\b/.test(s)) return 'server-4';
    if (s === 'server-3' || s === 's3' || /\b3\b/.test(s)) return 'server-3';
    if (s === 'server-2' || s === 's2' || /\b2\b/.test(s)) return 'server-2';
    return 'server-1';
  };
  const getServerSlotLabel = (
    slotId: ServerSlotId
  ): 'Server 1' | 'Server 2' | 'Server 3' | 'Server 4' | 'Server 5' => {
    if (slotId === 'server-5') return 'Server 5';
    if (slotId === 'server-4') return 'Server 4';
    if (slotId === 'server-3') return 'Server 3';
    if (slotId === 'server-2') return 'Server 2';
    return 'Server 1';
  };
  const getNextServerSlotId = (current: ServerSlotId, totalSlots: number): ServerSlotId => {
    const order: ServerSlotId[] = [
      'server-1',
      'server-2',
      'server-3',
      'server-4',
      'server-5',
    ];
    const clamped = Math.max(1, Math.min(order.length, totalSlots || order.length));
    const idx = order.indexOf(current);
    return order[(idx >= 0 ? idx + 1 : 1) % clamped];
  };

  const [activeUrl, setActiveUrl] = useState<string>(computeInitialStreamUrl);
  activeUrlRef.current = activeUrl;
  const [activeServerSlotId, setActiveServerSlotId] = useState<ServerSlotId>(() => {
    const inferredFromUrl = activeUrl ? inferFastServerSlotId(activeUrl) : null;
    if (inferredFromUrl) return inferredFromUrl;
    return 'server-1';
  });
  // PlayAPI audio is fixed to DUB (the on-screen DUB/SUB toggle was removed)
  const playApiAudio: 'dub' | 'sub' = 'dub';
  const activeServerSlotIdRef = useRef<ServerSlotId>(activeServerSlotId);
  activeServerSlotIdRef.current = activeServerSlotId;
  const [streamReloadNonce, setStreamReloadNonce] = useState<number>(0);
  const [candidateConnectEpoch, setCandidateConnectEpoch] = useState<number>(0);
  const hlsNetworkRetriesRef = useRef<number>(0);

  const [telegramMeta, setTelegramMeta] = useState<TelegramPostMetadata | null>(null);
  const [telegramLoading, setTelegramLoading] = useState(false);

  const [isPlaying, setIsPlaying] = useState(true);
  const [isBuffering, setIsBuffering] = useState(false);
  const [hasFirstFrame, setHasFirstFrame] = useState<boolean>(false);
  const [showSlowStreamRetry, setShowSlowStreamRetry] = useState(false);
  const [warmingStatusText, setWarmingStatusText] = useState<string | null>(null);
  const [showMidPlaybackBuffer, setShowMidPlaybackBuffer] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [prefAudioState, setPrefAudioState] = useState<string>(() => getSavedPrefAudio());
  const [prefSubState, setPrefSubState] = useState<string>(() => getSavedPrefSubtitle());
  const [captionsEnabled, setCaptionsEnabled] = useState<boolean>(() => getSavedCaptionsEnabled());
  const [fetchedSubtitleTracks, setFetchedSubtitleTracks] = useState<SubtitleTrackItem[]>([]);
  const [playerNotice, setPlayerNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [videoElementKey, setVideoElementKey] = useState<number>(0);

  const [companionTracks, setCompanionTracks] = useState<CompanionMultiSourceTrack[]>([]);
  const [activeCompanionTrackId, setActiveCompanionTrackId] = useState<string>('');
  const [showServerMenu, setShowServerMenu] = useState<boolean>(false);
  const videoServerLock = useVideoServerLock();
  const isServerLockedForViewer = isVideoServerLockedForClient(videoServerLock);
  useEffect(() => {
    if (isServerLockedForViewer) {
      setShowServerMenu(false);
    }
  }, [isServerLockedForViewer]);
  const [showCompanionSourceMenu, setShowCompanionSourceMenu] = useState<boolean>(false);
  const [showMultiLangMenu, setShowMultiLangMenu] = useState<boolean>(false);
  const [selectedQualityState, setSelectedQualityState] = useState<VideoQualityOption>(() => getSavedVideoQuality());
  const [showQualityMenu, setShowQualityMenu] = useState<boolean>(false);
  const [isHeaderVisible, setIsHeaderVisible] = useState<boolean>(true);
  const headerAutoHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isRotatingServer, setIsRotatingServer] = useState<boolean>(false);
  const rotateSpinTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const embedUnavailableKeysRef = useRef<Set<string>>(new Set());
  const userInteractedWithEmbedRef = useRef<boolean>(false);
  const [companionWorkerRetryIdx, setCompanionWorkerRetryIdx] = useState<number>(0);
  const [isCompanionLoading, setIsCompanionLoading] = useState<boolean>(false);
  const companionTracksRef = useRef<CompanionMultiSourceTrack[]>([]);
  const activeCompanionTrackIdRef = useRef<string>('');
  const failedCompanionTrackIdsRef = useRef<Set<string>>(new Set());
  const userPinnedServerUrlRef = useRef<string>('');
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [isResolvingStream, setIsResolvingStream] = useState<boolean>(false);
  const [isSwitchingMirror, setIsSwitchingMirror] = useState<boolean>(false);
  const [hasAttemptedAllFallbacks, setHasAttemptedAllFallbacks] = useState<boolean>(false);
  const [manualRetryNonce, setManualRetryNonce] = useState<number>(0);
  const [isClosing, setIsClosing] = useState<boolean>(false);
  const [autoNextCountdown, setAutoNextCountdown] = useState<number | null>(null);
  const [hasEpisodeEnded, setHasEpisodeEnded] = useState(false);
  const [episodeEndDismissed, setEpisodeEndDismissed] = useState(false);

  const [selectedSeason, setSelectedSeason] = useState<number>(() =>
    Math.max(1, Number(safeEpisode?.seasonNumber) || 1)
  );
  const [totalSeasonsCount, setTotalSeasonsCount] = useState<number>(() =>
    Math.max(1, Number(safeAnime?.totalSeasons) || 1)
  );
  const [loadingSeasonEpisodes, setLoadingSeasonEpisodes] = useState<boolean>(false);
  const [resolvedTmdbEntryState, setResolvedTmdbEntryState] = useState<{ animeId: string; tmdbId: number } | null>(() =>
    safeAnime?.tmdbId && Number(safeAnime.tmdbId) > 0
      ? { animeId: safeAnime.id, tmdbId: Number(safeAnime.tmdbId) }
      : null
  );
  const [resolvedAnilistEntryState, setResolvedAnilistEntryState] = useState<{ animeId: string; anilistId: number } | null>(() =>
    safeAnime?.anilistId && Number(safeAnime.anilistId) > 0
      ? { animeId: safeAnime.id, anilistId: Number(safeAnime.anilistId) }
      : null
  );
  const [resolvedMalEntryState, setResolvedMalEntryState] = useState<{ animeId: string; malId: number } | null>(() =>
    safeAnime?.malId && Number(safeAnime.malId) > 0
      ? { animeId: safeAnime.id, malId: Number(safeAnime.malId) }
      : null
  );
  // Dual Player + Smart Auto-Server State
  const [resolvedCandidates, setResolvedCandidates] = useState<ResolvedStreamCandidate[]>([]);
  const [selectedCandidateId, setSelectedCandidateId] = useState<string>('auto');
  const [activePlayerMode, setActivePlayerMode] = useState<StreamPlayerMode>('native');
  const [isAutoResolvingServers, setIsAutoResolvingServers] = useState<boolean>(false);
  const [resolvedImdbIdState, setResolvedImdbIdState] = useState<string | undefined>(() =>
    safeAnime?.imdbId ? String(safeAnime.imdbId).trim() : undefined
  );
  const resolvedCandidatesRef = useRef<ResolvedStreamCandidate[]>([]);
  const activeCandidateRef = useRef<ResolvedStreamCandidate | null>(null);
  const playbackVerifiedForUrlRef = useRef<string>('');
  const [resolvedDynamicServerSlots, setResolvedDynamicServerSlots] = useState<EmbedServerOption[]>([]);
  const latestResolvedTmdbIdRef = useRef<number>(Number(safeAnime?.tmdbId) || 0);

  const syncResolvingStream = useCallback((resolving: boolean) => {
    isResolvingStreamRef.current = resolving;
    setIsResolvingStream(resolving);
  }, []);

  const markSourceSwitching = useCallback((durationMs = 1400) => {
    isSourceSwitchingRef.current = true;
    if (sourceSwitchTimerRef.current) {
      clearTimeout(sourceSwitchTimerRef.current);
      sourceSwitchTimerRef.current = null;
    }
    sourceSwitchTimerRef.current = setTimeout(() => {
      isSourceSwitchingRef.current = false;
      sourceSwitchTimerRef.current = null;
    }, durationMs);
  }, []);

  const clearSourceSwitching = useCallback(() => {
    isSourceSwitchingRef.current = false;
    if (sourceSwitchTimerRef.current) {
      clearTimeout(sourceSwitchTimerRef.current);
      sourceSwitchTimerRef.current = null;
    }
  }, []);

  const clearPlaybackErrorState = useCallback(() => {
    startupTimedOutRef.current = false;
    clearSourceSwitching();
    setPlaybackError(null);
    setHasAttemptedAllFallbacks(false);
    setIsSwitchingMirror(false);
  }, [clearSourceSwitching]);

  const clearLoadingOverlay = useCallback(() => {
    startupTimedOutRef.current = false;
    clearSourceSwitching();
    syncResolvingStream(false);
    setIsAutoResolvingServers(false);
    setIsBuffering(false);
    setIsSwitchingMirror(false);
    setWarmingStatusText(null);
    setPlaybackError(null);
    setHasAttemptedAllFallbacks(false);
    smartBufferRef.current?.clearWaitingDebounce();
  }, [clearSourceSwitching, syncResolvingStream]);

  const attemptImmediateUnmute = useCallback((vid: HTMLVideoElement | null) => {
    if (!vid || isUnmountedRef.current || !autoMutedPlaybackRef.current) return;
    if (userExplicitlyMutedRef.current || autoUnmuteAttemptedRef.current) return;
    autoUnmuteAttemptedRef.current = true;
    const restoreVol = Math.min(1, Math.max(0.1, playbackStateRef.current.volume || 1));
    setTimeout(() => {
      if (isUnmountedRef.current || vid !== videoRef.current) return;
      try {
        vid.muted = false;
        vid.volume = restoreVol;
        setTimeout(() => {
          if (isUnmountedRef.current || vid !== videoRef.current) return;
          if (vid.paused && !vid.ended) {
            vid.muted = true;
            autoMutedPlaybackRef.current = true;
            setIsMuted(true);
            vid.play().catch(() => {});
          } else {
            autoMutedPlaybackRef.current = false;
            playbackStateRef.current = {
              ...playbackStateRef.current,
              isMuted: false,
              volume: restoreVol,
            };
            setIsMuted(false);
          }
        }, 100);
      } catch {
        vid.muted = true;
      }
    }, 100);
  }, []);

  const triggerPlayWithMutedFallback = useCallback(
    (vid: HTMLVideoElement | null) => {
      if (!vid || isUnmountedRef.current || vid.ended) return;
      const shouldStayMuted = userExplicitlyMutedRef.current || (playbackStateRef.current.isMuted && !autoMutedPlaybackRef.current);
      if (!shouldStayMuted) {
        vid.muted = false;
        vid.volume = Math.min(1, Math.max(0.1, playbackStateRef.current.volume || 1));
      }
      const playPromise = vid.play();
      if (playPromise !== undefined) {
        playPromise
          .then(() => {
            if (isUnmountedRef.current || vid !== videoRef.current) return;
            setIsPlaying(true);
            if (autoMutedPlaybackRef.current && !autoUnmuteAttemptedRef.current && !userExplicitlyMutedRef.current) {
              attemptImmediateUnmute(vid);
            }
          })
          .catch((err: any) => {
            if (isUnmountedRef.current || vid !== videoRef.current) return;
            if ((err?.name === 'NotAllowedError' || !vid.muted) && !vid.ended) {
              vid.muted = true;
              autoMutedPlaybackRef.current = true;
              setIsMuted(true);
              vid
                .play()
                .then(() => {
                  if (isUnmountedRef.current || vid !== videoRef.current) return;
                  setIsPlaying(true);
                  if (!autoUnmuteAttemptedRef.current && !userExplicitlyMutedRef.current) {
                    attemptImmediateUnmute(vid);
                  }
                })
                .catch(() => {
                  if (!isUnmountedRef.current) {
                    setIsPlaying(false);
                  }
                });
            }
          });
      }
    },
    [attemptImmediateUnmute]
  );

  useEffect(() => {
    if (hasFirstFrame && isPlaying) {
      startupTimedOutRef.current = false;
      setPlaybackError(null);
      setHasAttemptedAllFallbacks(false);
      setIsSwitchingMirror(false);
    } else if (hasFirstFrame || isPlaying) {
      startupTimedOutRef.current = false;
      setPlaybackError(null);
      setHasAttemptedAllFallbacks(false);
    }
  }, [hasFirstFrame, isPlaying]);

  useEffect(() => {
    resolvedCandidatesRef.current = resolvedCandidates;
  }, [resolvedCandidates]);

  const candidateTmdbNum = extractExplicitTmdbIdFromRecord(safeAnime, safeEpisode);
  const trustedAnimeTmdbId =
    candidateTmdbNum > 0 &&
    !isSuspiciousNonTmdbId({
      id: safeAnime.id,
      tmdbId: candidateTmdbNum,
      malId: safeAnime.malId,
      anilistId: safeAnime.anilistId,
    })
      ? candidateTmdbNum
      : undefined;

  const resolvedTmdbIdState =
    trustedAnimeTmdbId
      ? trustedAnimeTmdbId
      : resolvedTmdbEntryState?.animeId === safeAnime?.id
        ? resolvedTmdbEntryState.tmdbId
        : undefined;
  const setResolvedTmdbIdState = (tid?: number) => {
    if (tid && Number(tid) > 0 && safeAnime?.id) {
      setResolvedTmdbEntryState({ animeId: safeAnime.id, tmdbId: Number(tid) });
    } else {
      setResolvedTmdbEntryState(null);
    }
  };

  const resolvedAnilistIdState =
    safeAnime?.anilistId && Number(safeAnime.anilistId) > 0
      ? Number(safeAnime.anilistId)
      : resolvedAnilistEntryState?.animeId === safeAnime?.id
        ? resolvedAnilistEntryState.anilistId
        : undefined;

  const resolvedMalIdState =
    safeAnime?.malId && Number(safeAnime.malId) > 0
      ? Number(safeAnime.malId)
      : resolvedMalEntryState?.animeId === safeAnime?.id
        ? resolvedMalEntryState.malId
        : undefined;

  const playerMediaType: 'movie' | 'tv' | 'anime' = useMemo(() => {
    if (isAnimeMediaItem(safeAnime)) {
      return isSeriesMedia(safeAnime, safeEpisode) ? 'anime' : 'movie';
    }
    return isSeriesMedia(safeAnime, safeEpisode) ? 'tv' : 'movie';
  }, [safeAnime, safeEpisode]);

  const isAnimeContent = useMemo(() => isAnimeMediaItem(safeAnime), [safeAnime]);
  const mediaServerBucket: ServerCacheBucket = useMemo(
    () => (isAnimeContent ? 'anime' : isSeriesMedia(safeAnime, safeEpisode) ? 'series' : 'movie'),
    [isAnimeContent, safeAnime, safeEpisode]
  );
  const recordFastestWorkingSource = useCallback(
    (sourceUrl?: string) => {
      const clean = (sourceUrl || '').trim();
      if (!clean) return;
      const host = extractCleanHostname(clean);
      const slotKey = extractServerMatchKey(clean);
      const latencyMs = Math.max(50, Date.now() - initialConnectStartedAtRef.current);
      clearServerSlotSessionHealthy(clean);
      const activeAudioCode = (getSavedPrefAudio() || 'hi').trim().toLowerCase();
      const isUserPinned = Boolean(userPinnedServerUrlRef.current && userPinnedServerUrlRef.current === clean);
      const inferredSlotId: ServerSlotId =
        inferFastServerSlotId(clean) ||
        inferFastServerSlotId(slotKey) ||
        inferFastServerSlotId(host) ||
        activeServerSlotIdRef.current ||
        'server-1';
      activeServerSlotIdRef.current = inferredSlotId;
      setActiveServerSlotId(inferredSlotId);
      saveLastWorkingServerSlotId(inferredSlotId);
      saveFastestServerEntry(mediaServerBucket, {
        slotKey,
        host,
        url: clean,
        latencyMs,
        qualityScore: getQualityScoreForUrl(clean),
        audioLang: activeAudioCode,
        hindiPriority: activeAudioCode === 'hi',
        force: isUserPinned,
      });
      saveWorkingServerForVideo(perVideoStorageId, {
        slotId: inferredSlotId,
        slotKey,
        host,
        url: clean,
        audioLang: activeAudioCode,
        quality: selectedQualityState,
      });
      if (host && isSafeExternalEmbedUrl(clean)) {
        setPinnedEmbedHost(host);
      }
    },
    [mediaServerBucket, perVideoStorageId, selectedQualityState]
  );

  const contentResolutionKey = useMemo(
    () =>
      buildContentResolutionKey({
        animeId: safeAnime.id,
        mediaType: playerMediaType,
        seasonNumber: Number(safeEpisode?.seasonNumber) || 1,
        episodeNumber: Number(safeEpisode?.episodeNumber) || 1,
      }),
    [safeAnime.id, playerMediaType, safeEpisode?.seasonNumber, safeEpisode?.episodeNumber]
  );

  // Resolve verified TMDB, IMDb, AniList & MAL IDs cleanly in background (including Anime movies)
  useEffect(() => {
    const needsAnimeIds = isAnimeContent && (!resolvedAnilistIdState || !resolvedMalIdState);
    if (!hasValidAnime || (resolvedTmdbIdState && resolvedImdbIdState && !needsAnimeIds)) return;
    let active = true;
    void resolveExactContentIds({
      id: safeAnime.id,
      title: safeAnime.title,
      releaseYear: safeAnime.releaseYear,
      mediaType: playerMediaType,
      tmdbId: resolvedTmdbIdState,
      imdbId: resolvedImdbIdState,
      malId: resolvedMalIdState,
      anilistId: resolvedAnilistIdState,
      preferAnimeIds: isAnimeContent,
    })
      .then((exact) => {
        if (!active || !exact) return;
        if (exact.tmdbId && exact.tmdbId > 0) {
          setResolvedTmdbEntryState({ animeId: safeAnime.id, tmdbId: Number(exact.tmdbId) });
        }
        if (exact.imdbId) {
          setResolvedImdbIdState(exact.imdbId);
        }
        if (exact.anilistId && exact.anilistId > 0) {
          setResolvedAnilistEntryState({ animeId: safeAnime.id, anilistId: Number(exact.anilistId) });
        }
        if (exact.malId && exact.malId > 0) {
          setResolvedMalEntryState({ animeId: safeAnime.id, malId: Number(exact.malId) });
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [
    hasValidAnime,
    resolvedTmdbIdState,
    resolvedImdbIdState,
    resolvedAnilistIdState,
    resolvedMalIdState,
    isAnimeContent,
    safeAnime.id,
    safeAnime.title,
    safeAnime.releaseYear,
    playerMediaType,
  ]);

  // If background ID resolution uncovers a valid TMDB ID while playback hasn't started or had a 0-ID/mismatched embed, recover immediately
  useEffect(() => {
    if (
      !hasValidAnime ||
      isClosing ||
      !resolvedTmdbIdState ||
      resolvedTmdbIdState <= 0 ||
      isBiggBossItem(safeAnime) ||
      hasStreamLoadedRef.current ||
      hasPlaybackStartedRef.current
    ) {
      return;
    }
    const seriesFlag = isSeriesMedia(safeAnime, safeEpisode);
    const epSeason = Math.max(1, Number(safeEpisode?.seasonNumber) || 1);
    const epNumber = Math.max(1, Number(safeEpisode?.episodeNumber) || 1);
    const activeCleanUrl = cleanDirectStreamUrl(activeUrlRef.current || '');
    if (
      activeCleanUrl &&
      (isSafeExternalEmbedUrl(activeCleanUrl) ||
        isEmbedUrlCompatibleWithTarget(
          activeUrlRef.current,
          resolvedTmdbIdState,
          seriesFlag,
          epSeason,
          epNumber
        ))
    ) {
      return;
    }
    const mirror = buildSandboxSafeEmbedMirrors(resolvedTmdbIdState, seriesFlag, epSeason, epNumber, {
      isAnime: isAnimeContent,
      anilistId: resolvedAnilistIdState || safeAnime?.anilistId,
      malId: resolvedMalIdState || safeAnime?.malId,
      audioPref: prefAudioState || 'hi',
      subPref: prefSubState || 'hi',
      captionsOn: captionsEnabled,
      title: cleanDisplayTitle(safeAnime?.title || safeEpisode?.title || ''),
      originalLanguage:
        (safeAnime as any)?.originalLanguage ||
        (safeAnime as any)?.original_language ||
        (safeAnime as any)?.language,
    })[0];
    if (mirror && cleanDirectStreamUrl(mirror) !== activeCleanUrl) {
      syncResolvingStream(false);
      initialConnectStartedAtRef.current = Date.now();
      startupTimedOutRef.current = false;
      startupGraceExtendedRef.current = false;
      setPlaybackError(null);
      setHasAttemptedAllFallbacks(false);
      setIsSwitchingMirror(false);
      setActivePlayerMode('native');
      setIsBuffering(false);
      setWarmingStatusText(null);
      activeUrlRef.current = mirror;
      setActiveUrl(mirror);
      setCandidateConnectEpoch((n) => n + 1);
    }
  }, [
    hasValidAnime,
    isClosing,
    resolvedTmdbIdState,
    playbackError,
    isAnimeContent,
    resolvedAnilistIdState,
    resolvedMalIdState,
    prefAudioState,
    prefSubState,
    captionsEnabled,
    safeAnime,
    safeEpisode,
    syncResolvingStream,
  ]);

  // Reset Dual Player & Auto-Server state cleanly whenever switching to a different title/episode
  useEffect(() => {
    hasPlaybackStartedRef.current = false;
    autoMutedPlaybackRef.current = false;
    autoUnmuteAttemptedRef.current = false;
    setActivePlayerMode('native');
    setSelectedCandidateId('auto');
    setResolvedCandidates([]);
    setResolvedImdbIdState(safeAnime?.imdbId ? String(safeAnime.imdbId).trim() : undefined);
    playbackVerifiedForUrlRef.current = '';
    autoExternalLaunchedUrlsRef.current.clear();
  }, [safeAnime.id, safeAnime?.imdbId, safeEpisode?.id]);

  const tryLaunchNativeExternalPlayer = useCallback((rawTargetUrl?: string): boolean => {
    const cleanTarget = cleanDirectStreamUrl(rawTargetUrl || activeUrlRef.current || '');
    if (!cleanTarget || !/^https?:\/\//i.test(cleanTarget)) return false;
    try {
      const nativeBridge = (window as unknown as {
        AniVoraNative?: { openNativeVideo?: (u: string, p: string) => boolean };
      }).AniVoraNative;
      if (nativeBridge && typeof nativeBridge.openNativeVideo === 'function') {
        return Boolean(nativeBridge.openNativeVideo(cleanTarget, ''));
      }
    } catch {
      // ignore native bridge error
    }
    return false;
  }, []);

  const [episodes, setEpisodes] = useState<Episode[]>(() => {
    if (!isSeriesMedia(safeAnime, safeEpisode)) return [safeEpisode];
    const seed = getSeedEpisodes(safeAnime?.id || '').filter(
      (ep) => String(ep?.animeId || '').trim() === String(safeAnime?.id || '').trim()
    );
    return Array.isArray(seed) && seed.length > 0 ? sortEpisodesAscending(seed) : [safeEpisode];
  });

  const episodesRef = useRef<Episode[]>(episodes);
  const onSelectEpisodeRef = useRef(onSelectEpisode);
  const safeEpisodeIdRef = useRef(safeEpisode.id);
  const lastHudSyncMsRef = useRef<number>(0);
  const firstFrameCommittedRef = useRef<boolean>(false);
  const prefetchedNextEpisodeKeyRef = useRef<string>('');
  const prewarmedNextEpisodeKeyRef = useRef<string>('');
  const playbackSessionGenRef = useRef<number>(0);
  const codecCheckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stallCheckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const safeEpisodesList = useMemo(
    () =>
      sortEpisodesAscending(
        (Array.isArray(episodes) ? episodes : []).filter(
          (e) => !e?.animeId || String(e.animeId).trim() === String(safeAnime?.id || '').trim()
        )
      ),
    [episodes, safeAnime?.id]
  );
  const nextEpisodeMeta = useMemo(() => {
    const currentIdx = safeEpisodesList.findIndex(
      (e) =>
        e?.id === safeEpisode.id ||
        ((Number(e?.seasonNumber) || 1) === (Number(safeEpisode?.seasonNumber) || 1) &&
          (Number(e?.episodeNumber) || 1) === (Number(safeEpisode?.episodeNumber) || 1))
    );
    const nextEp =
      currentIdx >= 0 && currentIdx < safeEpisodesList.length - 1
        ? safeEpisodesList[currentIdx + 1]
        : null;
    const nextEpStreamUrl =
      nextEp?.videoUrl ||
      (Array.isArray(nextEp?.servers) ? nextEp.servers.find((s) => s?.url)?.url : '') ||
      '';
    return { currentIdx, nextEp, nextEpStreamUrl };
  }, [safeEpisodesList, safeEpisode.id, safeEpisode?.seasonNumber, safeEpisode?.episodeNumber]);
  const nextEpisodeMetaRef = useRef(nextEpisodeMeta);
  nextEpisodeMetaRef.current = nextEpisodeMeta;

  useEffect(() => {
    episodesRef.current = episodes;
  }, [episodes]);

  useEffect(() => {
    onSelectEpisodeRef.current = onSelectEpisode;
    safeEpisodeIdRef.current = safeEpisode.id;
  }, [onSelectEpisode, safeEpisode.id]);

  const youtubeVideoId: string | null = null;
  const isYouTubeStream = false;

  const archiveOrgInfo: ArchiveOrgVideoInfo | null = null;

  const closeAllMenus = useCallback(() => {
    setShowServerMenu(false);
    setShowCompanionSourceMenu(false);
    setShowMultiLangMenu(false);
    setShowQualityMenu(false);
  }, []);

  const cleanupPlayerResources = useCallback(() => {
    playbackSessionGenRef.current += 1;
    isAdvancingFallbackRef.current = false;
    isResolvingStreamRef.current = false;
    isSourceSwitchingRef.current = false;
    hasPlaybackStartedRef.current = false;
    autoMutedPlaybackRef.current = false;
    autoUnmuteAttemptedRef.current = false;
    setIsResolvingStream(false);
    setIsSwitchingMirror(false);
    setHasAttemptedAllFallbacks(false);
    setIsCompanionLoading(false);

    const clearTimerRef = (ref: React.MutableRefObject<ReturnType<typeof setTimeout> | null>) => {
      try {
        if (ref.current) {
          clearTimeout(ref.current);
          ref.current = null;
        }
      } catch {
        ref.current = null;
      }
    };

    clearTimerRef(startupDeadlineTimerRef);
    clearTimerRef(autoRetryTimerRef);
    clearTimerRef(noticeTimerRef);
    clearTimerRef(codecCheckTimerRef);
    clearTimerRef(stallCheckTimerRef);
    clearTimerRef(sourceSwitchTimerRef);
    clearTimerRef(headerAutoHideTimerRef);
    clearTimerRef(rotateSpinTimerRef);
    clearTimerRef(iframeLoadRevealTimerRef);
    externalEmbedLoadedUrlRef.current = '';
    externalEmbedVerifiedMsgUrlRef.current = '';

    if (streamResolveAbortRef.current) {
      const ctrl = streamResolveAbortRef.current;
      streamResolveAbortRef.current = null;
      try {
        ctrl.abort();
      } catch {
        // ignore abort errors
      }
    }
    if (blobFetchAbortRef.current) {
      const ctrl = blobFetchAbortRef.current;
      blobFetchAbortRef.current = null;
      try {
        ctrl.abort();
      } catch {
        // ignore abort errors
      }
    }
    if (gdriveActiveBlobUrlRef.current) {
      const blobUrl = gdriveActiveBlobUrlRef.current;
      gdriveActiveBlobUrlRef.current = null;
      try {
        URL.revokeObjectURL(blobUrl);
      } catch {
        // ignore revoke errors
      }
    }
    if (smartBufferRef.current) {
      const bufEngine = smartBufferRef.current;
      smartBufferRef.current = null;
      try {
        bufEngine.destroy();
      } catch {
        // ignore buffer engine teardown errors
      }
    }
    if (hlsRef.current) {
      const hls = hlsRef.current;
      hlsRef.current = null;
      try {
        hls.stopLoad();
      } catch {
        // ignore
      }
      try {
        hls.detachMedia();
      } catch {
        // ignore
      }
      try {
        hls.destroy();
      } catch {
        // ignore hls destroy errors
      }
    }
    if (videoRef.current) {
      const vid = videoRef.current;
      try {
        vid.muted = true;
        vid.volume = 0;
        vid.pause();
      } catch {
        // ignore
      }
      try {
        vid.src = '';
        vid.removeAttribute('src');
        vid.srcObject = null;
        vid.load();
      } catch {
        // ignore video teardown errors
      }
    }
    // Synchronously silence and unload any mounted iframes or media elements inside the player container
    // so Android WebView / browser never continues playing audio in the background after Back is tapped.
    if (playerContainerRef.current) {
      try {
        const iframes = playerContainerRef.current.querySelectorAll('iframe');
        iframes.forEach((frame) => {
          try {
            frame.src = 'about:blank';
            frame.removeAttribute('srcdoc');
          } catch {
            // ignore
          }
        });
        const mediaEls = playerContainerRef.current.querySelectorAll('video, audio');
        mediaEls.forEach((media) => {
          try {
            const m = media as HTMLMediaElement;
            m.muted = true;
            m.volume = 0;
            m.pause();
            m.src = '';
            m.removeAttribute('src');
            m.srcObject = null;
            m.load();
          } catch {
            // ignore
          }
        });
      } catch {
        // ignore DOM traversal errors
      }
    }
    if (isAndroidNativeWebView()) {
      try {
        localStreamMediaCache.clear();
      } catch {
        // ignore
      }
    }
    if (typeof document !== 'undefined') {
      try {
        delete document.documentElement.dataset.anivoraPlayerOpen;
        document.body.style.overflow = '';
        window.dispatchEvent(
          new CustomEvent('anivora-player-visibility-change', { detail: { open: false } })
        );
      } catch {
        // ignore DOM cleanup errors
      }
    }
    try {
      (window as unknown as { AniVoraNative?: { setKeepScreenOn?: (enabled: boolean) => void } })
        ?.AniVoraNative?.setKeepScreenOn?.(false);
    } catch {
      // ignore native wake lock cleanup errors
    }
    try {
      void exitFullscreenAndUnlock();
    } catch {
      // ignore fullscreen cleanup errors
    }
  }, []);

  const teardownActiveMediaElement = useCallback(() => {
    playbackSessionGenRef.current += 1;
    externalEmbedLoadedUrlRef.current = '';
    externalEmbedVerifiedMsgUrlRef.current = '';

    const clearTimerRef = (ref: React.MutableRefObject<ReturnType<typeof setTimeout> | null>) => {
      try {
        if (ref.current) {
          clearTimeout(ref.current);
          ref.current = null;
        }
      } catch {
        ref.current = null;
      }
    };

    clearTimerRef(startupDeadlineTimerRef);
    clearTimerRef(autoRetryTimerRef);
    clearTimerRef(codecCheckTimerRef);
    clearTimerRef(stallCheckTimerRef);
    clearTimerRef(sourceSwitchTimerRef);
    clearTimerRef(iframeLoadRevealTimerRef);

    if (streamResolveAbortRef.current) {
      const ctrl = streamResolveAbortRef.current;
      streamResolveAbortRef.current = null;
      try {
        ctrl.abort();
      } catch {
        // ignore
      }
    }
    if (blobFetchAbortRef.current) {
      const ctrl = blobFetchAbortRef.current;
      blobFetchAbortRef.current = null;
      try {
        ctrl.abort();
      } catch {
        // ignore
      }
    }
    if (smartBufferRef.current) {
      const buf = smartBufferRef.current;
      smartBufferRef.current = null;
      try {
        buf.destroy();
      } catch {
        // ignore
      }
    }
    if (hlsRef.current) {
      const hls = hlsRef.current;
      hlsRef.current = null;
      try {
        hls.stopLoad();
      } catch {
        // ignore
      }
      try {
        hls.detachMedia();
      } catch {
        // ignore
      }
      try {
        hls.destroy();
      } catch {
        // ignore
      }
    }
    if (videoRef.current) {
      const vid = videoRef.current;
      try {
        vid.muted = true;
        vid.volume = 0;
        vid.pause();
        vid.src = '';
        vid.removeAttribute('src');
        vid.srcObject = null;
        vid.load();
      } catch {
        // ignore
      }
    }
    if (playerContainerRef.current) {
      try {
        const iframes = playerContainerRef.current.querySelectorAll('iframe');
        iframes.forEach((frame) => {
          try {
            frame.src = 'about:blank';
            frame.removeAttribute('src');
          } catch {
            // ignore
          }
        });
      } catch {
        // ignore
      }
    }
    setVideoElementKey((k) => k + 1);
  }, []);

  const handleRequestClose = useCallback(() => {
    if (isUnmountedRef.current) return;
    isUnmountedRef.current = true;
    setIsClosing(true);
    activeUrlRef.current = '';
    setActiveUrl('');
    try {
      closeAllMenus();
    } catch {
      // ignore
    }
    try {
      syncWatchProgressRef.current(true);
    } catch {
      // ignore progress sync errors on close
    }
    // Tear down all active video/iframe/audio resources FIRST so zero audio ever continues in background
    try {
      cleanupPlayerResources();
    } catch {
      // ignore cleanup errors
    }
    try {
      onClose();
    } catch {
      // ignore close callback errors
    }
  }, [cleanupPlayerResources, closeAllMenus, onClose]);

  useEffect(() => {
    isUnmountedRef.current = false;
    setIsClosing(false);
    preconnectFastStreamingServers();
    if (typeof document !== 'undefined' && hasValidAnime) {
      document.documentElement.dataset.anivoraPlayerOpen = 'true';
      window.dispatchEvent(new CustomEvent('anivora-player-visibility-change'));
    }
    return () => {
      isUnmountedRef.current = true;
      cleanupPlayerResources();
    };
  }, [hasValidAnime, cleanupPlayerResources]);

  // Screen Wake Lock API + native Android FLAG_KEEP_SCREEN_ON bridge during playback
  useEffect(() => {
    const shouldKeepAwake = !isClosing && !(playbackError && hasAttemptedAllFallbacks);
    let wakeLockSentinel: any = null;
    try {
      (window as unknown as { AniVoraNative?: { setKeepScreenOn?: (enabled: boolean) => void } })
        ?.AniVoraNative?.setKeepScreenOn?.(shouldKeepAwake);
    } catch {
      // ignore native wake lock errors
    }
    async function requestWakeLock() {
      if (!shouldKeepAwake) return;
      try {
        if (typeof navigator !== 'undefined' && 'wakeLock' in navigator) {
          wakeLockSentinel = await (navigator.wakeLock as any).request('screen');
        }
      } catch {
        // ignore wake lock errors
      }
    }
    if (shouldKeepAwake) {
      void requestWakeLock();
    }
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && shouldKeepAwake) {
        try {
          (window as unknown as { AniVoraNative?: { setKeepScreenOn?: (enabled: boolean) => void } })
            ?.AniVoraNative?.setKeepScreenOn?.(true);
        } catch {
          // ignore
        }
        void requestWakeLock();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    return () => {
      try {
        wakeLockSentinel?.release?.();
      } catch {
        // ignore
      }
      try {
        (window as unknown as { AniVoraNative?: { setKeepScreenOn?: (enabled: boolean) => void } })
          ?.AniVoraNative?.setKeepScreenOn?.(false);
      } catch {
        // ignore
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [isClosing, playbackError, hasAttemptedAllFallbacks]);

  // 2.5-Second Proactive Backup Preload & Fast Watchdog:
  // If primary stream hasn't rendered its first frame within 2.5s, prewarm/resolve backup stream immediately;
  // if still not rendering a frame shortly after, switch seamlessly behind the poster backdrop + red GPU spinner.
  useEffect(() => {
    if (
      hasFirstFrame ||
      hasStreamLoadedRef.current ||
      playbackError ||
      !activeUrl ||
      isClosing ||
      isResolvingStream ||
      Boolean(parseTelegramLink(activeUrl)) ||
      isYouTubeStream ||
      isSafeExternalEmbedUrl(activeUrl) ||
      isCompanionMultiHindiUrl(activeUrl)
    ) {
      return;
    }

    const preloadTimer = setTimeout(() => {
      if (
        isUnmountedRef.current ||
        hasFirstFrame ||
        hasStreamLoadedRef.current ||
        playbackError ||
        isClosing
      ) {
        return;
      }
      // Prewarm next configured backup URL or first sandbox-safe embed mirror at 1.2s so failover is instant
      const backupCandidates = [
        safeEpisode?.hindiStreamUrl,
        safeEpisode?.primaryStreamUrl,
        (safeEpisode as any)?.backupUrl,
        ...(Array.isArray(safeEpisode?.backupStreamUrls) ? safeEpisode.backupStreamUrls : []),
        ...(Array.isArray(safeEpisode?.servers) ? safeEpisode.servers.map((s) => s?.url) : []),
        safeAnime?.hindiStreamUrl,
        safeAnime?.primaryStreamUrl,
        (safeAnime as any)?.backupUrl,
        ...(Array.isArray(safeAnime?.backupStreamUrls) ? safeAnime.backupStreamUrls : []),
        ...(Array.isArray(safeAnime?.servers) ? safeAnime.servers.map((s) => s?.url) : []),
        ...resolvedCandidatesRef.current.map((c) => c.url),
      ]
        .map((u) => normalizeDirectVideoUrl(u))
        .filter((u) => Boolean(u) && u !== activeUrl && !isWebEmbedHostUrl(u));

      if (backupCandidates[0]) {
        prewarmStreamUrl(backupCandidates[0], { prebufferMedia: true });
      }
    }, 1200);

    return () => {
      clearTimeout(preloadTimer);
    };
  }, [
    activeUrl,
    hasFirstFrame,
    playbackError,
    isClosing,
    isResolvingStream,
    isYouTubeStream,
    candidateConnectEpoch,
    clearLoadingOverlay,
    triggerPlayWithMutedFallback,
    safeAnime,
    safeEpisode,
  ]);

  const anyMenuOpen = showServerMenu || showCompanionSourceMenu || showMultiLangMenu || showQualityMenu;
  const anyMenuOpenRef = useRef<boolean>(anyMenuOpen);
  anyMenuOpenRef.current = anyMenuOpen;

  const applyQualityToHlsInstance = useCallback(
    (hls: Hls | null, quality: VideoQualityOption) => {
      if (!hls || !Array.isArray(hls.levels) || hls.levels.length <= 1) return;
      try {
        if (quality === 'Auto') {
          hls.currentLevel = -1;
          hls.nextLevel = -1;
          hls.loadLevel = -1;
          return;
        }
        const targetHeight =
          quality === '1080p'
            ? 1080
            : quality === '720p'
              ? 720
              : quality === '480p'
                ? 480
                : 360;
        let bestIdx = 0;
        let bestDiff = Infinity;
        hls.levels.forEach((lvl, idx) => {
          const h = Number(lvl?.height) || 0;
          if (h > 0) {
            const diff = Math.abs(h - targetHeight);
            if (diff < bestDiff) {
              bestDiff = diff;
              bestIdx = idx;
            }
          }
        });
        hls.currentLevel = bestIdx;
        hls.nextLevel = bestIdx;
      } catch {
        // ignore level switch error
      }
    },
    []
  );

  // Sync activeUrl cleanly on mount or episode change (Direct YouTube, .mp4/.m3u8, Telegram, YouTube Search, or clean fallback)
  useEffect(() => {
    if (!hasValidAnime) return;
    let mounted = true;
    if (streamResolveAbortRef.current) {
      try {
        streamResolveAbortRef.current.abort();
      } catch {
        // ignore abort errors
      }
    }
    const resolveAbort = new AbortController();
    streamResolveAbortRef.current = resolveAbort;
    const isStaleResolve = () => !mounted || resolveAbort.signal.aborted;

    setPlaybackError(null);
    setHasAttemptedAllFallbacks(false);
    setIsSwitchingMirror(false);
    hlsNetworkRetriesRef.current = 0;

    const seriesFlag = isSeriesMedia(safeAnime, safeEpisode);
    const epSeason = Math.max(1, Number(safeEpisode?.seasonNumber) || 1);
    const epNumber = Math.max(1, Number(safeEpisode?.episodeNumber) || 1);
    const isLaterEpisode = seriesFlag && (epSeason > 1 || epNumber > 1);

    const directYoutubeFallback = rawAnimeYoutubeId
      ? `https://www.youtube.com/watch?v=${rawAnimeYoutubeId}`
      : '';

    const epYoutubeFallback = rawEpYoutubeId
      ? `https://www.youtube.com/watch?v=${rawEpYoutubeId}`
      : '';

    const currentAudioPref = (getSavedPrefAudio() || prefAudioState || 'hi').trim().toLowerCase();
    const wantsEnglishImmediate = currentAudioPref === 'en';

    const sortServersByAudioPref = <T extends { url?: string; name?: string; language?: string }>(
      list?: T[]
    ): T[] => {
      if (!Array.isArray(list)) return [];
      return [...list].sort((a, b) => {
        const aHint = `${a?.language || ''} ${a?.name || ''} ${a?.url || ''}`;
        const bHint = `${b?.language || ''} ${b?.name || ''} ${b?.url || ''}`;
        const aHindi = isHindiAudioHint(aHint);
        const bHindi = isHindiAudioHint(bHint);
        const aEng = isEnglishAudioHint(aHint) && !aHindi;
        const bEng = isEnglishAudioHint(bHint) && !bHindi;
        if (wantsEnglishImmediate) {
          if (aEng !== bEng) return aEng ? -1 : 1;
          if (aHindi !== bHindi) return aHindi ? 1 : -1;
          return 0;
        }
        if (aHindi === bHindi) return 0;
        return aHindi ? -1 : 1;
      });
    };

    const sortedEpServers = sortServersByAudioPref(safeEpisode?.servers);
    const sortedAnimeServers = sortServersByAudioPref(safeAnime?.servers);

    const hasImmediateFastCatalogIds =
      !isBiggBossItem(safeAnime) &&
      !isBiggBossItem(safeEpisode) &&
      (Number(resolvedTmdbIdState || extractExplicitTmdbIdFromRecord(safeAnime, safeEpisode)) > 0 ||
        Number(resolvedAnilistIdState || safeAnime?.anilistId) > 0 ||
        Number(resolvedMalIdState || safeAnime?.malId) > 0);
    const allowImmediateDirectCandidate = (raw?: string): string => {
      const norm = normalizeDirectVideoUrl(raw);
      if (!norm || isWebEmbedHostUrl(norm)) return '';
      if (hasImmediateFastCatalogIds && isSlowArchiveDirectUrl(norm)) return '';
      return norm;
    };

    const englishEpServerDirect =
      sortedEpServers
        .filter((s) => isEnglishAudioHint(`${s?.language || ''} ${s?.name || ''} ${s?.url || ''}`) && !isHindiAudioHint(`${s?.language || ''} ${s?.name || ''}`))
        .map((s) => allowImmediateDirectCandidate(s?.url))
        .find(Boolean) || '';

    const hindiEpServerDirect =
      allowImmediateDirectCandidate(safeEpisode?.hindiStreamUrl) ||
      sortedEpServers
        .filter((s) => isHindiAudioHint(s?.language) || isHindiAudioHint(s?.name) || isHindiAudioHint(s?.url))
        .map((s) => allowImmediateDirectCandidate(s?.url))
        .find(Boolean) ||
      '';

    const englishAnimeServerDirect =
      !isLaterEpisode
        ? sortedAnimeServers
            .filter((s) => isEnglishAudioHint(`${s?.language || ''} ${s?.name || ''} ${s?.url || ''}`) && !isHindiAudioHint(`${s?.language || ''} ${s?.name || ''}`))
            .map((s) => allowImmediateDirectCandidate(s?.url))
            .find(Boolean) || ''
        : '';

    const hindiAnimeServerDirect =
      !isLaterEpisode
        ? allowImmediateDirectCandidate(safeAnime?.hindiStreamUrl) ||
          sortedAnimeServers
            .filter((s) => isHindiAudioHint(s?.language) || isHindiAudioHint(s?.name) || isHindiAudioHint(s?.url))
            .map((s) => allowImmediateDirectCandidate(s?.url))
            .find(Boolean) ||
          ''
        : '';

    const epServerFallback =
      sortedEpServers.length > 0
        ? sortedEpServers
            .map((s) => allowImmediateDirectCandidate(s?.url))
            .find(Boolean) || ''
        : '';
    const animeServerFallback =
      !isLaterEpisode && sortedAnimeServers.length > 0
        ? sortedAnimeServers
            .map((s) => allowImmediateDirectCandidate(s?.url))
            .find(Boolean) || ''
        : '';

    const immediateEpDirect =
      allowImmediateDirectCandidate(safeEpisode?.primaryStreamUrl) ||
      allowImmediateDirectCandidate(safeEpisode?.videoUrl) ||
      allowImmediateDirectCandidate((safeEpisode as any)?.streamUrl) ||
      allowImmediateDirectCandidate((safeEpisode as any)?.stream_url) ||
      allowImmediateDirectCandidate((safeEpisode as any)?.backupUrl) ||
      (Array.isArray(safeEpisode?.backupStreamUrls)
        ? allowImmediateDirectCandidate(safeEpisode.backupStreamUrls[0])
        : '');
    const immediateAnimeDirect = !isLaterEpisode
      ? allowImmediateDirectCandidate(safeAnime?.primaryStreamUrl) ||
        allowImmediateDirectCandidate(safeAnime?.videoUrl) ||
        allowImmediateDirectCandidate((safeAnime as any)?.video_url) ||
        allowImmediateDirectCandidate((safeAnime as any)?.streamUrl) ||
        allowImmediateDirectCandidate((safeAnime as any)?.stream_url) ||
        allowImmediateDirectCandidate((safeAnime as any)?.backupUrl) ||
        (Array.isArray(safeAnime?.backupStreamUrls)
          ? allowImmediateDirectCandidate(safeAnime.backupStreamUrls[0])
          : '')
      : '';

    const resolvedImmediate =
      (wantsEnglishImmediate ? englishEpServerDirect : hindiEpServerDirect) ||
      immediateEpDirect ||
      epServerFallback ||
      epYoutubeFallback ||
      (!isLaterEpisode
        ? (wantsEnglishImmediate ? englishAnimeServerDirect : hindiAnimeServerDirect) ||
          immediateAnimeDirect ||
          animeServerFallback ||
          directYoutubeFallback
        : '');

    const fireProactiveRenderWarmup = (candidateUrl: string) => {
      if (!candidateUrl) return;
      prewarmStreamUrl(candidateUrl, { prebufferMedia: false });
    };

    const collectConfiguredPool = (extraPrimaryUrl?: string) => {
      const items: Array<{ name?: string; url: string; quality?: string; language?: string; streamType?: string }> = [];
      const seen = new Set<string>();
      const pushUrl = (u?: string, name?: string, q?: string, lang?: string, st?: string) => {
        const clean = normalizeDirectVideoUrl(u);
        if (
          !clean ||
          !/^https?:\/\//i.test(clean) ||
          isFakeDemoStreamUrl(clean) ||
          isDeadCatalogSeedStreamUrl(clean) ||
          isContaminatedSharedStreamUrl(clean)
        ) {
          return;
        }
        const key = clean.toLowerCase();
        if (seen.has(key)) return;
        seen.add(key);
        items.push({ name, url: clean, quality: q, language: lang, streamType: st });
      };

      pushUrl(extraPrimaryUrl, 'Primary Stream');
      pushUrl(safeEpisode?.hindiStreamUrl, 'Episode Hindi Direct', undefined, 'Hindi', safeEpisode?.streamType);
      pushUrl(safeEpisode?.primaryStreamUrl, 'Episode Primary', undefined, undefined, safeEpisode?.streamType);
      pushUrl(safeEpisode?.videoUrl, 'Episode Direct', undefined, undefined, safeEpisode?.streamType);
      pushUrl((safeEpisode as any)?.backupUrl, 'Episode Backup', undefined, undefined, safeEpisode?.streamType);
      if (Array.isArray(safeEpisode?.backupStreamUrls)) {
        safeEpisode.backupStreamUrls.forEach((bUrl, idx) =>
          pushUrl(bUrl, `Episode Mirror ${idx + 1}`, undefined, undefined, safeEpisode?.streamType)
        );
      }
      if (Array.isArray(safeEpisode?.servers)) {
        safeEpisode.servers.forEach((s) =>
          pushUrl(s?.url, s?.name, s?.quality, s?.language, safeEpisode?.streamType)
        );
      }
      if (!isLaterEpisode) {
        pushUrl(safeAnime?.hindiStreamUrl, 'Hindi Direct Stream', undefined, 'Hindi', safeAnime?.streamType);
        pushUrl(safeAnime?.primaryStreamUrl, 'Primary Direct Stream', undefined, undefined, safeAnime?.streamType);
        pushUrl(safeAnime?.videoUrl, 'Direct Stream', undefined, undefined, safeAnime?.streamType);
        pushUrl((safeAnime as any)?.video_url, 'Direct Stream');
        pushUrl((safeAnime as any)?.streamUrl, 'Direct Stream');
        pushUrl((safeAnime as any)?.stream_url, 'Direct Stream');
        pushUrl((safeAnime as any)?.backupUrl, 'Backup Stream');
        if (Array.isArray(safeAnime?.backupStreamUrls)) {
          safeAnime.backupStreamUrls.forEach((bUrl, idx) =>
            pushUrl(bUrl, `Backup Mirror ${idx + 1}`, undefined, undefined, safeAnime?.streamType)
          );
        }
        if (Array.isArray(safeAnime?.servers)) {
          safeAnime.servers.forEach((s) =>
            pushUrl(s?.url, s?.name, s?.quality, s?.language, safeAnime?.streamType)
          );
        }
      }
      return items;
    };

    const runMultiProviderDiscovery = async (
      extraPrimaryUrl?: string,
      autoCommitIfEmpty = false
    ): Promise<ResolvedStreamCandidate[]> => {
      setIsAutoResolvingServers(true);
      try {
        const result = await resolveAutoStreams({
          animeId: safeAnime.id,
          title: safeAnime.title || safeEpisode?.title || '',
          releaseYear: safeAnime.releaseYear,
          mediaType: playerMediaType,
          seasonNumber: epSeason,
          episodeNumber: epNumber,
          tmdbId: resolvedTmdbIdState || safeAnime.tmdbId,
          imdbId: resolvedImdbIdState || safeAnime.imdbId,
          malId: safeAnime.malId,
          anilistId: safeAnime.anilistId,
          configuredUrls: collectConfiguredPool(extraPrimaryUrl),
          allowWebFallback: false,
          forceRefresh: manualRetryNonce > 0,
          signal: resolveAbort.signal,
        });
        if (isStaleResolve()) return [];
        const candidates = (result.candidates || []).filter(
          (c) => c.playerMode === 'native' && !c.isFallbackEmbed
        );
        setResolvedCandidates(candidates);
        if (
          autoCommitIfEmpty &&
          candidates.length > 0 &&
          !hasStreamLoadedRef.current &&
          !hasPlaybackStartedRef.current
        ) {
          const top = candidates.find((c) => c.status !== 'failed') || candidates[0];
          setSelectedCandidateId(top.id);
          syncResolvingStream(false);
          markSourceSwitching(1400);
          initialConnectStartedAtRef.current = Date.now();
          startupTimedOutRef.current = false;
          startupGraceExtendedRef.current = false;
          fireProactiveRenderWarmup(top.url);
          setActivePlayerMode('native');
          setActiveUrl(top.url);
          setPlaybackError(null);
          setHasAttemptedAllFallbacks(false);
          setIsSwitchingMirror(false);
          setIsBuffering(true);
          setCandidateConnectEpoch((n) => n + 1);
        }
        return candidates;
      } catch {
        return [];
      } finally {
        if (!isStaleResolve()) {
          setIsAutoResolvingServers(false);
        }
      }
    };

    let deferredDiscoveryTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleBackgroundDiscovery = (primaryUrl: string) => {
      if (deferredDiscoveryTimer) clearTimeout(deferredDiscoveryTimer);
      if (isSafeExternalEmbedUrl(primaryUrl)) return;
      deferredDiscoveryTimer = setTimeout(() => {
        if (!isStaleResolve()) {
          void runMultiProviderDiscovery(primaryUrl, false).then((cands) => {
            if (isStaleResolve() || hasPlaybackStartedRef.current) return;
            const backup = cands.find((c) => c.url && c.url !== primaryUrl && c.status !== 'failed');
            if (backup?.url) {
              prewarmStreamUrl(backup.url, { prebufferMedia: true });
            }
          });
        }
      }, 2200);
    };

    if (resolvedImmediate) {
      console.info('[AniVora Player] Resolved immediate stream URL:', {
        title: safeAnime.title,
        episode: safeEpisode?.title,
        url: resolvedImmediate,
      });
      syncResolvingStream(false);
      markSourceSwitching(1400);
      initialConnectStartedAtRef.current = Date.now();
      startupTimedOutRef.current = false;
      startupGraceExtendedRef.current = false;
      fireProactiveRenderWarmup(resolvedImmediate);
      setActivePlayerMode('native');
      setActiveUrl(resolvedImmediate);
      setPlaybackError(null);
      setHasAttemptedAllFallbacks(false);
      setIsSwitchingMirror(false);
      setIsBuffering(true);
      setCandidateConnectEpoch((n) => n + 1);
      scheduleBackgroundDiscovery(resolvedImmediate);
      return () => {
        mounted = false;
        syncResolvingStream(false);
        if (deferredDiscoveryTimer) clearTimeout(deferredDiscoveryTimer);
        resolveAbort.abort();
      };
    }

    const resolvedItemTitle = cleanDisplayTitle(safeAnime?.title || safeEpisode?.title || '');
    const embedOverrides: EmbedCatalogOverrides = {
      isAnime: isAnimeContent,
      anilistId: resolvedAnilistIdState || safeAnime?.anilistId,
      malId: resolvedMalIdState || safeAnime?.malId,
      audioPref: prefAudioState || 'hi',
      subPref: prefSubState || 'hi',
      captionsOn: captionsEnabled,
      title: resolvedItemTitle,
      originalLanguage:
        (safeAnime as any)?.originalLanguage ||
        (safeAnime as any)?.original_language ||
        (safeAnime as any)?.language,
    };

    const initialLookupTmdbId =
      Number(resolvedTmdbIdState || extractExplicitTmdbIdFromRecord(safeAnime, safeEpisode)) || 0;
    const initialAnilistId = Number(resolvedAnilistIdState || safeAnime?.anilistId) || 0;
    const initialMalId = Number(resolvedMalIdState || safeAnime?.malId) || 0;
    const fallbackInitialEmbed =
      (initialLookupTmdbId > 0 || initialAnilistId > 0 || initialMalId > 0 || resolvedItemTitle.length >= 2) &&
      !isBiggBossItem(safeAnime)
        ? buildSandboxSafeEmbedMirrors(
            initialLookupTmdbId,
            seriesFlag,
            epSeason,
            epNumber,
            embedOverrides
          )[0] || ''
        : '';
    const hasImmediateEmbedReady = Boolean(fallbackInitialEmbed);
    syncResolvingStream(!hasImmediateEmbedReady);
    setHasAttemptedAllFallbacks(false);
    setPlaybackError(null);
    if (fallbackInitialEmbed) {
      initialConnectStartedAtRef.current = Date.now();
      const existingClean = cleanDirectStreamUrl(activeUrlRef.current || '');
      const fallbackClean = cleanDirectStreamUrl(fallbackInitialEmbed);
      if (
        (!existingClean || !isSafeExternalEmbedUrl(existingClean)) &&
        existingClean !== fallbackClean
      ) {
        activeUrlRef.current = fallbackInitialEmbed;
        setActiveUrl(fallbackInitialEmbed);
      }
    } else if (!activeUrlRef.current) {
      setActiveUrl('');
    }
    setIsBuffering(false);
    setWarmingStatusText(null);

    const commitResolvedUrl = (
      url: string,
      opts?: { isPoolFallback?: boolean; targetTmdbId?: number }
    ) => {
      syncResolvingStream(false);
      const effectiveGuardTmdb = Number(
        opts?.targetTmdbId || latestResolvedTmdbIdRef.current || initialLookupTmdbId || 0
      );
      const activeIsCompatible = activeUrlRef.current
        ? isEmbedUrlCompatibleWithTarget(
            activeUrlRef.current,
            effectiveGuardTmdb,
            seriesFlag,
            epSeason,
            epNumber
          )
        : false;
      // Never interrupt a stream that has already loaded metadata or started playing (unless it points to a different/0 TMDB ID)
      if ((hasStreamLoadedRef.current || hasPlaybackStartedRef.current) && activeIsCompatible) {
        return;
      }
      // Keep healthy compatible in-flight stream unless replacing a 0-ID or mismatched stream
      if (
        opts?.isPoolFallback &&
        activeUrlRef.current &&
        activeIsCompatible &&
        !failedCandidateUrlsRef.current.has(activeUrlRef.current)
      ) {
        return;
      }
      const currentClean = cleanDirectStreamUrl(activeUrlRef.current || '');
      const targetClean = cleanDirectStreamUrl(url || '');
      if (
        activeUrlRef.current &&
        (activeUrlRef.current === url || (currentClean && currentClean === targetClean))
      ) {
        setPlaybackError(null);
        setHasAttemptedAllFallbacks(false);
        setIsSwitchingMirror(false);
        return;
      }
      markSourceSwitching(1200);
      initialConnectStartedAtRef.current = Date.now();
      startupTimedOutRef.current = false;
      startupGraceExtendedRef.current = false;
      fireProactiveRenderWarmup(url);
      prewarmStreamUrl(url, { prebufferMedia: false });
      activeUrlRef.current = url;
      const resolvedSlotFromUrl = inferFastServerSlotId(url);
      if (resolvedSlotFromUrl) {
        activeServerSlotIdRef.current = resolvedSlotFromUrl;
        setActiveServerSlotId(resolvedSlotFromUrl);
      }
      setActivePlayerMode('native');
      setActiveUrl(url);
      setPlaybackError(null);
      setHasAttemptedAllFallbacks(false);
      setIsSwitchingMirror(false);
      hasStreamLoadedRef.current = false;
      hasPlaybackStartedRef.current = false;
      setHasFirstFrame(false);
      setIsBuffering(false);
      setWarmingStatusText(null);
      setCandidateConnectEpoch((n) => n + 1);
      scheduleBackgroundDiscovery(url);
    };

    const resolvePlayableStream = async () => {
      try {
        if (isStaleResolve()) return;
        const isBiggBoss = isBiggBossItem(safeAnime) || isBiggBossItem(safeEpisode);

        // 0. Direct Universal Stream URL attached on episode (immediate playback)
        const epDirectUrl = normalizeDirectVideoUrl(
          safeEpisode?.videoUrl || (safeEpisode as any)?.streamUrl || (safeEpisode as any)?.url
        );
        if (
          epDirectUrl &&
          !isFakeDemoStreamUrl(epDirectUrl) &&
          !(hasImmediateFastCatalogIds && isSlowArchiveDirectUrl(epDirectUrl))
        ) {
          commitResolvedUrl(epDirectUrl);
          return;
        }

        const epLegacyUrl =
          Array.isArray(safeEpisode?.servers) && safeEpisode.servers.length > 0
            ? normalizeDirectVideoUrl(safeEpisode.servers[0]?.url)
            : '';
        if (
          epLegacyUrl &&
          !isFakeDemoStreamUrl(epLegacyUrl) &&
          !(hasImmediateFastCatalogIds && isSlowArchiveDirectUrl(epLegacyUrl))
        ) {
          commitResolvedUrl(epLegacyUrl);
          return;
        }

        // 0b. Synchronous direct .mp4/.m3u8 check on anime record FIRST so native HTML5 player UI engages at 0ms
        if (!isLaterEpisode) {
          const syncAnimeServerUrl =
            Array.isArray(safeAnime?.servers) && safeAnime.servers.length > 0
              ? safeAnime.servers
                  .map((s) => normalizeDirectVideoUrl(s?.url))
                  .find(
                    (u) =>
                      Boolean(u) &&
                      !isWebEmbedHostUrl(u) &&
                      !isFakeDemoStreamUrl(u) &&
                      !(hasImmediateFastCatalogIds && isSlowArchiveDirectUrl(u))
                  ) || ''
              : '';
          const syncAnimeDirect =
            normalizeDirectVideoUrl(safeAnime?.videoUrl) ||
            normalizeDirectVideoUrl((safeAnime as any)?.video_url) ||
            normalizeDirectVideoUrl((safeAnime as any)?.streamUrl) ||
            normalizeDirectVideoUrl((safeAnime as any)?.stream_url) ||
            normalizeDirectVideoUrl((safeAnime as any)?.backupUrl);
          const syncDirectHit =
            (syncAnimeDirect &&
            !isWebEmbedHostUrl(syncAnimeDirect) &&
            !isFakeDemoStreamUrl(syncAnimeDirect) &&
            !(hasImmediateFastCatalogIds && isSlowArchiveDirectUrl(syncAnimeDirect))
              ? syncAnimeDirect
              : '') || syncAnimeServerUrl;
          if (syncDirectHit) {
            commitResolvedUrl(syncDirectHit);
            return;
          }
        }

        // 0b-bis. Instant 0ms verified movie direct-stream lookup before async TMDB/Firestore fetches (only when no fast catalog IDs exist or URL is not slow archive.org)
        if (!seriesFlag && !isBiggBoss) {
          const preVerified = findExactVerifiedDirectStreamForTitle({
            tmdbId: Number(resolvedTmdbIdState || safeAnime?.tmdbId) || 0,
            title: cleanDisplayTitle(safeAnime?.title || safeEpisode?.title || ''),
            isSeries: false,
          });
          if (preVerified?.primaryUrl) {
            const preferredSlot = activeServerSlotIdRef.current;
            const chosenRaw =
              preferredSlot === 'server-2' && preVerified.backupUrl
                ? preVerified.backupUrl
                : preVerified.primaryUrl;
            const normVerified = normalizeDirectVideoUrl(chosenRaw);
            if (
              normVerified &&
              !isWebEmbedHostUrl(normVerified) &&
              !isFakeDemoStreamUrl(normVerified) &&
              !(hasImmediateFastCatalogIds && isSlowArchiveDirectUrl(normVerified))
            ) {
              commitResolvedUrl(normVerified);
              return;
            }
          }
        }

        // 0c. Instant (< 1s) direct-stream race vs sandbox-safe embed switch for TMDB titles without an attached direct URL
        // Eliminates the 7-15s "Connecting stream..." stall while still preferring native HTML5 player if a direct URL exists
        let immediateTmdbId =
          Number(resolvedTmdbIdState || extractExplicitTmdbIdFromRecord(safeAnime, safeEpisode)) || 0;
        if (immediateTmdbId > 0) {
          latestResolvedTmdbIdRef.current = immediateTmdbId;
        }
        if (!isBiggBoss && immediateTmdbId <= 0) {
          const lookedUpTmdbId = await Promise.race<number | null | undefined>([
            resolveTmdbIdForAnime(
              cleanDisplayTitle(safeAnime.title || safeEpisode?.title || ''),
              !seriesFlag,
              undefined,
              safeAnime.id
            ).catch(() => null),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 4200)),
          ]);
          if (isStaleResolve()) return;
          if (typeof lookedUpTmdbId === 'number' && lookedUpTmdbId > 0) {
            immediateTmdbId = Number(lookedUpTmdbId);
            latestResolvedTmdbIdRef.current = immediateTmdbId;
            setResolvedTmdbIdState(immediateTmdbId);
          }
        }
        if (!isBiggBoss && (immediateTmdbId > 0 || resolvedItemTitle.length >= 2)) {
          const hasFastEmbedIdsNow =
            immediateTmdbId > 0 ||
            Number(resolvedAnilistIdState || safeAnime?.anilistId) > 0 ||
            Number(resolvedMalIdState || safeAnime?.malId) > 0;

          // Check 0ms verified bundled direct-MP4 index immediately (skip slow archive.org links when fast embed servers exist)
          if (!seriesFlag) {
            const quickMatch = await findVerifiedExpandedStreamMatch({
              id: safeAnime.id,
              tmdbId: immediateTmdbId || undefined,
              imdbId: resolvedImdbIdState || safeAnime.imdbId,
              title: safeAnime.title || safeEpisode?.title || '',
              releaseYear: safeAnime.releaseYear,
            }).catch(() => null);
            if (isStaleResolve()) return;
            const matchedDirect = [
              quickMatch?.videoUrl || '',
              ...(Array.isArray(quickMatch?.servers) ? quickMatch!.servers!.map((s) => s.url) : []),
            ]
              .map((u) => normalizeDirectVideoUrl(u))
              .find(
                (u) =>
                  Boolean(u) &&
                  !isFakeDemoStreamUrl(u) &&
                  !isWebEmbedHostUrl(u) &&
                  !(hasFastEmbedIdsNow && isSlowArchiveDirectUrl(u))
              );
            if (matchedDirect) {
              commitResolvedUrl(matchedDirect, { targetTmdbId: immediateTmdbId });
              return;
            }
          }

          const activePinnedHost = getPinnedEmbedHost();
          const hasMountedEmbedAlready =
            Boolean(fallbackInitialEmbed) || isWebEmbedHostUrl(activeUrlRef.current);
          const isAutomatedFeedRecord =
            Boolean((safeAnime as any)?.isTmdbAutoCatalog) ||
            Boolean((safeAnime as any)?.isJikanFeedItem) ||
            Boolean((safeAnime as any)?.isExpandedCatalog) ||
            /^(?:jikan-mal-|tmdb-|exp_)/i.test(String(safeAnime?.id || ''));
          const skipQuickDirectWait =
            Boolean(activePinnedHost) ||
            hasMountedEmbedAlready ||
            isAutomatedFeedRecord ||
            isNativeCapacitorApk();

          if (!skipQuickDirectWait && immediateTmdbId > 0) {
            const quickDirectRace = Promise.race<string | null>([
              (async () => {
                if (seriesFlag) {
                  const fsEpsQuick = await getEpisodesForAnime(safeAnime.id, {
                    title: safeAnime.title,
                    tmdbId: immediateTmdbId,
                    aliasIds: (safeAnime as any).aliasIds,
                  }).catch(() => []);
                  const matchedEp = (fsEpsQuick || []).find((e) => {
                    if (!e) return false;
                    const parsed = extractEpisodeMetaFromTitle(e?.title || '', Number(e?.episodeNumber) || 1);
                    const eSeason = Math.max(1, Number(e?.seasonNumber) || parsed.seasonNumber || 1);
                    const eNum = Math.max(1, Number(e?.episodeNumber) || parsed.episodeNumber || 1);
                    return eSeason === epSeason && eNum === epNumber;
                  });
                  if (matchedEp) {
                    const epBackups = Array.isArray((matchedEp as any)?.backupStreamUrls)
                      ? (matchedEp as any).backupStreamUrls
                      : [];
                    const epDirect = [
                      (matchedEp as any)?.hindiStreamUrl || '',
                      matchedEp.videoUrl || '',
                      ...epBackups,
                      ...(Array.isArray(matchedEp.servers) ? matchedEp.servers.map((s) => s?.url || '') : []),
                    ]
                      .map((u) => normalizeDirectVideoUrl(u))
                      .find((u) => Boolean(u) && !isFakeDemoStreamUrl(u) && !isWebEmbedHostUrl(u));
                    if (epDirect) return epDirect;
                  }
                }

                if (!seriesFlag && !isLaterEpisode) {
                  const fsDirectRaw = await fetchMovieVideoUrlFromFirestore(safeAnime.id, safeAnime.title, {
                    tmdbId: immediateTmdbId,
                    imdbId: resolvedImdbIdState || safeAnime.imdbId,
                    releaseYear: safeAnime.releaseYear,
                  }).catch(() => null);
                  const normalizedFsDirect = normalizeDirectVideoUrl(fsDirectRaw || undefined);
                  if (
                    normalizedFsDirect &&
                    !isFakeDemoStreamUrl(normalizedFsDirect) &&
                    !isWebEmbedHostUrl(normalizedFsDirect)
                  ) {
                    return normalizedFsDirect;
                  }
                }
                return null;
              })(),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 450)),
            ]);

            const fastDirectUrl = await quickDirectRace;
            if (isStaleResolve()) return;
            if (fastDirectUrl) {
              commitResolvedUrl(fastDirectUrl, { targetTmdbId: immediateTmdbId });
              return;
            }
          }

          const firstSandboxSafeEmbed = buildSandboxSafeEmbedMirrors(
            immediateTmdbId,
            seriesFlag,
            epSeason,
            epNumber,
            embedOverrides
          )[0];
          if (firstSandboxSafeEmbed) {
            commitResolvedUrl(firstSandboxSafeEmbed, {
              isPoolFallback: true,
              targetTmdbId: immediateTmdbId,
            });
            return;
          }
        }

        // 1. Check Firestore saved episodes & local cache for matching episode
        if (seriesFlag || isBiggBoss) {
          const fsEps = sortEpisodesAscending(
            await getEpisodesForAnime(safeAnime.id, {
              title: safeAnime.title,
              tmdbId: safeAnime.tmdbId || resolvedTmdbIdState,
              aliasIds: (safeAnime as any).aliasIds,
            }).catch(() => [])
          );
          if (isStaleResolve()) return;

          const cleanTargetTitle = (safeEpisode?.title || '').trim().toLowerCase();
          const cleanTargetId = (safeEpisode?.id || '').trim().toLowerCase();

          const matchingFsEp = (fsEps || []).find((e) => {
            if (!e) return false;
            if (cleanTargetId && (String(e.id || '').trim().toLowerCase() === cleanTargetId)) {
              return true;
            }
            const parsed = extractEpisodeMetaFromTitle(e?.title || '', Number(e?.episodeNumber) || 1);
            const eSeason = Math.max(1, Number(e?.seasonNumber) || parsed.seasonNumber || 1);
            const eNum = Math.max(1, Number(e?.episodeNumber) || parsed.episodeNumber || 1);
            if (eSeason === epSeason && eNum === epNumber) {
              return true;
            }
            if (cleanTargetTitle && e.title && e.title.trim().toLowerCase() === cleanTargetTitle) {
              return true;
            }
            return false;
          });

          const normalizedFsEpUrl =
            normalizeDirectVideoUrl(matchingFsEp?.videoUrl) ||
            (Array.isArray(matchingFsEp?.servers) && matchingFsEp.servers.length > 0
              ? matchingFsEp.servers.map((s) => normalizeDirectVideoUrl(s?.url)).find(Boolean) || ''
              : '');
          if (normalizedFsEpUrl && !isFakeDemoStreamUrl(normalizedFsEpUrl)) {
            commitResolvedUrl(normalizedFsEpUrl);
            return;
          }

          // Strict Bigg Boss Episode Isolation: resolve exclusively from Admin-configured Bigg Boss episode / show servers
          if (isBiggBoss) {
            const bbEpisodes = buildBiggBossSeasonEpisodes(epSeason, fsEps, safeAnime);
            const matchedBb =
              bbEpisodes.find((e) => Number(e.episodeNumber) === epNumber) || bbEpisodes[0];
            const bbAdminUrl =
              normalizeDirectVideoUrl(matchedBb?.videoUrl) ||
              (Array.isArray(matchedBb?.servers) && matchedBb.servers.length > 0
                ? matchedBb.servers.map((s) => normalizeDirectVideoUrl(s?.url)).find(Boolean) || ''
                : '') ||
              normalizeDirectVideoUrl(safeAnime?.videoUrl) ||
              (Array.isArray(safeAnime?.servers) && safeAnime.servers.length > 0
                ? safeAnime.servers.map((s) => normalizeDirectVideoUrl(s?.url)).find(Boolean) || ''
                : '');
            if (bbAdminUrl && !isFakeDemoStreamUrl(bbAdminUrl)) {
              commitResolvedUrl(bbAdminUrl);
              return;
            }

            syncResolvingStream(false);
            setIsAutoResolvingServers(false);
            setIsSwitchingMirror(false);
            setActiveUrl('');
            setIsBuffering(false);
            setWarmingStatusText(null);
            setHasAttemptedAllFallbacks(true);
            setPlaybackError('Stream unavailable — try another title');
            return;
          }
        }

        // 2. Check Firestore movie-level Admin stream URL / servers (never for series episodes)
        if (!seriesFlag && !isLaterEpisode) {
          const firestoreVideoUrl = await fetchMovieVideoUrlFromFirestore(safeAnime.id, safeAnime.title, {
            tmdbId: resolvedTmdbIdState || safeAnime.tmdbId,
            imdbId: resolvedImdbIdState || safeAnime.imdbId,
            releaseYear: safeAnime.releaseYear,
          }).catch(() => null);
          if (isStaleResolve()) return;
          const normalizedFs = normalizeDirectVideoUrl(firestoreVideoUrl || undefined);
          if (normalizedFs && !isFakeDemoStreamUrl(normalizedFs) && !isWebEmbedHostUrl(normalizedFs)) {
            commitResolvedUrl(normalizedFs);
            return;
          }

          const animeServerUrl =
            Array.isArray(safeAnime?.servers) && safeAnime.servers.length > 0
              ? safeAnime.servers
                  .map((s) => normalizeDirectVideoUrl(s?.url))
                  .find((u) => Boolean(u) && !isWebEmbedHostUrl(u)) || ''
              : '';
          const rawAnimeDirect =
            normalizeDirectVideoUrl(safeAnime?.videoUrl) ||
            normalizeDirectVideoUrl((safeAnime as any)?.video_url) ||
            normalizeDirectVideoUrl((safeAnime as any)?.streamUrl) ||
            normalizeDirectVideoUrl((safeAnime as any)?.stream_url) ||
            normalizeDirectVideoUrl((safeAnime as any)?.backupUrl);
          const animeFallback =
            (rawAnimeDirect && !isWebEmbedHostUrl(rawAnimeDirect) ? rawAnimeDirect : '') ||
            animeServerUrl ||
            directYoutubeFallback;
          if (animeFallback && !isFakeDemoStreamUrl(animeFallback)) {
            commitResolvedUrl(animeFallback);
            return;
          }
        }

        // 3. Check explicit Admin-configured YouTube playlist episodes ONLY if playlist ID is set on the item
        if (seriesFlag && safeAnime.youtubePlaylistId && epSeason === 1) {
          const playlistEps = sortEpisodesAscending(
            await fetchYoutubePlaylistEpisodes(safeAnime.youtubePlaylistId).catch(() => [])
          );
          if (isStaleResolve()) return;
          const matchingEp = (playlistEps || []).find((e) => {
            const parsed = extractEpisodeMetaFromTitle(e?.title || '', Number(e?.episodeNumber) || 1);
            const eSeason = Math.max(1, Number(e?.seasonNumber) || parsed.seasonNumber || 1);
            const eNum = Math.max(1, Number(e?.episodeNumber) || parsed.episodeNumber || 1);
            return eSeason === epSeason && eNum === epNumber;
          });
          const normalizedEpUrl = normalizeDirectVideoUrl(matchingEp?.videoUrl);
          if (normalizedEpUrl) {
            commitResolvedUrl(normalizedEpUrl);
            return;
          }
        }

        // 5. Direct-only stream candidate resolution from configured direct storage / Archive.org
        if (!isBiggBoss) {
          const autoCandidates = await runMultiProviderDiscovery(undefined, true);
          if (isStaleResolve()) return;
          if (autoCandidates.length > 0) {
            return;
          }

          // 6. Bundled curated/expanded match + on-demand TMDB ID & full-movie resolver
          let tmdbLookupId = Number(resolvedTmdbIdState || safeAnime.tmdbId) || 0;
          if (tmdbLookupId <= 0) {
            const lookedUpTmdbId = await resolveTmdbIdForAnime(
              cleanDisplayTitle(safeAnime.title || safeEpisode?.title || ''),
              !seriesFlag,
              undefined,
              safeAnime.id
            ).catch(() => undefined);
            if (isStaleResolve()) return;
            if (lookedUpTmdbId && lookedUpTmdbId > 0) {
              tmdbLookupId = Number(lookedUpTmdbId);
              setResolvedTmdbIdState(tmdbLookupId);
            }
          }

          const expandedMatch = await findVerifiedExpandedStreamMatch({
            id: safeAnime.id,
            tmdbId: tmdbLookupId || undefined,
            imdbId: resolvedImdbIdState || safeAnime.imdbId,
            title: safeAnime.title || safeEpisode?.title || '',
            releaseYear: safeAnime.releaseYear,
          }).catch(() => null);
          if (isStaleResolve()) return;
          const expandedDirect = [
            expandedMatch?.videoUrl || '',
            ...(Array.isArray(expandedMatch?.servers) ? expandedMatch!.servers!.map((s) => s.url) : []),
          ]
            .map((u) => normalizeDirectVideoUrl(u))
            .find((u) => Boolean(u) && !isFakeDemoStreamUrl(u) && !isDeadCatalogSeedStreamUrl(u));
          if (expandedDirect) {
            commitResolvedUrl(expandedDirect);
            return;
          }

          const onDemandUrl = await resolveOnDemandTmdbMovieStream(
            tmdbLookupId || undefined,
            safeAnime.title || safeEpisode?.title || '',
            safeAnime.releaseYear,
            resolveAbort.signal
          ).catch(() => null);
          if (isStaleResolve()) return;
          const normalizedOnDemandUrl = normalizeDirectVideoUrl(onDemandUrl || undefined);
          if (
            normalizedOnDemandUrl &&
            !isFakeDemoStreamUrl(normalizedOnDemandUrl) &&
            !isDeadCatalogSeedStreamUrl(normalizedOnDemandUrl) &&
            !isYoutubeUrl(normalizedOnDemandUrl)
          ) {
            commitResolvedUrl(normalizedOnDemandUrl);
            return;
          }

          if (
            tmdbLookupId > 0 ||
            Number(resolvedAnilistIdState || safeAnime?.anilistId) > 0 ||
            resolvedItemTitle.length >= 2
          ) {
            const fallbackEmbed = buildSandboxSafeEmbedMirrors(
              tmdbLookupId,
              seriesFlag,
              epSeason,
              epNumber,
              embedOverrides
            )[0];
            if (fallbackEmbed) {
              commitResolvedUrl(fallbackEmbed, { isPoolFallback: true });
              return;
            }
          }
        }

        if (activeUrlRef.current && !failedCandidateUrlsRef.current.has(activeUrlRef.current)) {
          syncResolvingStream(false);
          setIsAutoResolvingServers(false);
          setIsSwitchingMirror(false);
          return;
        }

        syncResolvingStream(false);
        setIsAutoResolvingServers(false);
        setIsSwitchingMirror(false);
        setActiveUrl('');
        setIsBuffering(false);
        setWarmingStatusText(null);
        setHasAttemptedAllFallbacks(true);
        setPlaybackError('This title is currently unavailable.');
      } catch {
        if (activeUrlRef.current && !failedCandidateUrlsRef.current.has(activeUrlRef.current)) {
          syncResolvingStream(false);
          setIsAutoResolvingServers(false);
          setIsSwitchingMirror(false);
          return;
        }
        let tmdbLookupId =
          Number(latestResolvedTmdbIdRef.current || resolvedTmdbIdState || safeAnime.tmdbId) || 0;
        if (tmdbLookupId <= 0 && !isBiggBossItem(safeAnime)) {
          const lookedUp = await resolveTmdbIdForAnime(
            cleanDisplayTitle(safeAnime.title || safeEpisode?.title || ''),
            !seriesFlag,
            undefined,
            safeAnime.id
          ).catch(() => undefined);
          if (lookedUp && lookedUp > 0) {
            tmdbLookupId = Number(lookedUp);
            latestResolvedTmdbIdRef.current = tmdbLookupId;
            setResolvedTmdbIdState(tmdbLookupId);
          }
        }
        if ((tmdbLookupId > 0 || resolvedItemTitle.length >= 2) && !isBiggBossItem(safeAnime)) {
          const fallbackEmbed = buildSandboxSafeEmbedMirrors(
            tmdbLookupId,
            seriesFlag,
            epSeason,
            epNumber,
            embedOverrides
          )[0];
          if (fallbackEmbed) {
            commitResolvedUrl(fallbackEmbed, { isPoolFallback: true });
            return;
          }
        }
        syncResolvingStream(false);
        setIsAutoResolvingServers(false);
        setIsSwitchingMirror(false);
        if (mounted) {
          setActiveUrl('');
          setIsBuffering(false);
          setWarmingStatusText(null);
          setHasAttemptedAllFallbacks(true);
          setPlaybackError('This title is currently unavailable.');
        }
      }
    };

    const resolutionSafetyTimer = setTimeout(() => {
      if (
        !mounted ||
        hasStreamLoadedRef.current ||
        hasPlaybackStartedRef.current ||
        (!isResolvingStreamRef.current && activeUrlRef.current)
      ) {
        return;
      }
      resolveAbort.abort();
      const tmdbFallbackId =
        Number(latestResolvedTmdbIdRef.current || resolvedTmdbIdState || safeAnime.tmdbId) || 0;
      if (!isBiggBossItem(safeAnime)) {
        const fallbackEmbed = buildSandboxSafeEmbedMirrors(
          tmdbFallbackId,
          seriesFlag,
          epSeason,
          epNumber,
          embedOverrides
        )[0];
        if (fallbackEmbed) {
          syncResolvingStream(false);
          setIsAutoResolvingServers(false);
          setIsSwitchingMirror(false);
          hasStreamLoadedRef.current = false;
          hasPlaybackStartedRef.current = false;
          initialConnectStartedAtRef.current = Date.now();
          activeUrlRef.current = fallbackEmbed;
          setActivePlayerMode('native');
          setActiveUrl(fallbackEmbed);
          setPlaybackError(null);
          setHasAttemptedAllFallbacks(false);
          setHasFirstFrame(true);
          setWarmingStatusText(null);
          setIsBuffering(false);
          setCandidateConnectEpoch((n) => n + 1);
          return;
        }
      }
      syncResolvingStream(false);
      setIsAutoResolvingServers(false);
      setIsSwitchingMirror(false);
      setActiveUrl('');
      setIsBuffering(false);
      setWarmingStatusText(null);
      setHasAttemptedAllFallbacks(true);
      setPlaybackError('This title could not be loaded right now. Try switching servers or retry playback.');
    }, 6000);

    void resolvePlayableStream().finally(() => {
      clearTimeout(resolutionSafetyTimer);
    });

    return () => {
      mounted = false;
      clearTimeout(resolutionSafetyTimer);
      syncResolvingStream(false);
      if (deferredDiscoveryTimer) clearTimeout(deferredDiscoveryTimer);
      resolveAbort.abort();
    };
  }, [
    hasValidAnime,
    safeAnime.id,
    safeAnime.title,
    safeAnime.tmdbId,
    safeAnime.releaseYear,
    safeAnime.videoUrl,
    (safeAnime as any)?.streamUrl,
    safeAnime.trailerUrl,
    safeAnime.youtubePlaylistId,
    safeEpisode?.id,
    safeEpisode?.videoUrl,
    safeEpisode?.seasonNumber,
    safeEpisode?.episodeNumber,
    (safeEpisode as any)?.resolvedTmdbId,
    (safeEpisode as any)?.resolvedMediaType,
    playerMediaType,
    rawEpYoutubeId,
    rawAnimeYoutubeId,
    manualRetryNonce,
  ]);

  const telegramInfo = parseTelegramLink(activeUrl);

  useEffect(() => {
    if (!telegramInfo) {
      setTelegramMeta(null);
      setTelegramLoading(false);
      return;
    }

    let mounted = true;
    setTelegramLoading(true);
    fetch(resolveBackendApiUrl(`/api/telegram/meta?url=${encodeURIComponent(activeUrl)}`))
      .then((res) => (isValidJsonResponse(res) ? res.json() : null))
      .then((data: TelegramPostMetadata | null) => {
        if (!mounted) return;
        if (data) {
          setTelegramMeta(data);
          if (data.directVideoUrl && data.directVideoUrl.startsWith('http')) {
            setActiveUrl(data.directVideoUrl);
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (mounted) setTelegramLoading(false);
      });

    return () => {
      mounted = false;
    };
  }, [activeUrl, telegramInfo?.channel, telegramInfo?.postId]);

  useEffect(() => {
    const epSeason = Math.max(1, Number(safeEpisode?.seasonNumber) || 1);
    setSelectedSeason(epSeason);
  }, [safeAnime.id, safeEpisode?.seasonNumber]);

  useEffect(() => {
    if (!hasValidAnime) return;
    let mounted = true;
    const seriesFlag = isSeriesMedia(safeAnime, safeEpisode);
    const targetOwnerId = String(safeAnime.id || '').trim();
    if (!seriesFlag) {
      setTotalSeasonsCount(1);
      setEpisodes([safeEpisode]);
      setLoadingSeasonEpisodes(false);
      return;
    }
    setEpisodes((prev) =>
      Array.isArray(prev)
        ? prev.filter((e) => String(e?.animeId || '').trim() === targetOwnerId)
        : []
    );

    async function loadEpisodesAndSeasons() {
      setLoadingSeasonEpisodes(true);

      const targetAnimeId = String(safeAnime.id || '').trim();
      const normalizeAndDedupe = (list: Episode[]): Episode[] => {
        const sorted = sortEpisodesAscending(list || []);
        const bySeq = new Map<string, Episode>();
        for (const item of sorted) {
          if (!item) continue;
          const itemOwner = String(item.animeId || targetAnimeId).trim();
          if (itemOwner !== targetAnimeId) continue;

          const parsed = extractEpisodeMetaFromTitle(item.title || '', Number(item.episodeNumber) || 1);
          const sNum = Math.max(1, Number(item.seasonNumber) || parsed.seasonNumber || 1);
          const eNum = Math.max(1, Number(item.episodeNumber) || parsed.episodeNumber || 1);
          const key = `s${sNum}e${eNum}`;
          const normalizedItem: Episode = {
            ...item,
            id: item.id || `${targetAnimeId}-s${sNum}e${eNum}`,
            animeId: targetAnimeId,
            seasonNumber: sNum,
            episodeNumber: eNum,
          };
          const existing = bySeq.get(key);
          if (!existing || (!existing.videoUrl && normalizedItem.videoUrl)) {
            bySeq.set(key, normalizedItem);
          }
        }
        return sortEpisodesAscending(Array.from(bySeq.values()));
      };

      try {
        const fsListRaw = await getEpisodesForAnime(targetAnimeId, {
          title: safeAnime.title,
          tmdbId: safeAnime.tmdbId || resolvedTmdbIdState,
          aliasIds: (safeAnime as any).aliasIds,
        }).catch(() => []);
        const fsList = normalizeAndDedupe(Array.isArray(fsListRaw) ? fsListRaw : []);
        if (!mounted) return;

        if (isBiggBossItem(safeAnime) || isBiggBossItem(safeEpisode)) {
          setTotalSeasonsCount(Math.max(18, Number(safeAnime.totalSeasons) || 18));
          const bbEps = buildBiggBossSeasonEpisodes(selectedSeason, fsList, safeAnime);
          setEpisodes(bbEps);
          return;
        }

        if (fsList.length > 0) {
          const maxS = fsList.reduce((acc, item) => Math.max(acc, Number(item?.seasonNumber) || 1), 1);
          setTotalSeasonsCount((prev) => Math.max(prev, maxS, Number(safeAnime.totalSeasons) || 1));
          const seasonFs = fsList.filter((item) => (Number(item.seasonNumber) || 1) === selectedSeason);
          const baseSeasonList =
            seasonFs.length > 0
              ? selectedSeason === (Number(safeEpisode?.seasonNumber) || 1) && safeEpisode?.videoUrl
                ? normalizeAndDedupe([...seasonFs, { ...safeEpisode, animeId: targetAnimeId }])
                : seasonFs
              : selectedSeason === (Number(safeEpisode?.seasonNumber) || 1)
                ? normalizeAndDedupe([...fsList, { ...safeEpisode, animeId: targetAnimeId }])
                : fsList;

          // Enrich generic/repeated episode thumbs with verified TMDB episode stills for this show
          const tmdbForStills = await fetchTmdbTvSeasonEpisodes(
            safeAnime.title,
            selectedSeason,
            safeAnime.tmdbId || resolvedTmdbIdState,
            targetAnimeId
          ).catch(() => null);
          if (!mounted) return;
          if (tmdbForStills?.tmdbId) setResolvedTmdbIdState(tmdbForStills.tmdbId);

          const thumbFreq = new Map<string, number>();
          const seriesCoverUrl = String(safeAnime.posterUrl || '').trim().toLowerCase();
          const seriesBannerUrl = String(safeAnime.bannerUrl || '').trim().toLowerCase();
          for (const item of baseSeasonList) {
            const u = String(item.thumbnailUrl || '').trim().toLowerCase();
            if (u) thumbFreq.set(u, (thumbFreq.get(u) || 0) + 1);
          }

          const enrichedSeasonList = baseSeasonList.map((item) => {
            const rawThumb = String(item.thumbnailUrl || '').trim();
            const lowerThumb = rawThumb.toLowerCase();
            const isSoloFallback =
              !String(safeAnime.title || '').toLowerCase().includes('solo leveling') &&
              (lowerThumb.includes('gecruev3elhrtr0xtjuewjt6dj1') ||
                lowerThumb.includes('xmnh87manlt9n2bmdyei6db5vfm') ||
                lowerThumb.includes('diwwsc1xtow2hyfq6todf9wrriu'));
            const isGenericOrDup =
              !rawThumb ||
              isSoloFallback ||
              lowerThumb === seriesCoverUrl ||
              lowerThumb === seriesBannerUrl ||
              (thumbFreq.get(lowerThumb) || 0) >= 2;
            const tmdbStill = tmdbForStills?.episodes?.find(
              (te) =>
                Number(te.episodeNumber) === (Number(item.episodeNumber) || 1) &&
                (Number(te.seasonNumber) || selectedSeason) === (Number(item.seasonNumber) || selectedSeason)
            )?.thumbnailUrl;
            const resolvedThumb = !isGenericOrDup
              ? rawThumb
              : tmdbStill || safeAnime.bannerUrl || safeAnime.posterUrl || '';
            return {
              ...item,
              thumbnailUrl: resolvedThumb,
            };
          });

          if (tmdbForStills?.totalSeasons) {
            setTotalSeasonsCount((prev) =>
              Math.max(prev, tmdbForStills.totalSeasons || 1, Number(safeAnime.totalSeasons) || 1)
            );
          }

          const existingEpNums = new Set(
            enrichedSeasonList.map((e) => Math.max(1, Number(e.episodeNumber) || 1))
          );
          const additionalTmdbSeasonEps: Episode[] = (tmdbForStills?.episodes || [])
            .filter((te) => !existingEpNums.has(Math.max(1, Number(te.episodeNumber) || 1)))
            .map((te) => {
              const eNum = Math.max(1, Number(te.episodeNumber) || 1);
              return {
                id: `${targetAnimeId}-s${selectedSeason}e${eNum}`,
                animeId: targetAnimeId,
                seasonNumber: selectedSeason,
                episodeNumber: eNum,
                title: cleanDisplayTitle(te.title) || `Episode ${eNum}`,
                duration: te.duration || '24m',
                thumbnailUrl: te.thumbnailUrl || safeAnime.bannerUrl || safeAnime.posterUrl || '',
                videoUrl: '',
                streamType: 'embed',
                published: true,
              };
            });

          setEpisodes(sortEpisodesAscending([...enrichedSeasonList, ...additionalTmdbSeasonEps]));
          return;
        }

        if (seriesFlag) {
          let collectedPlaylistEps: Episode[] = [];

          if (safeAnime.youtubePlaylistId && selectedSeason === 1) {
            try {
              const directYtEps = await fetchYoutubePlaylistEpisodes(
                safeAnime.youtubePlaylistId,
                safeAnime.title,
                targetAnimeId
              );
              if (mounted && Array.isArray(directYtEps) && directYtEps.length > 0) {
                collectedPlaylistEps = normalizeAndDedupe(directYtEps);
              }
            } catch {
              // continue to TMDB season metadata
            }
          }

          const tmdbData = await fetchTmdbTvSeasonEpisodes(
            safeAnime.title,
            selectedSeason,
            safeAnime.tmdbId || resolvedTmdbIdState,
            targetAnimeId
          ).catch(() => null);
          if (!mounted) return;

          if (tmdbData && Array.isArray(tmdbData.episodes) && tmdbData.episodes.length > 0) {
            const effectiveTmdbId = tmdbData.tmdbId || safeAnime.tmdbId || resolvedTmdbIdState;
            if (effectiveTmdbId) {
              setResolvedTmdbIdState(effectiveTmdbId);
            }
            setTotalSeasonsCount(
              Math.max(1, tmdbData.totalSeasons || Number(safeAnime.totalSeasons) || 1)
            );

            const mapped: Episode[] = (tmdbData.episodes || []).map((epItem: any) => {
              const epNum = Math.max(1, Number(epItem?.episodeNumber) || 1);
              const sNum = Math.max(1, Number(epItem?.seasonNumber) || selectedSeason);
              const isCurrentEp =
                sNum === (Number(safeEpisode.seasonNumber) || 1) &&
                epNum === (Number(safeEpisode.episodeNumber) || 1);

              const matchedPlaylistEp = collectedPlaylistEps.find(
                (pe) =>
                  (Number(pe.seasonNumber) || 1) === sNum &&
                  (Number(pe.episodeNumber) || 1) === epNum
              );
              const matchedFsEp = fsList.find(
                (fe) =>
                  (Number(fe.seasonNumber) || 1) === sNum &&
                  (Number(fe.episodeNumber) || 1) === epNum
              );

              const bestUrl =
                (isCurrentEp ? safeEpisode.videoUrl : '') ||
                matchedFsEp?.videoUrl ||
                matchedPlaylistEp?.videoUrl ||
                '';

              return {
                id: isCurrentEp ? safeEpisode.id : `${targetAnimeId}-s${sNum}e${epNum}`,
                animeId: targetAnimeId,
                episodeNumber: epNum,
                seasonNumber: sNum,
                title: epItem?.title || matchedPlaylistEp?.title || `Episode ${epNum}`,
                duration: epItem?.duration || matchedPlaylistEp?.duration || '24m',
                thumbnailUrl: epItem?.thumbnailUrl || matchedPlaylistEp?.thumbnailUrl || safeAnime.bannerUrl || safeAnime.posterUrl,
                videoUrl: bestUrl,
                streamType: bestUrl
                  ? isCurrentEp
                    ? safeEpisode.streamType
                    : matchedFsEp?.streamType || matchedPlaylistEp?.streamType || 'embed'
                  : 'mp4',
                airDate: epItem?.airDate,
              };
            });

            setEpisodes(normalizeAndDedupe(mapped));
            return;
          }

          if (collectedPlaylistEps.length > 0) {
            setEpisodes(collectedPlaylistEps);
            return;
          }
        }

        setEpisodes((prev) =>
          normalizeAndDedupe([
            ...(prev || []).filter((e) => String(e?.animeId || '').trim() === targetAnimeId),
            { ...safeEpisode, animeId: targetAnimeId },
          ])
        );
      } finally {
        if (mounted) setLoadingSeasonEpisodes(false);
      }
    }

    const deferTimer = window.setTimeout(() => {
      if (mounted && !isUnmountedRef.current) {
        void loadEpisodesAndSeasons();
      }
    }, 450);
    return () => {
      mounted = false;
      window.clearTimeout(deferTimer);
    };
  }, [
    hasValidAnime,
    safeAnime,
    safeEpisode,
    resolvedTmdbIdState,
    selectedSeason,
  ]);

  // Immediate playback termination listener when Real-Time Maintenance Lock activates
  useEffect(() => {
    const handleForceKillPlayback = () => {
      try {
        if (typeof document !== 'undefined' && document.pictureInPictureElement) {
          void document.exitPictureInPicture?.().catch(() => {});
        }
        if (hlsRef.current) {
          try {
            hlsRef.current.destroy();
          } catch {
            // ignore
          }
          hlsRef.current = null;
        }
        const el = videoRef.current;
        if (el) {
          el.pause();
          el.muted = true;
          el.volume = 0;
          el.removeAttribute('src');
          el.srcObject = null;
          el.load();
        }
        const containerEl = playerContainerRef.current;
        if (containerEl) {
          containerEl.querySelectorAll('iframe').forEach((iframeEl) => {
            try {
              iframeEl.src = 'about:blank';
            } catch {
              // ignore
            }
          });
        }
      } catch {
        // ignore
      }
      setActiveUrl('');
      onClose();
    };
    window.addEventListener('anivora-force-kill-playback', handleForceKillPlayback);
    return () => {
      window.removeEventListener('anivora-force-kill-playback', handleForceKillPlayback);
    };
  }, [onClose]);

  useEffect(() => {
    if (!hasValidAnime) return;
    const isSeries = isSeriesMedia(safeAnime, safeEpisode);
    const cleanTitle = cleanDisplayTitle(safeAnime?.title || safeEpisode?.title || 'AniVora Stream');
    const epSubtitle = isSeries
      ? `S${Math.max(1, Number(safeEpisode?.seasonNumber) || selectedSeason)} · E${Math.max(1, Number(safeEpisode?.episodeNumber) || 1)}`
      : 'Full Movie';
    const currentStream = (activeUrlRef.current || activeUrl || '').trim();
    if (videoRef.current) {
      bindCastVideoElementListeners(videoRef.current);
    }
    setActiveCastMedia({
      title: cleanTitle,
      subtitle: epSubtitle,
      streamUrl: currentStream || undefined,
      url: typeof window !== 'undefined' ? window.location.href : undefined,
      posterUrl: safeAnime?.posterUrl || safeAnime?.bannerUrl || undefined,
      isDirectStream: Boolean(currentStream && !isSafeExternalEmbedUrl(currentStream)),
    });
  }, [
    hasValidAnime,
    safeAnime,
    safeEpisode,
    selectedSeason,
    activeUrl,
  ]);

  useEffect(() => {
    return () => {
      setActiveCastMedia(null);
    };
  }, []);

  useEffect(() => {
    playbackStateRef.current = { isMuted, volume };
  }, [isMuted, volume]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

      const isBackKey =
        e.key === 'Escape' ||
        e.key === 'Backspace' ||
        e.code === 'BrowserBack' ||
        (e as any).keyCode === 4 ||
        (e as any).keyCode === 27;

      if (isBackKey) {
        e.preventDefault();
        if (anyMenuOpen) closeAllMenus();
        else handleRequestClose();
      } else if (e.key === 'm') {
        e.preventDefault();
        const vid = videoRef.current;
        if (vid) {
          const nextMuted = !vid.muted;
          userExplicitlyMutedRef.current = nextMuted;
          autoMutedPlaybackRef.current = false;
          vid.muted = nextMuted;
          setIsMuted(nextMuted);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [anyMenuOpen, closeAllMenus, handleRequestClose]);

  // Capacitor Android APK Hardware Back Button & Background Lifecycle Protection
  useEffect(() => {
    let backHandle: { remove: () => Promise<void> } | null = null;
    let stateHandle: { remove: () => Promise<void> } | null = null;
    let disposed = false;

    if (isNativeCapacitorApk()) {
      CapacitorApp.addListener('backButton', () => {
        if (disposed || isUnmountedRef.current) return;
        if (anyMenuOpen) {
          closeAllMenus();
        } else {
          handleRequestClose();
        }
      })
        .then((h) => {
          if (disposed) {
            void h.remove();
          } else {
            backHandle = h;
          }
        })
        .catch(() => {});

      CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        if (disposed || isUnmountedRef.current) return;
        if (!isActive && videoRef.current && !videoRef.current.paused) {
          try {
            videoRef.current.pause();
          } catch {
            // ignore
          }
        }
      })
        .then((h) => {
          if (disposed) {
            void h.remove();
          } else {
            stateHandle = h;
          }
        })
        .catch(() => {});
    }

    return () => {
      disposed = true;
      if (backHandle) {
        void backHandle.remove().catch(() => {});
      }
      if (stateHandle) {
        void stateHandle.remove().catch(() => {});
      }
    };
  }, [anyMenuOpen, closeAllMenus, handleRequestClose]);

  useEffect(() => {
    const enterTimer = window.setTimeout(() => {
      const el = playerContainerRef.current || document.documentElement;
      void enterFullscreenWithLandscape(el);
    }, 30);

    const handleFsChange = () => {
      if (!isFullscreenActive()) {
        unlockOrientation();
      }
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    document.addEventListener('webkitfullscreenchange', handleFsChange);
    return () => {
      window.clearTimeout(enterTimer);
      document.removeEventListener('fullscreenchange', handleFsChange);
      document.removeEventListener('webkitfullscreenchange', handleFsChange);
      void exitFullscreenAndUnlock();
      if (typeof document !== 'undefined') {
        document.body.style.overflow = '';
      }
    };
  }, []);

  // Clean classification of embed vs direct stream
  const isCompanionHindiMode = isCompanionMultiHindiUrl(activeUrl);
  const activeCompanionTrack = useMemo(() => {
    if (!isCompanionHindiMode || companionTracks.length === 0) return null;
    return (
      companionTracks.find((t) => t.id === activeCompanionTrackId) ||
      companionTracks[0] ||
      null
    );
  }, [isCompanionHindiMode, companionTracks, activeCompanionTrackId]);

  const effectivePlaybackUrl = useMemo(() => {
    if (isCompanionHindiMode) {
      const rawTrackUrl = activeCompanionTrack?.streamUrl || '';
      if (!rawTrackUrl) return '';
      if (companionWorkerRetryIdx > 0) {
        return buildAlternateWorkerStreamUrl(rawTrackUrl, companionWorkerRetryIdx) || rawTrackUrl;
      }
      return rawTrackUrl;
    }
    return activeUrl;
  }, [isCompanionHindiMode, activeCompanionTrack, companionWorkerRetryIdx, activeUrl]);

  useEffect(() => {
    companionTracksRef.current = companionTracks;
  }, [companionTracks]);

  useEffect(() => {
    activeCompanionTrackIdRef.current = activeCompanionTrackId;
  }, [activeCompanionTrackId]);

  // Pre-resolve verified native HLS tracks separated by Movies/Series & Anime
  useEffect(() => {
    if (isClosing || !isCompanionHindiMode) {
      setIsCompanionLoading(false);
      setShowCompanionSourceMenu(false);
      return;
    }
    const activeTmdb = Number(resolvedTmdbIdState || safeAnime?.tmdbId) || 0;
    const activeAnilist = Number(resolvedAnilistIdState || safeAnime?.anilistId) || 0;
    const cleanTitleHint = cleanDisplayTitle(safeAnime?.title || safeEpisode?.title || '');
    if (activeTmdb <= 0 && activeAnilist <= 0 && cleanTitleHint.length < 2) {
      setCompanionTracks([]);
      companionTracksRef.current = [];
      return;
    }

    let cancelled = false;
    const abortCtrl = new AbortController();
    const seriesFlag = isSeriesMedia(safeAnime, safeEpisode);
    const epSeason = Math.max(1, Number(safeEpisode?.seasonNumber) || 1);
    const epNumber = Math.max(1, Number(safeEpisode?.episodeNumber) || 1);

    setCompanionTracks([]);
    companionTracksRef.current = [];
    setActiveCompanionTrackId('');
    activeCompanionTrackIdRef.current = '';
    setIsCompanionLoading(true);
    setIsBuffering(true);
    setHasFirstFrame(false);
    setWarmingStatusText(null);
    setPlaybackError(null);
    failedCompanionTrackIdsRef.current.clear();
    setCompanionWorkerRetryIdx(0);

    let preferredSourceParam = '';
    try {
      preferredSourceParam = (new URL(activeUrl).searchParams.get('server') || '').trim().toLowerCase();
    } catch {
      preferredSourceParam = '';
    }

    let settledCompanion = false;
    const companionResolveTimeout = window.setTimeout(() => {
      if (cancelled || settledCompanion || isUnmountedRef.current) return;
      settledCompanion = true;
      abortCtrl.abort();
      setIsCompanionLoading(false);
      if (isCompanionHindiMode) {
        markServerSlotSessionUnhealthy(activeUrl, { bucket: mediaServerBucket });
        void recoverFromFailureRef.current(activeUrl, { fromTimeout: true });
      }
    }, 2000);

    void resolveCompanionMultiSourceStreams({
      tmdbId: activeTmdb,
      isSeries: seriesFlag,
      season: epSeason,
      episode: epNumber,
      isAnime: isAnimeContent,
      anilistId: resolvedAnilistIdState || safeAnime?.anilistId,
      title: cleanDisplayTitle(safeAnime?.title || safeEpisode?.title || ''),
      preferredAudio: prefAudioState || 'hi',
      preferredSource: preferredSourceParam || undefined,
      signal: abortCtrl.signal,
    })
      .then((tracks) => {
        if (cancelled || settledCompanion || isUnmountedRef.current) return;
        settledCompanion = true;
        window.clearTimeout(companionResolveTimeout);
        setIsCompanionLoading(false);
        setCompanionTracks(tracks);
        companionTracksRef.current = tracks;

        if (tracks.length > 0) {
          const matchesAudio = (t: CompanionMultiSourceTrack): boolean =>
            prefAudioState === 'en'
              ? t.langCode === 'en'
              : prefAudioState === 'ja'
                ? t.langCode === 'ja' || t.langCode === 'orig'
                : t.isHindi;

          const exactSourceAndAudio = preferredSourceParam
            ? tracks.find((t) => t.sourceId === preferredSourceParam && matchesAudio(t))
            : undefined;
          const exactSourceAny = preferredSourceParam
            ? tracks.find((t) => t.sourceId === preferredSourceParam)
            : undefined;

          const preferred =
            exactSourceAndAudio ||
            exactSourceAny ||
            tracks.find(matchesAudio) ||
            tracks[0];

          if (preferred) {
            initialConnectStartedAtRef.current = Date.now();
            startupTimedOutRef.current = false;
            hasStreamLoadedRef.current = false;
            hasPlaybackStartedRef.current = false;
            activeCompanionTrackIdRef.current = preferred.id;
            if (preferred.id !== activeCompanionTrackId) {
              setActiveCompanionTrackId(preferred.id);
            }
            setCandidateConnectEpoch((n) => n + 1);
          }

          if (Array.isArray(preferred.subtitles) && preferred.subtitles.length > 0) {
            setFetchedSubtitleTracks((prev) => {
              const existingUrls = new Set(prev.map((s) => s.url));
              const merged = [...prev];
              for (const sub of preferred.subtitles) {
                if (!existingUrls.has(sub.url)) {
                  merged.push({
                    id: `companion-sub-${sub.lang}-${merged.length}`,
                    lang: sub.lang,
                    label: sub.label,
                    url: sub.url,
                  });
                }
              }
              return merged;
            });
          }
        } else if (isCompanionHindiMode) {
          void recoverFromFailureRef.current(activeUrl, { fromTimeout: true });
        }
      })
      .catch(() => {
        if (cancelled || settledCompanion || isUnmountedRef.current) return;
        settledCompanion = true;
        window.clearTimeout(companionResolveTimeout);
        setIsCompanionLoading(false);
        if (isCompanionHindiMode) {
          void recoverFromFailureRef.current(activeUrl, { fromTimeout: true });
        }
      });

    return () => {
      cancelled = true;
      window.clearTimeout(companionResolveTimeout);
      abortCtrl.abort();
    };
  }, [
    isCompanionHindiMode,
    activeUrl,
    resolvedTmdbIdState,
    isAnimeContent,
    safeAnime,
    safeEpisode?.seasonNumber,
    safeEpisode?.episodeNumber,
    isClosing,
  ]);

  const lowerUrl = (effectivePlaybackUrl || '').toLowerCase();
  const isTelegramEmbed = Boolean(telegramInfo);
  const isHlsStream =
    lowerUrl.includes('.m3u8') ||
    (isCompanionHindiMode && Boolean(effectivePlaybackUrl));
  const isDirectHlsOrMp4 =
    (isCompanionHindiMode && Boolean(effectivePlaybackUrl)) ||
    (isDirectMediaStreamUrl(effectivePlaybackUrl) && !isTelegramEmbed);
  const preferredEmbed =
    !isCompanionHindiMode &&
    shouldPreferIframeEmbed(
      activeUrl,
      safeEpisode?.streamType || safeAnime?.streamType
    );

  const hasConfiguredDirectStream = Boolean(
    isDirectHlsOrMp4 ||
      isRenderStreamUrl(activeUrl) ||
      isDedicatedDirectMediaUrl(activeUrl) ||
      isDedicatedDirectMediaUrl(safeEpisode?.videoUrl) ||
      isDedicatedDirectMediaUrl(safeAnime?.videoUrl) ||
      isDedicatedDirectMediaUrl((safeAnime as any)?.streamUrl)
  );
  const nativeCandidates = useMemo(
    () => resolvedCandidates.filter((c) => c.playerMode === 'native' && !c.isFallbackEmbed),
    [resolvedCandidates]
  );

  const activeCandidate = useMemo<ResolvedStreamCandidate | null>(() => {
    if (selectedCandidateId !== 'auto') {
      const explicit = nativeCandidates.find((c) => c.id === selectedCandidateId);
      if (explicit) return explicit;
    }
    const cleanActive = (activeUrl || '').trim().toLowerCase();
    if (cleanActive) {
      const byUrl = nativeCandidates.find((c) => c.url.trim().toLowerCase() === cleanActive);
      if (byUrl) return byUrl;
    }
    return nativeCandidates[0] || null;
  }, [selectedCandidateId, nativeCandidates, activeUrl]);

  useEffect(() => {
    activeCandidateRef.current = activeCandidate;
  }, [activeCandidate]);

  const activateStreamCandidate = useCallback(
    (candidate: ResolvedStreamCandidate, options?: { manual?: boolean; statusText?: string }) => {
      if (!candidate || !candidate.url) return;
      if (startupDeadlineTimerRef.current) {
        clearTimeout(startupDeadlineTimerRef.current);
        startupDeadlineTimerRef.current = null;
      }
      if (autoRetryTimerRef.current) {
        clearTimeout(autoRetryTimerRef.current);
        autoRetryTimerRef.current = null;
      }
      clearUrlFailureCooldown(candidate.url);
      playbackVerifiedForUrlRef.current = '';
      initialConnectStartedAtRef.current = Date.now();
      startupTimedOutRef.current = false;
      startupGraceExtendedRef.current = false;
      if (options?.manual) {
        infiniteRecoveryCycleRef.current = 0;
        userPinnedServerUrlRef.current = candidate.url;
        clearPinnedEmbedHost();
      }
      hasStreamLoadedRef.current = false;
      hasPlaybackStartedRef.current = false;

      setSelectedCandidateId(options?.manual ? candidate.id : 'auto');
      markSourceSwitching(1000);
      setIsSwitchingMirror(false);
      setHasAttemptedAllFallbacks(false);
      setPlaybackError(null);
      setShowSlowStreamRetry(false);
      setIsBuffering(true);
      setWarmingStatusText(options?.statusText || null);

      setResolvedCandidates((prev) =>
        prev.map((c) => ({
          ...c,
          status:
            c.id === candidate.id ? 'active' : c.status === 'active' ? 'ready' : c.status,
        }))
      );

      setActivePlayerMode('native');
      setActiveUrl(candidate.url);
      setVideoElementKey((k) => k + 1);
      setStreamReloadNonce((n) => n + 1);
      setCandidateConnectEpoch((n) => n + 1);
    },
    [markSourceSwitching]
  );

  // Build full 5-server (Server 1 - Server 5) fast source catalog for Movies, Series & Anime respecting HI / EN audio
  const embedServerOptions = useMemo<EmbedServerOption[]>(() => {
    if (isBiggBossItem(safeAnime)) return [];
    const activeTmdb =
      Number(resolvedTmdbIdState || extractExplicitTmdbIdFromRecord(safeAnime, safeEpisode)) || 0;
    const activeAnilist = Number(resolvedAnilistIdState || safeAnime?.anilistId) || 0;
    const cleanTitle = cleanDisplayTitle(safeAnime?.title || safeEpisode?.title || '');
    const seriesFlag = isSeriesMedia(safeAnime, safeEpisode);
    const epSeason = Math.max(1, Number(safeEpisode?.seasonNumber) || 1);
    const epNumber = Math.max(1, Number(safeEpisode?.episodeNumber) || 1);
    const audioCode = (prefAudioState || 'hi').trim().toLowerCase() === 'en' ? 'en' : 'hi';
    const wantsEnglish = audioCode === 'en';
    const MAX_FAST_SERVERS = 5;
    const slotOrder: ServerSlotId[] = [
      'server-1',
      'server-2',
      'server-3',
      'server-4',
      'server-5',
    ];
    const slotIdForIndex = (idxZeroBased: number): ServerSlotId =>
      slotOrder[Math.max(0, Math.min(slotOrder.length - 1, idxZeroBased))];

    const configuredCatalog =
      activeTmdb > 0 || activeAnilist > 0 || cleanTitle.length >= 2
        ? buildEmbedServerCatalog(activeTmdb, seriesFlag, epSeason, epNumber, {
            videoId: perVideoStorageId,
            isAnime: isAnimeContent,
            anilistId: activeAnilist,
            malId: resolvedMalIdState || safeAnime?.malId,
            audioPref: audioCode,
            subPref: prefSubState || 'hi',
            captionsOn: captionsEnabled,
            qualityPref: selectedQualityState,
            title: cleanTitle,
            originalLanguage:
              (safeAnime as any)?.originalLanguage ||
              (safeAnime as any)?.original_language ||
              (safeAnime as any)?.language,
          })
        : [];

    const merged: EmbedServerOption[] = [];
    const appendSlotTag = (rawStreamUrl: string, slotId: ServerSlotId): string => {
      if (/anime\.playapi\.cyou/i.test(rawStreamUrl || '')) return rawStreamUrl;
      const clean = cleanDirectStreamUrl(rawStreamUrl);
      if (!clean) return '';
      if (
        isDirectMediaFileTemplate(clean) ||
        isSensitiveSignedDirectUrl(clean) ||
        isDirectMediaStreamUrl(clean)
      ) {
        return clean;
      }
      try {
        const parsed = new URL(clean);
        const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
        // Keep locked Server 1 (embed.vidrift.in) 100% untouched with autoplay=1
        if (/(?:^|\.)vidrift\.in$/i.test(host)) {
          parsed.searchParams.set('autoplay', '1');
          parsed.searchParams.delete('slot');
          parsed.searchParams.delete('lang');
          parsed.searchParams.delete('ds_lang');
          parsed.searchParams.delete('audio');
          parsed.searchParams.delete('sub');
          parsed.hash = '';
          return parsed.toString();
        }
        // Only-Hindi Servers 2..5 enforce Hindi audio params
        if (/(?:^|\.)vidnest\.fun$/i.test(host)) {
          parsed.searchParams.delete('slot');
          if (!/^\/anime\//i.test(parsed.pathname)) {
            parsed.searchParams.set('server', 'delta');
          } else {
            parsed.searchParams.delete('server');
          }
          parsed.searchParams.delete('lang');
          parsed.searchParams.delete('ds_lang');
          parsed.searchParams.delete('audio');
          parsed.searchParams.delete('sub');
          parsed.hash = '';
          return parsed.toString();
        }
        if (/(?:^|\.)viduki\.net$/i.test(host)) {
          parsed.searchParams.delete('slot');
          parsed.searchParams.set('lang', 'hi');
          parsed.searchParams.set('audio', 'hi');
          parsed.searchParams.delete('ds_lang');
          parsed.searchParams.delete('sub');
          parsed.hash = '';
          return parsed.toString();
        }
        if (/(?:^|\.)vidrock\.net$/i.test(host)) {
          parsed.searchParams.delete('slot');
          parsed.searchParams.set('autoplay', 'true');
          parsed.searchParams.set('lang', 'hi');
          parsed.searchParams.delete('ds_lang');
          parsed.searchParams.delete('audio');
          parsed.searchParams.delete('sub');
          parsed.hash = '';
          return parsed.toString();
        }
        if (/(?:^|\.)vidprime\.top$/i.test(host)) {
          parsed.searchParams.delete('slot');
          parsed.searchParams.set('autoplay', '1');
          parsed.searchParams.set('lang', 'hi');
          parsed.searchParams.set('audio', 'hi');
          parsed.searchParams.delete('ds_lang');
          parsed.searchParams.delete('sub');
          parsed.hash = '';
          return parsed.toString();
        }
        const effectiveSlotAudio = isOnlyHindiServerSlotId(slotId) ? 'hi' : audioCode;
        parsed.searchParams.set('slot', slotId);
        parsed.searchParams.set('lang', effectiveSlotAudio);
        parsed.searchParams.set('audio', effectiveSlotAudio);
        return parsed.toString();
      } catch {
        const effectiveSlotAudio = isOnlyHindiServerSlotId(slotId) ? 'hi' : audioCode;
        const sep = clean.includes('?') ? '&' : '?';
        return `${clean}${sep}slot=${slotId}&lang=${encodeURIComponent(effectiveSlotAudio)}&audio=${encodeURIComponent(effectiveSlotAudio)}`;
      }
    };

    const pushUniqueSlot = (opt: EmbedServerOption, allowSameUrlAsBackup = false) => {
      if (!opt?.url || merged.length >= MAX_FAST_SERVERS) return;
      const cleanU = cleanDirectStreamUrl(opt.url).toLowerCase();
      const matchKey = extractServerMatchKey(opt.url);
      if (!cleanU) return;
      if (
        !allowSameUrlAsBackup &&
        merged.some(
          (m) =>
            cleanDirectStreamUrl(m.url).toLowerCase() === cleanU ||
            (Boolean(matchKey) && extractServerMatchKey(m.url) === matchKey)
        )
      ) {
        return;
      }
      const nextIdx = merged.length + 1;
      const slotId: ServerSlotId = slotIdForIndex(merged.length);
      merged.push({
        ...opt,
        id: slotId,
        label: `Server ${nextIdx}`,
        shortLabel: `S${nextIdx}`,
        url: appendSlotTag(opt.url, slotId),
      });
    };

    // 1. Admin per-title HI / EN Server 1 & Server 2 overrides (exact title/TMDB match)
    const adminOv = findAdminTitleStreamOverride({
      tmdbId: activeTmdb,
      title: cleanTitle,
      videoId: perVideoStorageId,
    });
    if (adminOv) {
      const ovS1 = wantsEnglish
        ? adminOv.server1EnUrl || adminOv.server1HiUrl
        : adminOv.server1HiUrl || adminOv.server1EnUrl;
      const ovS2 = adminOv.server2HiUrl || adminOv.server1HiUrl || adminOv.server2EnUrl;
      const normOv1 = normalizeDirectVideoUrl(ovS1) || (isSafeExternalEmbedUrl(ovS1) ? ovS1 : '');
      const normOv2 = normalizeDirectVideoUrl(ovS2) || (isSafeExternalEmbedUrl(ovS2) ? ovS2 : '');
      if (normOv1) {
        pushUniqueSlot({
          id: 'server-1',
          label: 'Server 1',
          shortLabel: 'S1',
          badge: wantsEnglish ? 'EN' : 'HI',
          host: extractCleanHostname(normOv1) || 'archive.org',
          url: normOv1,
          hindiFriendly: !wantsEnglish || Boolean(adminOv.server1HiUrl),
          priority: 1,
        });
      }
      if (normOv2) {
        pushUniqueSlot(
          {
            id: 'server-2',
            label: 'Server 2',
            shortLabel: 'S2',
            badge: 'Only Hindi · HD',
            host: extractCleanHostname(normOv2) || 'archive.org',
            url: normOv2,
            hindiFriendly: true,
            onlyHindi: true,
            priority: 2,
          },
          true
        );
      }
    }

    // 2. Episode / Movie attached direct streams & servers (skip slow archive.org links when TMDB/AniList 4-server catalog is available)
    const hasFastCatalogIds = activeTmdb > 0 || activeAnilist > 0 || Number(resolvedMalIdState || safeAnime?.malId) > 0;
    const isSlowArchiveUrl = (raw?: string): boolean => /(?:^|\.|\/\/)archive\.org\b/i.test(String(raw || ''));
    const isLaterEp = seriesFlag && (epSeason > 1 || epNumber > 1);
    const attachedServers =
      Array.isArray(safeEpisode?.servers) && safeEpisode.servers.length > 0
        ? [...safeEpisode.servers]
        : !isLaterEp && Array.isArray(safeAnime?.servers)
          ? [...safeAnime.servers]
          : [];
    attachedServers.sort((a, b) => {
      const aHint = `${a?.language || ''} ${a?.name || ''} ${a?.url || ''}`;
      const bHint = `${b?.language || ''} ${b?.name || ''} ${b?.url || ''}`;
      const aHi = isHindiAudioHint(aHint);
      const bHi = isHindiAudioHint(bHint);
      const aEn = isEnglishAudioHint(aHint) && !aHi;
      const bEn = isEnglishAudioHint(bHint) && !bHi;
      if (wantsEnglish) {
        if (aEn !== bEn) return aEn ? -1 : 1;
        if (aHi !== bHi) return aHi ? 1 : -1;
        return 0;
      }
      if (aHi !== bHi) return aHi ? -1 : 1;
      return 0;
    });

    const englishAttachedUrl = attachedServers
      .filter((s) => isEnglishAudioHint(`${s?.language || ''} ${s?.name || ''} ${s?.url || ''}`) && !isHindiAudioHint(`${s?.language || ''} ${s?.name || ''}`))
      .map((s) => normalizeDirectVideoUrl(s?.url))
      .find((u) => Boolean(u) && !(hasFastCatalogIds && isSlowArchiveUrl(u)));

    const pickPreferredDirect = (...candidates: Array<string | undefined>): string => {
      for (const c of candidates) {
        const norm = normalizeDirectVideoUrl(c);
        if (norm && !(hasFastCatalogIds && isSlowArchiveUrl(norm))) {
          return norm;
        }
      }
      return '';
    };

    const primaryDirectRaw = wantsEnglish
      ? englishAttachedUrl ||
        pickPreferredDirect(
          safeEpisode?.primaryStreamUrl,
          safeEpisode?.videoUrl,
          !isLaterEp ? safeAnime?.primaryStreamUrl : '',
          !isLaterEp ? safeAnime?.videoUrl : '',
          !isLaterEp ? safeAnime?.hindiStreamUrl : ''
        )
      : pickPreferredDirect(
          safeEpisode?.hindiStreamUrl,
          safeEpisode?.primaryStreamUrl,
          safeEpisode?.videoUrl,
          !isLaterEp ? safeAnime?.hindiStreamUrl : '',
          !isLaterEp ? safeAnime?.primaryStreamUrl : '',
          !isLaterEp ? safeAnime?.videoUrl : ''
        );

    if (primaryDirectRaw) {
      pushUniqueSlot({
        id: 'server-1',
        label: 'Server 1',
        shortLabel: 'S1',
        badge: wantsEnglish ? 'EN' : 'HI',
        host: extractCleanHostname(primaryDirectRaw) || 'direct',
        url: primaryDirectRaw,
        hindiFriendly: true,
        priority: 1,
      });
    }

    // PlayAPI (AniList embed) becomes the second server for anime with a known AniList ID.
    // Server 1 (primary direct stream above) is left untouched.
    if (isAnimeContent && activeAnilist > 0) {
      pushUniqueSlot({
        id: 'server-2',
        label: 'Server 2',
        shortLabel: 'S2',
        badge: playApiAudio === 'dub' ? 'DUB' : 'SUB',
        host: 'anime.playapi.cyou',
        url: `https://anime.playapi.cyou/embed?id=${activeAnilist}&ep=${epNumber}&server=megaplay&audio=${playApiAudio}`,
        hindiFriendly: false,
        priority: 2,
      });
    }

    const backupDirectRaw = pickPreferredDirect(
      (safeEpisode as any)?.backupUrl,
      Array.isArray(safeEpisode?.backupStreamUrls) ? safeEpisode.backupStreamUrls[0] : '',
      !isLaterEp ? (safeAnime as any)?.backupUrl : '',
      !isLaterEp && Array.isArray(safeAnime?.backupStreamUrls) ? safeAnime.backupStreamUrls[0] : ''
    );
    if (backupDirectRaw) {
      pushUniqueSlot({
        id: 'server-2',
        label: 'Server 2',
        shortLabel: 'S2',
        badge: wantsEnglish ? 'EN' : 'HI',
        host: extractCleanHostname(backupDirectRaw) || 'direct',
        url: backupDirectRaw,
        hindiFriendly: true,
        priority: 2,
      });
    }

    for (const srv of attachedServers) {
      if (merged.length >= MAX_FAST_SERVERS) break;
      const norm = normalizeDirectVideoUrl(srv?.url);
      if (norm && !(hasFastCatalogIds && isSlowArchiveUrl(norm))) {
        const nextNum = merged.length + 1;
        const srvHint = `${srv?.language || ''} ${srv?.name || ''} ${norm}`;
        pushUniqueSlot({
          id: slotIdForIndex(merged.length),
          label: `Server ${nextNum}`,
          shortLabel: `S${nextNum}`,
          badge: wantsEnglish
            ? isEnglishAudioHint(srvHint)
              ? 'EN'
              : 'HI/EN'
            : isHindiAudioHint(srvHint)
              ? 'HI'
              : 'HI/EN',
          host: extractCleanHostname(norm) || 'direct',
          url: norm,
          hindiFriendly: isHindiAudioHint(srvHint),
          priority: nextNum,
        });
      }
    }

    // 3. Populate verified working streaming servers (player.vidzee.wtf protected primary, web.nxsha.app fast companion)
    for (const cfgSlot of configuredCatalog) {
      if (merged.length >= MAX_FAST_SERVERS) break;
      pushUniqueSlot(cfgSlot);
    }

    for (const dynSlot of resolvedDynamicServerSlots) {
      if (merged.length >= MAX_FAST_SERVERS) break;
      pushUniqueSlot(dynSlot);
    }

    // 4. Local exact movie archive fallback (only fills remaining slots when no TMDB/AniList 4-server catalog filled all 4)
    if (!seriesFlag && (activeTmdb > 0 || cleanTitle.length >= 2) && merged.length < MAX_FAST_SERVERS) {
      const verifiedMovie = findExactVerifiedDirectStreamForTitle({
        tmdbId: activeTmdb,
        title: cleanTitle,
        isSeries: false,
      });
      if (verifiedMovie?.primaryUrl) {
        const normV1 = normalizeDirectVideoUrl(verifiedMovie.primaryUrl);
        if (normV1 && !isServerSlotSessionUnhealthy(normV1)) {
          pushUniqueSlot({
            id: slotIdForIndex(merged.length),
            label: `Server ${merged.length + 1}`,
            shortLabel: `S${merged.length + 1}`,
            badge: wantsEnglish ? 'EN' : 'HI',
            host: extractCleanHostname(normV1) || 'archive.org',
            url: normV1,
            hindiFriendly: true,
            priority: merged.length + 1,
          });
        }
      }
      if (verifiedMovie?.backupUrl && merged.length < MAX_FAST_SERVERS) {
        const normV2 = normalizeDirectVideoUrl(verifiedMovie.backupUrl);
        if (normV2 && !isServerSlotSessionUnhealthy(normV2)) {
          pushUniqueSlot({
            id: slotIdForIndex(merged.length),
            label: `Server ${merged.length + 1}`,
            shortLabel: `S${merged.length + 1}`,
            badge: wantsEnglish ? 'EN' : 'HI',
            host: extractCleanHostname(normV2) || 'archive.org',
            url: normV2,
            hindiFriendly: true,
            priority: merged.length + 1,
          });
        }
      }
    }

    return merged.slice(0, MAX_FAST_SERVERS).map((slot, idx) => {
      const slotId: ServerSlotId = slotIdForIndex(idx);
      const isOnlyHindiSlot = isOnlyHindiServerSlotId(slotId);
      return {
        ...slot,
        id: slotId,
        label: `Server ${idx + 1}`,
        shortLabel: `S${idx + 1}`,
        badge: isOnlyHindiSlot
          ? slot.badge && /only\s*hindi/i.test(slot.badge)
            ? slot.badge
            : 'Only Hindi · HD'
          : wantsEnglish
            ? 'EN'
            : 'HI',
        hindiFriendly: isOnlyHindiSlot || slot.hindiFriendly,
        onlyHindi: isOnlyHindiSlot,
        url: appendSlotTag(slot.url, slotId),
      };
    });
  }, [
    perVideoStorageId,
    resolvedTmdbIdState,
    resolvedAnilistIdState,
    resolvedMalIdState,
    isAnimeContent,
    playApiAudio,
    safeAnime,
    safeEpisode?.title,
    safeEpisode?.seasonNumber,
    safeEpisode?.episodeNumber,
    safeEpisode?.servers,
    safeEpisode?.hindiStreamUrl,
    safeEpisode?.primaryStreamUrl,
    safeEpisode?.videoUrl,
    safeEpisode?.backupStreamUrls,
    prefAudioState,
    prefSubState,
    captionsEnabled,
    selectedQualityState,
    resolvedDynamicServerSlots,
  ]);

  const isCurrentEmbedUserPinned = useCallback(
    (targetUrl?: string): boolean => {
      const checkUrl = cleanDirectStreamUrl(targetUrl || activeUrlRef.current || '');
      if (!checkUrl) return false;
      if (userPinnedServerUrlRef.current && userPinnedServerUrlRef.current === checkUrl) {
        return true;
      }
      const savedPinned = getPinnedEmbedHost();
      if (!savedPinned) return false;
      const host = extractCleanHostname(checkUrl);
      return Boolean(host && (host === savedPinned || host.endsWith(`.${savedPinned}`)));
    },
    []
  );

  const cleanedActiveUrl = cleanDirectStreamUrl(
    isCompanionHindiMode ? effectivePlaybackUrl : activeUrl
  );
  const isExternalIframeEmbed = Boolean(
    !isCompanionHindiMode &&
      !isTelegramEmbed &&
      !isYouTubeStream &&
      cleanedActiveUrl &&
      isSafeExternalEmbedUrl(cleanedActiveUrl)
  );
  const isEmbedStream = isTelegramEmbed || isYouTubeStream || isExternalIframeEmbed;

  const isArchiveOrgUnresolved = false;
  const cachedDirectRenderUrl =
    cleanedActiveUrl && isRenderStreamUrl(cleanedActiveUrl)
      ? getCachedResolvedRenderStreamUrl(cleanedActiveUrl)
      : '';
  const directVideoElementSrc =
    !isHlsStream && !isEmbedStream && cleanedActiveUrl?.trim() && !isArchiveOrgUnresolved
      ? cachedDirectRenderUrl?.trim() || cleanedActiveUrl.trim()
      : undefined;

  const hasValidMountedSource = Boolean(
    !isClosing &&
      ((isYouTubeStream && youtubeVideoId) ||
        (cleanedActiveUrl && !isArchiveOrgUnresolved))
  );

  // Debounced mid-playback buffering indicator for direct/HLS streams only
  useEffect(() => {
    const shouldShowMidBuffer =
      hasFirstFrame &&
      isBuffering &&
      !isEmbedStream &&
      !isYouTubeStream &&
      !playbackError &&
      !hasAttemptedAllFallbacks &&
      !isClosing;
    if (!shouldShowMidBuffer) {
      setShowMidPlaybackBuffer(false);
      return;
    }
    const timer = window.setTimeout(() => {
      if (!isUnmountedRef.current) {
        setShowMidPlaybackBuffer(true);
      }
    }, 380);
    return () => window.clearTimeout(timer);
  }, [
    hasFirstFrame,
    isBuffering,
    isEmbedStream,
    isYouTubeStream,
    playbackError,
    hasAttemptedAllFallbacks,
    isClosing,
  ]);

  // Clear loading spinner for Telegram embeds only if onLoad completed or Telegram widget renders
  useEffect(() => {
    if (isTelegramEmbed) {
      const timer = setTimeout(() => {
        hasPlaybackStartedRef.current = true;
        hasStreamLoadedRef.current = true;
        setHasFirstFrame(true);
        clearLoadingOverlay();
      }, 1500);
      return () => clearTimeout(timer);
    }
  }, [isTelegramEmbed, cleanedActiveUrl, clearLoadingOverlay]);

  const externalEmbedLoadedUrlRef = useRef<string>('');
  const externalEmbedVerifiedMsgUrlRef = useRef<string>('');
  const iframeLoadRevealTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const embedServerOptionsRef = useRef(embedServerOptions);
  embedServerOptionsRef.current = embedServerOptions;

  // If TMDB ID finishes resolving asynchronously after initial mount while no stream is loaded yet,
  // immediately initialize Server #1 cleanly without auto-switching away from any active server.
  useEffect(() => {
    if (!hasValidAnime || isClosing || isBiggBossItem(safeAnime)) return;
    if (!resolvedTmdbIdState || resolvedTmdbIdState <= 0) return;
    if (hasStreamLoadedRef.current || hasPlaybackStartedRef.current) return;
    const currentClean = cleanDirectStreamUrl(activeUrlRef.current || '');
    if (currentClean && isSafeExternalEmbedUrl(currentClean)) return;
    const server1Option = embedServerOptions[0];
    if (!server1Option?.url) return;
    if (cleanDirectStreamUrl(server1Option.url) === currentClean) return;

    syncResolvingStream(false);
    initialConnectStartedAtRef.current = Date.now();
    startupTimedOutRef.current = false;
    activeUrlRef.current = server1Option.url;
    activeServerSlotIdRef.current = 'server-1';
    setActiveServerSlotId('server-1');
    setActivePlayerMode('native');
    setActiveUrl(server1Option.url);
    setPlaybackError(null);
    setHasAttemptedAllFallbacks(false);
    setIsSwitchingMirror(false);
    setHasFirstFrame(false);
    setIsBuffering(false);
    setWarmingStatusText(null);
    setCandidateConnectEpoch((n) => n + 1);
  }, [hasValidAnime, isClosing, safeAnime, resolvedTmdbIdState, embedServerOptions, syncResolvingStream]);
  const nativeCandidatesRef = useRef(nativeCandidates);
  nativeCandidatesRef.current = nativeCandidates;
  const isCurrentEmbedUserPinnedRef = useRef(isCurrentEmbedUserPinned);
  isCurrentEmbedUserPinnedRef.current = isCurrentEmbedUserPinned;

  // Mount external embed directly without any blocking overlay or artificial connection timers,
  // staying on the selected/initial server without automatic server failover
  useEffect(() => {
    if (!isExternalIframeEmbed || !cleanedActiveUrl || isClosing || playbackError) return;
    let cancelled = false;
    externalEmbedLoadedUrlRef.current = '';
    externalEmbedVerifiedMsgUrlRef.current = '';
    userInteractedWithEmbedRef.current = false;
    setHasFirstFrame(false);
    setIsBuffering(false);
    setWarmingStatusText(null);

    if (iframeLoadRevealTimerRef.current) {
      clearTimeout(iframeLoadRevealTimerRef.current);
    }
    // Safety reveal timer so cross-origin iframes without standard onLoad events reveal smoothly
    iframeLoadRevealTimerRef.current = setTimeout(() => {
      if (!cancelled && !isUnmountedRef.current) {
        setHasFirstFrame(true);
      }
    }, 2400);

    const onEmbedMessage = (e: MessageEvent) => {
      if (cancelled || isUnmountedRef.current) return;
      const signal = classifyEmbedPostMessageSignal(e?.data);
      if (signal === 'ready') {
        if (iframeLoadRevealTimerRef.current) {
          clearTimeout(iframeLoadRevealTimerRef.current);
          iframeLoadRevealTimerRef.current = null;
        }
        setHasFirstFrame(true);
        externalEmbedVerifiedMsgUrlRef.current = cleanedActiveUrl;
        externalEmbedLoadedUrlRef.current = cleanedActiveUrl;
        hasStreamLoadedRef.current = true;
        hasPlaybackStartedRef.current = true;
        clearEmbedHostCooldown(cleanedActiveUrl);
        recordFastestWorkingSource(cleanedActiveUrl);
      }
    };

    // Detect when user clicks/interacts inside the embedded iframe so active viewing is never interrupted
    const onWindowBlur = () => {
      if (cancelled || isUnmountedRef.current) return;
      try {
        if (document.activeElement && document.activeElement.tagName === 'IFRAME') {
          userInteractedWithEmbedRef.current = true;
          if (iframeLoadRevealTimerRef.current) {
            clearTimeout(iframeLoadRevealTimerRef.current);
            iframeLoadRevealTimerRef.current = null;
          }
          setHasFirstFrame(true);
        }
      } catch {
        // ignore cross-origin activeElement errors
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('message', onEmbedMessage);
      window.addEventListener('blur', onWindowBlur);
    }

    // Only persist an embed source as "fastest working" in localStorage once it stays healthy past startup
    const cacheConfirmTimer = window.setTimeout(() => {
      if (cancelled || isUnmountedRef.current) return;
      if (
        hasStreamLoadedRef.current &&
        (externalEmbedLoadedUrlRef.current === cleanedActiveUrl ||
          externalEmbedVerifiedMsgUrlRef.current === cleanedActiveUrl)
      ) {
        recordFastestWorkingSource(cleanedActiveUrl);
      }
    }, 2600);

    return () => {
      cancelled = true;
      window.clearTimeout(cacheConfirmTimer);
      if (iframeLoadRevealTimerRef.current) {
        clearTimeout(iframeLoadRevealTimerRef.current);
        iframeLoadRevealTimerRef.current = null;
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('message', onEmbedMessage);
        window.removeEventListener('blur', onWindowBlur);
      }
    };
  }, [isExternalIframeEmbed, cleanedActiveUrl, isClosing, playbackError, mediaServerBucket, recordFastestWorkingSource]);

  // Auto-select Hindi audio on Server 1 (and Naruto episodes) whenever Hindi is available,
  // seamlessly falling back to English or the default available audio track if Hindi is absent.
  useEffect(() => {
    if (
      !isExternalIframeEmbed ||
      !cleanedActiveUrl ||
      isClosing ||
      playbackError ||
      (activeServerSlotId !== 'server-1' && !isVidriftServer1Url(cleanedActiveUrl))
    ) {
      return;
    }

    let cancelled = false;
    const sessionKey = `${cleanedActiveUrl}::${streamReloadNonce}`;
    vidriftAudioSyncRef.current = {
      sessionKey,
      startedAt: Date.now(),
      lastAudioTarget: '',
      lastSourceTarget: '',
      hindiAudioAttempts: 0,
      hindiSourceAttempts: 0,
      fallbackSent: false,
      settled: false,
    };

    const requestVidriftState = () => {
      if (cancelled || isUnmountedRef.current || vidriftAudioSyncRef.current.settled) return;
      try {
        const win = externalEmbedIframeRef.current?.contentWindow;
        if (win) {
          win.postMessage({ type: 'vidrift:get-state' }, '*');
        }
      } catch {
        // ignore cross-origin postMessage startup errors
      }
    };

    const onVidriftStateMessage = (event: MessageEvent) => {
      if (cancelled || isUnmountedRef.current) return;
      if (!VIDRIFT_ORIGIN_PATTERN.test(String(event.origin || ''))) return;
      const data = event.data;
      if (!data || typeof data !== 'object' || data.type !== 'vidrift:state') return;
      if (activeServerSlotIdRef.current !== 'server-1' && !isVidriftServer1Url(activeUrlRef.current)) {
        return;
      }

      const sync = vidriftAudioSyncRef.current;
      if (sync.sessionKey !== sessionKey || sync.settled) return;

      const iframeWin = externalEmbedIframeRef.current?.contentWindow;
      if (!iframeWin) return;

      const audios: Array<Record<string, any>> = Array.isArray(data.audios) ? data.audios : [];
      const sources: Array<Record<string, any>> = Array.isArray(data.sources) ? data.sources : [];

      const activeAudioVal = data.audio !== undefined && data.audio !== null ? String(data.audio) : '';
      const activeSourceVal = data.source !== undefined && data.source !== null ? String(data.source) : '';
      const elapsedMs = Date.now() - sync.startedAt;

      // Priority 1: Hindi audio track inside the active stream (always beats English / Japanese)
      const hindiAudio = findBestVidriftHindiOption(audios);
      if (hindiAudio && hindiAudio.value !== undefined && hindiAudio.value !== null) {
        const targetVal = String(hindiAudio.value);
        if (activeAudioVal === targetVal) {
          sync.settled = true;
          return;
        }
        if (sync.hindiAudioAttempts < 6) {
          sync.lastAudioTarget = targetVal;
          sync.hindiAudioAttempts += 1;
          try {
            iframeWin.postMessage(
              { type: 'vidrift:mobile-option', option: 'audio', value: targetVal },
              event.origin
            );
          } catch {
            // ignore
          }
        }
        return;
      }

      // Priority 2: Dedicated Hindi dub source (e.g. "Orion · Hindi" / "Hindi Dub")
      const hindiSource = findBestVidriftHindiOption(sources);
      if (hindiSource && hindiSource.value !== undefined && hindiSource.value !== null) {
        const targetVal = String(hindiSource.value);
        if (activeSourceVal === targetVal) {
          // Wait briefly for audios inside the Hindi source to hydrate before settling
          if (audios.length <= 1 && elapsedMs >= 3500) {
            sync.settled = true;
          }
          return;
        }
        if (sync.hindiSourceAttempts < 4 && sync.lastSourceTarget !== targetVal) {
          sync.lastSourceTarget = targetVal;
          sync.lastAudioTarget = '';
          sync.hindiSourceAttempts += 1;
          try {
            iframeWin.postMessage(
              { type: 'vidrift:mobile-option', option: 'source', value: targetVal },
              event.origin
            );
          } catch {
            // ignore
          }
        }
        return;
      }

      // Priority 3: Only after stream metadata has stabilized with no Hindi option, fall back smoothly to English/default
      if (elapsedMs >= 4500 && audios.length > 1 && !sync.fallbackSent) {
        const activeEntry = audios.find((a) => String(a?.value) === activeAudioVal);
        const activeLabel = getVidriftOptionSearchText(activeEntry);
        const alreadyEnglishOrDefault =
          !activeEntry ||
          matchesVidriftHindiLabel(activeLabel) ||
          matchesVidriftEnglishLabel(activeLabel) ||
          matchesVidriftOriginalLabel(activeLabel);
        if (!alreadyEnglishOrDefault) {
          const englishAudio = audios.find((a) =>
            matchesVidriftEnglishLabel(getVidriftOptionSearchText(a))
          );
          if (englishAudio && englishAudio.value !== undefined && englishAudio.value !== null) {
            sync.fallbackSent = true;
            try {
              iframeWin.postMessage(
                { type: 'vidrift:mobile-option', option: 'audio', value: String(englishAudio.value) },
                event.origin
              );
            } catch {
              // ignore
            }
          }
        }
      }
    };

    window.addEventListener('message', onVidriftStateMessage);
    const pingDelays = [250, 800, 1600, 2800, 4200, 6000, 8200, 11000, 14500, 18500];
    const pingTimers = pingDelays.map((delay) => window.setTimeout(requestVidriftState, delay));

    return () => {
      cancelled = true;
      window.removeEventListener('message', onVidriftStateMessage);
      pingTimers.forEach((timerId) => window.clearTimeout(timerId));
    };
  }, [isExternalIframeEmbed, cleanedActiveUrl, streamReloadNonce, activeServerSlotId, isClosing, playbackError]);

  // Configure HTML5 video, HLS optimized VoD buffering, and background chunk pre-fetching
  useEffect(() => {
    const video = videoRef.current;
    const mountTargetUrl = isCompanionHindiMode ? effectivePlaybackUrl : activeUrl;
    if (!video || !mountTargetUrl || isEmbedStream) return;

    // Immediately free any detached detail-screen prebuffer element so playback gets 100% network priority
    releasePrewarmedVideoElement();

    let cancelled = false;
    const mountAbortController = new AbortController();
    const alreadyActivelyPlaying =
      !video.paused && video.readyState >= 3 && video.currentTime > 0.05 && Boolean(video.currentSrc);
    hasPlaybackStartedRef.current = alreadyActivelyPlaying;
    hasStreamLoadedRef.current = alreadyActivelyPlaying;
    autoUnmuteAttemptedRef.current = false;
    setHasFirstFrame(alreadyActivelyPlaying || (video.readyState >= 2 && Boolean(video.currentSrc)));
    setShowSlowStreamRetry(false);
    setIsBuffering(!alreadyActivelyPlaying);
    setIsPlaying(true);
    setWarmingStatusText(null);
    setPlaybackError(null);

    const isRenderStreamTarget = isRenderStreamUrl(activeUrl);
    if (isRenderStreamTarget) {
      pingRenderKeepAlive(activeUrl, true);
    } else {
      prewarmStreamUrl(activeUrl, { prebufferMedia: false });
    }

    setHasEpisodeEnded(false);
    setEpisodeEndDismissed(false);

    const slowWarmupUiTimer = setTimeout(() => {
      if (
        cancelled ||
        isUnmountedRef.current ||
        startupTimedOutRef.current ||
        hasPlaybackStartedRef.current
      ) {
        return;
      }
      if ((videoRef.current?.currentTime ?? 0) <= 0.05) {
        if (isRenderStreamTarget) {
          pingRenderKeepAlive(activeUrl, true);
        }
      }
    }, 1200);

    // Lightweight readiness monitor: triggers play at readyState >= 1, and only marks stream loaded / clears deadline once readyState >= 2 (first video frame decoded)
    const autoWakeRetryTimer = setInterval(() => {
      if (cancelled || isUnmountedRef.current || startupTimedOutRef.current || (hasStreamLoadedRef.current && hasPlaybackStartedRef.current)) {
        clearInterval(autoWakeRetryTimer);
        return;
      }
      if (isResolvingStreamRef.current) return;
      const vid = videoRef.current;
      if (!vid) return;

      if (vid.readyState >= 2 && !vid.error) {
        hasStreamLoadedRef.current = true;
        startupTimedOutRef.current = false;
        if (startupDeadlineTimerRef.current) {
          clearTimeout(startupDeadlineTimerRef.current);
          startupDeadlineTimerRef.current = null;
        }
        clearPlaybackErrorState();
        selectPreferredHindiAudioTrack(
          vid,
          hlsRef.current,
          activeServerSlotIdRef.current === 'server-1' ||
            isOnlyHindiServerSlotId(activeServerSlotIdRef.current)
            ? 'hi'
            : preferredAudio
        );
        setHasFirstFrame(true);
        clearLoadingOverlay();
        if (!vid.paused) {
          hasPlaybackStartedRef.current = true;
          clearInterval(autoWakeRetryTimer);
        } else if (!vid.ended) {
          triggerPlayWithMutedFallback(vid);
        }
      } else if (vid.readyState >= 1 && !vid.error && vid.paused && !vid.ended) {
        selectPreferredHindiAudioTrack(
          vid,
          hlsRef.current,
          activeServerSlotIdRef.current === 'server-1' ||
            isOnlyHindiServerSlotId(activeServerSlotIdRef.current)
            ? 'hi'
            : preferredAudio
        );
        triggerPlayWithMutedFallback(vid);
      }
    }, 450);

    const sessionGen = (playbackSessionGenRef.current += 1);
    let hlsInstance: Hls | null = null;
    let detachHlsPrefetch: (() => void) | null = null;
    let engineInstance: SmartStreamBufferEngine | null = null;

    try {
      video.muted = isMuted;
      video.volume = isMuted ? 0 : Math.min(1, Math.max(0.1, volume || 1));
    } catch {
      // ignore video property errors
    }

    const attachSmartEngine = (usingHls: boolean) => {
      if (cancelled || sessionGen !== playbackSessionGenRef.current) return;
      if (smartBufferRef.current) {
        const prevEngine = smartBufferRef.current;
        smartBufferRef.current = null;
        try {
          prevEngine.destroy();
        } catch {
          // ignore
        }
      }
      try {
        engineInstance = new SmartStreamBufferEngine({
          video,
          activeUrl,
          isHls: usingHls,
        onBufferingChange: (buffering) => {
          if (!cancelled && !isUnmountedRef.current && !startupTimedOutRef.current) {
            const vid = videoRef.current;
            if (
              !buffering &&
              !hasPlaybackStartedRef.current &&
              (!vid || vid.paused || Number(vid.currentTime || 0) <= 0.05)
            ) {
              return;
            }
            setIsBuffering(buffering);
          }
        },
        onBufferedEndChange: () => {},
        onAttemptRecover: (ctx) => {
          if (cancelled || isUnmountedRef.current || startupTimedOutRef.current) return;
          if (!hasStreamLoadedRef.current) {
            if (video.error || ctx.reason === 'stall') {
              void recoverFromFailureRef.current(activeUrl, { fromTimeout: true });
            }
            return;
          }
          const resumePos =
            Number.isFinite(ctx.currentTime) && ctx.currentTime > 0.2
              ? ctx.currentTime
              : pendingResumeTimeRef.current;
          if (resumePos && resumePos > 0.2) {
            pendingResumeTimeRef.current = resumePos;
          }
          pendingResumePlayRef.current = true;

          if (hlsInstance) {
            try {
              if (ctx.attempt <= 1) {
                hlsInstance.startLoad(Math.max(0, (resumePos || 0) - 0.5));
                video.play().catch(() => {});
                return;
              }
              void recoverFromFailureRef.current(activeUrl);
              return;
            } catch {
              // fall through to recovery
            }
          }

          // Attempt 1: Single micro-nudge / resume mid-playback before falling back cleanly
          if (ctx.attempt === 1 && !video.error) {
            try {
              const curPos = Number(video.currentTime || 0);
              if (video.readyState >= 2) {
                setIsBuffering(false);
              }
              if (Number.isFinite(video.duration) && curPos + 0.08 < video.duration) {
                video.currentTime = curPos + 0.05;
              }
              video.play().catch(() => {});
              return;
            } catch {
              // fall through to recovery
            }
          }

          void recoverFromFailureRef.current(activeUrl, { fromTimeout: ctx.reason === 'stall' });
        },
      });
        smartBufferRef.current = engineInstance;
      } catch {
        // Silent fallback if smart buffer engine unavailable
      }
    };

    const attemptAutoPlay = () => {
      if (cancelled) return;
      triggerPlayWithMutedFallback(video);
    };

    const mountAsHls = (targetUrl: string) => {
      if (cancelled || sessionGen !== playbackSessionGenRef.current) return;
      setIsSwitchingMirror(false);
      attachSmartEngine(true);
      try {
        if (Hls.isSupported()) {
          if (hlsRef.current) {
            const oldHls = hlsRef.current;
            hlsRef.current = null;
            try {
              oldHls.destroy();
            } catch {
              // ignore
            }
          }
          const baseHlsConfig = createOptimizedHlsConfig();
          const DefaultHlsLoader = (baseHlsConfig.loader || Hls.DefaultConfig.loader) as typeof Hls.DefaultConfig.loader;

          class AnivoraPlaylistProxyLoader extends DefaultHlsLoader {
            load(context: any, config: any, callbacks: any) {
              const requestUrl = String(context?.url || '');
              const wrappedCallbacks = {
                ...callbacks,
                onSuccess: (response: any, stats: any, ctx: any, networkDetails: any) => {
                  try {
                    if (
                      typeof response?.data === 'string' &&
                      response.data.includes('#EXTM3U') &&
                      requestUrl.includes('/api/stream/late-night/proxy')
                    ) {
                      const parsedProxy = new URL(
                        requestUrl,
                        typeof window !== 'undefined' ? window.location.origin : 'https://anivora.local'
                      );
                      const upstreamBase = parsedProxy.searchParams.get('url') || '';
                      const refParam = parsedProxy.searchParams.get('ref') || '';
                      if (upstreamBase && /^https?:\/\//i.test(upstreamBase)) {
                        const toProxyLine = (rawRef: string): string => {
                          const trimmed = rawRef.trim();
                          if (
                            !trimmed ||
                            trimmed.startsWith('/api/stream/') ||
                            trimmed.startsWith('data:') ||
                            trimmed.startsWith('blob:')
                          ) {
                            return trimmed;
                          }
                          try {
                            const abs = new URL(trimmed, upstreamBase).toString();
                            if (/^https?:\/\//i.test(abs)) {
                              return wrapCompanionCorsProxyUrl(abs, refParam || undefined);
                            }
                          } catch {
                            // ignore invalid URI
                          }
                          return trimmed;
                        };

                        response = {
                          ...response,
                          data: response.data
                            .split(/\r?\n/)
                            .map((line: string) => {
                              const trimmed = line.trim();
                              if (!trimmed) return line;
                              if (trimmed.startsWith('#')) {
                                return line.replace(/URI="([^"]+)"/gi, (_m, uri) => `URI="${toProxyLine(uri)}"`);
                              }
                              return toProxyLine(trimmed);
                            })
                            .join('\n'),
                        };
                      }
                    }
                  } catch {
                    // pass raw response on rewrite failure
                  }
                  callbacks.onSuccess(response, stats, ctx, networkDetails);
                },
              };
              return super.load(context, config, wrappedCallbacks);
            }
          }

          hlsInstance = new Hls({
            ...baseHlsConfig,
            manifestLoadingMaxRetry: 2,
            levelLoadingMaxRetry: 2,
            pLoader: AnivoraPlaylistProxyLoader as any,
          });
          hlsRef.current = hlsInstance;
          detachHlsPrefetch = attachHlsAggressivePrefetch(hlsInstance);
          let hasUpgradedFromFastStart = false;
          hlsInstance.loadSource(targetUrl);
          hlsInstance.attachMedia(video);
          hlsInstance.on(Hls.Events.MANIFEST_PARSED, () => {
            if (!cancelled && sessionGen === playbackSessionGenRef.current) {
              selectPreferredHindiAudioTrack(
                video,
                hlsInstance,
                activeServerSlotIdRef.current === 'server-1' ||
                  isOnlyHindiServerSlotId(activeServerSlotIdRef.current) ||
                  isNarutoPlaybackRef.current
                  ? 'hi'
                  : preferredAudio
              );
              applyQualityToHlsInstance(hlsInstance, selectedQualityState);
              try {
                if (getSavedCaptionsEnabled()) {
                  const subTracks = hlsInstance?.subtitleTracks || [];
                  if (Array.isArray(subTracks) && subTracks.length > 0) {
                    const hiIdx = subTracks.findIndex((st) => {
                      const l = (st.lang || '').toLowerCase();
                      const n = (st.name || '').toLowerCase();
                      return l === 'hi' || l === 'hin' || n.includes('hindi') || n.includes('हिंदी') || n.includes('हिन्दी');
                    });
                    if (hiIdx >= 0 && hlsInstance) {
                      hlsInstance.subtitleTrack = hiIdx;
                    }
                  }
                }
              } catch {
                // ignore
              }
              smartBufferRef.current?.notifyReady();
              attemptAutoPlay();
            }
          });
          hlsInstance.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
            if (!cancelled && sessionGen === playbackSessionGenRef.current) {
              selectPreferredHindiAudioTrack(
                video,
                hlsInstance,
                activeServerSlotIdRef.current === 'server-1' ||
                  isOnlyHindiServerSlotId(activeServerSlotIdRef.current) ||
                  isNarutoPlaybackRef.current
                  ? 'hi'
                  : preferredAudio
              );
            }
          });
          hlsInstance.on(Hls.Events.FRAG_LOADED, () => {
            if (cancelled || sessionGen !== playbackSessionGenRef.current) return;
            // After fast-start opening chunk (level 0) finishes loading, smoothly release ABR or apply user quality
            if (!hasUpgradedFromFastStart && hlsInstance && (hlsInstance.levels?.length || 0) > 1) {
              hasUpgradedFromFastStart = true;
              applyQualityToHlsInstance(hlsInstance, selectedQualityState);
            }
          });
          hlsInstance.on(Hls.Events.FRAG_BUFFERED, () => {
            if (cancelled || sessionGen !== playbackSessionGenRef.current) return;
            const { bufferedAhead } = getBufferedMetrics(video);
            if (bufferedAhead >= 0.25) {
              hasStreamLoadedRef.current = true;
              setHasFirstFrame(true);
              smartBufferRef.current?.notifyReady();
              if (video.paused && !hasEpisodeEnded) {
                attemptAutoPlay();
              }
            }
          });
          hlsInstance.on(Hls.Events.BUFFER_APPENDED, () => {});
          hlsInstance.on(Hls.Events.ERROR, (_event, data) => {
            if (cancelled || sessionGen !== playbackSessionGenRef.current) return;
            if (!data.fatal) {
              // Seamlessly nudge HLS across non-fatal buffer stalls
              if (
                data.details === Hls.ErrorDetails.BUFFER_STALLED_ERROR ||
                data.details === Hls.ErrorDetails.BUFFER_NUDGE_ON_STALL
              ) {
                try {
                  hlsInstance?.startLoad();
                } catch {
                  // ignore
                }
              }
              return;
            }
            const httpStatus = Number(
              (data as any)?.response?.code || (data as any)?.networkDetails?.status || 0
            );
            const isCodecIncompatibleError =
              data.details === Hls.ErrorDetails.MANIFEST_INCOMPATIBLE_CODECS_ERROR;
            const isFatalManifestOrHttpError =
              httpStatus >= 400 ||
              isCodecIncompatibleError ||
              data.details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR ||
              data.details === Hls.ErrorDetails.MANIFEST_LOAD_TIMEOUT ||
              data.details === Hls.ErrorDetails.MANIFEST_PARSING_ERROR ||
              data.details === Hls.ErrorDetails.LEVEL_LOAD_ERROR;

            if (
              !isFatalManifestOrHttpError &&
              data.type === Hls.ErrorTypes.NETWORK_ERROR &&
              hlsNetworkRetriesRef.current < 2
            ) {
              hlsNetworkRetriesRef.current += 1;
              try {
                hlsInstance?.startLoad();
              } catch {
                // ignore
              }
            } else if (
              !isFatalManifestOrHttpError &&
              data.type === Hls.ErrorTypes.MEDIA_ERROR &&
              hlsNetworkRetriesRef.current < 3
            ) {
              hlsNetworkRetriesRef.current += 1;
              try {
                hlsInstance?.recoverMediaError();
              } catch {
                // ignore
              }
            } else {
              try {
                hlsInstance?.destroy();
              } catch {
                // ignore
              }
              if (hlsRef.current === hlsInstance) hlsRef.current = null;
              if (isCompanionHindiMode) {
                if (
                  !isCodecIncompatibleError &&
                  companionWorkerRetryIdx < 2 &&
                  /workers\.dev/i.test(targetUrl)
                ) {
                  teardownActiveMediaElement();
                  initialConnectStartedAtRef.current = Date.now();
                  startupTimedOutRef.current = false;
                  setCompanionWorkerRetryIdx((idx) => idx + 1);
                  setCandidateConnectEpoch((n) => n + 1);
                  return;
                }
                const curTrackId = activeCompanionTrackIdRef.current || companionTracksRef.current[0]?.id;
                if (curTrackId) {
                  failedCompanionTrackIdsRef.current.add(curTrackId);
                }
                const nextTrack = companionTracksRef.current.find(
                  (t) => !failedCompanionTrackIdsRef.current.has(t.id)
                );
                if (nextTrack) {
                  teardownActiveMediaElement();
                  initialConnectStartedAtRef.current = Date.now();
                  startupTimedOutRef.current = false;
                  hasStreamLoadedRef.current = false;
                  hasPlaybackStartedRef.current = false;
                  setHasFirstFrame(false);
                  setIsBuffering(true);
                  setWarmingStatusText('Switching source...');
                  setCompanionWorkerRetryIdx(0);
                  activeCompanionTrackIdRef.current = nextTrack.id;
                  setActiveCompanionTrackId(nextTrack.id);
                  setCandidateConnectEpoch((n) => n + 1);
                  return;
                }
              }
              if (!activeUrl.includes('/api/stream/extract')) {
                void recoverFromDirectStreamFailure(activeUrl);
              } else {
                teardownActiveMediaElement();
                setIsBuffering(false);
                setHasAttemptedAllFallbacks(true);
                setPlaybackError('This title is currently unavailable.');
              }
            }
          });
        } else {
          markSourceSwitching(1400);
          video.src = targetUrl;
          video.load();
          attemptAutoPlay();
        }
      } catch {
        void recoverFromDirectStreamFailure(targetUrl);
      }
    };

    const mountAsDirectMp4 = async (targetUrl: string) => {
      if (cancelled || sessionGen !== playbackSessionGenRef.current) return;
      let cleanUrl = cleanDirectStreamUrl(targetUrl);
      if (!cleanUrl) return;

      if (isDeadCatalogSeedStreamUrl(cleanUrl)) {
        void recoverFromDirectStreamFailure(cleanUrl);
        return;
      }

      if (cancelled || sessionGen !== playbackSessionGenRef.current) return;

      if (isRenderStreamUrl(cleanUrl)) {
        pingRenderKeepAlive(cleanUrl, true);
        const cachedRender = getCachedResolvedRenderStreamUrl(cleanUrl);
        if (cachedRender && /^https?:\/\//i.test(cachedRender)) {
          cleanUrl = cachedRender;
          resolvedRenderPlayableUrlRef.current = cachedRender;
        } else {
          syncResolvingStream(true);
          setWarmingStatusText(null);
          setIsBuffering(true);
          try {
            const res = await resolveRenderPlayableStreamUrl(cleanUrl, {
              signal: mountAbortController.signal,
            });
            const resolvedNext = (res?.resolvedUrl || '').trim();
            if (resolvedNext && /^https?:\/\//i.test(resolvedNext)) {
              cleanUrl = resolvedNext;
              resolvedRenderPlayableUrlRef.current = resolvedNext;
            } else {
              resolvedRenderPlayableUrlRef.current = cleanUrl;
            }
          } catch {
            resolvedRenderPlayableUrlRef.current = cleanUrl;
          } finally {
            syncResolvingStream(false);
          }
          if (cancelled || sessionGen !== playbackSessionGenRef.current) return;
        }
      } else {
        resolvedRenderPlayableUrlRef.current = '';
      }

      setWarmingStatusText(null);
      setIsSwitchingMirror(false);
      attachSmartEngine(false);
      video.preload = 'auto';
      if (!playbackStateRef.current.isMuted) {
        video.muted = false;
        video.volume = Math.min(1, Math.max(0.1, playbackStateRef.current.volume || 1));
      }
      try {
        const attrSrc = (video.getAttribute('src') || '').trim();
        if (attrSrc !== cleanUrl && video.currentSrc !== cleanUrl && video.src !== cleanUrl) {
          markSourceSwitching(1000);
          video.src = cleanUrl;
          video.load();
        } else if (video.error) {
          markSourceSwitching(1000);
          video.src = cleanUrl;
          video.load();
        }
      } catch {
        try {
          markSourceSwitching(1000);
          video.src = cleanUrl;
          video.load();
        } catch {
          // ignore
        }
      }
      if (video.readyState >= 2 && !video.error) {
        hasStreamLoadedRef.current = true;
        selectPreferredHindiAudioTrack(
          video,
          hlsRef.current,
          activeServerSlotIdRef.current === 'server-1' ||
            isOnlyHindiServerSlotId(activeServerSlotIdRef.current) ||
            isNarutoPlaybackRef.current
            ? 'hi'
            : preferredAudio
        );
        setHasFirstFrame(true);
        setShowSlowStreamRetry(false);
        clearLoadingOverlay();
        if (!video.paused && video.currentTime > 0.05) {
          hasPlaybackStartedRef.current = true;
          smartBufferRef.current?.notifyReady();
        }
      }
      attemptAutoPlay();
    };

    if (isHlsStream) {
      mountAsHls(mountTargetUrl);
    } else {
      void mountAsDirectMp4(mountTargetUrl);
    }

    return () => {
      cancelled = true;
      syncResolvingStream(false);
      try {
        clearTimeout(slowWarmupUiTimer);
      } catch {
        // ignore
      }
      try {
        clearInterval(autoWakeRetryTimer);
      } catch {
        // ignore
      }
      if (codecCheckTimerRef.current) {
        clearTimeout(codecCheckTimerRef.current);
        codecCheckTimerRef.current = null;
      }
      if (stallCheckTimerRef.current) {
        clearTimeout(stallCheckTimerRef.current);
        stallCheckTimerRef.current = null;
      }
      setWarmingStatusText(null);
      setShowSlowStreamRetry(false);
      try {
        mountAbortController.abort();
      } catch {
        // ignore abort cleanup
      }
      if (detachHlsPrefetch) {
        const detachFn = detachHlsPrefetch;
        detachHlsPrefetch = null;
        try {
          detachFn();
        } catch {
          // ignore
        }
      }
      if (engineInstance) {
        const eng = engineInstance;
        engineInstance = null;
        try {
          eng.destroy();
        } catch {
          // ignore
        }
      }
      if (smartBufferRef.current) {
        const curEng = smartBufferRef.current;
        smartBufferRef.current = null;
        try {
          curEng.destroy();
        } catch {
          // ignore
        }
      }
      if (hlsInstance) {
        const hls = hlsInstance;
        hlsInstance = null;
        try {
          hls.destroy();
        } catch {
          // ignore
        }
        if (hlsRef.current === hls) hlsRef.current = null;
      }
      try {
        // Pause only; never strip React's newly committed `src` attribute during URL swaps
        video.pause();
      } catch {
        // ignore video cleanup errors
      }
    };
  }, [
    activeUrl,
    effectivePlaybackUrl,
    isCompanionHindiMode,
    isHlsStream,
    isEmbedStream,
    streamReloadNonce,
    videoElementKey,
  ]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.muted = isMuted;
      videoRef.current.volume = isMuted ? 0 : Math.min(1, Math.max(0.1, volume || 1));
    }
  }, [isMuted, volume]);

  const syncCurrentWatchProgress = useCallback(
    (force: boolean = false) => {
      const activeUid = userId || auth.currentUser?.uid || 'guest_local';
      if (!activeUid) return;

      if (!videoRef.current) return;
      const watched = Math.floor(videoRef.current.currentTime || 0);
      const total = Math.floor(videoRef.current.duration || 0);

      if (watched <= 0) return;
      if (!force && Math.abs(watched - lastTrackedSecondRef.current) < 10) return;
      lastTrackedSecondRef.current = watched;
      void trackWatchProgress(
        activeUid,
        safeEpisode?.id || safeAnime.id,
        `${safeAnime.title} — ${safeEpisode.title}`,
        watched,
        total
      );
      void saveWatchHistory(activeUid, {
        animeId: safeAnime.id,
        episodeId: safeEpisode?.id || safeAnime.id,
        progress: watched,
        duration: total,
        title: safeAnime.title,
        poster: safeAnime.posterUrl || safeAnime.bannerUrl || safeEpisode.thumbnailUrl || '',
        seasonNumber: safeEpisode.seasonNumber,
        episodeNumber: safeEpisode.episodeNumber,
        episodeTitle: safeEpisode.title,
        isMovie: !isSeriesMedia(safeAnime, safeEpisode),
      }).then(() => {
        try {
          window.dispatchEvent(new CustomEvent('anivora-watch-history-updated'));
        } catch {
          // ignore
        }
      });
    },
    [
      safeAnime,
      safeEpisode.id,
      safeEpisode.title,
      safeEpisode.seasonNumber,
      safeEpisode.episodeNumber,
      safeEpisode.thumbnailUrl,
      userId,
    ]
  );

  syncWatchProgressRef.current = syncCurrentWatchProgress;

  useEffect(() => {
    lastTrackedSecondRef.current = 0;
    let embedSeconds = 0;
    let embedInitialTimer: ReturnType<typeof setTimeout> | null = null;
    let embedInterval: ReturnType<typeof setInterval> | null = null;
    if (isEmbedStream) {
      const activeUid = userId || auth.currentUser?.uid || 'guest_local';
      const commitEmbedHistory = (secondsWatched: number) => {
        if (!activeUid) return;
        void trackWatchProgress(
          activeUid,
          safeEpisode?.id || safeAnime.id,
          `${safeAnime.title} — ${safeEpisode.title}`,
          secondsWatched,
          1440
        );
        void saveWatchHistory(activeUid, {
          animeId: safeAnime.id,
          episodeId: safeEpisode?.id || safeAnime.id,
          progress: secondsWatched,
          duration: 1440,
          title: safeAnime.title,
          poster: safeAnime.posterUrl || safeAnime.bannerUrl || safeEpisode.thumbnailUrl || '',
          seasonNumber: safeEpisode.seasonNumber,
          episodeNumber: safeEpisode.episodeNumber,
          episodeTitle: safeEpisode.title,
          isMovie: !isSeriesMedia(safeAnime, safeEpisode),
        }).then(() => {
          try {
            window.dispatchEvent(new CustomEvent('anivora-watch-history-updated'));
          } catch {
            // ignore
          }
        });
      };

      embedInitialTimer = setTimeout(() => {
        if (!document.hidden && !isUnmountedRef.current) {
          embedSeconds = Math.max(embedSeconds, 180);
          commitEmbedHistory(embedSeconds);
        }
      }, 3500);

      embedInterval = setInterval(() => {
        if (document.hidden || isUnmountedRef.current) return;
        embedSeconds = Math.min(1380, Math.max(180, embedSeconds) + 60);
        commitEmbedHistory(embedSeconds);
      }, 60000);
    }

    return () => {
      if (embedInitialTimer) clearTimeout(embedInitialTimer);
      if (embedInterval) clearInterval(embedInterval);
      syncCurrentWatchProgress(true);
    };
  }, [
    safeEpisode?.id,
    isEmbedStream,
    safeAnime.id,
    safeAnime.title,
    safeAnime.posterUrl,
    safeAnime.bannerUrl,
    safeAnime.type,
    safeEpisode.title,
    safeEpisode.seasonNumber,
    safeEpisode.episodeNumber,
    safeEpisode.thumbnailUrl,
    userId,
    syncCurrentWatchProgress,
  ]);

  const handleTimeUpdate = (forceCommit: boolean = false) => {
    const el = videoRef.current;
    if (!el) return;
    const cur = el.currentTime;
    const dur = el.duration || 0;
    const nowMs = Date.now();

    if (cur > 0 && !firstFrameCommittedRef.current) {
      firstFrameCommittedRef.current = true;
      hasStreamLoadedRef.current = true;
      setHasFirstFrame(true);
      setShowSlowStreamRetry(false);
      clearLoadingOverlay();
    }
    smartBufferRef.current?.notifyProgress();

    if (cur > 0 && !el.paused) {
      hasPlaybackStartedRef.current = true;
      if (autoMutedPlaybackRef.current && !autoUnmuteAttemptedRef.current && !userExplicitlyMutedRef.current) {
        attemptImmediateUnmute(el);
      }
    }
    syncCurrentWatchProgress(false);

    const hudSyncIntervalMs = dur > 25 && dur - cur <= 25 ? 1000 : 5000;
    if (forceCommit || nowMs - lastHudSyncMsRef.current >= hudSyncIntervalMs) {
      lastHudSyncMsRef.current = nowMs;
      setCurrentTime(cur);
      setDuration((prev) => (Math.abs(prev - dur) > 0.25 ? dur : prev));
    }

    const { nextEp, nextEpStreamUrl } = nextEpisodeMetaRef.current;
    if (nextEpStreamUrl && dur > 25) {
      const progressRatio = cur / dur;
      const prefetchKey = `${safeEpisode.id}->${nextEp?.id || nextEpStreamUrl}`;
      if (progressRatio >= 0.7 || dur - cur <= 90) {
        if (prefetchedNextEpisodeKeyRef.current !== prefetchKey) {
          prefetchedNextEpisodeKeyRef.current = prefetchKey;
          prewarmNextEpisodeFirstSegment(nextEpStreamUrl);
        }
      } else if (progressRatio >= 0.45 && prewarmedNextEpisodeKeyRef.current !== prefetchKey) {
        prewarmedNextEpisodeKeyRef.current = prefetchKey;
        prewarmStreamUrl(nextEpStreamUrl);
      }
    }
    const remaining = dur > 0 ? dur - cur : Infinity;
    if (dur > 25 && remaining <= 20 && nextEp && autoPlayNext && autoNextCountdown === null && !episodeEndDismissed) {
      setAutoNextCountdown(Math.max(1, Math.min(20, Math.ceil(remaining))));
    } else if (remaining > 25 && autoNextCountdown !== null) {
      setAutoNextCountdown(null);
    }
  };

  useEffect(() => {
    if (!autoPlayNext || autoNextCountdown === null) return;
    if (autoNextCountdown <= 0) {
      const nextEp = nextEpisodeMetaRef.current.nextEp;
      if (nextEp) {
        setAutoNextCountdown(null);
        setHasEpisodeEnded(false);
        setEpisodeEndDismissed(false);
        onSelectEpisode(nextEp);
      }
      return;
    }
    const timer = setTimeout(() => {
      setAutoNextCountdown((prev) => (prev !== null ? prev - 1 : null));
    }, 1000);
    return () => clearTimeout(timer);
  }, [autoPlayNext, autoNextCountdown, episodes, safeEpisode.id, safeEpisode?.seasonNumber, safeEpisode?.episodeNumber, onSelectEpisode]);

  const showToast = useCallback((message: string) => {
    setPlayerNotice(message);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => {
      setPlayerNotice(null);
    }, 2400);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const handleSelectEmbedServer = useCallback(
    (
      server: EmbedServerOption,
      audioOverride?: 'hi' | 'en',
      opts?: { fromCycle?: boolean }
    ) => {
      if (startupDeadlineTimerRef.current) {
        clearTimeout(startupDeadlineTimerRef.current);
        startupDeadlineTimerRef.current = null;
      }
      if (autoRetryTimerRef.current) {
        clearTimeout(autoRetryTimerRef.current);
        autoRetryTimerRef.current = null;
      }
      setShowServerMenu(false);
      setShowCompanionSourceMenu(false);
      setShowMultiLangMenu(false);
      infiniteRecoveryCycleRef.current = 0;

      const resolvedSlotId: ServerSlotId = normalizeVideoServerSlotId(server.id || server.label);
      const resolvedSlotLabel = getServerSlotLabel(resolvedSlotId);

      const isOnlyHindiSlot = Boolean(server.onlyHindi) || isOnlyHindiServerSlotId(resolvedSlotId);
      const rawAudio = isOnlyHindiSlot
        ? 'hi'
        : audioOverride ||
          (server.id === 'hindi'
            ? 'hi'
            : server.id === 'english'
              ? 'en'
              : prefAudioState || 'hi');
      const effectiveAudio = isOnlyHindiSlot ? 'hi' : rawAudio === 'en' ? 'en' : 'hi';
      if (!isOnlyHindiSlot && (audioOverride || server.id === 'hindi' || server.id === 'english')) {
        savePlaybackPreferences({ audio: effectiveAudio });
        setPrefAudioState(effectiveAudio);
        setPreferredAudio(effectiveAudio === 'hi' ? 'Hindi Dub' : 'English Dub');
      }

      // When switching audio directly inside a Server row, resolve any language-specific stream URL for that slot
      let rawCandidateUrl = server.url;
      if ((audioOverride || isOnlyHindiSlot) && !isBiggBossItem(safeAnime)) {
        const activeTmdb = Number(resolvedTmdbIdState || safeAnime?.tmdbId) || 0;
        const cleanTitle = cleanDisplayTitle(safeAnime?.title || safeEpisode?.title || '');
        const adminOv = findAdminTitleStreamOverride({
          tmdbId: activeTmdb,
          title: cleanTitle,
          videoId: perVideoStorageId,
        });
        if (adminOv && (resolvedSlotId === 'server-1' || resolvedSlotId === 'server-2')) {
          const ovUrl =
            resolvedSlotId === 'server-2'
              ? adminOv.server2HiUrl || adminOv.server1HiUrl || adminOv.server2EnUrl
              : effectiveAudio === 'en'
                ? adminOv.server1EnUrl || adminOv.server1HiUrl
                : adminOv.server1HiUrl || adminOv.server1EnUrl;
          const normOv = normalizeDirectVideoUrl(ovUrl) || (isSafeExternalEmbedUrl(ovUrl) ? ovUrl : '');
          if (normOv) rawCandidateUrl = normOv;
        } else if (audioOverride) {
          const srvList =
            Array.isArray(safeEpisode?.servers) && safeEpisode.servers.length > 0
              ? safeEpisode.servers
              : Array.isArray(safeAnime?.servers)
                ? safeAnime.servers
                : [];
          const langHit = srvList.find((s) => {
            const hint = `${s?.language || ''} ${s?.name || ''} ${s?.url || ''}`;
            return effectiveAudio === 'en'
              ? isEnglishAudioHint(hint) && !isHindiAudioHint(hint)
              : isHindiAudioHint(hint);
          });
            const normLangHit = langHit?.url ? normalizeDirectVideoUrl(langHit.url) : '';
            if (normLangHit) {
              rawCandidateUrl = normLangHit;
            } else {
              const updatedCat = buildEmbedServerCatalog(
                activeTmdb,
                isSeriesMedia(safeAnime, safeEpisode),
                Math.max(1, Number(safeEpisode?.seasonNumber) || 1),
                Math.max(1, Number(safeEpisode?.episodeNumber) || 1),
                {
                  videoId: perVideoStorageId,
                  isAnime: isAnimeContent,
                  anilistId: resolvedAnilistIdState || safeAnime?.anilistId,
                  malId: resolvedMalIdState || safeAnime?.malId,
                  audioPref: effectiveAudio,
                  subPref: prefSubState || 'hi',
                  captionsOn: captionsEnabled,
                  qualityPref: selectedQualityState,
                  title: cleanTitle,
                }
              );
              const matchedSlot = updatedCat.find((c) => c.id === resolvedSlotId);
              if (matchedSlot?.url) rawCandidateUrl = matchedSlot.url;
            }
        }
      }

      const targetUrl =
        isDirectMediaFileTemplate(rawCandidateUrl) ||
        isSensitiveSignedDirectUrl(rawCandidateUrl) ||
        isDirectMediaStreamUrl(rawCandidateUrl)
          ? cleanDirectStreamUrl(rawCandidateUrl)
          : applyLanguageParamsToEmbedUrl(
              rawCandidateUrl,
              effectiveAudio,
              prefSubState || 'hi',
              captionsEnabled
            );

      const previousCleanUrl = cleanDirectStreamUrl(activeUrlRef.current || '');
      const targetCleanNormalized = cleanDirectStreamUrl(targetUrl);
      const isSameDirectUrlAlreadyReady = Boolean(
        audioOverride &&
          resolvedSlotId === activeServerSlotIdRef.current &&
          targetCleanNormalized &&
          targetCleanNormalized === previousCleanUrl &&
          !isSafeExternalEmbedUrl(targetUrl) &&
          videoRef.current &&
          videoRef.current.readyState >= 2 &&
          !videoRef.current.error
      );
      if (isSameDirectUrlAlreadyReady) {
        selectPreferredHindiAudioTrack(videoRef.current, hlsRef.current, effectiveAudio);
        saveLastWorkingServerSlotId(resolvedSlotId);
        saveWorkingServerForVideo(perVideoStorageId, {
          slotId: resolvedSlotId,
          slotKey: extractServerMatchKey(targetUrl),
          host: server.host || extractCleanHostname(targetUrl),
          url: targetUrl,
          audioLang: effectiveAudio,
          quality: selectedQualityState,
        });
        showToast(
          `Audio: ${effectiveAudio === 'hi' ? 'Hindi (HI)' : 'English (EN)'}`
        );
        return;
      }

      teardownActiveMediaElement();
      clearUrlFailureCooldown(targetUrl);
      clearEmbedHostCooldown(targetUrl);
      clearServerSlotSessionHealthy(targetUrl);
      failedCandidateUrlsRef.current.clear();
      embedUnavailableKeysRef.current.clear();
      initialConnectStartedAtRef.current = Date.now();
      userPinnedServerUrlRef.current = opts?.fromCycle ? '' : targetUrl;
      externalEmbedLoadedUrlRef.current = '';
      externalEmbedVerifiedMsgUrlRef.current = '';
      userInteractedWithEmbedRef.current = false;
      isAdvancingFallbackRef.current = false;
      startupTimedOutRef.current = false;
      startupGraceExtendedRef.current = false;
      hasStreamLoadedRef.current = false;
      hasPlaybackStartedRef.current = false;
      firstFrameCommittedRef.current = false;
      activeUrlRef.current = targetUrl;
      activeServerSlotIdRef.current = resolvedSlotId;
      setActiveServerSlotId(resolvedSlotId);
      saveLastWorkingServerSlotId(resolvedSlotId);
      const selectedHost = server.host || extractCleanHostname(targetUrl);
      if (selectedHost && isSafeExternalEmbedUrl(targetUrl) && !opts?.fromCycle) {
        setPinnedEmbedHost(selectedHost);
      }
      saveWorkingServerForVideo(perVideoStorageId, {
        slotId: resolvedSlotId,
        slotKey: extractServerMatchKey(targetUrl),
        host: selectedHost,
        url: targetUrl,
        audioLang: effectiveAudio,
        quality: selectedQualityState,
      });

      markSourceSwitching(1000);
      setHasFirstFrame(false);
      setHasAttemptedAllFallbacks(false);
      setIsSwitchingMirror(false);
      setPlaybackError(null);
      setIsBuffering(false);
      setWarmingStatusText(null);
      setActivePlayerMode('native');
      setActiveUrl(targetUrl);
      setVideoElementKey((k) => k + 1);
      setStreamReloadNonce((n) => n + 1);
      setCandidateConnectEpoch((n) => n + 1);
      showToast(
        isOnlyHindiSlot
          ? `Switched to ${resolvedSlotLabel} · Only Hindi`
          : audioOverride || server.id === 'hindi' || server.id === 'english'
            ? `Audio: ${effectiveAudio === 'hi' ? 'Hindi (HI)' : 'English (EN)'} · ${resolvedSlotLabel}`
            : `Switched to ${resolvedSlotLabel} · ${effectiveAudio === 'hi' ? 'HI' : 'EN'}`
      );
    },
    [
      captionsEnabled,
      embedServerOptions.length,
      isAnimeContent,
      markSourceSwitching,
      mediaServerBucket,
      perVideoStorageId,
      prefAudioState,
      prefSubState,
      resolvedAnilistIdState,
      resolvedMalIdState,
      resolvedTmdbIdState,
      safeAnime,
      safeEpisode?.episodeNumber,
      safeEpisode?.seasonNumber,
      safeEpisode?.servers,
      safeEpisode?.title,
      selectedQualityState,
      setPreferredAudio,
      showToast,
      teardownActiveMediaElement,
    ]
  );

  const directFallbackAttemptedRef = useRef<string>('');
  const gdriveFallbackIndexRef = useRef<number>(0);
  const externalFallbackStepRef = useRef<number>(0);
  const gdriveActiveBlobUrlRef = useRef<string | null>(null);
  const blobFetchAbortRef = useRef<AbortController | null>(null);
  const infiniteRecoveryCycleRef = useRef<number>(0);
  const hasStreamLoadedRef = useRef<boolean>(false);
  const silentRetryCountMapRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    const epSeason = Math.max(1, Number(safeEpisode?.seasonNumber) || 1);
    const epNumber = Math.max(1, Number(safeEpisode?.episodeNumber) || 1);
    const nextMediaKey = `${safeAnime.id}:${safeEpisode?.id || ''}:s${epSeason}e${epNumber}`;
    const isMediaSwitch = Boolean(prevMediaKeyRef.current && prevMediaKeyRef.current !== nextMediaKey);
    prevMediaKeyRef.current = nextMediaKey;

    if (isMediaSwitch) {
      activeUrlRef.current = '';
      setActiveUrl('');
      setResolvedDynamicServerSlots([]);
      latestResolvedTmdbIdRef.current = extractExplicitTmdbIdFromRecord(safeAnime, safeEpisode);
    }

    directFallbackAttemptedRef.current = '';
    gdriveFallbackIndexRef.current = 0;
    externalFallbackStepRef.current = 0;
    infiniteRecoveryCycleRef.current = 0;
    hasStreamLoadedRef.current = false;
    firstFrameCommittedRef.current = false;
    prewarmedNextEpisodeKeyRef.current = '';
    failedCandidateUrlsRef.current.clear();
    embedUnavailableKeysRef.current.clear();
    silentRetryCountMapRef.current.clear();
    isAdvancingFallbackRef.current = false;
    startupGraceExtendedRef.current = false;
    resolvedRenderPlayableUrlRef.current = '';
    // Restore saved Continue Watching timestamp (if >= 5s and not already finished)
    let savedResumeSec: number | null = null;
    try {
      const resumeUid = userId || auth.currentUser?.uid || 'guest_local';
      const rawHist = localStorage.getItem(`anivora_history_${resumeUid}`);
      if (rawHist) {
        const list = JSON.parse(rawHist);
        if (Array.isArray(list)) {
          const matched = list.find(
            (h: any) =>
              h &&
              String(h.animeId) === String(safeAnime.id) &&
              String(h.episodeId) === String(safeEpisode?.id || safeAnime.id)
          );
          const prog = Number(matched?.progress || 0);
          const dur = Number(matched?.duration || 0);
          if (prog >= 5 && (dur <= 0 || prog < dur - 12)) {
            savedResumeSec = prog;
          }
        }
      }
    } catch {
      // ignore storage read errors
    }
    pendingResumeTimeRef.current = savedResumeSec;
    companionTracksRef.current = [];
    activeCompanionTrackIdRef.current = '';
    failedCompanionTrackIdsRef.current.clear();
    setCompanionTracks([]);
    setActiveCompanionTrackId('');
    setCompanionWorkerRetryIdx(0);
    setCurrentTime(0);
    setDuration(0);
    setHasFirstFrame(false);
    setIsBuffering(false);
    setWarmingStatusText(null);
    setPlaybackError(null);
    setHasAttemptedAllFallbacks(false);
    setIsSwitchingMirror(false);

    if (autoRetryTimerRef.current) {
      clearTimeout(autoRetryTimerRef.current);
      autoRetryTimerRef.current = null;
    }
    if (blobFetchAbortRef.current) {
      blobFetchAbortRef.current.abort();
      blobFetchAbortRef.current = null;
    }
    if (gdriveActiveBlobUrlRef.current) {
      URL.revokeObjectURL(gdriveActiveBlobUrlRef.current);
      gdriveActiveBlobUrlRef.current = null;
    }
    if (isMediaSwitch) {
      // Unmount stale <video> DOM node cleanly whenever user opens a new title or episode
      setVideoElementKey((k) => k + 1);
    }
  }, [
    safeAnime.id,
    safeAnime.tmdbId,
    safeEpisode?.id,
    safeEpisode?.seasonNumber,
    safeEpisode?.episodeNumber,
    (safeEpisode as any)?.resolvedTmdbId,
  ]);

  // Keep the PlayAPI iframe in sync with the current episode and DUB/SUB choice while Server 2 is active
  const lastPlayApiUrlRef = useRef<string>('');
  useEffect(() => {
    const playApiOpt = embedServerOptions.find((o) => /anime\.playapi\.cyou/i.test(o.url || ''));
    if (!playApiOpt) return;
    if (playApiOpt.id !== activeServerSlotIdRef.current) {
      lastPlayApiUrlRef.current = playApiOpt.url || '';
      return;
    }
    if ((playApiOpt.url || '') !== lastPlayApiUrlRef.current) {
      lastPlayApiUrlRef.current = playApiOpt.url || '';
      handleSelectEmbedServer(playApiOpt);
    }
  }, [embedServerOptions, handleSelectEmbedServer]);

  useEffect(() => {
    return () => {
      if (autoRetryTimerRef.current) {
        clearTimeout(autoRetryTimerRef.current);
        autoRetryTimerRef.current = null;
      }
      if (blobFetchAbortRef.current) {
        blobFetchAbortRef.current.abort();
        blobFetchAbortRef.current = null;
      }
      if (gdriveActiveBlobUrlRef.current) {
        URL.revokeObjectURL(gdriveActiveBlobUrlRef.current);
        gdriveActiveBlobUrlRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    initialConnectStartedAtRef.current = Date.now();
    startupTimedOutRef.current = false;
    startupGraceExtendedRef.current = false;
    failedCandidateUrlsRef.current.clear();
    silentRetryCountMapRef.current.clear();
    isAdvancingFallbackRef.current = false;
    setHasAttemptedAllFallbacks(false);
    setIsSwitchingMirror(false);
    if (startupDeadlineTimerRef.current) {
      clearTimeout(startupDeadlineTimerRef.current);
      startupDeadlineTimerRef.current = null;
    }
  }, [safeAnime.id, safeEpisode?.id, manualRetryNonce]);

  useEffect(() => {
    if (startupDeadlineTimerRef.current) {
      clearTimeout(startupDeadlineTimerRef.current);
      startupDeadlineTimerRef.current = null;
    }
    const shouldSkipDeadline =
      !hasValidAnime ||
      isClosing ||
      !activeUrl ||
      !activeUrl.trim() ||
      (isCompanionHindiMode && (isCompanionLoading || !effectivePlaybackUrl)) ||
      isCompanionLoading ||
      isResolvingStreamRef.current ||
      isResolvingStream ||
      isAdvancingFallbackRef.current ||
      isEmbedStream ||
      isYouTubeStream ||
      hasFirstFrame ||
      hasStreamLoadedRef.current ||
      Boolean(playbackError);
    if (shouldSkipDeadline) {
      return;
    }

    const candidate = (activeUrl || '').trim();
    const candidateNormKey = normalizeCandidateKey(candidate);
    const hasDistinctBackupServer =
      embedServerOptions.some((opt) => {
        const optKey = normalizeCandidateKey(opt.url);
        return Boolean(optKey) && optKey !== candidateNormKey && !failedCandidateUrlsRef.current.has(optKey);
      }) ||
      nativeCandidates.some((c) => {
        const cKey = normalizeCandidateKey(c.url);
        return Boolean(cKey) && cKey !== candidateNormKey && c.status !== 'failed' && !failedCandidateUrlsRef.current.has(cKey);
      });
    // Allow a clean 7.5-8.5 second startup window before failing over to the next server
    const candidateBudgetMs = hasDistinctBackupServer ? 7500 : 8500;
    const elapsed = Date.now() - initialConnectStartedAtRef.current;
    const remainingMs = Math.max(1200, candidateBudgetMs - elapsed);

    startupDeadlineTimerRef.current = setTimeout(() => {
      startupDeadlineTimerRef.current = null;
      if (isUnmountedRef.current || hasStreamLoadedRef.current) return;
      if (isResolvingStreamRef.current) return;

      const vid = videoRef.current;
      if (vid && vid.readyState >= 2 && !vid.error) {
        hasStreamLoadedRef.current = true;
        startupTimedOutRef.current = false;
        setHasFirstFrame(true);
        clearLoadingOverlay();
        if (vid.paused && !vid.ended) {
          triggerPlayWithMutedFallback(vid);
        }
        return;
      }

      void recoverFromFailureRef.current(candidate, { fromTimeout: true });
    }, remainingMs);

    return () => {
      if (startupDeadlineTimerRef.current) {
        clearTimeout(startupDeadlineTimerRef.current);
        startupDeadlineTimerRef.current = null;
      }
    };
  }, [
    hasValidAnime,
    isClosing,
    isCompanionHindiMode,
    isCompanionLoading,
    effectivePlaybackUrl,
    isResolvingStream,
    isEmbedStream,
    isYouTubeStream,
    hasFirstFrame,
    playbackError,
    activeUrl,
    manualRetryNonce,
    candidateConnectEpoch,
    clearLoadingOverlay,
    triggerPlayWithMutedFallback,
  ]);

  // Bounded frame-0 startup guard for direct/HLS <video>: recovers if metadata arrives but playback freezes before frame 1
  useEffect(() => {
    if (
      !hasValidAnime ||
      isClosing ||
      !activeUrl ||
      !activeUrl.trim() ||
      (isCompanionHindiMode && (isCompanionLoading || !effectivePlaybackUrl)) ||
      isCompanionLoading ||
      isResolvingStreamRef.current ||
      isResolvingStream ||
      isAdvancingFallbackRef.current ||
      isEmbedStream ||
      isYouTubeStream ||
      Boolean(playbackError)
    ) {
      return;
    }

    const candidate = cleanDirectStreamUrl(activeUrl);
    if (!candidate) return;
    const candidateNormKey = normalizeCandidateKey(candidate);
    const hasDistinctBackupServer =
      embedServerOptionsRef.current.some((opt) => {
        const optKey = normalizeCandidateKey(opt.url);
        return Boolean(optKey) && optKey !== candidateNormKey && !failedCandidateUrlsRef.current.has(optKey);
      }) ||
      nativeCandidatesRef.current.some((c) => {
        const cKey = normalizeCandidateKey(c.url);
        return Boolean(cKey) && cKey !== candidateNormKey && c.status !== 'failed' && !failedCandidateUrlsRef.current.has(cKey);
      });
    if (!hasDistinctBackupServer) return;

    const frameZeroGuardTimer = window.setTimeout(() => {
      if (
        isUnmountedRef.current ||
        isClosing ||
        hasPlaybackStartedRef.current ||
        isResolvingStreamRef.current ||
        isAdvancingFallbackRef.current ||
        cleanDirectStreamUrl(activeUrlRef.current) !== candidate
      ) {
        return;
      }
      const vid = videoRef.current;
      if (!vid) return;
      if (vid.currentTime > 0.08 && !vid.paused && vid.readyState >= 2 && !vid.error) {
        hasPlaybackStartedRef.current = true;
        return;
      }
      const stuckAtZero =
        Boolean(vid.error) ||
        vid.readyState < 2 ||
        (!vid.paused && Number(vid.currentTime || 0) <= 0.05 && vid.readyState < 3);
      if (stuckAtZero) {
        void recoverFromFailureRef.current(candidate, { fromTimeout: true });
      }
    }, 7500);

    return () => window.clearTimeout(frameZeroGuardTimer);
  }, [
    hasValidAnime,
    isClosing,
    activeUrl,
    isCompanionHindiMode,
    isCompanionLoading,
    effectivePlaybackUrl,
    isResolvingStream,
    isEmbedStream,
    isYouTubeStream,
    playbackError,
    candidateConnectEpoch,
    manualRetryNonce,
  ]);

  const recoverFromDirectStreamFailure = useCallback(
    async (failedUrl: string, opts?: { fromTimeout?: boolean; fromCodecUnsupported?: boolean; manual?: boolean }) => {
      if (isUnmountedRef.current) {
        setIsBuffering(false);
        setIsSwitchingMirror(false);
        setWarmingStatusText(null);
        return;
      }
      // Automatic server fallback/auto-switching is disabled: stay on the selected/initial embed server
      // unless explicitly triggered manually by the user via the top server switch arrow button.
      // Only if a legacy direct <video> file fails before any embed server has loaded, hand off ONCE to Server #1.
      if (!opts?.manual) {
        const failedIsEmbedServer = isSafeExternalEmbedUrl(failedUrl || activeUrlRef.current || '');
        if (!failedIsEmbedServer && !isBiggBossItem(safeAnime)) {
          const primaryServer1 = embedServerOptionsRef.current[0];
          const s1Url = cleanDirectStreamUrl(primaryServer1?.url || '');
          const curClean = cleanDirectStreamUrl(activeUrlRef.current || '');
          if (s1Url && s1Url !== curClean && !failedCandidateUrlsRef.current.has(s1Url.toLowerCase())) {
            teardownActiveMediaElement();
            syncResolvingStream(false);
            initialConnectStartedAtRef.current = Date.now();
            startupTimedOutRef.current = false;
            hasStreamLoadedRef.current = false;
            hasPlaybackStartedRef.current = false;
            activeUrlRef.current = primaryServer1.url;
            activeServerSlotIdRef.current = 'server-1';
            setActiveServerSlotId('server-1');
            setActivePlayerMode('native');
            setActiveUrl(primaryServer1.url);
            setPlaybackError(null);
            setHasAttemptedAllFallbacks(false);
            setIsSwitchingMirror(false);
            setHasFirstFrame(true);
            setIsBuffering(false);
            setWarmingStatusText(null);
            setStreamReloadNonce((n) => n + 1);
            setCandidateConnectEpoch((n) => n + 1);
            return;
          }
        }
        setIsBuffering(false);
        setIsSwitchingMirror(false);
        setWarmingStatusText(null);
        return;
      }
      if (isAdvancingFallbackRef.current) {
        return;
      }
      isAdvancingFallbackRef.current = true;
      startupTimedOutRef.current = false;
      setIsSwitchingMirror(false);
      setHasAttemptedAllFallbacks(false);
      setPlaybackError(null);

      try {
        if (
          videoRef.current &&
          Number.isFinite(videoRef.current.currentTime) &&
          videoRef.current.currentTime > 1
        ) {
          pendingResumeTimeRef.current = videoRef.current.currentTime;
        }
        pendingResumePlayRef.current = true;
        if (autoRetryTimerRef.current) {
          clearTimeout(autoRetryTimerRef.current);
          autoRetryTimerRef.current = null;
        }

        const markFailed = (u?: string) => {
          const trimmed = (u || '').trim();
          if (!trimmed) return;
          failedCandidateUrlsRef.current.add(trimmed.toLowerCase());
          const norm = normalizeCandidateKey(trimmed);
          if (norm) failedCandidateUrlsRef.current.add(norm);
          if (isSafeExternalEmbedUrl(trimmed)) {
            const srvKey = extractServerMatchKey(trimmed);
            if (srvKey) failedCandidateUrlsRef.current.add(`srv::${srvKey}`);
          }
        };
        const isAlreadyFailed = (u?: string) => {
          const trimmed = (u || '').trim();
          if (!trimmed) return true;
          if (/(?:vidsrc\.cc|onrender\.com)/i.test(trimmed)) return true;
          if (failedCandidateUrlsRef.current.has(trimmed.toLowerCase())) return true;
          const norm = normalizeCandidateKey(trimmed);
          if (norm && failedCandidateUrlsRef.current.has(norm)) return true;
          if (isSafeExternalEmbedUrl(trimmed)) {
            const srvKey = extractServerMatchKey(trimmed);
            if (srvKey && failedCandidateUrlsRef.current.has(`srv::${srvKey}`)) return true;
          }
          return false;
        };

        const rawCandidate = cleanDirectStreamUrl(failedUrl || activeUrlRef.current);
        const rawCandidateKey = normalizeCandidateKey(rawCandidate) || rawCandidate.toLowerCase();
        const isRenderCandidate = isRenderStreamUrl(rawCandidate);

        // If currently in Companion Multi-Source Hindi mode and additional tracks exist, advance to next untried track first
        if (isCompanionMultiHindiUrl(activeUrlRef.current) || isCompanionMultiHindiUrl(failedUrl)) {
          const curTrackId = activeCompanionTrackIdRef.current || companionTracksRef.current[0]?.id;
          if (curTrackId) {
            failedCompanionTrackIdsRef.current.add(curTrackId);
          }
          const nextCompanionTrack = companionTracksRef.current.find(
            (t) => !failedCompanionTrackIdsRef.current.has(t.id)
          );
          if (nextCompanionTrack) {
            teardownActiveMediaElement();
            initialConnectStartedAtRef.current = Date.now();
            startupTimedOutRef.current = false;
            hasStreamLoadedRef.current = false;
            hasPlaybackStartedRef.current = false;
            setHasFirstFrame(false);
            setIsBuffering(true);
            setWarmingStatusText('Switching source...');
            setCompanionWorkerRetryIdx(0);
            activeCompanionTrackIdRef.current = nextCompanionTrack.id;
            setActiveCompanionTrackId(nextCompanionTrack.id);
            setCandidateConnectEpoch((n) => n + 1);
            return;
          }
          // All companion tracks exhausted or empty for this title — mark all companion slots failed so we advance to next source
          embedServerOptions.forEach((srv) => {
            if (isCompanionMultiHindiUrl(srv.url)) {
              markFailed(srv.url);
            }
          });
        }

        // Mark the failed URL locally for this playback attempt; only mark sessionStorage unhealthy if another distinct server exists
        markFailed(failedUrl);
        clearWorkingServerForVideo(perVideoStorageId, failedUrl);
        const hasDistinctAlternateForSession = embedServerOptions.some((opt) => {
          const optKey = normalizeCandidateKey(opt.url);
          return Boolean(optKey) && optKey !== rawCandidateKey && !isAlreadyFailed(opt.url);
        });
        const isProtectedPrimaryFailure =
          /(?:^|\.)(?:vidrift\.in|vidnest\.fun|viduki\.net|vidrock\.net|vidprime\.top)$/i.test(
            extractCleanHostname(failedUrl || '')
          );
        if (
          opts?.fromTimeout &&
          failedUrl &&
          !isProtectedPrimaryFailure &&
          !isCompanionMultiHindiUrl(failedUrl) &&
          (isSafeExternalEmbedUrl(failedUrl) || hasDistinctAlternateForSession)
        ) {
          markServerSlotSessionUnhealthy(failedUrl, {
            markHostDown: false,
            bucket: mediaServerBucket,
          });
        }
        if (activeUrlRef.current && activeUrlRef.current !== failedUrl) {
          markFailed(activeUrlRef.current);
        }

        const switchToNextCandidate = (nextUrl: string, statusText: string | null = null) => {
          teardownActiveMediaElement();
          syncResolvingStream(false);
          setIsAutoResolvingServers(false);
          initialConnectStartedAtRef.current = Date.now();
          startupTimedOutRef.current = false;
          startupGraceExtendedRef.current = false;
          hasStreamLoadedRef.current = false;
          hasPlaybackStartedRef.current = false;
          autoUnmuteAttemptedRef.current = false;
          activeUrlRef.current = nextUrl;
          markSourceSwitching(1200);
          setHasFirstFrame(false);
          setIsSwitchingMirror(true);
          setHasAttemptedAllFallbacks(false);
          setPlaybackError(null);
          setIsBuffering(false);
          setWarmingStatusText(statusText);
          setActiveUrl(nextUrl);
          setStreamReloadNonce((n) => n + 1);
          setCandidateConnectEpoch((n) => n + 1);
        };

        const finalizeStreamUnavailable = () => {
          startupTimedOutRef.current = true;
          clearSourceSwitching();
          syncResolvingStream(false);
          setIsAutoResolvingServers(false);
          setIsSwitchingMirror(false);
          if (startupDeadlineTimerRef.current) {
            clearTimeout(startupDeadlineTimerRef.current);
            startupDeadlineTimerRef.current = null;
          }
          if (autoRetryTimerRef.current) {
            clearTimeout(autoRetryTimerRef.current);
            autoRetryTimerRef.current = null;
          }
          if (streamResolveAbortRef.current) {
            try {
              streamResolveAbortRef.current.abort();
            } catch {
              // ignore
            }
          }
          teardownActiveMediaElement();
          try {
            (window as unknown as { AniVoraNative?: { setKeepScreenOn?: (enabled: boolean) => void } })
              ?.AniVoraNative?.setKeepScreenOn?.(false);
          } catch {
            // ignore
          }

          activeUrlRef.current = '';
          setActiveUrl('');
          setIsPlaying(false);
          setHasFirstFrame(false);
          setIsBuffering(false);
          setWarmingStatusText(null);
          setShowSlowStreamRetry(false);
          setHasAttemptedAllFallbacks(true);
          setPlaybackError('This title is currently unavailable.');
        };

        // Guard total fallback cycles across all 5 fast servers per title/episode to avoid infinite loops
        infiniteRecoveryCycleRef.current += 1;
        if (infiniteRecoveryCycleRef.current > 8) {
          finalizeStreamUnavailable();
          return;
        }

        // 0. Direct Google Drive CDN Fallback Handler (sequential untried direct strategies; excludes raw preview iframe to prevent grey box)
        const gdrive =
          parseGoogleDriveVideoLink(failedUrl) ||
          parseGoogleDriveVideoLink(activeUrlRef.current) ||
          parseGoogleDriveVideoLink(safeEpisode?.videoUrl) ||
          parseGoogleDriveVideoLink(safeAnime?.videoUrl);

        if (gdrive) {
          const strategies = [
            `https://docs.google.com/uc?export=download&id=${encodeURIComponent(gdrive.fileId)}&confirm=t`,
            `https://drive.usercontent.google.com/download?id=${encodeURIComponent(gdrive.fileId)}&export=download&authuser=0&confirm=t`,
            `https://drive.google.com/uc?export=download&id=${encodeURIComponent(gdrive.fileId)}&confirm=t`,
          ];
          const nextStrategy = strategies.find((candidate) => !isAlreadyFailed(candidate));
          if (nextStrategy) {
            switchToNextCandidate(nextStrategy);
            return;
          }
        }

        // 1. MEGA Cloud Stream refresh (at most once per MEGA file)
        const megaInfo =
          parseMegaVideoLink(failedUrl) ||
          parseMegaVideoLink(activeUrlRef.current) ||
          parseMegaVideoLink(safeEpisode?.videoUrl) ||
          parseMegaVideoLink(safeAnime?.videoUrl);
        if (megaInfo) {
          const megaRefreshKey = `mega-refreshed:${megaInfo.proxyStreamUrl.toLowerCase()}`;
          if (!failedCandidateUrlsRef.current.has(megaRefreshKey)) {
            failedCandidateUrlsRef.current.add(megaRefreshKey);
            try {
              const resolveResp = await fetch(`${megaInfo.resolveApiUrl}&force=1`);
              const resolveData = await resolveResp.json().catch(() => null);
              if (resolveResp.ok && resolveData && !resolveData.error) {
                const refreshedUrl = `${megaInfo.proxyStreamUrl}&retry=${Date.now()}`;
                switchToNextCandidate(refreshedUrl);
                setStreamReloadNonce((n) => n + 1);
                return;
              }
            } catch {
              // continue to backup server check
            }
          }
        }

        // 1a. Try all untried backup / configured servers in sequence
        const seriesFlag = isSeriesMedia(safeAnime, safeEpisode);
        const epSeason = Math.max(1, Number(safeEpisode?.seasonNumber) || 1);
        const epNumber = Math.max(1, Number(safeEpisode?.episodeNumber) || 1);
        const isLaterEpisode = seriesFlag && (epSeason > 1 || epNumber > 1);

        const rawFallbackPool = [
          safeEpisode?.hindiStreamUrl || '',
          safeEpisode?.primaryStreamUrl || '',
          safeEpisode?.videoUrl || '',
          (safeEpisode as any)?.backupUrl || '',
          ...(Array.isArray(safeEpisode?.backupStreamUrls) ? safeEpisode.backupStreamUrls : []),
          ...(Array.isArray(safeEpisode?.servers) ? safeEpisode.servers.map((s) => s?.url || '') : []),
          rawEpYoutubeId ? `https://www.youtube.com/watch?v=${rawEpYoutubeId}` : '',
          ...(!isLaterEpisode
            ? [
                safeAnime?.hindiStreamUrl || '',
                safeAnime?.primaryStreamUrl || '',
                safeAnime?.videoUrl || '',
                (safeAnime as any)?.streamUrl || '',
                (safeAnime as any)?.backupUrl || '',
                ...(Array.isArray(safeAnime?.backupStreamUrls) ? safeAnime.backupStreamUrls : []),
                ...(Array.isArray(safeAnime?.servers) ? safeAnime.servers.map((s) => s?.url || '') : []),
                rawAnimeYoutubeId ? `https://www.youtube.com/watch?v=${rawAnimeYoutubeId}` : '',
              ]
            : []),
        ];

        const untriedBackupUrl = rawFallbackPool
          .map((u) => normalizeDirectVideoUrl(u) || (u || '').trim())
          .find(
            (u) =>
              Boolean(u) &&
              /^https?:\/\//i.test(u) &&
              !isFakeDemoStreamUrl(u) &&
              (!isWebEmbedHostUrl(u) || isSafeExternalEmbedUrl(u)) &&
              !isAlreadyFailed(u)
          );

        if (untriedBackupUrl) {
          const matchedBackupSlot = embedServerOptions.find(
            (opt) => normalizeCandidateKey(opt.url) === normalizeCandidateKey(untriedBackupUrl)
          );
          const nextSlotId: ServerSlotId = matchedBackupSlot
            ? normalizeVideoServerSlotId(matchedBackupSlot.id || matchedBackupSlot.label)
            : getNextServerSlotId(activeServerSlotIdRef.current || 'server-1', embedServerOptions.length || 5);
          activeServerSlotIdRef.current = nextSlotId;
          setActiveServerSlotId(nextSlotId);
          console.info('[AniVora Player] Advancing to next playable stream candidate:', untriedBackupUrl);
          switchToNextCandidate(
            untriedBackupUrl,
            null
          );
          return;
        }

        // 1b. Secondary Render direct-download stream fallback if all primary /stream/ retries finished
        const renderDlRetryKey = `render-dl-retry:${rawCandidateKey}`;
        if (
          isRenderCandidate &&
          rawCandidate &&
          /^https?:\/\//i.test(rawCandidate) &&
          !failedCandidateUrlsRef.current.has(renderDlRetryKey)
        ) {
          failedCandidateUrlsRef.current.add(renderDlRetryKey);
          setWarmingStatusText(null);
          setIsBuffering(true);
          setPlaybackError(null);
          try {
            const res = await resolveRenderPlayableStreamUrl(rawCandidate, {
              forceRefresh: true,
              preferDownload: true,
            });
            const altUrl = (res.resolvedUrl || '').trim();
            if (altUrl && altUrl !== rawCandidate && !isAlreadyFailed(altUrl)) {
              switchToNextCandidate(altUrl);
              return;
            }
          } catch {
            // continue to remaining fallbacks
          }
        }

        // 2. Fail over across remaining direct native stream candidates only (zero third-party web embeds)
        const failedActive = activeCandidateRef.current;
        if (failedActive && failedActive.url.toLowerCase() === rawCandidate.toLowerCase()) {
          reportPlaybackFailure({
            providerId: failedActive.providerId,
            url: failedActive.url,
            reason: 'Direct stream playback failed or timed out',
            latencyMs: Math.max(0, Date.now() - initialConnectStartedAtRef.current),
          });
          setResolvedCandidates((prev) =>
            prev.map((c) => (c.id === failedActive.id ? { ...c, status: 'failed' } : c))
          );
        }

        const nextNativeCandidate = resolvedCandidatesRef.current.find(
          (c) =>
            c.playerMode === 'native' &&
            !c.isFallbackEmbed &&
            c.status !== 'failed' &&
            c.url &&
            !isAlreadyFailed(c.url) &&
            c.url.trim().toLowerCase() !== rawCandidate.toLowerCase()
        );
        if (nextNativeCandidate) {
          activateStreamCandidate(nextNativeCandidate, {
            manual: false,
            statusText: undefined,
          });
          return;
        }

        // 3. Curated Archive.org + TMDB ID + on-demand full-movie resolver fallback
        let tmdbLookupId = Number(resolvedTmdbIdState || safeAnime.tmdbId) || 0;
        if (!isBiggBossItem(safeAnime) && tmdbLookupId <= 0) {
          syncResolvingStream(true);
          try {
            const exact = await resolveExactContentIds({
              id: safeAnime.id,
              title: safeAnime.title || safeEpisode?.title || '',
              releaseYear: safeAnime.releaseYear,
              mediaType: playerMediaType,
              tmdbId: undefined,
              imdbId: resolvedImdbIdState || safeAnime.imdbId,
              malId: safeAnime.malId,
              anilistId: safeAnime.anilistId,
            }).catch(() => null);
            if (exact?.tmdbId && exact.tmdbId > 0) {
              tmdbLookupId = Number(exact.tmdbId);
              setResolvedTmdbIdState(tmdbLookupId);
            } else {
              const foundTmdb = await resolveTmdbIdForAnime(
                cleanDisplayTitle(safeAnime.title || safeEpisode?.title || ''),
                !seriesFlag,
                undefined,
                safeAnime.id
              ).catch(() => undefined);
              if (foundTmdb && foundTmdb > 0) {
                tmdbLookupId = Number(foundTmdb);
                setResolvedTmdbIdState(tmdbLookupId);
              }
            }
          } finally {
            syncResolvingStream(false);
          }
        }

        // 3. Verified Movie/Series or Anime Multi-Server Slot Failover
        const recoveryAnilistId = Number(resolvedAnilistIdState || safeAnime?.anilistId) || 0;
        const recoveryTitle = cleanDisplayTitle(safeAnime?.title || safeEpisode?.title || '');
        if (
          !isBiggBossItem(safeAnime) &&
          (tmdbLookupId > 0 || recoveryAnilistId > 0 || recoveryTitle.length >= 2)
        ) {
          const activeAudioCode = (prefAudioState || 'hi').trim().toLowerCase();
          const currentSlotUrl = failedUrl || activeUrlRef.current || '';
          const catalogOverrides = {
            videoId: perVideoStorageId,
            isAnime: isAnimeContent,
            anilistId: recoveryAnilistId,
            malId: resolvedMalIdState || safeAnime?.malId,
            audioPref: activeAudioCode,
            subPref: prefSubState || 'hi',
            captionsOn: captionsEnabled,
            qualityPref: selectedQualityState,
            title: recoveryTitle,
            originalLanguage:
              (safeAnime as any)?.originalLanguage ||
              (safeAnime as any)?.original_language ||
              (safeAnime as any)?.language,
          };
          const orderedCatalogBase = buildEmbedServerCatalog(
            tmdbLookupId,
            seriesFlag,
            epSeason,
            epNumber,
            catalogOverrides
          );
          const mergedCatalogMap = new Map<string, EmbedServerOption>();
          [...orderedCatalogBase, ...embedServerOptions].forEach((opt) => {
            if (!opt?.url) return;
            const key = extractServerMatchKey(opt.url) || opt.url.trim().toLowerCase();
            if (!mergedCatalogMap.has(key)) {
              mergedCatalogMap.set(key, opt);
            }
          });
          const orderedCatalog = Array.from(mergedCatalogMap.values());
          const nextSequentialStep = getNextSequentialServerSlot(
            orderedCatalog,
            currentSlotUrl,
            {
              skipPredicate: (eu) =>
                !(
                  isCompanionMultiHindiUrl(eu) ||
                  isSafeExternalEmbedUrl(eu) ||
                  isYoutubeUrl(eu) ||
                  Boolean(normalizeDirectVideoUrl(eu))
                ) || isAlreadyFailed(eu),
              wrapAround: false,
            }
          );

          let nextEmbed = nextSequentialStep?.option?.url;
          let nextMatchedSlotId: string | undefined = nextSequentialStep?.option?.id;

          // If all slots for the current audio preference failed, try untried alternate-language slots once
          if (!nextEmbed) {
            const altAudioCode = activeAudioCode === 'en' ? 'hi' : 'en';
            const altOrderedCatalog = buildEmbedServerCatalog(
              tmdbLookupId,
              seriesFlag,
              epSeason,
              epNumber,
              {
                ...catalogOverrides,
                audioPref: altAudioCode,
              }
            );
            const altStep = getNextSequentialServerSlot(
              altOrderedCatalog,
              currentSlotUrl,
              {
                skipPredicate: (eu) =>
                  !(isSafeExternalEmbedUrl(eu) || Boolean(normalizeDirectVideoUrl(eu))) ||
                  isAlreadyFailed(eu),
                wrapAround: false,
              }
            );
            if (altStep?.option?.url) {
              nextEmbed = altStep.option.url;
              nextMatchedSlotId = altStep.option.id;
            }
          }

          if (!nextEmbed && (opts as any)?.manual) {
            const nonCompanionFallbacks = orderedCatalog.filter(
              (opt) =>
                isSafeExternalEmbedUrl(opt.url) || Boolean(normalizeDirectVideoUrl(opt.url))
            );
            nonCompanionFallbacks.forEach((opt) => {
              const eu = opt.url;
              failedCandidateUrlsRef.current.delete(eu.toLowerCase());
              const nKey = normalizeCandidateKey(eu);
              if (nKey) failedCandidateUrlsRef.current.delete(nKey);
              const srvKey = extractServerMatchKey(eu);
              if (srvKey) failedCandidateUrlsRef.current.delete(`srv::${srvKey}`);
            });
            const manualStep = getNextSequentialServerSlot(
              nonCompanionFallbacks,
              currentSlotUrl,
              { wrapAround: true }
            );
            if (manualStep?.option?.url && manualStep.option.url.toLowerCase() !== currentSlotUrl.toLowerCase()) {
              nextEmbed = manualStep.option.url;
              nextMatchedSlotId = manualStep.option.id;
            }
          }
          if (nextEmbed) {
            const nextSlotId: ServerSlotId = normalizeVideoServerSlotId(
              nextMatchedSlotId || nextEmbed
            );
            const nextSlotLabel = getServerSlotLabel(nextSlotId);
            userPinnedServerUrlRef.current = '';
            activeServerSlotIdRef.current = nextSlotId;
            setActiveServerSlotId(nextSlotId);
            switchToNextCandidate(nextEmbed, `Switching to ${nextSlotLabel}...`);
            showToast(
              `Switched to ${nextSlotLabel} · ${activeAudioCode === 'en' ? 'EN' : 'HI'}`
            );
            return;
          }
        }

        // 4. Secondary Curated Archive.org + on-demand full-movie resolver fallback (only if all primary mirrors exhausted)
        const recoveryLookupKey = `curated-recovery:${tmdbLookupId || safeAnime.id}`;
        if (!isBiggBossItem(safeAnime) && !failedCandidateUrlsRef.current.has(recoveryLookupKey)) {
          failedCandidateUrlsRef.current.add(recoveryLookupKey);
          syncResolvingStream(true);
          try {
            const lookupCapMs = tmdbLookupId > 0 ? 750 : 2000;
            const quickRecoveredUrl = await Promise.race<string | null>([
              (async () => {
                const expandedMatch = await findVerifiedExpandedStreamMatch({
                  id: safeAnime.id,
                  tmdbId: tmdbLookupId || undefined,
                  imdbId: resolvedImdbIdState || safeAnime.imdbId,
                  title: safeAnime.title || safeEpisode?.title || '',
                  releaseYear: safeAnime.releaseYear,
                }).catch(() => null);
                const matchedDirectPool = [
                  expandedMatch?.videoUrl || '',
                  ...(Array.isArray(expandedMatch?.servers) ? expandedMatch!.servers!.map((s) => s.url) : []),
                ]
                  .map((u) => normalizeDirectVideoUrl(u))
                  .find((u) => Boolean(u) && !isDeadCatalogSeedStreamUrl(u) && !isAlreadyFailed(u));
                if (matchedDirectPool) return matchedDirectPool;

                const onDemandResolved = await resolveOnDemandTmdbMovieStream(
                  tmdbLookupId || undefined,
                  safeAnime.title || safeEpisode?.title || '',
                  safeAnime.releaseYear
                ).catch(() => null);
                const normalizedOnDemand = normalizeDirectVideoUrl(onDemandResolved || undefined);
                if (
                  normalizedOnDemand &&
                  !isFakeDemoStreamUrl(normalizedOnDemand) &&
                  !isDeadCatalogSeedStreamUrl(normalizedOnDemand) &&
                  !isYoutubeUrl(normalizedOnDemand) &&
                  !isAlreadyFailed(normalizedOnDemand)
                ) {
                  return normalizedOnDemand;
                }
                return null;
              })(),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), lookupCapMs)),
            ]);
            if (quickRecoveredUrl) {
              syncResolvingStream(false);
              switchToNextCandidate(quickRecoveredUrl, null);
              return;
            }
          } catch {
            // proceed to finalization
          } finally {
            syncResolvingStream(false);
          }
        }

        finalizeStreamUnavailable();
      } finally {
        isAdvancingFallbackRef.current = false;
      }
    },
    [
      safeAnime,
      safeEpisode?.id,
      safeEpisode?.videoUrl,
      safeEpisode?.servers,
      safeEpisode?.seasonNumber,
      safeEpisode?.episodeNumber,
      resolvedTmdbIdState,
      resolvedImdbIdState,
      resolvedAnilistIdState,
      resolvedMalIdState,
      isAnimeContent,
      prefAudioState,
      prefSubState,
      captionsEnabled,
      playerMediaType,
      rawEpYoutubeId,
      rawAnimeYoutubeId,
      isYouTubeStream,
      isTelegramEmbed,
      embedServerOptions,
      markSourceSwitching,
      clearSourceSwitching,
      syncResolvingStream,
      activateStreamCandidate,
    ]
  );

  recoverFromFailureRef.current = recoverFromDirectStreamFailure;

  const handleReloadStream = useCallback(() => {
    failedCandidateUrlsRef.current.clear();
    isAdvancingFallbackRef.current = false;
    infiniteRecoveryCycleRef.current = 0;
    hasPlaybackStartedRef.current = false;
    autoUnmuteAttemptedRef.current = false;
    initialConnectStartedAtRef.current = Date.now();
    startupTimedOutRef.current = false;
    startupGraceExtendedRef.current = false;
    setIsBuffering(false);
    setWarmingStatusText(null);
    setHasAttemptedAllFallbacks(false);
    setIsSwitchingMirror(false);
    setPlaybackError(null);
    // Incrementing streamReloadNonce cleanly triggers the single source-mount effect without duplicate video.load() calls
    setStreamReloadNonce((n) => n + 1);
    setManualRetryNonce((n) => n + 1);
  }, []);

  const handleRetryStreamClick = useCallback(() => {
    teardownActiveMediaElement();
    if (startupDeadlineTimerRef.current) {
      clearTimeout(startupDeadlineTimerRef.current);
      startupDeadlineTimerRef.current = null;
    }
    if (autoRetryTimerRef.current) {
      clearTimeout(autoRetryTimerRef.current);
      autoRetryTimerRef.current = null;
    }

    // Clear stale failure caches & session cooldowns so Retry cleanly re-attempts all active configured sources
    clearStreamResolutionCache(contentResolutionKey);
    clearUrlFailureCooldown();
    if (activeUrlRef.current) {
      clearServerSlotSessionHealthy(activeUrlRef.current);
    }
    embedServerOptions.forEach((srv) => {
      clearServerSlotSessionHealthy(srv.url);
    });
    embedUnavailableKeysRef.current.clear();
    failedCandidateUrlsRef.current.clear();
    failedCompanionTrackIdsRef.current.clear();
    silentRetryCountMapRef.current.clear();
    externalEmbedLoadedUrlRef.current = '';
    externalEmbedVerifiedMsgUrlRef.current = '';
    userPinnedServerUrlRef.current = '';
    playbackVerifiedForUrlRef.current = '';

    setActivePlayerMode('native');
    setSelectedCandidateId('auto');
    setResolvedCandidates((prev) => prev.map((c) => ({ ...c, status: 'ready' })));
    isAdvancingFallbackRef.current = false;
    hasStreamLoadedRef.current = false;
    hasPlaybackStartedRef.current = false;
    autoUnmuteAttemptedRef.current = false;
    initialConnectStartedAtRef.current = Date.now();
    startupTimedOutRef.current = false;
    startupGraceExtendedRef.current = false;
    setHasFirstFrame(false);
    setHasAttemptedAllFallbacks(false);
    setIsSwitchingMirror(false);
    setPlaybackError(null);
    setIsBuffering(true);
    setWarmingStatusText('Retrying configured sources...');
    directFallbackAttemptedRef.current = '';
    externalFallbackStepRef.current = 0;
    infiniteRecoveryCycleRef.current = 0;

    const gdrive =
      parseGoogleDriveVideoLink(activeUrl) ||
      parseGoogleDriveVideoLink(safeEpisode?.videoUrl) ||
      parseGoogleDriveVideoLink(safeAnime?.videoUrl);

    if (gdrive) {
      const strategies = [
        `https://docs.google.com/uc?export=download&id=${encodeURIComponent(gdrive.fileId)}&confirm=t`,
        `https://drive.usercontent.google.com/download?id=${encodeURIComponent(gdrive.fileId)}&export=download&authuser=0&confirm=t`,
        `https://drive.google.com/uc?export=download&id=${encodeURIComponent(gdrive.fileId)}&confirm=t`,
      ];

      const nextIdx = gdriveFallbackIndexRef.current % strategies.length;
      gdriveFallbackIndexRef.current = (gdriveFallbackIndexRef.current + 1) % strategies.length;
      const targetUrl = strategies[nextIdx];

      activeUrlRef.current = targetUrl;
      setActiveUrl(targetUrl);
      setStreamReloadNonce((n) => n + 1);
      setCandidateConnectEpoch((n) => n + 1);
      showToast(`Retrying stream (${nextIdx + 1}/${strategies.length})...`);
      return;
    }

    // Re-attempt active configured direct stream or configured modular server slots (preserving HI / EN audio toggle)
    const preservedAudio = (prefAudioState || getSavedPrefAudio() || 'hi').trim().toLowerCase();
    const seriesFlag = isSeriesMedia(safeAnime, safeEpisode);
    const epSeason = Math.max(1, Number(safeEpisode?.seasonNumber) || 1);
    const epNumber = Math.max(1, Number(safeEpisode?.episodeNumber) || 1);
    const isLaterEpisode = seriesFlag && (epSeason > 1 || epNumber > 1);

    const primaryCandidate =
      normalizeDirectVideoUrl(safeEpisode?.hindiStreamUrl) ||
      normalizeDirectVideoUrl(safeEpisode?.primaryStreamUrl) ||
      normalizeDirectVideoUrl(safeEpisode?.videoUrl) ||
      (rawEpYoutubeId ? `https://www.youtube.com/watch?v=${rawEpYoutubeId}` : '') ||
      (!isLaterEpisode
        ? normalizeDirectVideoUrl(safeAnime?.hindiStreamUrl) ||
          normalizeDirectVideoUrl(safeAnime?.primaryStreamUrl) ||
          normalizeDirectVideoUrl(safeAnime?.videoUrl) ||
          normalizeDirectVideoUrl((safeAnime as any)?.streamUrl) ||
          (rawAnimeYoutubeId ? `https://www.youtube.com/watch?v=${rawAnimeYoutubeId}` : '')
        : '');

    if (primaryCandidate) {
      activeUrlRef.current = primaryCandidate;
      setActiveUrl(primaryCandidate);
      setStreamReloadNonce((n) => n + 1);
      setCandidateConnectEpoch((n) => n + 1);
      return;
    }

    const activeTmdb = Number(resolvedTmdbIdState || safeAnime?.tmdbId) || 0;
    const activeAnilist = Number(resolvedAnilistIdState || safeAnime?.anilistId) || 0;
    if (!isBiggBossItem(safeAnime) && (activeTmdb > 0 || activeAnilist > 0)) {
      const freshMirrors = buildSandboxSafeEmbedMirrors(
        activeTmdb,
        seriesFlag,
        epSeason,
        epNumber,
        {
          isAnime: isAnimeContent,
          anilistId: activeAnilist,
          malId: resolvedMalIdState || safeAnime?.malId,
          audioPref: preservedAudio,
          subPref: prefSubState || 'hi',
          captionsOn: captionsEnabled,
          title: cleanDisplayTitle(safeAnime?.title || safeEpisode?.title || ''),
          originalLanguage:
            (safeAnime as any)?.originalLanguage ||
            (safeAnime as any)?.original_language ||
            (safeAnime as any)?.language,
        }
      );
      freshMirrors.forEach((m) => clearServerSlotSessionHealthy(m));
      if (freshMirrors[0]) {
        activeUrlRef.current = freshMirrors[0];
        setActiveUrl(freshMirrors[0]);
        setStreamReloadNonce((n) => n + 1);
        setCandidateConnectEpoch((n) => n + 1);
        return;
      }
    }

    // Trigger full fresh stream resolution pass across all active configured providers
    activeUrlRef.current = '';
    setActiveUrl('');
    handleReloadStream();
  }, [
    activeUrl,
    contentResolutionKey,
    embedServerOptions,
    safeEpisode,
    safeAnime,
    rawEpYoutubeId,
    rawAnimeYoutubeId,
    resolvedTmdbIdState,
    resolvedAnilistIdState,
    resolvedMalIdState,
    isAnimeContent,
    prefAudioState,
    prefSubState,
    captionsEnabled,
    handleReloadStream,
    showToast,
    teardownActiveMediaElement,
  ]);

  const handleCycleNextServer = useCallback(() => {
    if (startupDeadlineTimerRef.current) {
      clearTimeout(startupDeadlineTimerRef.current);
      startupDeadlineTimerRef.current = null;
    }
    if (autoRetryTimerRef.current) {
      clearTimeout(autoRetryTimerRef.current);
      autoRetryTimerRef.current = null;
    }

    setIsRotatingServer(true);
    if (rotateSpinTimerRef.current) clearTimeout(rotateSpinTimerRef.current);
    rotateSpinTimerRef.current = setTimeout(() => {
      rotateSpinTimerRef.current = null;
      if (!isUnmountedRef.current) setIsRotatingServer(false);
    }, 450);

    const cur = cleanDirectStreamUrl(activeUrlRef.current || activeUrl);
    const validEmbedServers = embedServerOptions.filter((srv) =>
      Boolean(cleanDirectStreamUrl(srv?.url || ''))
    );

    if (validEmbedServers.length > 0) {
      failedCompanionTrackIdsRef.current.clear();
      validEmbedServers.forEach((srv) => {
        failedCandidateUrlsRef.current.delete(cleanDirectStreamUrl(srv.url).toLowerCase());
        const normKey = normalizeCandidateKey(srv.url);
        if (normKey) failedCandidateUrlsRef.current.delete(normKey);
        const srvKey = extractServerMatchKey(srv.url);
        if (srvKey) failedCandidateUrlsRef.current.delete(`srv::${srvKey}`);
      });

      const currentMatchUrl =
        isCompanionHindiMode && !cur
          ? validEmbedServers.find((srv) => isCompanionMultiHindiUrl(srv.url))?.url || ''
          : cur;
      const curMatchKey = extractServerMatchKey(currentMatchUrl);
      const curCleanLower = cleanDirectStreamUrl(currentMatchUrl).toLowerCase();
      let curIdx = validEmbedServers.findIndex((srv) => {
        if (curMatchKey && extractServerMatchKey(srv.url) === curMatchKey) return true;
        if (curCleanLower && cleanDirectStreamUrl(srv.url).toLowerCase() === curCleanLower) return true;
        return false;
      });
      if (curIdx < 0 && activeServerSlotIdRef.current) {
        curIdx = validEmbedServers.findIndex((srv) => srv.id === activeServerSlotIdRef.current);
      }
      const nextIdx = curIdx >= 0 ? (curIdx + 1) % validEmbedServers.length : 0;
      const nextServer =
        validEmbedServers[nextIdx] ||
        getNextSequentialServerSlot(validEmbedServers, currentMatchUrl, { wrapAround: true })
          ?.option ||
        validEmbedServers[0];
      if (nextServer && cleanDirectStreamUrl(nextServer.url)) {
        const nextKey = extractServerMatchKey(nextServer.url);
        if (nextKey) embedUnavailableKeysRef.current.delete(nextKey);
        clearServerSlotSessionHealthy(nextServer.url);
        firstFrameCommittedRef.current = false;
        setHasFirstFrame(false);
        setPlaybackError(null);
        setHasAttemptedAllFallbacks(false);
        setIsBuffering(true);
        setWarmingStatusText(null);
        setCandidateConnectEpoch((n) => n + 1);
        handleSelectEmbedServer(nextServer, undefined, { fromCycle: true });
        return;
      }
    }

    if (nativeCandidates.length > 1) {
      const curCandIdx = cur
        ? nativeCandidates.findIndex(
            (cand) =>
              cleanDirectStreamUrl(cand.url).toLowerCase() === cur.toLowerCase()
          )
        : -1;
      const nextCandIdx =
        curCandIdx >= 0 ? (curCandIdx + 1) % nativeCandidates.length : 0;
      const nextCand = nativeCandidates[nextCandIdx];
      if (nextCand && cleanDirectStreamUrl(nextCand.url)) {
        teardownActiveMediaElement();
        initialConnectStartedAtRef.current = Date.now();
        setPlaybackError(null);
        setHasAttemptedAllFallbacks(false);
        activateStreamCandidate(nextCand, {
          manual: true,
          statusText: 'Switching source...',
        });
        showToast(`Switched to Source ${nextCandIdx + 1}/${nativeCandidates.length}`);
        return;
      }
    }

    teardownActiveMediaElement();
    initialConnectStartedAtRef.current = Date.now();
    externalEmbedLoadedUrlRef.current = '';
    startupTimedOutRef.current = false;
    isAdvancingFallbackRef.current = false;
    hasStreamLoadedRef.current = false;
    hasPlaybackStartedRef.current = false;
    setPlaybackError(null);
    setHasAttemptedAllFallbacks(false);
    setHasFirstFrame(false);
    setIsBuffering(true);
    setWarmingStatusText(null);
    setVideoElementKey((k) => k + 1);
    setStreamReloadNonce((n) => n + 1);
    if (!cur) {
      handleRetryStreamClick();
      return;
    }
    failedCandidateUrlsRef.current.add(cur.toLowerCase());
    const normKey = normalizeCandidateKey(cur);
    if (normKey) failedCandidateUrlsRef.current.add(normKey);
    void recoverFromFailureRef.current?.(cur, { fromTimeout: true, manual: true });
    showToast('Switching source...');
  }, [
    activeUrl,
    isCompanionHindiMode,
    activeCompanionTrackId,
    embedServerOptions,
    nativeCandidates,
    handleSelectEmbedServer,
    activateStreamCandidate,
    handleRetryStreamClick,
    showToast,
    teardownActiveMediaElement,
  ]);

  // Load available subtitles on title change
  useEffect(() => {
    let isCancelled = false;
    const tmdbId = Number(resolvedTmdbIdState || safeAnime?.tmdbId) || undefined;
    const imdbId = resolvedImdbIdState || safeAnime?.imdbId || undefined;
    const attachedSub =
      (typeof safeEpisode?.subtitleUrl === 'string' && safeEpisode.subtitleUrl.trim()) ||
      (typeof safeAnime?.subtitleUrl === 'string' && safeAnime.subtitleUrl.trim()) ||
      '';

    void loadAvailableSubtitles({
      attachedUrl: attachedSub,
      tmdbId,
      imdbId,
      isSeries: isSeriesMedia(safeAnime, safeEpisode),
      season: Number(safeEpisode?.seasonNumber) || 1,
      episode: Number(safeEpisode?.episodeNumber) || 1,
    }).then((tracks) => {
      if (!isCancelled && tracks.length > 0) {
        setFetchedSubtitleTracks(tracks);
      }
    });

    return () => {
      isCancelled = true;
    };
  }, [safeAnime, safeEpisode, resolvedTmdbIdState, resolvedImdbIdState]);

  const revealTopHeader = useCallback((durationMs = 3500) => {
    setIsHeaderVisible(true);
    if (headerAutoHideTimerRef.current) {
      clearTimeout(headerAutoHideTimerRef.current);
      headerAutoHideTimerRef.current = null;
    }
    if (anyMenuOpenRef.current) {
      return;
    }
    headerAutoHideTimerRef.current = setTimeout(() => {
      headerAutoHideTimerRef.current = null;
      if (!isUnmountedRef.current && !anyMenuOpenRef.current) {
        setIsHeaderVisible(false);
      }
    }, durationMs);
  }, []);

  // Auto-hide top bar once video starts playing so nothing obstructs playback
  useEffect(() => {
    if (anyMenuOpen || Boolean(playbackError) || hasAttemptedAllFallbacks) {
      if (headerAutoHideTimerRef.current) {
        clearTimeout(headerAutoHideTimerRef.current);
        headerAutoHideTimerRef.current = null;
      }
      setIsHeaderVisible(true);
      return;
    }
    if (hasFirstFrame) {
      revealTopHeader(3200);
    }
    return () => {
      if (headerAutoHideTimerRef.current) {
        clearTimeout(headerAutoHideTimerRef.current);
        headerAutoHideTimerRef.current = null;
      }
    };
  }, [anyMenuOpen, hasFirstFrame, playbackError, hasAttemptedAllFallbacks, revealTopHeader]);

  const handleSelectAudioPreference = useCallback(
    (langCode: string, label: string) => {
      const cleanCode = (langCode || 'hi').trim().toLowerCase();
      setShowCompanionSourceMenu(false);
      setShowMultiLangMenu(false);
      infiniteRecoveryCycleRef.current = 0;
      savePlaybackPreferences({ audio: cleanCode });
      setPreferredAudio(
        cleanCode === 'hi' ? 'Hindi Dub' : cleanCode === 'en' ? 'English Dub' : 'Japanese'
      );
      setPrefAudioState(cleanCode);
      showToast(`Audio: ${label} (${cleanCode.toUpperCase()})`);

      const currentSlotId: ServerSlotId = activeServerSlotIdRef.current || 'server-1';
      const curUrl = cleanDirectStreamUrl(activeUrlRef.current || activeUrl);

      if (isCompanionHindiMode && companionTracksRef.current.length > 0) {
        const matchedTrack =
          companionTracksRef.current.find((t) =>
            cleanCode === 'hi'
              ? t.isHindi
              : cleanCode === 'en'
                ? t.langCode === 'en'
                : cleanCode === 'ja'
                  ? t.langCode === 'ja' || t.langCode === 'orig'
                  : t.langCode === cleanCode
          ) || companionTracksRef.current[0];
        const curActiveId = activeCompanionTrackIdRef.current || activeCompanionTrackId;
        if (matchedTrack && matchedTrack.id !== curActiveId) {
          teardownActiveMediaElement();
          initialConnectStartedAtRef.current = Date.now();
          startupTimedOutRef.current = false;
          hasStreamLoadedRef.current = false;
          hasPlaybackStartedRef.current = false;
          setPlaybackError(null);
          setHasAttemptedAllFallbacks(false);
          setHasFirstFrame(false);
          setIsBuffering(true);
          setWarmingStatusText(`Loading ${label} audio...`);
          setCompanionWorkerRetryIdx(0);
          activeCompanionTrackIdRef.current = matchedTrack.id;
          setActiveCompanionTrackId(matchedTrack.id);
          setCandidateConnectEpoch((n) => n + 1);
          return;
        }
      }

      // Check Admin per-title HI/EN override or server slot URL switch cleanly
      const fallbackActiveTmdb = Number(resolvedTmdbIdState || safeAnime?.tmdbId) || 0;
      const cleanTitle = cleanDisplayTitle(safeAnime?.title || safeEpisode?.title || '');
      const adminOv = findAdminTitleStreamOverride({
        tmdbId: fallbackActiveTmdb,
        title: cleanTitle,
        videoId: perVideoStorageId,
      });

      const commitSwitchedAudioUrl = (nextUrl: string) => {
        teardownActiveMediaElement();
        clearUrlFailureCooldown(nextUrl);
        clearEmbedHostCooldown(nextUrl);
        clearServerSlotSessionHealthy(nextUrl);
        failedCandidateUrlsRef.current.clear();
        embedUnavailableKeysRef.current.clear();
        initialConnectStartedAtRef.current = Date.now();
        if (userPinnedServerUrlRef.current === curUrl || !userPinnedServerUrlRef.current) {
          userPinnedServerUrlRef.current = nextUrl;
        }
        externalEmbedLoadedUrlRef.current = '';
        externalEmbedVerifiedMsgUrlRef.current = '';
        isAdvancingFallbackRef.current = false;
        startupTimedOutRef.current = false;
        startupGraceExtendedRef.current = false;
        hasStreamLoadedRef.current = false;
        hasPlaybackStartedRef.current = false;
        firstFrameCommittedRef.current = false;
        activeUrlRef.current = nextUrl;
        saveLastWorkingServerSlotId(currentSlotId);
        saveWorkingServerForVideo(perVideoStorageId, {
          slotId: currentSlotId,
          slotKey: extractServerMatchKey(nextUrl),
          host: extractCleanHostname(nextUrl),
          url: nextUrl,
          audioLang: cleanCode,
          quality: selectedQualityState,
        });
        setHasAttemptedAllFallbacks(false);
        setIsSwitchingMirror(false);
        setPlaybackError(null);
        setHasFirstFrame(false);
        setIsBuffering(true);
        setWarmingStatusText(null);
        setActivePlayerMode('native');
        setActiveUrl(nextUrl);
        setStreamReloadNonce((n) => n + 1);
        setCandidateConnectEpoch((n) => n + 1);
      };

      if (adminOv && (currentSlotId === 'server-1' || currentSlotId === 'server-2')) {
        const ovCandidate =
          currentSlotId === 'server-2'
            ? cleanCode === 'en'
              ? adminOv.server2EnUrl || adminOv.server2HiUrl || adminOv.server1EnUrl
              : adminOv.server2HiUrl || adminOv.server1HiUrl || adminOv.server2EnUrl
            : cleanCode === 'en'
              ? adminOv.server1EnUrl || adminOv.server1HiUrl
              : adminOv.server1HiUrl || adminOv.server1EnUrl;
        const normOv =
          normalizeDirectVideoUrl(ovCandidate) ||
          (isSafeExternalEmbedUrl(ovCandidate) ? ovCandidate : '');
        if (normOv && normOv !== curUrl) {
          commitSwitchedAudioUrl(normOv);
          return;
        }
      }

      const activeSlotIdFromUrl = (() => {
        try {
          const parsed = new URL(curUrl);
          const s = (parsed.searchParams.get('slot') || '').trim().toLowerCase();
          if (s) return s;
        } catch {
          // ignore
        }
        const matchedOpt = embedServerOptions.find(
          (opt) => cleanDirectStreamUrl(opt.url).toLowerCase() === curUrl.toLowerCase()
        );
        return matchedOpt?.id || '';
      })();

      if (
        curUrl &&
        !isBiggBossItem(safeAnime) &&
        (isSafeExternalEmbedUrl(curUrl) ||
          Boolean(activeSlotIdFromUrl) ||
          (isCompanionMultiHindiUrl(curUrl) && companionTracksRef.current.length === 0))
      ) {
        let updatedEmbedUrl = '';
        const updatedCatalog = buildEmbedServerCatalog(
          fallbackActiveTmdb,
          isSeriesMedia(safeAnime, safeEpisode),
          Math.max(1, Number(safeEpisode?.seasonNumber) || 1),
          Math.max(1, Number(safeEpisode?.episodeNumber) || 1),
          {
            videoId: perVideoStorageId,
            isAnime: isAnimeContent,
            anilistId: resolvedAnilistIdState || safeAnime?.anilistId,
            malId: resolvedMalIdState || safeAnime?.malId,
            audioPref: cleanCode,
            subPref: prefSubState || 'hi',
            captionsOn: captionsEnabled,
            qualityPref: selectedQualityState,
            title: cleanTitle,
            originalLanguage:
              (safeAnime as any)?.originalLanguage ||
              (safeAnime as any)?.original_language ||
              (safeAnime as any)?.language,
          }
        );
        const matchingSlot =
          updatedCatalog.find((s) => s.id === (activeSlotIdFromUrl || currentSlotId)) ||
          updatedCatalog[0];
        if (matchingSlot?.url) {
          updatedEmbedUrl = matchingSlot.url;
        }
        if (!updatedEmbedUrl && isSafeExternalEmbedUrl(curUrl)) {
          updatedEmbedUrl = applyLanguageParamsToEmbedUrl(
            curUrl,
            cleanCode,
            prefSubState || 'hi',
            captionsEnabled,
            true
          );
        }
        const cleanNextUrl = cleanDirectStreamUrl(updatedEmbedUrl);
        if (updatedEmbedUrl && cleanNextUrl && cleanNextUrl !== curUrl) {
          commitSwitchedAudioUrl(updatedEmbedUrl);
          return;
        }
      }

      if (!curUrl && !isBiggBossItem(safeAnime)) {
        const freshMirrors = buildSandboxSafeEmbedMirrors(
          fallbackActiveTmdb,
          isSeriesMedia(safeAnime, safeEpisode),
          Math.max(1, Number(safeEpisode?.seasonNumber) || 1),
          Math.max(1, Number(safeEpisode?.episodeNumber) || 1),
          {
            videoId: perVideoStorageId,
            isAnime: isAnimeContent,
            anilistId: resolvedAnilistIdState || safeAnime?.anilistId,
            malId: resolvedMalIdState || safeAnime?.malId,
            audioPref: cleanCode,
            subPref: prefSubState || 'hi',
            captionsOn: captionsEnabled,
            qualityPref: selectedQualityState,
            title: cleanTitle,
            originalLanguage:
              (safeAnime as any)?.originalLanguage ||
              (safeAnime as any)?.original_language ||
              (safeAnime as any)?.language,
          }
        );
        if (freshMirrors[0]) {
          commitSwitchedAudioUrl(freshMirrors[0]);
          return;
        }
      }

      // Direct stream: check if title/episode provides an explicit language-matched direct stream URL (HI / EN)
      const langMatcher = (hint?: string): boolean => {
        if (!hint) return false;
        const lower = hint.toLowerCase();
        if (cleanCode === 'hi') return isHindiAudioHint(lower);
        if (cleanCode === 'en') return isEnglishAudioHint(lower) && !isHindiAudioHint(lower);
        if (cleanCode === 'ja') return lower.includes('japanese') || /\bjpn\b|\bja\b|\bsub\b/.test(lower);
        return lower.includes(cleanCode);
      };
      const directPool = [
        ...(cleanCode === 'hi' && (safeEpisode as any)?.hindiStreamUrl
          ? [{ url: String((safeEpisode as any).hindiStreamUrl), hint: 'hindi' }]
          : []),
        ...(cleanCode === 'hi' && (safeAnime as any)?.hindiStreamUrl
          ? [{ url: String((safeAnime as any).hindiStreamUrl), hint: 'hindi' }]
          : []),
        ...(Array.isArray(safeEpisode?.servers)
          ? safeEpisode.servers.map((s) => ({
              url: String(s?.url || ''),
              hint: `${s?.language || ''} ${s?.name || ''} ${s?.url || ''}`,
            }))
          : []),
        ...(Array.isArray(safeAnime?.servers)
          ? safeAnime.servers.map((s) => ({
              url: String(s?.url || ''),
              hint: `${s?.language || ''} ${s?.name || ''} ${s?.url || ''}`,
            }))
          : []),
      ];
      const matchedDirect = directPool.find((entry) => {
        const norm = normalizeDirectVideoUrl(entry.url);
        return norm && !isWebEmbedHostUrl(norm) && norm !== curUrl && langMatcher(entry.hint);
      });
      if (matchedDirect) {
        const norm = normalizeDirectVideoUrl(matchedDirect.url);
        if (norm) {
          commitSwitchedAudioUrl(norm);
          return;
        }
      }

      // Same multi-audio stream: persist updated audio preference and switch embedded HLS / HTML5 audio tracks live
      if (curUrl) {
        saveWorkingServerForVideo(perVideoStorageId, {
          slotId: currentSlotId,
          slotKey: extractServerMatchKey(curUrl),
          host: extractCleanHostname(curUrl),
          url: curUrl,
          audioLang: cleanCode,
          quality: selectedQualityState,
        });
      }
      selectPreferredHindiAudioTrack(videoRef.current, hlsRef.current, cleanCode);
    },
    [
      activeCompanionTrackId,
      activeUrl,
      captionsEnabled,
      embedServerOptions,
      isAnimeContent,
      isCompanionHindiMode,
      perVideoStorageId,
      prefSubState,
      resolvedAnilistIdState,
      resolvedMalIdState,
      resolvedTmdbIdState,
      safeAnime,
      safeEpisode,
      selectedQualityState,
      setPreferredAudio,
      showToast,
      teardownActiveMediaElement,
    ]
  );

  const { currentIdx, nextEp: nextEpisode } = nextEpisodeMeta;

  const activeSubtitleTrackUrl =
    (typeof safeEpisode?.subtitleUrl === 'string' && safeEpisode.subtitleUrl.trim()) ||
    (typeof safeAnime?.subtitleUrl === 'string' && safeAnime.subtitleUrl.trim()) ||
    '';

  if (isClosing) {
    return null;
  }

  if (!hasValidAnime) {
    return (
      <div className="fixed inset-0 z-[100010] w-full h-[100dvh] bg-black flex flex-col items-center justify-center p-6 text-center">
        <button
          type="button"
          onClick={handleRequestClose}
          style={{ zIndex: 100015 }}
          aria-label="Back"
          className="fixed top-[calc(0.75rem+env(safe-area-inset-top,0px))] left-4 z-[100015] pointer-events-auto min-w-[44px] min-h-[44px] px-3.5 rounded-2xl bg-black/90 hover:bg-white/20 border border-white/25 flex items-center justify-center gap-1.5 text-white shadow-xl cursor-pointer active:scale-95 transition-transform duration-75"
        >
          <ChevronLeft className="w-5 h-5" />
          <span className="text-xs font-bold">{t('common.back')}</span>
        </button>
        <AlertTriangle className="w-10 h-10 text-[#E50914] mb-3" />
        <p className="text-sm font-bold text-white">{t('player.unavailableInfo')}</p>
        <button
          type="button"
          onClick={handleRequestClose}
          className="mt-4 px-5 py-2.5 rounded-xl bg-[#E50914] text-white text-xs font-bold cursor-pointer"
        >
          {t('player.goBack')}
        </button>
      </div>
    );
  }

  const topBarShouldShow =
    isHeaderVisible || Boolean(playbackError) || hasAttemptedAllFallbacks;

  return (
    <div
      ref={playerContainerRef}
      onContextMenu={(e) => e.preventDefault()}
      onMouseMove={(e) => {
        if (e.clientY <= 84) {
          revealTopHeader(3500);
        }
      }}
      className="fixed inset-0 z-[100010] w-screen h-[100dvh] overflow-hidden bg-black flex flex-col select-none font-sans"
    >
      {/* Invisible Top-Edge Tap/Hover Reveal Strip when Header is Auto-Hidden */}
      {!topBarShouldShow && (
        <div
          onClick={(e) => {
            e.stopPropagation();
            revealTopHeader(4000);
          }}
          onTouchStart={(e) => {
            e.stopPropagation();
            revealTopHeader(4000);
          }}
          onMouseEnter={() => revealTopHeader(3500)}
          className="absolute top-0 inset-x-0 z-40 h-11 bg-transparent pointer-events-auto"
          aria-hidden="true"
        />
      )}

      {/* Auto-Hiding Minimal Top Bar: < Back, Title & Silent Source Switch (Zero Server Names/Menus) */}
      <header
        onClick={(e) => {
          e.stopPropagation();
          revealTopHeader(4000);
        }}
        onMouseEnter={() => revealTopHeader(4500)}
        className={`absolute top-0 inset-x-0 z-50 w-full h-[calc(3.25rem+env(safe-area-inset-top,0px))] pt-[env(safe-area-inset-top,0px)] px-3 sm:px-5 bg-gradient-to-b from-black/85 via-black/55 to-transparent flex items-center justify-between gap-3 transition-[transform,opacity] duration-200 ease-out will-change-transform ${
          topBarShouldShow
            ? 'opacity-100 translate-y-0 pointer-events-auto'
            : 'opacity-0 -translate-y-full pointer-events-none'
        }`}
      >
        <div className="min-w-0 flex-1 flex items-center gap-2.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleRequestClose();
            }}
            className="w-9 h-9 rounded-full bg-black/55 hover:bg-white/[0.2] backdrop-blur-md border border-white/20 flex items-center justify-center text-white shrink-0 cursor-pointer active:scale-95 transition touch-manipulation"
            aria-label="Back"
          >
            <ChevronLeft className="w-[19px] h-[19px]" strokeWidth={1.95} />
          </button>

          <div className="min-w-0 flex items-center gap-2">
            <h2 className="text-xs sm:text-sm font-semibold tracking-tight text-white truncate drop-shadow-[0_1px_4px_rgba(0,0,0,0.85)]">
              {cleanDisplayTitle(safeAnime.title)}
            </h2>
            {isSeriesMedia(safeAnime, safeEpisode) && (
              <span className="text-[11px] text-white/80 font-medium shrink-0 drop-shadow-[0_1px_4px_rgba(0,0,0,0.85)]">
                · S{safeEpisode?.seasonNumber || selectedSeason}·E{safeEpisode?.episodeNumber || 1}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 relative">
          {/* AniVora Server Selector & List — Hidden from UI */}
          {embedServerOptions.length > 0 && (
            <div className="relative hidden" style={{ display: 'none' }} aria-hidden="true">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  const nextOpen = !showServerMenu;
                  setShowCompanionSourceMenu(false);
                  setShowMultiLangMenu(false);
                  setShowQualityMenu(false);
                  setShowServerMenu(nextOpen);
                  if (nextOpen) {
                    if (headerAutoHideTimerRef.current) {
                      clearTimeout(headerAutoHideTimerRef.current);
                      headerAutoHideTimerRef.current = null;
                    }
                    setIsHeaderVisible(true);
                  } else {
                    revealTopHeader(3200);
                  }
                }}
                aria-expanded={showServerMenu}
                aria-haspopup="menu"
                aria-label="Select Streaming Server"
                className="min-h-[40px] sm:min-h-[44px] px-3 rounded-full bg-black/60 hover:bg-white/[0.2] border border-white/20 flex items-center gap-1.5 text-white text-xs font-semibold tracking-tight whitespace-nowrap shrink-0 cursor-pointer ios-spring-press touch-manipulation transition-[transform,opacity,background-color] duration-150 shadow-[0_2px_10px_rgba(0,0,0,0.45)]"
                style={{
                  backdropFilter: 'blur(20px)',
                  WebkitBackdropFilter: 'blur(20px)',
                }}
              >
                <Server className="w-3.5 h-3.5 text-white/90 shrink-0" />
                <span className="tabular-nums">{getServerSlotLabel(activeServerSlotId)}</span>
                <ChevronDown
                  className={`w-3.5 h-3.5 text-white/75 shrink-0 transition-transform duration-150 ${
                    showServerMenu ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {showServerMenu && (
                <div
                  role="menu"
                  aria-label="AniVora Streaming Servers"
                  onClick={(e) => e.stopPropagation()}
                  className="absolute right-0 top-[calc(100%+8px)] w-64 sm:w-72 rounded-2xl bg-[#0e0f14]/90 border border-white/15 shadow-[0_20px_60px_rgba(0,0,0,0.85)] overflow-hidden z-[95]"
                  style={{
                    backdropFilter: 'blur(20px)',
                    WebkitBackdropFilter: 'blur(20px)',
                  }}
                >
                  {/* Dropdown Header + Quick Audio Selector */}
                  <div className="px-3.5 py-2.5 border-b border-white/10 flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-white/90 tracking-tight whitespace-nowrap">
                      Servers ({embedServerOptions.length})
                    </span>
                  </div>

                  {/* Clean Verified Servers List */}
                  <div className="divide-y divide-white/[0.08] max-h-[65vh] overflow-y-auto">
                    {embedServerOptions.map((srv, idx) => {
                      const slotId = normalizeVideoServerSlotId(srv.id || `server-${idx + 1}`);
                      const isActiveSlot = slotId === activeServerSlotId;
                      const slotTitle = getServerSlotLabel(slotId);
                      const descriptor =
                        srv.badge ||
                        (slotId === 'server-5'
                          ? 'Only Hindi · Prime'
                          : slotId === 'server-4'
                            ? 'Only Hindi · 4K'
                            : slotId === 'server-3'
                              ? 'Only Hindi · HD'
                              : slotId === 'server-2'
                                ? 'Only Hindi · Delta'
                                : 'Hindi · HD');
                      return (
                        <button
                          key={`${srv.id}-${idx}`}
                          type="button"
                          role="menuitemradio"
                          aria-checked={isActiveSlot}
                          onClick={() => handleSelectEmbedServer(srv)}
                          className={`w-full min-h-[46px] px-3.5 py-2.5 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer touch-manipulation ${
                            isActiveSlot
                              ? 'bg-white/[0.14] text-white'
                              : 'text-white/85 hover:bg-white/[0.08] active:bg-white/[0.12]'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="w-4 h-4 flex items-center justify-center shrink-0">
                              {isActiveSlot ? (
                                <Check className="w-4 h-4 text-[#E50914]" />
                              ) : (
                                <Server className="w-3.5 h-3.5 text-white/45" />
                              )}
                            </span>
                            <span className="text-[13px] font-semibold tracking-tight tabular-nums truncate">
                              {slotTitle}
                            </span>
                          </div>
                          <span className="text-[11px] font-medium text-white/60 whitespace-nowrap shrink-0 tabular-nums">
                            {isActiveSlot ? `Active · ${descriptor}` : descriptor}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Quick cycle button across available servers — visible & enabled for all users */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setShowServerMenu(false);
              setShowMultiLangMenu(false);
              setShowQualityMenu(false);
              setShowCompanionSourceMenu(false);
              revealTopHeader(3500);
              handleCycleNextServer();
            }}
            className="min-w-[40px] min-h-[40px] sm:min-w-[44px] sm:min-h-[44px] rounded-full bg-black/60 hover:bg-white/[0.24] border border-white/20 flex items-center justify-center text-white shrink-0 cursor-pointer ios-spring-press touch-manipulation transition-[transform,opacity,background-color] duration-150 shadow-[0_2px_10px_rgba(0,0,0,0.45)]"
            style={{
              backdropFilter: 'blur(20px)',
              WebkitBackdropFilter: 'blur(20px)',
            }}
            aria-label="Switch Source"
            title="Switch Next Server"
          >
            <RotateCcw
              className={`w-[16px] h-[16px] text-white transition-transform duration-300 ${
                isRotatingServer ? '-rotate-180' : ''
              }`}
              strokeWidth={1.9}
            />
          </button>
        </div>
      </header>

      {/* Clean Unobstructed Full-Screen Playback Stage */}
      <div
        data-anivora-player="stage"
        onClick={() => {
          if (hasFirstFrame || isExternalIframeEmbed) {
            userInteractedWithEmbedRef.current = true;
          }
          if (anyMenuOpen) closeAllMenus();
          revealTopHeader(3500);
        }}
        onTouchStart={() => {
          if (hasFirstFrame || isExternalIframeEmbed) {
            userInteractedWithEmbedRef.current = true;
          }
          revealTopHeader(3500);
        }}
        className="flex-1 min-h-0 relative w-full h-full bg-black overflow-hidden anivora-player-stage"
        style={{ backgroundColor: '#000000', colorScheme: 'dark' }}
      >
        {isTelegramEmbed && telegramInfo ? (
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full h-full flex flex-col items-center justify-center bg-[#07070a] px-4 py-6 overflow-y-auto"
          >
            <div className="w-full max-w-xl bg-[#12131b] border border-purple-500/30 rounded-3xl overflow-hidden shadow-[0_20px_60px_rgba(0,0,0,0.8)] flex flex-col">
              <div className="px-5 py-3.5 bg-gradient-to-r from-purple-950/80 via-[#151622] to-rose-950/60 border-b border-white/10 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3.5 min-w-0">
                  {telegramMeta?.thumbnailUrl && telegramMeta.thumbnailUrl.trim() ? (
                    <img
                      src={telegramMeta.thumbnailUrl.trim()}
                      alt={safeAnime.title}
                      className="w-12 h-12 rounded-2xl object-cover border border-purple-400/30 shrink-0"
                    />
                  ) : (
                    <div className="w-12 h-12 rounded-2xl bg-purple-500/20 border border-purple-400/40 flex items-center justify-center text-purple-300 font-black text-xs shrink-0">
                      TG
                    </div>
                  )}
                  <div className="min-w-0">
                    <span className="px-2 py-0.5 rounded-md bg-purple-500/20 border border-purple-400/30 text-[9px] font-extrabold text-purple-200 uppercase tracking-wider">
                      Telegram Stream
                    </span>
                    <h3 className="text-xs font-bold text-white truncate mt-1">
                      {telegramMeta?.authorName || safeAnime.title} • #{telegramInfo.postId}
                    </h3>
                  </div>
                </div>

                <a
                  href={telegramInfo.tgDeepLink}
                  className="px-3.5 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-extrabold text-xs shrink-0 transition shadow-lg shadow-purple-600/30"
                >
                  Open in Telegram
                </a>
              </div>

              <div className="w-full bg-[#0a0b10] flex items-center justify-center min-h-[380px] relative">
                {telegramLoading && (
                  <div
                    className="absolute inset-0 flex items-center justify-center bg-[#000000] z-10"
                    style={{ backgroundColor: '#000000' }}
                  >
                    <InfinityLoader size="md" label="Loading..." />
                  </div>
                )}
                <iframe
                  key={`${telegramInfo.embedUrl}-${streamReloadNonce}`}
                  src={telegramInfo.embedUrl}
                  onLoad={() => {
                    hasStreamLoadedRef.current = true;
                    setHasFirstFrame(true);
                    clearLoadingOverlay();
                  }}
                  className="w-full h-[400px] sm:h-[440px] border-0"
                  style={{ backgroundColor: '#000000', colorScheme: 'dark' }}
                  tabIndex={-1}
                  allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
                  allowFullScreen
                  referrerPolicy="no-referrer-when-downgrade"
                  title={`Telegram Stream ${telegramInfo.channel}/${telegramInfo.postId}`}
                />
              </div>
            </div>
          </div>
        ) : isExternalIframeEmbed && cleanedActiveUrl ? (
          <iframe
            ref={externalEmbedIframeRef}
            key={`anivora-web-embed-${safeAnime.id}-${safeEpisode.id}-s${Math.max(1, Number(safeEpisode?.seasonNumber) || 1)}e${Math.max(1, Number(safeEpisode?.episodeNumber) || 1)}-${cleanedActiveUrl}-${streamReloadNonce}`}
            src={cleanedActiveUrl}
            onLoad={(e) => {
              const iframeEl = e.currentTarget;
              const srcAttr = iframeEl?.getAttribute('src') || '';
              if (
                isUnmountedRef.current ||
                isClosing ||
                !srcAttr ||
                srcAttr === 'about:blank' ||
                cleanDirectStreamUrl(activeUrlRef.current) !== cleanedActiveUrl
              ) {
                return;
              }
              if (iframeLoadRevealTimerRef.current) {
                clearTimeout(iframeLoadRevealTimerRef.current);
                iframeLoadRevealTimerRef.current = null;
              }
              externalEmbedLoadedUrlRef.current = cleanedActiveUrl;
              hasStreamLoadedRef.current = true;
              hasPlaybackStartedRef.current = true;
              setPlaybackError(null);
              setHasFirstFrame(true);
              setIsBuffering(false);
              setWarmingStatusText(null);
              clearLoadingOverlay();
              if (
                activeServerSlotIdRef.current === 'server-1' ||
                isVidriftServer1Url(cleanedActiveUrl)
              ) {
                try {
                  iframeEl.contentWindow?.postMessage({ type: 'vidrift:get-state' }, '*');
                } catch {
                  // ignore cross-origin postMessage errors
                }
              }
            }}
            onError={() => {
              if (
                isUnmountedRef.current ||
                isClosing ||
                cleanDirectStreamUrl(activeUrlRef.current) !== cleanedActiveUrl
              ) {
                return;
              }
              if (iframeLoadRevealTimerRef.current) {
                clearTimeout(iframeLoadRevealTimerRef.current);
                iframeLoadRevealTimerRef.current = null;
              }
              hasStreamLoadedRef.current = true;
              setHasFirstFrame(true);
              setIsBuffering(false);
              setWarmingStatusText(null);
              clearLoadingOverlay();
            }}
            className="w-full h-full border-0 pointer-events-auto bg-black"
            style={{ backgroundColor: '#000000', colorScheme: 'dark' }}
            loading="eager"
            tabIndex={-1}
            allow="autoplay; encrypted-media; fullscreen; picture-in-picture; accelerometer; gyroscope; clipboard-write; web-share"
            allowFullScreen
            referrerPolicy="no-referrer-when-downgrade"
            title={cleanDisplayTitle(safeAnime.title)}
          />
        ) : directVideoElementSrc || (isHlsStream && cleanedActiveUrl) ? (
          <video
            key={`anivora-video-el-${videoElementKey}`}
            ref={videoRef}
            src={directVideoElementSrc || undefined}
            poster={PURE_BLACK_VIDEO_POSTER}
            style={{ backgroundColor: '#000000', colorScheme: 'dark' }}
            controls={hasFirstFrame || Boolean(directVideoElementSrc || isHlsStream)}
            controlsList="nodownload"
            preload="auto"
            autoPlay
            playsInline
            webkit-playsinline="true"
            x-webkit-airplay="allow"
            onContextMenu={(e) => e.preventDefault()}
            onWaiting={() => {
              setIsBuffering(true);
              if (smartBufferRef.current) smartBufferRef.current.notifyWaiting();
            }}
            onSeeking={() => {
              if (smartBufferRef.current) smartBufferRef.current.notifySeeking();
              if ((videoRef.current?.readyState ?? 0) < 3) setIsBuffering(true);
            }}
            onSeeked={() => {
              const vid = videoRef.current;
              if (hasPlaybackStartedRef.current && vid && (vid.readyState >= 3 || vid.paused)) {
                clearLoadingOverlay();
                if (smartBufferRef.current) smartBufferRef.current.notifyReady();
              }
            }}
            onLoadStart={() => {
              setIsBuffering(true);
              if (smartBufferRef.current) smartBufferRef.current.notifyWaiting(260);
            }}
            onProgress={() => {
              if (smartBufferRef.current) smartBufferRef.current.notifyProgress();
            }}
            onCanPlayThrough={(e) => {
              const vid = e.currentTarget;
              hasStreamLoadedRef.current = true;
              if (startupDeadlineTimerRef.current) {
                clearTimeout(startupDeadlineTimerRef.current);
                startupDeadlineTimerRef.current = null;
              }
              setShowSlowStreamRetry(false);
              clearPlaybackErrorState();
              selectPreferredHindiAudioTrack(
                vid,
                hlsRef.current,
                activeServerSlotIdRef.current === 'server-1' || isNarutoPlaybackRef.current
                  ? 'hi'
                  : preferredAudio
              );
              if (smartBufferRef.current) smartBufferRef.current.notifyReady();
              if (vid.readyState >= 2) {
                setHasFirstFrame(true);
                clearLoadingOverlay();
                const readyUrl = cleanDirectStreamUrl(vid.currentSrc || activeUrlRef.current);
                if (readyUrl && playbackVerifiedForUrlRef.current !== readyUrl) {
                  playbackVerifiedForUrlRef.current = readyUrl;
                  recordFastestWorkingSource(activeUrlRef.current || readyUrl);
                }
              }
              if (vid.paused && !hasEpisodeEnded) {
                triggerPlayWithMutedFallback(vid);
              } else if (!vid.paused) {
                hasPlaybackStartedRef.current = true;
                setHasFirstFrame(true);
                clearLoadingOverlay();
              }
            }}
            onLoadedMetadata={(e) => {
              const vid = e.currentTarget;
              setShowSlowStreamRetry(false);
              clearPlaybackErrorState();
              selectPreferredHindiAudioTrack(
                vid,
                hlsRef.current,
                activeServerSlotIdRef.current === 'server-1' || isNarutoPlaybackRef.current
                  ? 'hi'
                  : preferredAudio
              );
              if (getSavedCaptionsEnabled() && vid.textTracks && vid.textTracks.length > 0) {
                for (let i = 0; i < vid.textTracks.length; i++) {
                  const tr = vid.textTracks[i];
                  const l = (tr.language || '').toLowerCase();
                  const lbl = (tr.label || '').toLowerCase();
                  const isHindi = l === 'hi' || l === 'hin' || lbl.includes('hindi') || lbl.includes('हिंदी');
                  tr.mode = isHindi ? 'showing' : 'disabled';
                }
              }
              if (
                pendingResumeTimeRef.current !== null &&
                Number.isFinite(vid.duration) &&
                vid.duration > 1
              ) {
                const resumeTarget = Math.min(
                  pendingResumeTimeRef.current,
                  Math.max(0, vid.duration - 0.5)
                );
                pendingResumeTimeRef.current = null;
                try {
                  vid.currentTime = resumeTarget;
                } catch {
                  // ignore seek timing error
                }
              }
              if (vid.readyState >= 2) {
                hasStreamLoadedRef.current = true;
                if (startupDeadlineTimerRef.current) {
                  clearTimeout(startupDeadlineTimerRef.current);
                  startupDeadlineTimerRef.current = null;
                }
                setHasFirstFrame(true);
                clearLoadingOverlay();
              }
              if (vid.paused && !hasEpisodeEnded) {
                triggerPlayWithMutedFallback(vid);
              } else if (!vid.paused && vid.readyState >= 2) {
                hasPlaybackStartedRef.current = true;
              }
            }}
            onStalled={(e) => {
              const vid = e.currentTarget;
              if (!hasStreamLoadedRef.current && !hasEpisodeEnded && !(playbackError && hasAttemptedAllFallbacks)) {
                setIsBuffering(true);
              }
              if (isSourceSwitchingRef.current || isResolvingStreamRef.current || isAdvancingFallbackRef.current) {
                return;
              }
              smartBufferRef.current?.notifyStalled();
              if (isArchiveOrgUnresolved) return;
              const currentTarget = vid.currentSrc || activeUrl;
              if (vid && vid.readyState === 0 && !hasStreamLoadedRef.current) {
                const cleanSrc = cleanDirectStreamUrl(currentTarget);
                if (stallCheckTimerRef.current) {
                  clearTimeout(stallCheckTimerRef.current);
                }
                const stallSessionGen = playbackSessionGenRef.current;
                stallCheckTimerRef.current = setTimeout(() => {
                  stallCheckTimerRef.current = null;
                  if (
                    !isUnmountedRef.current &&
                    stallSessionGen === playbackSessionGenRef.current &&
                    videoRef.current &&
                    videoRef.current.readyState === 0 &&
                    !hasStreamLoadedRef.current &&
                    !isResolvingStreamRef.current &&
                    !isAdvancingFallbackRef.current &&
                    !playbackError &&
                    cleanDirectStreamUrl(activeUrlRef.current) === cleanSrc
                  ) {
                    void recoverFromDirectStreamFailure(cleanSrc, { fromTimeout: true });
                  }
                }, 6000);
              }
            }}
            onAbort={() => {
              if (
                isSourceSwitchingRef.current ||
                isResolvingStreamRef.current ||
                isAdvancingFallbackRef.current ||
                !hasStreamLoadedRef.current
              ) {
                return;
              }
              smartBufferRef.current?.notifyStalled();
            }}
            onLoadedData={(e) => {
              const vid = e.currentTarget;
              hasStreamLoadedRef.current = true;
              if (startupDeadlineTimerRef.current) {
                clearTimeout(startupDeadlineTimerRef.current);
                startupDeadlineTimerRef.current = null;
              }
              setShowSlowStreamRetry(false);
              clearPlaybackErrorState();
              selectPreferredHindiAudioTrack(
                vid,
                hlsRef.current,
                activeServerSlotIdRef.current === 'server-1' || isNarutoPlaybackRef.current
                  ? 'hi'
                  : preferredAudio
              );
              if (smartBufferRef.current) smartBufferRef.current.notifyReady();
              if (vid.readyState >= 2) {
                setHasFirstFrame(true);
                clearLoadingOverlay();
              }
              if (vid.paused && !hasEpisodeEnded) {
                triggerPlayWithMutedFallback(vid);
              } else if (!vid.paused) {
                hasPlaybackStartedRef.current = true;
                setHasFirstFrame(true);
                clearLoadingOverlay();
              }
            }}
            onCanPlay={(e) => {
              const vid = e.currentTarget;
              hasStreamLoadedRef.current = true;
              if (startupDeadlineTimerRef.current) {
                clearTimeout(startupDeadlineTimerRef.current);
                startupDeadlineTimerRef.current = null;
              }
              setShowSlowStreamRetry(false);
              clearPlaybackErrorState();
              selectPreferredHindiAudioTrack(
                vid,
                hlsRef.current,
                activeServerSlotIdRef.current === 'server-1' || isNarutoPlaybackRef.current
                  ? 'hi'
                  : preferredAudio
              );
              if (smartBufferRef.current) smartBufferRef.current.notifyReady();
              if (vid.readyState >= 2) {
                setHasFirstFrame(true);
                clearLoadingOverlay();
              }
              if (vid.paused && !hasEpisodeEnded) {
                triggerPlayWithMutedFallback(vid);
              } else if (!vid.paused) {
                hasPlaybackStartedRef.current = true;
                setHasFirstFrame(true);
                clearLoadingOverlay();
              }
            }}
            onPlaying={(e) => {
              const vid = e.currentTarget;
              if (autoMutedPlaybackRef.current && !autoUnmuteAttemptedRef.current && !userExplicitlyMutedRef.current) {
                attemptImmediateUnmute(vid);
              } else if (!isMuted && (vid.muted || vid.volume === 0)) {
                vid.muted = false;
                vid.volume = volume > 0 ? volume : 1;
              }
              selectPreferredHindiAudioTrack(
                vid,
                hlsRef.current,
                activeServerSlotIdRef.current === 'server-1' || isNarutoPlaybackRef.current
                  ? 'hi'
                  : preferredAudio
              );
              hasPlaybackStartedRef.current = true;
              hasStreamLoadedRef.current = true;
              silentRetryCountMapRef.current.clear();
              if (startupDeadlineTimerRef.current) {
                clearTimeout(startupDeadlineTimerRef.current);
                startupDeadlineTimerRef.current = null;
              }
              setHasFirstFrame(true);
              setShowSlowStreamRetry(false);
              infiniteRecoveryCycleRef.current = 0;
              setIsPlaying(true);
              clearLoadingOverlay();
              if (smartBufferRef.current) smartBufferRef.current.notifyReady();
              const playingUrl = cleanDirectStreamUrl(vid.currentSrc || activeUrlRef.current);
              if (playingUrl && playbackVerifiedForUrlRef.current !== playingUrl) {
                playbackVerifiedForUrlRef.current = playingUrl;
                recordFastestWorkingSource(activeUrlRef.current || playingUrl);
                const matched = activeCandidateRef.current;
                const providerId = matched?.providerId || 'direct-storage';
                reportPlaybackSuccess({
                  providerId,
                  url: playingUrl,
                  latencyMs: Math.max(60, Date.now() - initialConnectStartedAtRef.current),
                  contentKey: contentResolutionKey,
                  playerMode: 'native',
                });
              }
            }}
            onTimeUpdate={() => handleTimeUpdate(false)}
            onPlay={() => {
              infiniteRecoveryCycleRef.current = 0;
              setIsPlaying(true);
              if ((videoRef.current?.readyState ?? 0) >= 2) {
                hasStreamLoadedRef.current = true;
                setHasFirstFrame(true);
                setShowSlowStreamRetry(false);
                clearLoadingOverlay();
              }
            }}
            onPause={() => setIsPlaying(false)}
            onEnded={() => {
              syncCurrentWatchProgress(true);
              setIsPlaying(false);
              setHasEpisodeEnded(true);
              setEpisodeEndDismissed(false);
              if (autoPlayNext && nextEpisode) {
                setAutoNextCountdown(null);
                onSelectEpisode(nextEpisode);
              }
            }}
            onError={(e) => {
              const vid = e.currentTarget;
              const mediaErr = vid.error;
              if (mediaErr && mediaErr.code === MediaError.MEDIA_ERR_ABORTED) return;
              if (!vid.getAttribute('src') && !vid.currentSrc) return;
              if (!activeUrl || isEmbedStream || isResolvingStreamRef.current) {
                return;
              }
              const cleanSrc = cleanDirectStreamUrl(vid.currentSrc || activeUrl);
              if (!cleanSrc) return;
              void recoverFromDirectStreamFailure(cleanSrc);
            }}
            className="w-full h-full bg-black object-contain anivora-custom-video"
          >
            {(() => {
              const matchedSub =
                fetchedSubtitleTracks.find((t) => t.lang === 'hi') ||
                fetchedSubtitleTracks.find((t) => t.lang === prefSubState) ||
                fetchedSubtitleTracks[0];
              const trackSrc = (matchedSub?.url || activeSubtitleTrackUrl || '').trim();
              if (!captionsEnabled || !trackSrc) {
                return null;
              }
              return (
                <track
                  key={`sub-track-${trackSrc}-${streamReloadNonce}`}
                  kind="subtitles"
                  src={trackSrc}
                  srcLang={prefSubState === 'hi' ? 'hi' : 'en'}
                  label={prefSubState === 'hi' ? 'हिन्दी' : 'English'}
                  default
                />
              );
            })()}
          </video>
        ) : (
          <div className="w-full h-full bg-black" />
        )}

        {/* Restored Glowing Blue Infinity Loading Screen (64957.jpg) */}
        {!hasFirstFrame && !playbackError && !hasAttemptedAllFallbacks && Boolean(activeUrl || isResolvingStream || isSwitchingMirror) && (
          <div
            className="pointer-events-none absolute inset-0 z-20 bg-black flex items-center justify-center select-none"
            style={{ backgroundColor: '#000000' }}
          >
            <InfinityLoader
              size="md"
              label="Loading..."
              subLabel={null}
            />
          </div>
        )}

        {/* Subtle Mid-Playback Buffering Pill for Direct/HLS Streams */}
        {showMidPlaybackBuffer && (
          <div className="pointer-events-none absolute inset-0 z-25 flex items-center justify-center select-none">
            <div className="rounded-3xl bg-black/75 border border-white/15 px-6 py-4 backdrop-blur-xl shadow-2xl">
              <InfinityLoader
                size="sm"
                label="Buffering..."
              />
            </div>
          </div>
        )}

        {/* Clean Unavailable View */}
        {(hasAttemptedAllFallbacks || Boolean(playbackError)) && (
          <div className="absolute inset-0 z-35 bg-black flex flex-col items-center justify-center px-6 text-center select-none">
            <div className="w-12 h-12 rounded-2xl bg-white/[0.08] border border-white/15 flex items-center justify-center mb-3.5">
              <AlertTriangle className="w-6 h-6 text-[#E50914]" />
            </div>
            <h3 className="text-sm sm:text-base font-bold text-white tracking-tight">
              Stream Unavailable
            </h3>
            <p className="text-xs text-white/65 mt-1 max-w-xs leading-relaxed">
              This title could not be loaded right now. Try retrying playback or switching source.
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleRetryStreamClick();
                }}
                className="ios-spring-press px-4 py-2.5 rounded-full bg-[#E50914] hover:bg-red-600 text-white text-xs font-bold cursor-pointer touch-manipulation"
              >
                Retry
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleCycleNextServer();
                }}
                className="ios-spring-press px-4 py-2.5 rounded-full bg-white/15 hover:bg-white/25 border border-white/25 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer touch-manipulation"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Switch Server</span>
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleRequestClose();
                }}
                className="ios-spring-press px-4 py-2.5 rounded-full bg-white/12 hover:bg-white/20 border border-white/20 text-white text-xs font-semibold cursor-pointer touch-manipulation"
              >
                Go Back
              </button>
            </div>
          </div>
        )}

      {/* Interactive Next Episode / Season Complete Card */}
      {(() => {
        const remainingSec = duration > 0 ? Math.max(0, duration - currentTime) : null;
        const isWithinLast20s = Boolean(
          hasFirstFrame && duration > 25 && remainingSec !== null && remainingSec <= 20
        );
        const isEpisodicTitle =
          safeEpisodesList.length > 1 ||
          String(safeAnime?.type || '').toLowerCase() !== 'movie';
        const showNextEpCard = Boolean(
          nextEpisode &&
            !episodeEndDismissed &&
            (autoNextCountdown !== null || isWithinLast20s || hasEpisodeEnded)
        );
        const showSeasonEndCard = Boolean(
          !nextEpisode &&
            isEpisodicTitle &&
            !episodeEndDismissed &&
            (hasEpisodeEnded || (isWithinLast20s && remainingSec !== null && remainingSec <= 12))
        );

        if (showNextEpCard && nextEpisode) {
          return (
            <div
              onClick={(e) => e.stopPropagation()}
              className="fixed bottom-6 right-4 sm:right-6 z-[75] pointer-events-auto max-w-[320px] sm:max-w-[350px] bg-[#14141a]/96 border border-[#E50914]/45 rounded-2xl p-3.5 shadow-[0_16px_44px_rgba(0,0,0,0.88)] flex items-center gap-3.5"
            >
              <div className="w-14 h-20 rounded-xl overflow-hidden bg-neutral-900 border border-white/15 shrink-0 relative">
                <PosterArtwork
                  id={`${safeAnime.id}-${nextEpisode.id}`}
                  title={nextEpisode.title}
                  posterUrl={nextEpisode.thumbnailUrl || safeAnime.bannerUrl || safeAnime.posterUrl}
                  bannerUrl={safeAnime.bannerUrl || safeAnime.posterUrl}
                  skipSmartResolve
                  loading="lazy"
                  decoding="async"
                  compact
                  className="w-full h-full relative"
                  imgClassName="w-full h-full object-cover"
                />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-black text-[#FF453A] uppercase tracking-wider truncate">
                    {autoNextCountdown !== null
                      ? t('player.playingNextIn', { sec: autoNextCountdown })
                      : `Up Next · S${nextEpisode.seasonNumber || selectedSeason}·E${nextEpisode.episodeNumber || currentIdx + 2}`}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setAutoNextCountdown(null);
                      setEpisodeEndDismissed(true);
                    }}
                    aria-label="Dismiss next episode"
                    className="w-6 h-6 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-neutral-300 hover:text-white shrink-0 cursor-pointer touch-manipulation"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <h4 className="text-xs font-bold text-white truncate mt-0.5">
                  {nextEpisode.title || `Episode ${nextEpisode.episodeNumber || currentIdx + 2}`}
                </h4>
                <div className="flex items-center gap-2 mt-2.5">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setAutoNextCountdown(null);
                      setHasEpisodeEnded(false);
                      setEpisodeEndDismissed(false);
                      onSelectEpisode(nextEpisode);
                    }}
                    className="flex-1 px-3.5 py-2 rounded-xl bg-[#E50914] hover:bg-red-600 text-white text-[11px] font-black flex items-center justify-center gap-1.5 transition-colors cursor-pointer active:scale-95 shadow-md shadow-[#E50914]/35 touch-manipulation"
                  >
                    <SkipForward className="w-3.5 h-3.5 fill-white shrink-0" />
                    <span>Next Episode</span>
                  </button>
                </div>
              </div>
            </div>
          );
        }

        if (showSeasonEndCard) {
          return (
            <div
              onClick={(e) => e.stopPropagation()}
              className="fixed bottom-24 right-4 sm:right-6 z-[75] pointer-events-auto max-w-[320px] bg-[#14141a]/96 border border-emerald-500/40 rounded-2xl p-4 shadow-[0_16px_44px_rgba(0,0,0,0.88)] space-y-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <span className="text-[10px] font-black text-emerald-400 uppercase tracking-wider">
                    Season {safeEpisode.seasonNumber || selectedSeason} Complete
                  </span>
                  <h4 className="text-xs font-bold text-white mt-0.5">
                    You&apos;ve finished the latest episode!
                  </h4>
                  <p className="text-[11px] text-neutral-400 mt-0.5 leading-snug">
                    Stay tuned for new episodes or the next season on AniVora.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setEpisodeEndDismissed(true);
                  }}
                  aria-label="Close"
                  className="w-6 h-6 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-neutral-300 shrink-0 cursor-pointer touch-manipulation"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex items-center gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setHasEpisodeEnded(false);
                    setEpisodeEndDismissed(false);
                    if (videoRef.current) {
                      videoRef.current.currentTime = 0;
                      videoRef.current.play().catch(() => {});
                    }
                  }}
                  className="flex-1 px-3 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-white text-[11px] font-bold cursor-pointer touch-manipulation"
                >
                  Replay
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleRequestClose();
                  }}
                  className="flex-1 px-3 py-2 rounded-xl bg-[#E50914] hover:bg-red-600 text-white text-[11px] font-black cursor-pointer touch-manipulation"
                >
                  Back to Titles
                </button>
              </div>
            </div>
          );
        }

        return null;
      })()}

      {/* Transient Player Toast */}
      {playerNotice && (
        <div className="pointer-events-none fixed top-[calc(3.8rem+env(safe-area-inset-top,0px))] inset-x-0 z-[75] flex justify-center px-4">
          <div className="px-4 py-1.5 rounded-full bg-black/65 backdrop-blur-2xl border border-white/20 text-[11px] font-semibold text-white shadow-[0_10px_30px_rgba(0,0,0,0.45)]">
            {redactServerDetailsIfLocked(playerNotice)}
          </div>
        </div>
      )}

      </div>
    </div>
  );
};
