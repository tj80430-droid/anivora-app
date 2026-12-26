import { Anime } from '../types';
import { isMalformedJsonFragmentTitle } from '../utils/bulkImportParser';
import { isValidJsonResponse, resolveBackendApiUrl } from '../utils/apiBaseUrl';
import { authorizedAdminFetch } from './adminAuthService';

// Zero client-side YouTube API keys: all keys are managed exclusively on the backend via server environment secrets.
export const DEFAULT_YOUTUBE_API_KEYS: string[] = [];

export const CUSTOM_API_KEYS_STORAGE_KEY = 'anivora_custom_api_keys';
export const API_TELEMETRY_STORAGE_KEY = 'anivora_api_key_telemetry_v1';
export const PERMANENT_VAULT_STORAGE_KEY = 'anivora_permanent_vault_v1';
export const VAULT_PURGE_MARKER_KEY = 'anivora_vault_purge_80m_official_v2';
export const OFFICIAL_YOUTUBE_CACHE_KEY = 'anivora_yt_official_india_v14';
export const CATEGORY_YOUTUBE_CACHE_PREFIX = 'anivora_yt_cat_v14_';
export const SEASONS_YOUTUBE_CACHE_PREFIX = 'anivora_yt_seasons_v14_';
export const EPISODES_YOUTUBE_CACHE_PREFIX = 'anivora_yt_episodes_v14_';

export const MIN_FULL_MOVIE_SECONDS = 4800; // Strictly >= 80 minutes
export const MIN_ANIME_EPISODE_SECONDS = 1080; // Strictly >= 18 minutes

export const VERIFIED_OFFICIAL_MOVIE_CHANNELS = [
  'goldmines',
  'shemaroo movies',
  'shemaroo',
  'rajshri',
  'ultra bollywood',
  'ultra movie parlour',
  'pen movies',
  'pen multiplex',
  'b4u movies',
  'rkd studios',
  'yrf',
  'yash raj films',
  'dharma productions',
  'nh studioz',
  'popcornflix',
  'youtube movies',
  'movies & tv',
];

export const VERIFIED_OFFICIAL_ANIME_CHANNELS = [
  'muse india',
  'muse asia',
  'ani-one india',
  'ani-one asia',
  'crunchyroll india',
  'crunchyroll',
];

export function isVerifiedOfficialMovieChannel(channelTitle?: string): boolean {
  const ch = String(channelTitle || '').toLowerCase().trim();
  if (!ch) return false;
  return VERIFIED_OFFICIAL_MOVIE_CHANNELS.some((official) => ch.includes(official));
}

export function isVerifiedOfficialAnimeChannel(channelTitle?: string): boolean {
  const ch = String(channelTitle || '').toLowerCase().trim();
  if (!ch) return false;
  return VERIFIED_OFFICIAL_ANIME_CHANNELS.some((official) => ch.includes(official));
}

function scrubLegacyClientYoutubeKeys(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(CUSTOM_API_KEYS_STORAGE_KEY);
    localStorage.removeItem(API_TELEMETRY_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

// Immediately purge any previously stored client-side YouTube API keys
scrubLegacyClientYoutubeKeys();

export function loadActiveYoutubeApiKeysPool(): string[] {
  return [];
}

export let YOUTUBE_API_KEYS: string[] = [];

export interface YoutubeKeyTelemetryEntry {
  requestCount: number;
  estimatedUnits: number;
  exhausted: boolean;
  lastUsedAt: number | null;
  lastError: string | null;
}

export interface YoutubeKeyPowerStatus {
  index: number;
  key: string;
  maskedKey: string;
  status: 'active' | 'standby' | 'exhausted';
  requestCount: number;
  estimatedUnits: number;
  maxUnits: number;
  lastUsedAt: number | null;
  lastError: string | null;
}

export function recordKeyUsage(_key: string, _units: number): void {
  // Telemetry is tracked server-side only
}

export function markKeyExhausted(_key: string, _reason: string = 'Quota Exceeded (403)'): void {
  // Key exhaustion is tracked server-side only
}

export function getClientYoutubeApiKey(): string {
  return '';
}

export function rotateClientYoutubeApiKey(_reason?: string): string {
  return '';
}

export const YOUTUBE_CLIENT_API_KEY = '';

export async function switchActiveYoutubeKeyNow(targetIndex: number): Promise<void> {
  if (!Number.isInteger(targetIndex) || targetIndex < 0) return;
  try {
    await authorizedAdminFetch('/api/youtube/power-grid/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ index: targetIndex }),
    });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('anivora-power-grid-update'));
    }
  } catch {
    // ignore network error
  }
}

export async function replaceAllYoutubeApiKeys(
  rawInput: string
): Promise<{ success: boolean; count: number; keys: string[]; error?: string }> {
  // Extract valid YouTube API keys and forward directly to the Master Admin backend endpoint (never persisted in browser storage)
  const matches = rawInput.match(/AIzaSy[A-Za-z0-9_-]{28,45}/g) || [];
  const uniqueKeys = Array.from(new Set(matches.map((k) => k.trim())));

  if (uniqueKeys.length === 0) {
    return { success: false, count: 0, keys: [], error: 'No valid YouTube API keys detected.' };
  }

  scrubLegacyClientYoutubeKeys();

  try {
    const res = await authorizedAdminFetch('/api/youtube/power-grid/replace-keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keys: uniqueKeys }),
    });
    if (!isValidJsonResponse(res)) {
      return { success: false, count: 0, keys: [], error: 'Failed to update server-side YouTube API keys.' };
    }
    const data = await res.json();
    if (!res.ok || !data?.success) {
      return {
        success: false,
        count: 0,
        keys: [],
        error: data?.error || 'Unauthorized or failed to update server-side YouTube API keys.',
      };
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('anivora-power-grid-update'));
    }
    return { success: true, count: Number(data.count || uniqueKeys.length), keys: [] };
  } catch {
    return { success: false, count: 0, keys: [], error: 'Network error updating YouTube API keys.' };
  }
}

export function maskYoutubeKey(key: string): string {
  if (!key || key.length < 14) return key || 'N/A';
  return `${key.slice(0, 8)}••••••••••••${key.slice(-4)}`;
}

export async function fetchPowerGridLiveStatus(): Promise<{
  keys: YoutubeKeyPowerStatus[];
  activeIndex: number;
  visitsToday: number;
  activeStreams: number;
  systemState: 'LIVE STREAMING' | 'STANDBY / WAITING' | 'VAULT PROTECTED';
  vaultStats: {
    totalMoviesAndAnime: number;
    officialCount: number;
    categoriesCount: number;
    seasonsCount: number;
    episodesCount: number;
  };
}> {
  let serverSlots: Array<{
    index: number;
    slotId?: string;
    maskedKey: string;
    requestCount: number;
    estimatedUnits: number;
    maxUnits?: number;
    exhausted: boolean;
    lastUsedAt: number | null;
    lastError: string | null;
  }> = [];
  let effectiveActiveIdx = 0;
  let visitsToday = 1;

  try {
    const res = await authorizedAdminFetch('/api/youtube/power-grid/status');
    if (isValidJsonResponse(res)) {
      const data = await res.json();
      if (data?.success) {
        if (typeof data.activeIndex === 'number') {
          effectiveActiveIdx = data.activeIndex;
        }
        if (typeof data.visitsToday === 'number') {
          visitsToday = Math.max(1, data.visitsToday);
        }
        if (Array.isArray(data.slots)) {
          serverSlots = data.slots;
        }
      }
    }
  } catch {
    // fallback to empty slots when offline or unauthenticated
  }

  const keysStatus: YoutubeKeyPowerStatus[] = serverSlots.map((slot, idx) => {
    const slotIndex = typeof slot.index === 'number' ? slot.index : idx;
    const maxUnits = typeof slot.maxUnits === 'number' && slot.maxUnits > 0 ? slot.maxUnits : 10000;
    const estimatedUnits = Math.min(maxUnits, Number(slot.estimatedUnits || 0));
    const isExhausted = Boolean(slot.exhausted || estimatedUnits >= maxUnits);

    let status: 'active' | 'standby' | 'exhausted' = 'standby';
    if (isExhausted) {
      status = 'exhausted';
    } else if (slotIndex === effectiveActiveIdx) {
      status = 'active';
    }

    return {
      index: slotIndex,
      key: slot.slotId || `slot-${slotIndex + 1}`,
      maskedKey: slot.maskedKey || `Slot #${slotIndex + 1}`,
      status,
      requestCount: Number(slot.requestCount || 0),
      estimatedUnits,
      maxUnits,
      lastUsedAt: slot.lastUsedAt || null,
      lastError: slot.lastError || null,
    };
  });

  if (keysStatus.length > 0 && !keysStatus.some((k) => k.status === 'active')) {
    const firstReady = keysStatus.find((k) => k.status !== 'exhausted');
    if (firstReady) {
      firstReady.status = 'active';
    }
  }

  const vault = loadPermanentVault();
  const totalEpisodesCount = Object.values(vault.episodesByPlaylistId || {}).reduce(
    (acc, list) => acc + (Array.isArray(list) ? list.length : 0),
    0
  );
  const totalSeasonsCount = Object.values(vault.seasonsByTitle || {}).reduce(
    (acc, list) => acc + (Array.isArray(list) ? list.length : 0),
    0
  );

  let activeStreams = 0;
  if (typeof window !== 'undefined') {
    try {
      const rawWatch = localStorage.getItem('anivora_analytics_watch_time');
      if (rawWatch) {
        const parsed = JSON.parse(rawWatch);
        if (Array.isArray(parsed)) {
          activeStreams = parsed.length;
        }
      }
    } catch {
      // ignore
    }
  }

  const allExhausted = keysStatus.length === 0 || keysStatus.every((k) => k.status === 'exhausted');
  const anyRecentActivity = keysStatus.some(
    (k) => k.lastUsedAt && Date.now() - k.lastUsedAt < 10 * 60 * 1000
  );

  const systemState: 'LIVE STREAMING' | 'STANDBY / WAITING' | 'VAULT PROTECTED' = allExhausted
    ? 'VAULT PROTECTED'
    : anyRecentActivity || activeStreams > 0
      ? 'LIVE STREAMING'
      : 'STANDBY / WAITING';

  return {
    keys: keysStatus,
    activeIndex: effectiveActiveIdx,
    visitsToday,
    activeStreams,
    systemState,
    vaultStats: {
      totalMoviesAndAnime: vault.allItems.length,
      officialCount: vault.officialItems.length,
      categoriesCount: Object.keys(vault.categories || {}).length,
      seasonsCount: totalSeasonsCount,
      episodesCount: totalEpisodesCount,
    },
  };
}

export function areAllClientYoutubeKeysExhausted(): boolean {
  // All YouTube Data API v3 calls are executed server-side via /api/youtube/*
  return true;
}

export async function fetchWithKeyRotation(_urlBuilder: (apiKey: string) => string): Promise<Response> {
  // Client-side direct YouTube Data API v3 key usage is permanently disabled;
  // all live YouTube API requests execute exclusively through server-side /api/youtube/* routes.
  return new Response(JSON.stringify({ items: [], vaultProtected: true }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

export interface YoutubeOfficialContentResponse {
  items: Anime[];
  byChannel: Record<string, Anime[]>;
}

export interface YoutubeCategoryItem {
  id: string;
  title: string;
  query: string;
  queries?: string[];
  badge: string;
  category: string;
  type: 'Movie' | 'TV Series';
  lang: string;
  genre: string;
}

export interface YoutubeCategoryResult {
  category: string;
  categoryInfo?: YoutubeCategoryItem;
  items: Anime[];
  nextPageToken: string | null;
}

export interface YoutubeSearchResult {
  items: Anime[];
  nextPageToken: string | null;
}

export interface AnimeSeasonPlaylist {
  seasonNumber: number;
  title: string;
  playlistId: string;
  itemCount: number;
}

export interface PermanentVaultData {
  allItems: Anime[];
  officialItems: Anime[];
  officialByChannel: Record<string, Anime[]>;
  categories: Record<string, { items: Anime[]; nextPageToken: string | null }>;
  searches: Record<string, { items: Anime[]; nextPageToken: string | null }>;
  seasonsByTitle: Record<string, AnimeSeasonPlaylist[]>;
  episodesByPlaylistId: Record<string, any[]>;
  updatedAt: number;
}

/**
 * Parse ISO 8601 YouTube duration (e.g. PT1H54M12S, PT24M10S) into total seconds
 */
export function parseIso8601DurationToSeconds(iso?: string): number {
  if (!iso || typeof iso !== 'string') return 0;
  const match = iso.match(/^P(?:(\d+)D)?T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!match) return 0;
  const days = parseInt(match[1] || '0', 10);
  const hours = parseInt(match[2] || '0', 10);
  const minutes = parseInt(match[3] || '0', 10);
  const seconds = parseInt(match[4] || '0', 10);
  return days * 86400 + hours * 3600 + minutes * 60 + seconds;
}

export function formatDurationFromSeconds(seconds: number, isAnime: boolean): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return isAnime ? '24m' : 'Full Movie';
  }
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (hrs > 0) {
    return `${hrs}h ${mins}m`;
  }
  return `${Math.max(18, mins)}m`;
}

export function parseFormattedDurationToSeconds(formatted?: string): number {
  if (!formatted || typeof formatted !== 'string') return 0;
  const trimmed = formatted.trim().toLowerCase();
  if (!trimmed || trimmed === 'full movie' || trimmed === 'series') return 0;
  let total = 0;
  const hMatch = trimmed.match(/(\d+)\s*h/);
  const mMatch = trimmed.match(/(\d+)\s*m/);
  const sMatch = trimmed.match(/(\d+)\s*s/);
  if (hMatch) total += parseInt(hMatch[1], 10) * 3600;
  if (mMatch) total += parseInt(mMatch[1], 10) * 60;
  if (sMatch) total += parseInt(sMatch[1], 10);
  return total;
}

const BLOCKED_EXPLANATION_WORD_REGEX =
  /\b(explained|explanation|recap|recaps|ending\s+explained|story\s+in\s+hindi|kahani|review|reviews|summary|reaction|reactions|voice\s*over|voiceover|breakdown|spoiler|spoilers|facts|scene|scenes|clip|clips|trailer|trailers|teaser|teasers|promo|promos|short|shorts|status|song|songs|part[\s\-_]*1|part[\s\-_]*2|bgm)\b/i;

const BLOCKED_EXPLANATION_SUBSTRINGS = [
  'explained',
  'explanation',
  'recap',
  'ending explained',
  'story in hindi',
  'kahani',
  'voice over',
  'voiceover',
  'breakdown',
  'spoiler',
  'private video',
  'deleted video',
  '[private]',
  '[deleted]',
  '#shorts',
];

/**
 * Strictly inspect both title and description (case-insensitive) to block movie recaps,
 * voiceovers, explanations, reviews, trailers, teasers, promos, shorts, status, scenes, songs, BGM, and short clips.
 */
export function isBlockedMovieOrClipContent(
  rawTitle: string,
  rawDescription: string = '',
  isAnime: boolean = false
): boolean {
  const combined = `${String(rawTitle || '')} ${String(rawDescription || '')}`.toLowerCase();
  if (!combined.trim()) return true;

  for (const phrase of BLOCKED_EXPLANATION_SUBSTRINGS) {
    if (combined.includes(phrase)) {
      return true;
    }
  }

  if (BLOCKED_EXPLANATION_WORD_REGEX.test(combined)) {
    return true;
  }

  const titleLower = String(rawTitle || '').toLowerCase();
  if (isAnime) {
    return /\b(amv|short|shorts|clip|clips|preview|promo|status|scene|song|trailer|teaser|review|explained|bgm|opening|ending|creditless|ncop|nced)\b/i.test(
      titleLower
    );
  }
  return /\b(short|shorts|clip|clips|promo|status|scene|song|trailer|teaser|review|explained|bgm|making\s+of|interview|lyrical|video\s+song|jukebox)\b/i.test(
    titleLower
  );
}

export function isTrailerOrShortClipTitle(rawTitle: string, isAnime: boolean): boolean {
  return isBlockedMovieOrClipContent(rawTitle, '', isAnime);
}

/**
 * Client-side duration, official-channel, anti-recap & embeddability verification via YouTube Data API v3
 * `videos.list` (`part=snippet,contentDetails,status`).
 * - Movies: strictly >= 4800 seconds (80+ minutes) AND verified official movie channel AND no recap/voiceover terms
 * - Anime Episodes: strictly >= 1080 seconds (18+ minutes) AND no trailer/AMV/recap terms
 */
export async function verifyClientYoutubeVideosDuration(
  rawItems: any[],
  minDurationSeconds: number,
  isAnime: boolean,
  requireOfficialMovieChannel: boolean = !isAnime
): Promise<any[]> {
  if (!Array.isArray(rawItems) || rawItems.length === 0) return [];

  const preFiltered = rawItems.filter((it) => {
    const title = it?.snippet?.title || '';
    const description = it?.snippet?.description || '';
    const channelTitle = it?.snippet?.channelTitle || '';
    if (isBlockedMovieOrClipContent(title, description, isAnime)) return false;
    if (requireOfficialMovieChannel && !isVerifiedOfficialMovieChannel(channelTitle)) return false;
    return true;
  });

  const videoIds = preFiltered
    .map((it) => it?.id?.videoId || it?.id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);

  if (videoIds.length === 0) return [];

  try {
    const res = await fetchWithKeyRotation((key) =>
      `https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails,status&id=${encodeURIComponent(
        videoIds.slice(0, 50).join(',')
      )}&key=${key}`
    );

    if (!res.ok) return [];
    const data = await res.json();
    const detailsMap = new Map<string, any>();
    for (const d of data?.items || []) {
      if (d?.id) detailsMap.set(d.id, d);
    }

    return preFiltered.filter((item) => {
      const vId = item?.id?.videoId || item?.id;
      const detail = detailsMap.get(vId);
      if (!detail) return false;

      if (detail.status?.embeddable === false) return false;
      if (detail.status?.privacyStatus && detail.status.privacyStatus !== 'public') return false;

      // Re-check full untruncated snippet.title, snippet.description & authoritative snippet.channelTitle
      const fullTitle = detail.snippet?.title || item?.snippet?.title || '';
      const fullDesc = detail.snippet?.description || item?.snippet?.description || '';
      const fullChannel = detail.snippet?.channelTitle || item?.snippet?.channelTitle || '';

      if (isBlockedMovieOrClipContent(fullTitle, fullDesc, isAnime)) {
        return false;
      }
      if (requireOfficialMovieChannel && !isVerifiedOfficialMovieChannel(fullChannel)) {
        return false;
      }

      const restrictions = detail.contentDetails?.regionRestriction;
      if (restrictions) {
        if (Array.isArray(restrictions.blocked) && restrictions.blocked.includes('IN')) {
          return false;
        }
        if (
          Array.isArray(restrictions.allowed) &&
          restrictions.allowed.length > 0 &&
          !restrictions.allowed.includes('IN')
        ) {
          return false;
        }
      }

      const durationSec = parseIso8601DurationToSeconds(detail.contentDetails?.duration);
      if (durationSec < minDurationSeconds) {
        return false;
      }

      if (detail.snippet) {
        item.snippet = { ...(item.snippet || {}), ...detail.snippet };
      }
      item._durationSeconds = durationSec;
      item._formattedDuration = formatDurationFromSeconds(durationSec, isAnime);
      return true;
    });
  } catch {
    // Strictly never return unverified videos if videos.list check fails
    return [];
  }
}

// All YouTube Verified Official Distributor Full-Length Movie & Anime Categories (80+ Min Movies & 18+ Min Anime Episodes)
export const YOUTUBE_MOVIE_CATEGORIES: Record<string, YoutubeCategoryItem> = {
  hollywood_2026: {
    id: 'hollywood_2026',
    title: 'Hollywood Official Full Movies',
    query: 'Popcornflix full movie',
    queries: [
      'Popcornflix full movie action sci fi',
      'YouTube Movies free full movie',
      'Goldmines Hollywood Hindi dubbed full movie',
      'Pen Movies Hollywood Hindi dubbed full movie',
    ],
    badge: 'Official 80m+ Movies',
    category: 'Hollywood Movies',
    type: 'Movie',
    lang: 'English / Hindi Dub',
    genre: 'Hollywood Official',
  },
  bollywood_2026: {
    id: 'bollywood_2026',
    title: 'Bollywood Official Full Movies',
    query: 'Goldmines full movie hindi',
    queries: [
      'Goldmines full movie hindi',
      'Shemaroo Movies full movie hindi',
      'Pen Movies full movie hindi',
      'Rajshri full movie hindi',
      'RKD Studios full movie hindi',
    ],
    badge: 'Official Bollywood',
    category: 'Bollywood Movies',
    type: 'Movie',
    lang: 'Hindi',
    genre: 'Bollywood Official',
  },
  trending: {
    id: 'trending',
    title: 'Trending Official Full Movies',
    query: 'Goldmines full movie hindi',
    queries: [
      'Goldmines full movie hindi',
      'Shemaroo Movies full movie hindi',
      'NH Studioz full movie hindi',
      'Popcornflix full movie',
    ],
    badge: '80+ Min Official',
    category: 'Movies',
    type: 'Movie',
    lang: 'Hindi',
    genre: 'Trending',
  },
  bollywood: {
    id: 'bollywood',
    title: 'Bollywood Blockbusters',
    query: 'Shemaroo Movies full movie hindi',
    queries: [
      'Shemaroo Movies full movie hindi',
      'Ultra Bollywood full movie hindi',
      'Rajshri full movie hindi',
      'B4U Movies full movie hindi',
      'YRF full movie',
      'Dharma Productions full movie',
    ],
    badge: 'Bollywood Studio',
    category: 'Bollywood Movies',
    type: 'Movie',
    lang: 'Hindi',
    genre: 'Bollywood',
  },
  hollywood: {
    id: 'hollywood',
    title: 'Hollywood Hindi & Official',
    query: 'Popcornflix full movie',
    queries: [
      'Popcornflix full movie',
      'YouTube Movies free full movie',
      'Goldmines Hindi dubbed full movie',
      'Pen Movies Hindi dubbed full movie',
    ],
    badge: 'Official Studios',
    category: 'Hollywood Movies',
    type: 'Movie',
    lang: 'Hindi Dub / English',
    genre: 'Hollywood',
  },
  south_indian: {
    id: 'south_indian',
    title: 'South Indian Hindi Dubbed',
    query: 'Goldmines South full movie in hindi',
    queries: [
      'Goldmines South full movie in hindi',
      'RKD Studios south hindi dubbed full movie',
      'Pen Movies south hindi dubbed full movie',
      'NH Studioz south full movie hindi',
    ],
    badge: 'South Official',
    category: 'South Indian',
    type: 'Movie',
    lang: 'Hindi Dub',
    genre: 'South Indian',
  },
  anime: {
    id: 'anime',
    title: 'Anime Movies & Full Series',
    query: 'Muse India anime full episode playlist',
    badge: 'Anime Full (18m+)',
    category: 'Anime',
    type: 'TV Series',
    lang: 'Hindi Dub / Japanese',
    genre: 'Anime',
  },
  action: {
    id: 'action',
    title: 'Action & Adventure',
    query: 'Goldmines action full movie hindi',
    queries: [
      'Goldmines action full movie hindi',
      'Pen Movies action full movie hindi',
      'Popcornflix action full movie',
    ],
    badge: 'High Octane Action',
    category: 'Action',
    type: 'Movie',
    lang: 'Hindi',
    genre: 'Action & Adventure',
  },
  horror: {
    id: 'horror',
    title: 'Horror & Thriller',
    query: 'Goldmines horror thriller full movie hindi',
    queries: [
      'Goldmines horror thriller full movie hindi',
      'Shemaroo Movies horror full movie hindi',
      'Popcornflix horror full movie',
    ],
    badge: 'Chilling Thrills',
    category: 'Horror',
    type: 'Movie',
    lang: 'Hindi',
    genre: 'Horror & Thriller',
  },
  comedy: {
    id: 'comedy',
    title: 'Comedy & Drama',
    query: 'Shemaroo Movies comedy full movie hindi',
    queries: [
      'Shemaroo Movies comedy full movie hindi',
      'Rajshri comedy full movie hindi',
      'Ultra Bollywood comedy full movie',
    ],
    badge: 'Family Comedy',
    category: 'Comedy',
    type: 'Movie',
    lang: 'Hindi',
    genre: 'Comedy & Drama',
  },
  sci_fi: {
    id: 'sci_fi',
    title: 'Sci-Fi & Fantasy',
    query: 'Popcornflix sci fi full movie',
    queries: [
      'Popcornflix sci fi full movie',
      'YouTube Movies sci fi full movie',
      'Goldmines sci fi full movie hindi',
    ],
    badge: 'Sci-Fi Universe',
    category: 'Sci-Fi',
    type: 'Movie',
    lang: 'Hindi / English',
    genre: 'Sci-Fi & Fantasy',
  },
};

export const YOUTUBE_CATEGORIES_LIST = Object.values(YOUTUBE_MOVIE_CATEGORIES);

/**
 * Helper to strictly filter out duplicate Anime items & block any dummy fallback cards
 */
export const isDummyPlaceholderCard = (it: any): boolean => {
  if (!it || typeof it !== 'object') return true;
  const id = String(it.id || '').trim();
  if (!id || id.startsWith('fallback-')) return true;
  return false;
};

/**
 * Validator for catalog & vault items: preserves all Admin Panel, Firestore, TMDb, and YouTube items
 * with a valid ID.
 */
export function isCleanVerifiedVaultItem(it: Anime): boolean {
  if (!it || isDummyPlaceholderCard(it)) return false;
  if (isMalformedJsonFragmentTitle(it.title || it.originalTitle || it.id)) return false;
  return true;
}

export function getPermanentVaultItems(): Anime[] {
  try {
    const vault = loadPermanentVault();
    return Array.isArray(vault.allItems) ? vault.allItems : [];
  } catch {
    return [];
  }
}

function getSeriesDeduplicationKey(title?: string, id?: string): string {
  const raw = String(title || id || '').toLowerCase().trim();
  if (raw.includes('oggy')) return 'oggy_and_the_cockroaches_master_series';
  const stripped = raw
    .replace(/\b(?:season\s*\d+|s\d{1,2}|part\s*\d+|series\s*\d+|episodes?|all\s*episodes)\b/gi, '')
    .replace(/[^a-z0-9]/g, '');
  return stripped.length >= 4 ? stripped : raw.replace(/[^a-z0-9]/g, '');
}

export const deduplicateAnimeList = (items: Anime[]): Anime[] => {
  if (!Array.isArray(items)) return [];
  const seenIds = new Map<string, number>();
  const seenSeriesKeys = new Map<string, number>();
  const intermediate: Anime[] = [];

  const getMs = (v: any): number => {
    if (!v) return 0;
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    const parsed = Date.parse(String(v));
    return Number.isFinite(parsed) ? parsed : 0;
  };

  for (const it of items) {
    if (!it?.id || !isCleanVerifiedVaultItem(it)) continue;

    const existingIdIdx = seenIds.get(it.id);
    if (existingIdIdx !== undefined) {
      const existing = intermediate[existingIdIdx];
      if (existing) {
        const itTs = Math.max(getMs(it.updatedAt), getMs(it.createdAt));
        const exTs = Math.max(getMs(existing.updatedAt), getMs(existing.createdAt));
        const preferIt =
          itTs > exTs ||
          (!existing.videoUrl && Boolean(it.videoUrl)) ||
          (!existing.posterUrl && Boolean(it.posterUrl));
        const primary = preferIt ? it : existing;
        const secondary = preferIt ? existing : it;
        const mergedSameIdAliasIds = Array.from(
          new Set(
            [
              ...(Array.isArray(primary.aliasIds) ? primary.aliasIds : []),
              ...(Array.isArray(secondary.aliasIds) ? secondary.aliasIds : []),
            ].filter((aid): aid is string => Boolean(aid && aid !== primary.id))
          )
        );
        intermediate[existingIdIdx] = {
          ...secondary,
          ...primary,
          videoUrl: primary.videoUrl || secondary.videoUrl || '',
          streamType: primary.videoUrl ? primary.streamType : secondary.streamType || primary.streamType,
          servers: (primary.servers && primary.servers.length > 0) ? primary.servers : secondary.servers,
          posterUrl: primary.posterUrl || secondary.posterUrl || '',
          bannerUrl: primary.bannerUrl || secondary.bannerUrl || '',
          totalEpisodes:
            primary.isAdminPost && (preferIt ? itTs > exTs : exTs > itTs) && Number(primary.totalEpisodes) >= 1
              ? Number(primary.totalEpisodes)
              : Math.max(Number(primary.totalEpisodes || 0), Number(secondary.totalEpisodes || 0), 1),
          totalSeasons: Math.max(Number(primary.totalSeasons || 0), Number(secondary.totalSeasons || 0), 1),
          ...(mergedSameIdAliasIds.length > 0 ? { aliasIds: mergedSameIdAliasIds } : {}),
        };
      }
      continue;
    }

    const isPreCleaned = Boolean((it as any).isPreCleanedSeed);
    const sKey = isPreCleaned ? it.id : getSeriesDeduplicationKey(it.title || it.originalTitle, it.id);
    if (sKey && seenSeriesKeys.has(sKey)) {
      const existingIdx = seenSeriesKeys.get(sKey)!;
      seenIds.set(it.id, existingIdx);
      const existing = intermediate[existingIdx];
      const itTs = Math.max(getMs(it.updatedAt), getMs(it.createdAt));
      const exTs = Math.max(getMs(existing.updatedAt), getMs(existing.createdAt));
      const hasItStream = Boolean(it.videoUrl && !it.videoUrl.includes('youtube.com'));
      const hasExStream = Boolean(existing.videoUrl && !existing.videoUrl.includes('youtube.com'));

      const isNewBetter =
        (it.isAdminPost && !existing.isAdminPost) ||
        (hasItStream && !hasExStream) ||
        (itTs > exTs && (hasItStream || !hasExStream)) ||
        (Number(it.totalEpisodes || 0) > Number(existing.totalEpisodes || 0) && itTs >= exTs) ||
        (!existing.posterUrl && Boolean(it.posterUrl));

      const winner = isNewBetter ? it : existing;
      const loser = isNewBetter ? existing : it;
      const winnerTs = isNewBetter ? itTs : exTs;
      const loserTs = isNewBetter ? exTs : itTs;
      const mergedTotalEpisodes =
        sKey === 'oggy_and_the_cockroaches_master_series'
          ? Math.max(Number(it.totalEpisodes || 0), Number(existing.totalEpisodes || 0), 74)
          : winner.isAdminPost && winnerTs > loserTs && Number(winner.totalEpisodes) >= 1
            ? Number(winner.totalEpisodes)
            : Math.max(Number(it.totalEpisodes || 0), Number(existing.totalEpisodes || 0), 1);

      const mergedAliasIds = Array.from(
        new Set(
          [
            ...(Array.isArray(winner.aliasIds) ? winner.aliasIds : []),
            ...(Array.isArray(loser.aliasIds) ? loser.aliasIds : []),
            loser.id,
          ].filter((aid): aid is string => Boolean(aid && aid !== winner.id))
        )
      );

      intermediate[existingIdx] = {
        ...loser,
        ...winner,
        title: sKey === 'oggy_and_the_cockroaches_master_series' ? 'Oggy and the Cockroaches' : winner.title || loser.title,
        videoUrl: winner.videoUrl || loser.videoUrl || '',
        streamType: winner.videoUrl ? winner.streamType : loser.streamType || winner.streamType,
        servers: (winner.servers && winner.servers.length > 0) ? winner.servers : loser.servers,
        posterUrl: winner.posterUrl || loser.posterUrl || '',
        bannerUrl: winner.bannerUrl || loser.bannerUrl || '',
        tmdbId: winner.tmdbId || loser.tmdbId,
        totalEpisodes: mergedTotalEpisodes,
        totalSeasons: Math.max(Number(it.totalSeasons || 0), Number(existing.totalSeasons || 0), 1),
        ...(mergedAliasIds.length > 0 ? { aliasIds: mergedAliasIds } : {}),
      };
      continue;
    }

    seenIds.set(it.id, intermediate.length);
    if (sKey) {
      seenSeriesKeys.set(sKey, intermediate.length);
    }
    intermediate.push(it);
  }

  const result: Anime[] = [];
  for (const it of intermediate) {
    if ((it as any).isPreCleanedSeed) {
      result.push(it);
      continue;
    }
    const extracted = extractCreditsFromRawDescription(it.description, it.originalTitle || it.title);
    const cleanTitle = cleanDisplayTitle(it.title || it.originalTitle || it.id);
    result.push({
      ...it,
      title: cleanTitle || it.title,
      description: cleanMovieSynopsis(it.description, cleanTitle || it.title),
      director: it.director || extracted.director,
      producer: it.producer || extracted.producer,
      cast: (Array.isArray(it.cast) && it.cast.length > 0 ? it.cast : extracted.starcast) || undefined,
    });
  }
  return result;
};

export const mergeAnimeVaultLists = (existing: Anime[], incoming: Anime[]): Anime[] => {
  return deduplicateAnimeList([...(incoming || []), ...(existing || [])]);
};

let inMemoryVaultCache: PermanentVaultData | null = null;

function createEmptyVault(): PermanentVaultData {
  return {
    allItems: [],
    officialItems: [],
    officialByChannel: {},
    categories: {},
    searches: {},
    seasonsByTitle: {},
    episodesByPlaylistId: {},
    updatedAt: Date.now(),
  };
}

function scrubVaultInPlace(vault: PermanentVaultData): boolean {
  let changed = false;

  const isUnwantedSeedOrYt = (it: any) => {
    if (!it || !it.id) return true;
    const sId = String(it.id);
    if (sId.startsWith('yt-') || it.source === 'youtube-official') return true;
    if (isMalformedJsonFragmentTitle(it.title || it.originalTitle || sId)) return true;
    const rawUrl = typeof it.videoUrl === 'string' ? it.videoUrl.trim() : '';
    const hasServerUrl =
      Array.isArray(it.servers) &&
      it.servers.some((s: any) => typeof s?.url === 'string' && /^https?:\/\//i.test(s.url.trim()));
    if ((sId.startsWith('seed_cur_') || sId.startsWith('seed_tmdb_') || sId.startsWith('tmdb-')) && !rawUrl && !hasServerUrl) {
      return true;
    }
    if (!rawUrl && !hasServerUrl && !it.youtubeVideoId) {
      return true;
    }
    return false;
  };

  const cleanAll = deduplicateAnimeList((vault.allItems || []).filter((it) => !isUnwantedSeedOrYt(it)));
  if (cleanAll.length !== vault.allItems.length) changed = true;
  vault.allItems = cleanAll;

  const cleanOfficial = deduplicateAnimeList((vault.officialItems || []).filter((it) => !isUnwantedSeedOrYt(it)));
  if (cleanOfficial.length !== vault.officialItems.length) changed = true;
  vault.officialItems = cleanOfficial;

  Object.keys(vault.officialByChannel || {}).forEach((ch) => {
    const rawList = vault.officialByChannel[ch] || [];
    const cleanList = deduplicateAnimeList(rawList);
    if (cleanList.length !== rawList.length) changed = true;
    if (cleanList.length > 0) {
      vault.officialByChannel[ch] = cleanList;
    } else {
      delete vault.officialByChannel[ch];
    }
  });

  Object.keys(vault.categories || {}).forEach((catId) => {
    const entry = vault.categories[catId];
    if (!entry) return;
    const rawList = entry.items || [];
    const cleanList = deduplicateAnimeList(rawList);
    if (cleanList.length !== rawList.length) changed = true;
    if (cleanList.length > 0) {
      vault.categories[catId] = { ...entry, items: cleanList };
    } else {
      delete vault.categories[catId];
    }
  });

  Object.keys(vault.searches || {}).forEach((qKey) => {
    const entry = vault.searches[qKey];
    if (!entry) return;
    const rawList = entry.items || [];
    const cleanList = deduplicateAnimeList(rawList);
    if (cleanList.length !== rawList.length) changed = true;
    if (cleanList.length > 0) {
      vault.searches[qKey] = { ...entry, items: cleanList };
    } else {
      delete vault.searches[qKey];
    }
  });

  Object.keys(vault.episodesByPlaylistId || {}).forEach((plId) => {
    const rawEps = vault.episodesByPlaylistId[plId] || [];
    const cleanEps = rawEps.filter((ep: any) => {
      if (!ep || !ep.id) return false;
      if (typeof ep.durationSeconds === 'number' && ep.durationSeconds > 0 && ep.durationSeconds < MIN_ANIME_EPISODE_SECONDS) {
        return false;
      }
      return !isBlockedMovieOrClipContent(ep.title || '', '', true);
    });
    if (cleanEps.length !== rawEps.length) changed = true;
    vault.episodesByPlaylistId[plId] = cleanEps;
  });

  return changed;
}

/**
 * Synchronously loads the permanent vault from localStorage (`anivora_permanent_vault_v1`).
 * Automatically purges any blocked recap/voiceover/under-80-minute movie entries.
 */
export function loadPermanentVault(): PermanentVaultData {
  if (inMemoryVaultCache) {
    return inMemoryVaultCache;
  }
  if (typeof window === 'undefined') {
    return createEmptyVault();
  }

  let vault = createEmptyVault();
  try {
    const raw = localStorage.getItem(PERMANENT_VAULT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        vault = {
          allItems: Array.isArray(parsed.allItems) ? parsed.allItems : [],
          officialItems: Array.isArray(parsed.officialItems) ? parsed.officialItems : [],
          officialByChannel: parsed.officialByChannel && typeof parsed.officialByChannel === 'object' ? parsed.officialByChannel : {},
          categories: parsed.categories && typeof parsed.categories === 'object' ? parsed.categories : {},
          searches: parsed.searches && typeof parsed.searches === 'object' ? parsed.searches : {},
          seasonsByTitle: parsed.seasonsByTitle && typeof parsed.seasonsByTitle === 'object' ? parsed.seasonsByTitle : {},
          episodesByPlaylistId:
            parsed.episodesByPlaylistId && typeof parsed.episodesByPlaylistId === 'object'
              ? parsed.episodesByPlaylistId
              : {},
          updatedAt: Number(parsed.updatedAt) || Date.now(),
        };
      }
    }

    const purgeNeeded = localStorage.getItem(VAULT_PURGE_MARKER_KEY) !== '1';
    if (purgeNeeded) {
      // Remove legacy v13/v12 caches containing unverified/short/recap videos
      ['anivora_yt_official_india_v13', 'anivora_yt_official_india_v12'].forEach((k) => {
        try {
          localStorage.removeItem(k);
        } catch {
          // ignore
        }
      });
      Object.keys(localStorage).forEach((k) => {
        if (k.startsWith('anivora_yt_cat_v12_') || k.startsWith('anivora_yt_cat_v13_')) {
          try {
            localStorage.removeItem(k);
          } catch {
            // ignore
          }
        }
      });
    }

    const changed = scrubVaultInPlace(vault);
    inMemoryVaultCache = vault;

    if (changed || purgeNeeded) {
      try {
        localStorage.setItem(VAULT_PURGE_MARKER_KEY, '1');
      } catch {
        // ignore
      }
      persistPermanentVault(vault);
    }
  } catch {
    inMemoryVaultCache = vault;
  }

  return vault;
}

let pendingVaultPersistTimer: number | null = null;
let pendingVaultIdleHandle: number | null = null;

function flushPermanentVaultNow(vault: PermanentVaultData): void {
  if (typeof window === 'undefined') return;
  try {
    vault.updatedAt = Date.now();
    localStorage.setItem(PERMANENT_VAULT_STORAGE_KEY, JSON.stringify(vault));
    window.dispatchEvent(new CustomEvent('anivora-power-grid-update'));
  } catch {
    // If localStorage is near quota, trim only transient search queries while preserving allItems, categories, officialItems, and episodes
    try {
      const compactVault: PermanentVaultData = {
        ...vault,
        searches: {},
        updatedAt: Date.now(),
      };
      localStorage.setItem(PERMANENT_VAULT_STORAGE_KEY, JSON.stringify(compactVault));
    } catch {
      // ignore storage write failure
    }
  }
}

function persistPermanentVault(vault: PermanentVaultData): void {
  inMemoryVaultCache = vault;
  if (typeof window === 'undefined') return;
  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  if (pendingVaultPersistTimer !== null) {
    window.clearTimeout(pendingVaultPersistTimer);
    pendingVaultPersistTimer = null;
  }
  if (pendingVaultIdleHandle !== null && typeof win.cancelIdleCallback === 'function') {
    win.cancelIdleCallback(pendingVaultIdleHandle);
    pendingVaultIdleHandle = null;
  }
  const runWrite = () => {
    pendingVaultPersistTimer = null;
    pendingVaultIdleHandle = null;
    const latestVault = inMemoryVaultCache || vault;
    flushPermanentVaultNow(latestVault);
  };
  if (typeof win.requestIdleCallback === 'function') {
    pendingVaultIdleHandle = win.requestIdleCallback(runWrite, { timeout: 1400 });
  } else {
    pendingVaultPersistTimer = window.setTimeout(runWrite, 450);
  }
}

export function clearPermanentVault(): void {
  inMemoryVaultCache = createEmptyVault();
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(PERMANENT_VAULT_STORAGE_KEY);
    localStorage.removeItem(VAULT_PURGE_MARKER_KEY);
    window.dispatchEvent(new CustomEvent('anivora-power-grid-update'));
  } catch {
    // ignore storage failures
  }
}

export function removeItemFromPermanentVault(id: string, title?: string): void {
  if (!id && !title) return;
  const cleanId = String(id || '').trim();
  const cleanTitle = String(title || '').trim().toLowerCase();
  const matchesTarget = (item: any) => {
    if (!item) return false;
    if (cleanId && String(item.id || '').trim() === cleanId) return true;
    if (cleanTitle && String(item.title || '').trim().toLowerCase() === cleanTitle) return true;
    return false;
  };
  const vault = loadPermanentVault();
  vault.allItems = (vault.allItems || []).filter((item) => !matchesTarget(item));
  vault.officialItems = (vault.officialItems || []).filter((item) => !matchesTarget(item));
  if (vault.categories && typeof vault.categories === 'object') {
    for (const key of Object.keys(vault.categories)) {
      const cat = vault.categories[key];
      if (cat && Array.isArray(cat.items)) {
        cat.items = cat.items.filter((item) => !matchesTarget(item));
      }
    }
  }
  persistPermanentVault(vault);
}

export function saveItemsToPermanentVault(items: Anime[]): Anime[] {
  const vaultEligible = Array.isArray(items)
    ? items.filter((item) => !(item as any)?.isExpandedCatalog)
    : [];
  const cleanIncoming = deduplicateAnimeList(vaultEligible);
  const vault = loadPermanentVault();
  if (cleanIncoming.length > 0) {
    vault.allItems = mergeAnimeVaultLists(vault.allItems, cleanIncoming);
    persistPermanentVault(vault);
  }
  return vault.allItems;
}

export function saveCategoryToPermanentVault(
  categoryId: string,
  items: Anime[],
  nextPageToken: string | null
): { items: Anime[]; nextPageToken: string | null } {
  const cleanIncoming = deduplicateAnimeList(items);
  const vault = loadPermanentVault();
  const existing = vault.categories[categoryId]?.items || [];
  const merged = mergeAnimeVaultLists(existing, cleanIncoming);
  const resolvedToken = nextPageToken || vault.categories[categoryId]?.nextPageToken || null;

  if (merged.length > 0) {
    vault.categories[categoryId] = {
      items: merged,
      nextPageToken: resolvedToken,
    };
    vault.allItems = mergeAnimeVaultLists(vault.allItems, merged);
    persistPermanentVault(vault);
  }

  return {
    items: merged,
    nextPageToken: resolvedToken,
  };
}

export function saveOfficialToPermanentVault(
  items: Anime[],
  byChannel: Record<string, Anime[]>
): YoutubeOfficialContentResponse {
  const cleanIncoming = deduplicateAnimeList(items);
  const vault = loadPermanentVault();

  const mergedOfficial = mergeAnimeVaultLists(vault.officialItems, cleanIncoming);
  const mergedByChannel: Record<string, Anime[]> = { ...vault.officialByChannel };

  if (byChannel && typeof byChannel === 'object') {
    Object.entries(byChannel).forEach(([chName, chItems]) => {
      if (Array.isArray(chItems)) {
        const cleanCh = deduplicateAnimeList(chItems);
        if (cleanCh.length > 0) {
          mergedByChannel[chName] = mergeAnimeVaultLists(mergedByChannel[chName] || [], cleanCh);
        }
      }
    });
  }

  if (mergedOfficial.length > 0) {
    vault.officialItems = mergedOfficial;
    vault.officialByChannel = mergedByChannel;
    vault.allItems = mergeAnimeVaultLists(vault.allItems, mergedOfficial);
    persistPermanentVault(vault);
  }

  return {
    items: vault.officialItems,
    byChannel: vault.officialByChannel,
  };
}

export function saveSeasonsToPermanentVault(
  cleanTitleKey: string,
  seasons: AnimeSeasonPlaylist[]
): AnimeSeasonPlaylist[] {
  const vault = loadPermanentVault();
  const existing = vault.seasonsByTitle[cleanTitleKey] || [];
  const byId = new Map<string, AnimeSeasonPlaylist>();
  [...existing, ...(seasons || [])].forEach((s) => {
    if (s && s.playlistId) {
      byId.set(s.playlistId, s);
    }
  });
  const merged = Array.from(byId.values()).sort((a, b) => a.seasonNumber - b.seasonNumber);
  if (merged.length > 0) {
    vault.seasonsByTitle[cleanTitleKey] = merged;
    persistPermanentVault(vault);
  }
  return merged.length > 0 ? merged : existing;
}

export function extractEpisodeMetaFromTitle(
  rawTitle?: string,
  fallbackNumber: number = 1
): { seasonNumber: number; episodeNumber: number } {
  const title = String(rawTitle || '')
    .replace(/\b(?:19\d{2}|20\d{2})\b/g, ' ')
    .replace(/\b(?:480|720|1080|1440|2160|4k|60fps)\s*p?\b/gi, ' ');

  const seMatch = title.match(/\bS(?:eason)?\s*0*(\d{1,2})\s*[-._:\s]*E(?:p|pisode)?\.?\s*0*(\d{1,4})\b/i);
  if (seMatch) {
    return {
      seasonNumber: Math.max(1, Number(seMatch[1]) || 1),
      episodeNumber: Math.max(1, Number(seMatch[2]) || fallbackNumber),
    };
  }

  const seasonMatch = title.match(/\bSeason\s*0*(\d{1,2})\b/i);
  const seasonNumber = seasonMatch ? Math.max(1, Number(seasonMatch[1]) || 1) : 1;

  const epMatch =
    title.match(/\b(?:Episode|Ep\.?|E)\s*[-:#.]?\s*0*(\d{1,4})\b/i) ||
    title.match(/#\s*0*(\d{1,4})\b/) ||
    title.match(/(?:^|\s[-–—|]\s*)0*(\d{1,3})(?:\s*(?:[-–—|\[(]|$))/);

  const episodeNumber = epMatch ? Math.max(1, Number(epMatch[1]) || fallbackNumber) : Math.max(1, fallbackNumber);
  return { seasonNumber, episodeNumber };
}

export function sortEpisodesAscending<
  T extends { seasonNumber?: number; episodeNumber?: number; playlistPosition?: number }
>(list: T[]): T[] {
  return [...(list || [])].sort(
    (a, b) =>
      (Number(a?.seasonNumber) || 1) - (Number(b?.seasonNumber) || 1) ||
      (Number(a?.episodeNumber) || 0) - (Number(b?.episodeNumber) || 0) ||
      (Number(a?.playlistPosition) || 0) - (Number(b?.playlistPosition) || 0)
  );
}

export function saveEpisodesToPermanentVault(playlistId: string, episodes: any[]): any[] {
  const vault = loadPermanentVault();
  const existing = vault.episodesByPlaylistId[playlistId] || [];
  const byId = new Map<string, any>();
  [...existing, ...(episodes || [])].forEach((ep, idx) => {
    if (!ep || !ep.id) return;
    // Block any short clip (< 18 mins / 1080s) or trailer title
    if (typeof ep.durationSeconds === 'number' && ep.durationSeconds > 0 && ep.durationSeconds < 1080) {
      return;
    }
    if (isTrailerOrShortClipTitle(ep.title || '', true)) {
      return;
    }
    const fallbackEpNum = Math.max(1, Number(ep.episodeNumber) || idx + 1);
    const parsed = extractEpisodeMetaFromTitle(ep.title, fallbackEpNum);
    byId.set(ep.id, {
      ...ep,
      seasonNumber: Number(ep.seasonNumber) || parsed.seasonNumber || 1,
      episodeNumber: parsed.episodeNumber || fallbackEpNum,
    });
  });

  // Deduplicate by (seasonNumber, episodeNumber) and sort strictly ascending
  const bySeq = new Map<string, any>();
  for (const ep of Array.from(byId.values())) {
    const seqKey = `s${ep.seasonNumber || 1}e${ep.episodeNumber || 1}`;
    if (!bySeq.has(seqKey)) {
      bySeq.set(seqKey, ep);
    }
  }
  const merged = sortEpisodesAscending(Array.from(bySeq.values()));
  if (merged.length > 0) {
    vault.episodesByPlaylistId[playlistId] = merged;
    persistPermanentVault(vault);
  }
  return merged.length > 0 ? merged : sortEpisodesAscending(existing);
}

const cleanDisplayTitleCache = new Map<string, string>();
const cleanMovieSynopsisCache = new Map<string, string>();

export function cleanDisplayTitle(rawTitle?: string): string {
  if (!rawTitle || typeof rawTitle !== 'string') return '';
  if (isMalformedJsonFragmentTitle(rawTitle)) return '';
  const cached = cleanDisplayTitleCache.get(rawTitle);
  if (cached !== undefined) return cached;

  let cleaned = rawTitle
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    // Strip emojis & pictographs
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ')
    // 0. Strip any hashtags (e.g. #SouthMovie, #HindiDubbed)
    .replace(/#[a-zA-Z0-9_\u0900-\u097F]+/g, ' ')
    // 1. Strip all square-bracket tags e.g. [Hindi Dub], [2023], [HD], [4K], [Eng Sub]
    .replace(/\[[^\]]*\]/g, ' ')
    // 2. Strip all year brackets e.g. (2023), (2024), (1999)
    .replace(/\(\s*(?:19\d{2}|20\d{2})\s*\)/g, ' ')
    // 3. Strip parenthesized language/quality/promo/episode tags
    .replace(
      /\((?:[^)]*\b(?:hindi|dub|dubbed|sub|subtitled|tamil|telugu|english|japanese|malayalam|kannada|new|released|south|indian|full\s*movie|full\s*episode|season\s*\d+|episode\s*\d+|ep\s*\d+|movie|film|hd|4k|1080p|720p|official|uncut|premiere|blockbuster|superhit|multi\s*audio)\b[^)]*)\)/gi,
      ' '
    )
    // 4. Strip everything after pipe '|' or '｜' or bullet '•'
    .replace(/\s*[|｜•]\s*.*$/g, ' ')
    // 4b. Strip trailing "- SEASON 1 - EPISODE 01 ..." or "- Episode 01 ..." or "S01E01 ..."
    .replace(/\s*[-–—:]\s*(?:season|ep(?:isode)?|s\d+\s*e\d+|part)\b.*$/gi, ' ')
    .replace(/\b(?:season\s*\d+|episode\s*\d+|ep\.?\s*\d+|s\d{1,2}\s*e\d{1,3}|full\s*episode)\b/gi, ' ')
    // 5. Strip YouTube promotional phrases ("New Released Hindi Dubbed Movie", "South Indian Full Movie", etc.)
    .replace(
      /\b(?:new\s+released?|newly\s+released|latest\s+released?|brand\s+new|world\s+television\s+premiere|youtube\s+premiere|superhit|blockbuster|mega\s+hit|all\s+time\s+hit|multi\s+audio)\b/gi,
      ' '
    )
    .replace(
      /\b(?:south\s+indian|indian|bollywood|hollywood|tollywood|kollywood|sandalwood)\b/gi,
      ' '
    )
    .replace(
      /\b(?:hindi|tamil|telugu|malayalam|kannada|english|japanese|bhojpuri|punjabi|marathi|bengali|gujarati)\s*(?:dubbed|dub|subbed|sub|subtitles|version|movie|film)?\b/gi,
      ' '
    )
    .replace(
      /\b(?:dubbed|full\s+length\s+movie|full\s+hd\s+movie|full\s+movie|hd\s+movie|4k\s+movie|action\s+movie|romantic\s+movie|comedy\s+movie|thriller\s+movie|horror\s+movie|drama\s+movie|family\s+movie|sci-fi\s+movie|suspense\s+movie|blockbuster\s+movie|full\s+film|movie)\b/gi,
      ' '
    )
    .replace(
      /\b(?:4k\s+ultra\s+hd|ultra\s+hd|4k|1080p|720p|uhd|hd|hq|uncut|official|with\s+subtitles|eng\s+sub)\b/gi,
      ' '
    );

  // 6. Strip trailing actor list, episode tagline with ?!/!!, or studio/channel after dash
  cleaned = cleaned.replace(
    /\s+[-–—:]\s+(?:[A-Z][a-zA-Z.]+\s*,.*|.*[?!]{2,}.*|(?:goldmines|shemaroo|pen\s+movies|ultra|rajshri|rkd|b4u|venus|t-series|muse\s*(?:india|asia)?|ani-one\s*(?:india|asia)?|crunchyroll\s*(?:india)?).*)$/i,
    ''
  );

  // 7. Strip standalone 4-digit years if there are other words in the title
  const withoutStandaloneYear = cleaned
    .replace(/(?:^|\s)(?:19\d{2}|20\d{2})(?=\s|$)/g, ' ')
    .replace(/^[\s\-–—:|,•.]+|[\s\-–—:|,•.]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (withoutStandaloneYear.length >= 2) {
    if (cleanDisplayTitleCache.size > 15000) cleanDisplayTitleCache.clear();
    cleanDisplayTitleCache.set(rawTitle, withoutStandaloneYear);
    return withoutStandaloneYear;
  }

  const finalTitle =
    cleaned
      .replace(/^[\s\-–—:|,•.]+|[\s\-–—:|,•.]+$/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim() || rawTitle.replace(/\[[^\]]*\]/g, '').trim();
  if (cleanDisplayTitleCache.size > 15000) cleanDisplayTitleCache.clear();
  cleanDisplayTitleCache.set(rawTitle, finalTitle);
  return finalTitle;
}

export interface ExtractedDescriptionCredits {
  director?: string;
  producer?: string;
  starcast?: string[];
}

export function extractCreditsFromRawDescription(
  rawDescription?: string,
  rawTitle?: string
): ExtractedDescriptionCredits {
  const result: ExtractedDescriptionCredits = {};

  const cleanValue = (val: string) =>
    val
      .replace(/https?:\/\/\S+/gi, '')
      .replace(/#[a-zA-Z0-9_]+/g, '')
      .replace(/^[|:\-–—•\s]+|[|:\-–—•\s]+$/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();

  // 1. Check rawTitle for pipe or dash separated actor names e.g. "Bheeshma (2023) ... | Nithin, Rashmika Mandanna"
  if (rawTitle && typeof rawTitle === 'string') {
    const segments = rawTitle.split(/[|｜]|(?:\s+[-–—]\s+)/).slice(1);
    for (const seg of segments) {
      if (seg.includes(',')) {
        const candidateNames = seg
          .split(/,|&|\band\b/i)
          .map((s) =>
            s
              .replace(/\(.*?\)|\[.*?\]/g, '')
              .replace(
                /\b(?:full\s*movie|hindi|dubbed|new|released|movie|hd|4k|south|goldmines|shemaroo|pen|rkd|official)\b/gi,
                ''
              )
              .trim()
          )
          .filter((s) => /^[A-Z][a-zA-Z.\s'-]{2,32}$/.test(s));
        if (candidateNames.length >= 2) {
          result.starcast = candidateNames.slice(0, 8);
          break;
        }
      }
    }
  }

  if (!rawDescription || typeof rawDescription !== 'string') return result;
  const lines = rawDescription.split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const dirMatch = trimmed.match(/^(?:directed\s*by|director|निर्देशक)\s*[:\-–—]+\s*(.+)$/i);
    if (dirMatch && dirMatch[1] && !result.director) {
      const v = cleanValue(dirMatch[1].split(/[|•]/)[0] || '');
      if (v && v.length >= 2 && v.length <= 80) result.director = v;
    }

    const prodMatch = trimmed.match(
      /^(?:produced\s*by|creative\s*producer|producer|producers|निर्माता)\s*[:\-–—]+\s*(.+)$/i
    );
    if (prodMatch && prodMatch[1] && !result.producer) {
      const v = cleanValue(prodMatch[1].split(/[|•]/)[0] || '');
      if (v && v.length >= 2 && v.length <= 100) result.producer = v;
    }

    const castMatch = trimmed.match(
      /^(?:star\s*cast|starring|starcast|cast|actors|artist|कलाकार)\s*[:\-–—]+\s*(.+)$/i
    );
    if (castMatch && castMatch[1] && (!result.starcast || result.starcast.length === 0)) {
      const rawCastStr = cleanValue(castMatch[1].split(/[|•]/)[0] || '');
      const names = rawCastStr
        .split(/,|&|\band\b/i)
        .map((s) => s.replace(/\b(?:etc\.?|and\s+others|others)\b/gi, '').trim())
        .filter((s) => s.length >= 2 && s.length <= 45);
      if (names.length > 0) {
        result.starcast = names.slice(0, 8);
      }
    }
  }

  return result;
}

export function cleanMovieSynopsis(rawDescription?: string, movieTitle?: string): string {
  const cleanTitle = cleanDisplayTitle(movieTitle || 'this feature presentation');
  const defaultSynopsis = `${cleanTitle} follows an engaging journey of high-stakes drama, unexpected twists, and memorable performances.`;

  if (!rawDescription || typeof rawDescription !== 'string') {
    return defaultSynopsis;
  }

  const cacheKey = `${movieTitle || ''}::${rawDescription.slice(0, 180)}::${rawDescription.length}`;
  const cachedSynopsis = cleanMovieSynopsisCache.get(cacheKey);
  if (cachedSynopsis !== undefined) return cachedSynopsis;

  // Decode basic HTML entities
  const decoded = rawDescription
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');

  const spamLinePattern =
    /\b(?:subscribe|bell\s*icon|facebook|instagram|twitter|x\.com|telegram|whatsapp|snapchat|linkedin|pinterest|tiktok|threads|youtube\.com|youtu\.be|bit\.ly|goo\.gl|tinyurl|follow\s+us|like\s*(?:&|and|,)?\s*share|comment\s+below|for\s+more\s+movies|for\s+latest\s+updates|watch\s+more|click\s+here|log\s+on\s+to|visit\s+our|join\s+us|connect\s+with\s+us|stay\s+connected|official\s+channel|all\s+rights\s+reserved|copyright|digitally\s+powered|managed\s+by|music\s+label|audio\s+on|watch\s+official\s+full-length\s+stream|via\s+goldmines|via\s+shemaroo|via\s+pen\s+movies|via\s+ultra|via\s+rajshri|via\s+venus|via\s+t-series|do\s+not\s+forget\s+to)\b/i;

  const creditLinePrefixPattern =
    /^(?:movie(?:\s*name)?|film(?:\s*name)?|title|star\s*cast|starcast|starring|cast|actors|artists?|directed\s*by|director|produced\s*by|creative\s*producer|executive\s*producer|co-?producer|line\s*producer|producer|producers|banner|music(?:\s*by|\s*director|\s*composed\s*by)?|bgm|background\s*score|cinematograph(?:y|er)|dop|director\s*of\s*photography|edited\s*by|editor|editing|written\s*by|writer|story(?:\s*by)?|screenplay|dialogues?|lyrics|choreograph(?:y|er)|action(?:\s*director)?|stunts?|vfx|art\s*director|release\s*(?:date|year)|language|genre|label|presenter|presents|channel|duration|quality|audio|digital\s*partner|media\s*partner|pro)\s*(?:by\b|[:\-–—])/i;

  // Regex to strip inline/trailing YouTube credits like "Music by...", "Creative Producer...", "Produced by...", "Directed by..." at the end of a paragraph
  const inlineTrailingCreditsPattern =
    /(?:^|[.;|\s]+)(?:music\s*(?:by|director|composed\s*by|label)|bgm\s*by|creative\s*producers?|executive\s*producers?|co-?producers?|associate\s*producers?|line\s*producers?|produced\s*by|producers?\s*[:\-–—]|directed\s*by|directors?\s*[:\-–—]|star\s*cast\s*[:\-–—]|starcast\s*[:\-–—]|starring\s*[:\-–—]|dop\s*[:\-–—]|cinematograph(?:y|er)\s*(?:by|[:\-–—])|edited\s*by|editors?\s*[:\-–—]|banner\s*[:\-–—]|presents\s*[:\-–—]|audio\s*on\b|digital\s*partner\b|music\s*on\b)[\s:.\-–—]*.*$/gi;

  const promoIntroPrefixPattern =
    /^(?:watch\s*(?:&|and)?\s*enjoy|watch\s+.*?(?:full\s+episode|episode\s*\d+|right\s+here|on\s+crunchyroll|on\s+muse|on\s+ani-one|in\s+hindi)|presenting\s+(?:you\s+)?(?:the\s+)?(?:official\s+)?|enjoy\s+(?:the\s+)?|welcome\s+to\s+|stream\s+full\s+)/i;

  const cleanLines: string[] = [];

  for (const rawLine of decoded.split(/\r?\n/)) {
    let line = rawLine
      // Remove emojis
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ')
      // Remove URLs
      .replace(/https?:\/\/\S+/gi, ' ')
      .replace(/\b(?:www\.|bit\.ly\/|youtu\.be\/|youtube\.com\/|facebook\.com\/|instagram\.com\/|twitter\.com\/|t\.me\/)\S+/gi, ' ')
      // Remove all hashtags (#...) and social handles (@...)
      .replace(/#[a-zA-Z0-9_\u0900-\u097F]+/g, ' ')
      .replace(/@[a-zA-Z0-9_.-]+/g, ' ')
      // Remove bracketed tags like [Hindi Dub]
      .replace(/\[[^\]]*\]/g, ' ')
      // Strip inline "Watch ... Full Episode 1 right here!" sentence prefix
      .replace(/^watch\s+[^.!\n]{3,100}?(?:full\s+episode\s*\d*|right\s+here|full\s+movie|in\s+hindi(?:\s+dubbed)?)\s*[!.]*\s*/gi, '')
      .replace(/\s{2,}/g, ' ')
      .trim();

    if (!line) continue;
    // Skip divider lines
    if (/^[-=_*~•|:\s]+$/.test(line)) continue;
    // Skip lines with spam/social/subscribe keywords
    if (spamLinePattern.test(line)) continue;
    // Skip structured credit lines
    if (creditLinePrefixPattern.test(line)) continue;

    // Strip inline trailing credits e.g. "...story ends here. Music by Mahati Swara Sagar. Creative Producer: ..."
    line = line.replace(inlineTrailingCreditsPattern, '').trim();
    if (!line) continue;

    // Strip promotional intro clauses if a line starts with "Presenting South Indian Hindi Dubbed Movie..."
    if (promoIntroPrefixPattern.test(line) && /\b(?:full\s+movie|full\s+episode|episode\s*\d+|right\s+here|hindi\s+dubbed|blockbuster|hd|new\s+released|crunchyroll|muse|ani-one)\b/i.test(line)) {
      continue;
    }

    // Remove inline pipe-separated credit blocks e.g. "Movie: X | Starcast: Y | Director: Z"
    if ((line.match(/\|/g) || []).length >= 1 && /\b(?:movie|starcast|director|producer|music|banner|dop)\b/i.test(line)) {
      continue;
    }

    // Strip leading "Synopsis:", "Storyline:", "Plot:", "Summary:" prefixes
    line = line
      .replace(/^(?:synopsis|storyline|story|plot|summary|description|about\s+the\s+movie)\s*[:\-–—]+\s*/i, '')
      .replace(inlineTrailingCreditsPattern, '')
      .trim();

    if (line.length >= 20) {
      cleanLines.push(line);
    }
  }

  const joined = cleanLines
    .join(' ')
    .replace(inlineTrailingCreditsPattern, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  const result =
    joined.length >= 30
      ? joined.length > 520
        ? `${joined.slice(0, 517).replace(/\s+\S*$/, '')}...`
        : joined
      : defaultSynopsis;

  if (cleanMovieSynopsisCache.size > 15000) cleanMovieSynopsisCache.clear();
  cleanMovieSynopsisCache.set(cacheKey, result);
  return result;
}

export const mapRawYoutubeItemToAnime = (
  item: any,
  defaultCategory: string,
  channelLabel: string,
  defaultAudio?: string,
  customGenre?: string
): Anime | null => {
  const videoId = item?.id?.videoId || item?.id;
  if (!videoId || typeof videoId !== 'string') return null;
  const snippet = item?.snippet || {};
  const rawTitle = (snippet?.title || 'YouTube Stream')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
  const title = cleanDisplayTitle(rawTitle);
  const rawDescription = String(snippet?.description || '');
  const authoritativeChannel = String(snippet?.channelTitle || channelLabel || '').trim();

  const thumbnails = snippet?.thumbnails || {};
  const bestThumb =
    thumbnails?.maxres?.url ||
    thumbnails?.high?.url ||
    thumbnails?.medium?.url ||
    `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

  const year = snippet?.publishedAt ? new Date(snippet.publishedAt).getFullYear() : 2025;
  const isAnime =
    authoritativeChannel.toLowerCase().includes('muse') ||
    authoritativeChannel.toLowerCase().includes('ani-one') ||
    authoritativeChannel.toLowerCase().includes('crunchyroll') ||
    title.toLowerCase().includes('episode') ||
    defaultCategory.toLowerCase().includes('anime');

  if (isBlockedMovieOrClipContent(title, rawDescription, isAnime)) {
    return null;
  }

  if (!isAnime && !isVerifiedOfficialMovieChannel(authoritativeChannel)) {
    return null;
  }

  const verifiedDurationSec = Number(item._durationSeconds || 0);
  if (!isAnime && verifiedDurationSec < MIN_FULL_MOVIE_SECONDS) {
    return null;
  }
  if (isAnime && verifiedDurationSec > 0 && verifiedDurationSec < MIN_ANIME_EPISODE_SECONDS) {
    return null;
  }

  const extractedCredits = extractCreditsFromRawDescription(rawDescription, rawTitle);
  const cleanDescription = cleanMovieSynopsis(rawDescription, title);

  return {
    id: `yt-${videoId}`,
    youtubeVideoId: videoId,
    title,
    originalTitle: rawTitle,
    description: cleanDescription,
    director: extractedCredits.director,
    producer: extractedCredits.producer,
    cast: extractedCredits.starcast,
    posterUrl: bestThumb,
    bannerUrl: bestThumb,
    rating: 4.9,
    releaseYear: year,
    type: isAnime ? 'TV Series' : 'Movie',
    genres: isAnime
      ? ['Anime', 'Action', 'Fantasy']
      : [customGenre || 'Action', 'Drama', 'Feature Film'].filter(Boolean),
    category: isAnime ? 'Anime' : defaultCategory,
    totalSeasons: 1,
    totalEpisodes: isAnime ? 12 : 1,
    audioLanguages: defaultAudio ? [defaultAudio] : isAnime ? ['Hindi Dub', 'Japanese'] : ['Hindi'],
    status: 'Completed',
    videoUrl: `https://www.youtube.com/embed/${videoId}?autoplay=1&controls=0&modestbranding=1&rel=0&iv_load_policy=3&disablekb=1&playsinline=1&enablejsapi=1`,
    streamType: 'embed',
    duration: item._formattedDuration || (isAnime ? '24m' : '1h 30m'),
    durationSeconds: verifiedDurationSec || (isAnime ? 1440 : 5400),
    channelTitle: authoritativeChannel,
    source: 'youtube-official',
    published: true,
    isTrending: true,
    isPopular: true,
    isAdminPost: false,
  };
};

/**
 * Fetch movies for a specific YouTube category with strict 60+ min (`>= 3600s`) verification & pagination.
 * Merges with permanent vault and NEVER wipes existing items on quota or network errors.
 */
export async function fetchYoutubeCategoryMovies(
  categoryId: string,
  pageToken?: string,
  maxResults = 12
): Promise<YoutubeCategoryResult> {
  const catKey = categoryId.toLowerCase();
  const config = YOUTUBE_MOVIE_CATEGORIES[catKey] || YOUTUBE_MOVIE_CATEGORIES.trending;
  const vault = loadPermanentVault();
  const existingVaultCat = vault.categories[config.id];

  // 1. Try server proxy (which verifies India restrictions, embeds, and >= 3600s movie duration)
  try {
    const url = resolveBackendApiUrl(
      `/api/youtube/category-movies?category=${encodeURIComponent(config.id)}&maxResults=${maxResults}${
        pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''
      }`
    );
    const res = await fetch(url);
    if (isValidJsonResponse(res)) {
      const data = await res.json();
      if (data?.success && Array.isArray(data?.items) && data.items.length > 0) {
        const saved = saveCategoryToPermanentVault(config.id, data.items, data.nextPageToken || null);
        return {
          category: config.id,
          categoryInfo: config,
          items: pageToken ? deduplicateAnimeList(data.items) : saved.items,
          nextPageToken: data.nextPageToken || saved.nextPageToken,
        };
      }
      if (data?.vaultProtected) {
        return {
          category: config.id,
          categoryInfo: config,
          items: existingVaultCat?.items || [],
          nextPageToken: existingVaultCat?.nextPageToken || null,
        };
      }
    }
  } catch {
    // fallback to vault
  }

  // If we already have vault items for the initial page, return them immediately without wasting client quota
  if ((!pageToken && existingVaultCat && existingVaultCat.items.length > 0) || areAllClientYoutubeKeysExhausted()) {
    return {
      category: config.id,
      categoryInfo: config,
      items: existingVaultCat?.items || [],
      nextPageToken: existingVaultCat?.nextPageToken || null,
    };
  }

  // 2. Client fallback with strict videoDuration=long, videoEmbeddable=true, regionCode=IN + >= 4800s (80m+) & official channel check
  try {
    const queriesToRun =
      !pageToken && Array.isArray(config.queries) && config.queries.length > 0
        ? config.queries
        : [config.query];
    const perQueryMax =
      queriesToRun.length > 1
        ? Math.max(6, Math.ceil(maxResults / queriesToRun.length) + 3)
        : Math.max(maxResults, 15);

    const collectedRaw: any[] = [];
    let resolvedNextPageToken: string | null = null;

    for (const q of queriesToRun) {
      const res = await fetchWithKeyRotation((key) =>
        `https://www.googleapis.com/youtube/v3/search?part=snippet&q=${encodeURIComponent(
          q
        )}&maxResults=${Math.min(25, perQueryMax)}&type=video&videoDuration=long&videoEmbeddable=true&regionCode=IN&relevanceLanguage=hi&key=${key}${
          pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''
        }`
      );
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.items)) {
          collectedRaw.push(...data.items);
        }
        if (!resolvedNextPageToken && data?.nextPageToken) {
          resolvedNextPageToken = data.nextPageToken;
        }
      }
    }

    const isAnimeCat = config.id === 'anime';
    const minDurationSec = isAnimeCat ? MIN_ANIME_EPISODE_SECONDS : MIN_FULL_MOVIE_SECONDS;
    const verifiedRaw = await verifyClientYoutubeVideosDuration(
      collectedRaw,
      minDurationSec,
      isAnimeCat,
      !isAnimeCat
    );

    const rawList = verifiedRaw
      .map((it: any) =>
        mapRawYoutubeItemToAnime(
          it,
          config.category,
          it?.snippet?.channelTitle || config.badge,
          config.lang,
          config.genre
        )
      )
      .filter(Boolean) as Anime[];

    const items = deduplicateAnimeList(rawList);
    if (items.length > 0) {
      const saved = saveCategoryToPermanentVault(config.id, items, resolvedNextPageToken);
      return {
        category: config.id,
        categoryInfo: config,
        items: pageToken ? items : saved.items,
        nextPageToken: resolvedNextPageToken || saved.nextPageToken,
      };
    }
  } catch {
    // fallback to vault
  }

  // Strict No-Wipe Fallback: Always return existing clean vault items if API fails (or [] if none)
  return {
    category: config.id,
    categoryInfo: config,
    items: existingVaultCat?.items || [],
    nextPageToken: existingVaultCat?.nextPageToken || null,
  };
}

/**
 * Fetch initial overview of all YouTube movie & anime categories.
 * Merges with permanent vault and never overwrites populated categories with empty arrays.
 */
export async function fetchInitialAllCategoriesLibrary(): Promise<
  Record<string, { items: Anime[]; nextPageToken: string | null; info: YoutubeCategoryItem }>
> {
  const vault = loadPermanentVault();
  const resultFromVault: Record<string, { items: Anime[]; nextPageToken: string | null; info: YoutubeCategoryItem }> = {};

  YOUTUBE_CATEGORIES_LIST.forEach((cat) => {
    const existing = vault.categories[cat.id];
    if (existing && existing.items.length > 0) {
      resultFromVault[cat.id] = {
        items: existing.items,
        nextPageToken: existing.nextPageToken,
        info: cat,
      };
    }
  });

  try {
    const res = await fetch(resolveBackendApiUrl('/api/youtube/categories-initial'));
    if (isValidJsonResponse(res)) {
      const data = await res.json();
      if (data?.success && data?.categories) {
        const cleaned: Record<string, { items: Anime[]; nextPageToken: string | null; info: YoutubeCategoryItem }> = {
          ...resultFromVault,
        };
        Object.entries(data.categories).forEach(([k, val]: [string, any]) => {
          const catConfig = YOUTUBE_MOVIE_CATEGORIES[k] || val?.info;
          if (val && Array.isArray(val.items)) {
            const validIncoming = deduplicateAnimeList(val.items);
            if (validIncoming.length > 0) {
              const saved = saveCategoryToPermanentVault(k, validIncoming, val.nextPageToken || null);
              cleaned[k] = {
                items: saved.items,
                nextPageToken: saved.nextPageToken,
                info: catConfig,
              };
            } else if (resultFromVault[k]) {
              cleaned[k] = resultFromVault[k];
            }
          }
        });
        if ( Object.keys(cleaned).length > 0 || data?.vaultProtected ) {
          return cleaned;
        }
      }
    }
  } catch {
    // fallback to vault
  }

  // Only fetch categories that are not yet populated in the permanent vault
  const out: Record<string, { items: Anime[]; nextPageToken: string | null; info: YoutubeCategoryItem }> = {
    ...resultFromVault,
  };
  if (areAllClientYoutubeKeysExhausted()) {
    return out;
  }

  const missingCategories = YOUTUBE_CATEGORIES_LIST.filter(
    (cat) => !out[cat.id] || out[cat.id].items.length === 0
  );

  if (missingCategories.length > 0) {
    const promises = missingCategories.map(async (cat) => {
      const res = await fetchYoutubeCategoryMovies(cat.id, undefined, 8);
      if (res.items.length > 0) {
        out[cat.id] = {
          items: res.items,
          nextPageToken: res.nextPageToken,
          info: cat,
        };
      }
    });
    await Promise.allSettled(promises);
  }

  return out;
}

/**
 * Fetch official content from Indian channels.
 * Merges with permanent vault and never deletes previously loaded items.
 */
export async function fetchOfficialYoutubeContent(): Promise<YoutubeOfficialContentResponse> {
  // Pure Admin & Firestore catalog: Auto-scraped external channels are disabled to ensure
  // only titles manually published from the Admin Panel or stored in Firestore appear.
  return {
    items: [],
    byChannel: {},
  };
}

/**
 * Universal Search on YouTube Data API v3 with strict duration verification (>= 3600s movies / >= 1080s anime) & nextPageToken.
 * Permanently saves discovered movies/anime into `anivora_permanent_vault_v1`.
 */
export async function searchYoutubeContent(
  searchQuery: string,
  pageToken?: string
): Promise<YoutubeSearchResult> {
  const q = searchQuery.trim();
  if (!q) return { items: [], nextPageToken: null };

  const searchVaultKey = `${q.toLowerCase()}_${pageToken || 'p1'}`;
  const vault = loadPermanentVault();
  const existingSearch = vault.searches[searchVaultKey];

  // 1. Try server proxy (includes videoDuration=long, regionCode=IN, and strict duration validation)
  try {
    const url = resolveBackendApiUrl(
      `/api/youtube/search?q=${encodeURIComponent(q)}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`
    );
    const res = await fetch(url);
    if (isValidJsonResponse(res)) {
      const data = await res.json();
      if (data?.success && Array.isArray(data?.items) && data.items.length > 0) {
        const uniqueItems = deduplicateAnimeList(data.items);
        const nextPageToken = data.nextPageToken || null;
        if (uniqueItems.length > 0) {
          const merged = mergeAnimeVaultLists(existingSearch?.items || [], uniqueItems);
          vault.searches[searchVaultKey] = { items: merged, nextPageToken };
          vault.allItems = mergeAnimeVaultLists(vault.allItems, merged);
          persistPermanentVault(vault);
          return {
            items: merged,
            nextPageToken,
          };
        }
      }
    }
  } catch {
    // fallback
  }

  if (existingSearch && existingSearch.items.length > 0) {
    return existingSearch;
  }

  // 2. Direct client fallback with strict videoDuration=long, videoEmbeddable=true, regionCode=IN + >= 4800s & official channel check
  try {
    const isAnimeQuery = /\b(anime|episode|season|dub|sub|naruto|one\s+piece|demon\s+slayer|jujutsu|solo\s+leveling|dragon\s+ball|bleach)\b/i.test(
      q
    );
    const minSec = isAnimeQuery ? MIN_ANIME_EPISODE_SECONDS : MIN_FULL_MOVIE_SECONDS;

    const res = await fetchWithKeyRotation((key) =>
      `https://www.googleapis.com/youtube/v3/search?part=snippet&q=${encodeURIComponent(
        isAnimeQuery ? `${q} full episode` : `${q} full movie`
      )}&maxResults=20&type=video&videoDuration=long&videoEmbeddable=true&regionCode=IN&key=${key}${
        pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''
      }`
    );
    if (res.ok) {
      const data = await res.json();
      const verifiedRaw = await verifyClientYoutubeVideosDuration(
        data?.items || [],
        minSec,
        isAnimeQuery,
        !isAnimeQuery
      );
      const rawList = verifiedRaw
        .map((it: any) =>
          mapRawYoutubeItemToAnime(
            it,
            isAnimeQuery ? 'Anime' : 'Full Movie',
            it?.snippet?.channelTitle || 'YouTube Official',
            'Hindi'
          )
        )
        .filter(Boolean) as Anime[];
      const items = deduplicateAnimeList(rawList);
      const nextPageToken = data?.nextPageToken || null;
      if (items.length > 0) {
        const merged = mergeAnimeVaultLists(existingSearch?.items || [], items);
        vault.searches[searchVaultKey] = { items: merged, nextPageToken };
        vault.allItems = mergeAnimeVaultLists(vault.allItems, merged);
        persistPermanentVault(vault);
        return {
          items: merged,
          nextPageToken,
        };
      }
    }
  } catch {
    // fallback to vault
  }

  return existingSearch || { items: [], nextPageToken: null };
}

function normalizeSeriesCoreTitle(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(
      /\b(?:season\s*\d+|s\d+|cour\s*\d+|part\s*\d+|episodes?|ep\.?\s*\d*|full|playlists?|anime|hindi|english|japanese|tamil|telugu|dub|sub|dubbed|subbed|muse|asia|india|ani[-\s]*one|crunchyroll|netflix|official|hd|720p|1080p|4k|tv|series|all|complete)\b/gi,
      ' '
    )
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function doesPlaylistTitleMatchAnime(playlistTitle: string, animeTitle: string): boolean {
  const rawPlLower = String(playlistTitle || '').toLowerCase();
  if (
    /\b(?:top\s*\d+|best\s*anime|all\s*anime|new\s*anime|marathon|compilation|various|episode\s*1\s*collection)\b/i.test(
      rawPlLower
    )
  ) {
    return false;
  }

  const coreAnime = normalizeSeriesCoreTitle(animeTitle);
  const corePl = normalizeSeriesCoreTitle(playlistTitle);
  if (!coreAnime || !corePl) return false;

  if (corePl === coreAnime || corePl.includes(coreAnime)) {
    return true;
  }
  if (corePl.length >= 4 && coreAnime.includes(corePl)) {
    return true;
  }

  const animeTokens = coreAnime.split(' ').filter((t) => t.length >= 2);
  if (animeTokens.length === 0) return false;

  const plTokenSet = new Set(corePl.split(' ').filter((t) => t.length >= 2));
  const matchedTokens = animeTokens.filter((t) => plTokenSet.has(t));

  if (animeTokens.length <= 2) {
    return matchedTokens.length === animeTokens.length;
  }
  return matchedTokens.length >= Math.ceil(animeTokens.length * 0.8);
}

export function doesEpisodeTitleMatchAnime(episodeTitle: string, animeTitle?: string): boolean {
  if (!animeTitle || !animeTitle.trim()) return true;
  const rawEp = String(episodeTitle || '').trim();
  if (!rawEp) return true;

  if (doesPlaylistTitleMatchAnime(rawEp, animeTitle)) {
    return true;
  }

  // Check if the episode title has a show prefix before "Episode X" / "- Ep X" / "| Episode X"
  const prefixMatch = rawEp.match(/^(.+?)(?:\s*[-–—|:]\s*|\s+)(?:season\s*\d+\s*)?(?:episode|ep\.?|e|#)\s*0*\d+/i);
  if (prefixMatch && prefixMatch[1]) {
    const prefixCore = normalizeSeriesCoreTitle(prefixMatch[1]);
    // If there is a distinct show title prefix (>= 4 chars) and it does NOT match the requested anime, reject it!
    if (prefixCore.length >= 4 && !doesPlaylistTitleMatchAnime(prefixMatch[1], animeTitle)) {
      return false;
    }
  }

  return true;
}

export async function searchAnimeSeasonsPlaylists(animeTitle: string): Promise<AnimeSeasonPlaylist[]> {
  const cleanTitle = animeTitle.replace(/(season|s\d+|cour\s*\d+|part\s*\d+|dub|sub)/gi, '').trim();
  if (!cleanTitle) return [];

  const cleanKey = cleanTitle.toLowerCase();
  const vault = loadPermanentVault();
  const rawExistingSeasons = vault.seasonsByTitle[cleanKey] || [];
  const existingSeasons = rawExistingSeasons.filter((s) =>
    doesPlaylistTitleMatchAnime(s?.title || '', cleanTitle)
  );
  if (existingSeasons.length !== rawExistingSeasons.length) {
    vault.seasonsByTitle[cleanKey] = existingSeasons;
    persistPermanentVault(vault);
  }

  try {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 4500) : null;
    try {
      const res = await fetch(
        resolveBackendApiUrl(`/api/youtube/anime-seasons?title=${encodeURIComponent(cleanTitle)}`),
        ctrl ? { signal: ctrl.signal } : undefined
      );
      if (isValidJsonResponse(res)) {
        const data = await res.json();
        if (data?.success && Array.isArray(data?.seasons) && data.seasons.length > 0) {
          const verifiedSeasons = data.seasons.filter((s: any) =>
            doesPlaylistTitleMatchAnime(s?.title || '', cleanTitle)
          );
          if (verifiedSeasons.length > 0) {
            return saveSeasonsToPermanentVault(cleanKey, verifiedSeasons);
          }
        }
        if (data?.vaultProtected) {
          return existingSeasons;
        }
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch {
    // fallback to direct YouTube API
  }

  if (existingSeasons.length > 0 || areAllClientYoutubeKeysExhausted()) {
    return existingSeasons;
  }

  // Direct client fallback with automatic key rotation & strict title verification
  try {
    const res = await fetchWithKeyRotation((key) =>
      `https://www.googleapis.com/youtube/v3/search?part=snippet&q=${encodeURIComponent(
        `${cleanTitle} anime season full episodes playlist`
      )}&maxResults=10&type=playlist&regionCode=IN&key=${key}`
    );
    if (!res.ok) return existingSeasons;
    const data = await res.json();
    const items = data?.items || [];
    const playlistIds = items.map((it: any) => it?.id?.playlistId).filter(Boolean);
    if (playlistIds.length === 0) return existingSeasons;

    const detRes = await fetchWithKeyRotation((key) =>
      `https://www.googleapis.com/youtube/v3/playlists?part=snippet,contentDetails&id=${playlistIds.join(
        ','
      )}&key=${key}`
    );
    if (!detRes.ok) return existingSeasons;
    const detData = await detRes.json();
    const plItems = detData?.items || [];

    const seasons: AnimeSeasonPlaylist[] = [];
    let detectedCounter = 1;

    for (const pl of plItems) {
      const itemCount = Number(pl?.contentDetails?.itemCount || 0);
      if (itemCount < 6) continue; // Strict filter: must have at least 6 episodes

      const rawPlTitle = pl?.snippet?.title || '';
      if (isTrailerOrShortClipTitle(rawPlTitle, true)) continue;
      // Strict isolation: only accept playlists whose title actually matches the requested anime!
      if (!doesPlaylistTitleMatchAnime(rawPlTitle, cleanTitle)) continue;

      const plTitle = rawPlTitle.toLowerCase();
      let sNum = detectedCounter;
      const sMatch = plTitle.match(/(?:season|s)\s*(\d+)/i);
      if (sMatch && sMatch[1]) {
        sNum = parseInt(sMatch[1], 10);
      } else if (plTitle.includes('season 2') || plTitle.includes('s2')) {
        sNum = 2;
      } else if (plTitle.includes('season 3') || plTitle.includes('s3')) {
        sNum = 3;
      } else if (plTitle.includes('season 4') || plTitle.includes('s4')) {
        sNum = 4;
      }

      if (!seasons.some((s) => s.seasonNumber === sNum)) {
        seasons.push({
          seasonNumber: sNum,
          title: rawPlTitle || `${cleanTitle} - Season ${sNum}`,
          playlistId: pl.id,
          itemCount,
        });
        detectedCounter++;
      }
    }

    seasons.sort((a, b) => a.seasonNumber - b.seasonNumber);
    if (seasons.length > 0) {
      return saveSeasonsToPermanentVault(cleanKey, seasons);
    }
    return existingSeasons;
  } catch {
    return existingSeasons;
  }
}

/**
 * Fetch all full-length (18+ min / >= 1080s) episodes for a YouTube playlist ID
 * using `playlistItems` + `videos.list` (`part=contentDetails,status`) with permanent vault storage
 * and strict per-anime episode isolation.
 */
export async function fetchYoutubePlaylistEpisodes(
  playlistId: string,
  expectedAnimeTitle?: string,
  targetAnimeId?: string
): Promise<any[]> {
  const pId = playlistId.trim();
  if (!pId) return [];

  const isolateEpisodes = (rawList: any[]): any[] => {
    return sortEpisodesAscending(
      (rawList || [])
        .filter((ep: any) => {
          if (!ep) return false;
          if (typeof ep.durationSeconds === 'number' && ep.durationSeconds > 0 && ep.durationSeconds < 1080) {
            return false;
          }
          if (isTrailerOrShortClipTitle(ep.title || '', true)) {
            return false;
          }
          if (expectedAnimeTitle && !doesEpisodeTitleMatchAnime(ep.title || '', expectedAnimeTitle)) {
            return false;
          }
          return true;
        })
        .map((ep: any, idx: number) => {
          const parsed = extractEpisodeMetaFromTitle(ep.title, Number(ep.episodeNumber) || idx + 1);
          const sNum = Number(ep.seasonNumber) || parsed.seasonNumber || 1;
          const eNum = parsed.episodeNumber || Number(ep.episodeNumber) || idx + 1;
          const scopedAnimeId = targetAnimeId || ep.animeId || `yt-pl-${pId}`;
          return {
            ...ep,
            id: targetAnimeId
              ? `${targetAnimeId}-yt-${ep.youtubeVideoId || `s${sNum}e${eNum}`}`
              : ep.id || `yt-ep-${ep.youtubeVideoId || idx}`,
            animeId: scopedAnimeId,
            seasonNumber: sNum,
            episodeNumber: eNum,
          };
        })
    );
  };

  const vault = loadPermanentVault();
  const existingEpisodes = isolateEpisodes(vault.episodesByPlaylistId[pId] || []);

  try {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 4500) : null;
    try {
      const res = await fetch(
        resolveBackendApiUrl(`/api/youtube/playlist-items?playlistId=${encodeURIComponent(pId)}`),
        ctrl ? { signal: ctrl.signal } : undefined
      );
      if (isValidJsonResponse(res)) {
        const data = await res.json();
        if (data?.success && Array.isArray(data?.episodes) && data.episodes.length > 0) {
          const saved = saveEpisodesToPermanentVault(pId, data.episodes);
          return isolateEpisodes(saved);
        }
        if (data?.vaultProtected) {
          return existingEpisodes;
        }
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch {
    // fallback to direct YouTube API
  }

  if (existingEpisodes.length > 0 || areAllClientYoutubeKeysExhausted()) {
    return existingEpisodes;
  }

  // Direct client fallback with key rotation, pagination, and strict >= 1080s (18+ min) duration check via videos.list
  try {
    const rawEpisodes: any[] = [];
    let pageToken: string | undefined = undefined;
    let pageCount = 0;

    while (pageCount < 3) {
      const currentPageToken = pageToken;
      const res = await fetchWithKeyRotation((key) => {
        let url = `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet,contentDetails&playlistId=${encodeURIComponent(
          pId
        )}&maxResults=50&key=${key}`;
        if (currentPageToken) {
          url += `&pageToken=${encodeURIComponent(currentPageToken)}`;
        }
        return url;
      });

      if (!res.ok) break;
      const data = await res.json();
      const rawItems = data?.items || [];

      const candidateItems = rawItems
        .map((item: any, idx: number) => {
          const snippet = item?.snippet || {};
          const resourceId = snippet?.resourceId || {};
          const videoId = resourceId?.videoId || item?.contentDetails?.videoId;
          if (!videoId) return null;

          const title = (snippet?.title || 'Anime Episode')
            .replace(/&amp;/g, '&')
            .replace(/&#39;/g, "'")
            .replace(/&quot;/g, '"')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>');

          if (isTrailerOrShortClipTitle(title, true)) {
            return null;
          }

          const thumbnails = snippet?.thumbnails || {};
          const thumb =
            thumbnails?.maxres?.url ||
            thumbnails?.high?.url ||
            thumbnails?.medium?.url ||
            `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

          const playlistPos =
            typeof snippet?.position === 'number' && Number.isFinite(snippet.position)
              ? snippet.position
              : rawEpisodes.length + idx;

          return {
            videoId,
            title,
            thumb,
            playlistPos,
          };
        })
        .filter(Boolean) as Array<{ videoId: string; title: string; thumb: string; playlistPos: number }>;

      if (candidateItems.length > 0) {
        const videoIds = candidateItems.map((c) => c.videoId);
        const durationMap = new Map<string, { durationSec: number; embeddable: boolean }>();

        try {
          const vRes = await fetchWithKeyRotation((key) =>
            `https://www.googleapis.com/youtube/v3/videos?part=contentDetails,status&id=${encodeURIComponent(
              videoIds.slice(0, 50).join(',')
            )}&key=${key}`
          );
          if (vRes.ok) {
            const vData = await vRes.json();
            for (const v of vData?.items || []) {
              if (!v?.id) continue;
              const sec = parseIso8601DurationToSeconds(v?.contentDetails?.duration);
              const embeddable = v?.status?.embeddable !== false && v?.status?.privacyStatus !== 'private';
              durationMap.set(v.id, { durationSec: sec, embeddable });
            }
          }
        } catch {
          // ignore duration lookup error
        }

        for (const cand of candidateItems) {
          const meta = durationMap.get(cand.videoId);
          // Strictly require >= 1080 seconds (18+ minutes) for every anime episode
          if (!meta || !meta.embeddable || meta.durationSec < 1080) {
            continue;
          }

          const parsed = extractEpisodeMetaFromTitle(cand.title, cand.playlistPos + 1 || rawEpisodes.length + 1);
          rawEpisodes.push({
            id: `yt-ep-${cand.videoId}`,
            animeId: `yt-pl-${pId}`,
            seasonNumber: parsed.seasonNumber,
            episodeNumber: parsed.episodeNumber,
            playlistPosition: cand.playlistPos,
            title: cand.title,
            duration: formatDurationFromSeconds(meta.durationSec, true),
            durationSeconds: meta.durationSec,
            thumbnailUrl: cand.thumb,
            videoUrl: `https://www.youtube.com/embed/${cand.videoId}?autoplay=1&controls=0&modestbranding=1&rel=0&iv_load_policy=3&disablekb=1&playsinline=1&enablejsapi=1`,
            streamType: 'embed',
            published: true,
            youtubeVideoId: cand.videoId,
          });
        }
      }

      pageToken = data?.nextPageToken;
      pageCount++;
      if (!pageToken || rawItems.length === 0) break;
    }

    const sortedAll = sortEpisodesAscending(rawEpisodes);
    if (sortedAll.length > 0) {
      const saved = saveEpisodesToPermanentVault(pId, sortedAll);
      return isolateEpisodes(saved);
    }
  } catch {
    // fallback to vault
  }

  return existingEpisodes;
}
