import VERIFIED_NEW_BATCH_374 from '../data/verifiedNewBatch374.json';
import { CURATED_HINDI_ENGLISH_MOVIES } from '../data/curatedHindiEnglishMovies';
import {
  ServerCacheBucket,
  VideoQualityOption,
  clearFastestServerIfMatches,
  clearPinnedEmbedHost,
  getFastestServerEntry,
  getLastWorkingServerSlotId,
  getPinnedEmbedHost,
  getSavedCaptionsEnabled,
  getSavedPrefAudio,
  getSavedPrefSubtitle,
  getSavedVideoQuality,
  getWorkingServerForVideo,
} from './playbackPreferences';
import { getCachedStreamProviders } from './streamProviders/providerRegistryService';
import { getBackendApiOrigin, isNativeCapacitorApk } from '../utils/apiBaseUrl';
import {
  getVideoServerLockState,
  isVideoServerLockedForClient,
} from './videoServerLockService';

/**
 * ============================================================================
 * ANIVORA FOUR-SERVER (SERVER 1 - SERVER 4) DUAL-AUDIO (HI / EN) CONFIG
 * ============================================================================
 *
 * Fast 4-server architecture (Server 1..4) with exact title, mediaType,
 * season, and episode matching, Hindi (HI) / English (EN) audio selection,
 * ~2s fast failover, RotateCcw switching, preconnect warm-up, and localStorage caching.
 */

export const FAST_STREAM_SERVER_ORIGINS = Object.freeze([
  'https://embed.vidrift.in',
  'https://vidnest.fun',
  'https://www.viduki.net',
  'https://vidrock.net',
  'https://vidprime.top',
] as const);

const SERVER_1_VIDRIFT_MEDIA_ORIGINS = Object.freeze([
  'https://macdn.hakunaymatata.com',
] as const);

let fastServersPreconnected = false;

export function preconnectFastStreamingServers(): void {
  if (fastServersPreconnected || typeof document === 'undefined') return;
  const head = document.head || document.getElementsByTagName('head')[0];
  if (!head) return;
  fastServersPreconnected = true;
  try {
    const originsToPreconnect = [
      ...FAST_STREAM_SERVER_ORIGINS,
      ...SERVER_1_VIDRIFT_MEDIA_ORIGINS,
    ];
    for (const origin of originsToPreconnect) {
      if (!head.querySelector(`link[rel="preconnect"][href="${origin}"]`)) {
        const pre = document.createElement('link');
        pre.rel = 'preconnect';
        pre.href = origin;
        pre.crossOrigin = 'anonymous';
        head.appendChild(pre);
      }
      if (!head.querySelector(`link[rel="dns-prefetch"][href="${origin}"]`)) {
        const dns = document.createElement('link');
        dns.rel = 'dns-prefetch';
        dns.href = origin;
        head.appendChild(dns);
      }
    }
  } catch {
    // ignore DOM injection errors in restricted contexts
  }
}

const prewarmedVidriftUrls = new Set<string>();

export function prewarmServer1VidriftEmbed(
  tmdbId: number,
  isSeries: boolean = false,
  season: number = 1,
  episode: number = 1
): void {
  const safeId = Math.max(0, Math.floor(Number(tmdbId) || 0));
  if (safeId <= 0 || typeof document === 'undefined') return;
  preconnectFastStreamingServers();
  const s = Math.max(1, Math.floor(Number(season) || 1));
  const e = Math.max(1, Math.floor(Number(episode) || 1));
  const targetUrl = isSeries
    ? `https://embed.vidrift.in/embed/tv/${safeId}/${s}/${e}?autoplay=1`
    : `https://embed.vidrift.in/embed/movie/${safeId}?autoplay=1`;
  if (prewarmedVidriftUrls.has(targetUrl)) return;
  prewarmedVidriftUrls.add(targetUrl);

  try {
    const body = document.body;
    if (!body) return;
    const warmFrame = document.createElement('iframe');
    warmFrame.src = targetUrl;
    warmFrame.setAttribute('sandbox', '');
    warmFrame.setAttribute('aria-hidden', 'true');
    warmFrame.tabIndex = -1;
    warmFrame.style.cssText =
      'position:fixed;width:1px;height:1px;left:-9999px;top:-9999px;opacity:0;pointer-events:none;border:0;';
    const cleanup = () => {
      try {
        warmFrame.src = 'about:blank';
        warmFrame.remove();
      } catch {
        // ignore cleanup error
      }
    };
    warmFrame.addEventListener('load', cleanup, { once: true });
    warmFrame.addEventListener('error', cleanup, { once: true });
    body.appendChild(warmFrame);
    window.setTimeout(cleanup, 4500);
  } catch {
    // ignore prewarm errors
  }
}

export type MantriSarvaCategory = 'movie' | 'series' | 'anime';

export interface EmbedServerOption {
  id: string;
  label: string;
  shortLabel: string;
  badge: string;
  host: string;
  url: string;
  hindiFriendly?: boolean;
  onlyHindi?: boolean;
  priority?: number;
  qualityScore?: number;
}

export function isOnlyHindiServerSlotId(rawSlotId?: string | null): boolean {
  const s = String(rawSlotId || '').trim().toLowerCase();
  return (
    s === 'server-2' ||
    s === 'server-3' ||
    s === 'server-4' ||
    s === 'server-5' ||
    s === 's2' ||
    s === 's3' ||
    s === 's4' ||
    s === 's5'
  );
}

export interface EmbedCatalogOverrides {
  videoId?: string;
  audioPref?: string;
  subPref?: string;
  captionsOn?: boolean;
  qualityPref?: VideoQualityOption;
  isAnime?: boolean;
  anilistId?: number;
  malId?: number;
  title?: string;
  originalLanguage?: string;
}

export interface MantriSarvaSlotContext {
  videoId: string;
  tmdbId: number;
  isSeries: boolean;
  isAnime: boolean;
  season: number;
  episode: number;
  anilistId: number;
  malId: number;
  title: string;
  originalLanguage: string;
  isIndianContent: boolean;
  audioPref: string;
  subParam: string;
  qualityPref: VideoQualityOption;
  langQuery: string;
  animeSubOrDub: 'sub' | 'dub';
}

export interface MantriSarvaServerSlot {
  id: string;
  label: string;
  shortLabel: string;
  badge: string;
  host: string;
  priority: number;
  categories: MantriSarvaCategory[];
  hindiFriendly?: boolean;
  onlyHindi?: boolean;
  enabled?: boolean;
  buildUrl: (ctx: MantriSarvaSlotContext) => string | null;
}

export const COMPANION_HINDI_HOST = 'anivora.hindi';

/**
 * Cleared, legacy, dead, English-only, or blocked embed hosts that must never be
 * used or restored from localStorage/sessionStorage.
 */
function getRemovedOrPoisonedEmbedHostRegex(): RegExp {
  return /(?:4movie\.in|bingeapi\.st|nxsha\.app|framextv\.fun|youplex\.site|zxcstream\.cc|gdriveplayer\.us|vidzee\.wtf|xpass\.top|vidout\.pages\.dev|vidqueen\.st|vidbolt\.xyz|vidlux\.xyz|proton(?:movies|embed|stream|video|player)?\.|protonmovies|protonembed|protonstream|nebula(?:movies|embed|stream|video|player)?\.|nebulaembed|nebulastream|light(?:movies|embed|stream|video|player)?\.|lightembed|lightstream|embedwave\.cc|cinesrc\.st|cinemaos\.(?:tech|live)|123embed\.net|vsembed\.ru|vidsrcme\.ru|vidsrc-embed\.(?:ru|su)|vidsrc\.(?:sh|to|me|net|xyz|in|pm|cc|su|wtf|pk|icu|vip|rip|buzz|dev|win)|vidlink\.pro|multiembed\.mov|streamingnow\.mov|superembed\.stream|stream-hub\.co|embed-api\.stream|yapgrid\.com|moviesapi\.(?:to|club)|youtube\.com|youtu\.be|youtube-nocookie\.com|primesrc\.me|anyembed\.xyz|anivora\.hindi|vidcore\.(?:io|net)|flixer\.cx|111movies\.(?:net|com)|vidmario\.net|vidspark\.to|nontongo\.win|mappletv\.uk|mapple\.(?:uk|tv|fun)|vixsrc\.to|megaplay\.buzz|2embed\.(?:stream|cc|skin|org)|autoembed\.(?:co|cc|me|pro)|smashystream\.(?:com|xyz)|videm\.buzz|vidjoy\.pro|flicky\.host|rivestream\.(?:xyz|net|org|live)|vidplus\.to|videasy\.(?:to|net)|vidking\.net|embed\.su|spencerdevs\.xyz|vidbinge\.(?:dev|to|com)|vidstorm\.(?:ru|to)|vidfast\.(?:vc|pro|in)|vidup\.to|embedmaster\.link|vidora\.su|movietvapi\.stream|rgshows\.me|hexa\.(?:watch|su)|xprime\.tv|cineby\.app|screenscape\.fun|vidstream\.pro|fantastic-planet__1973|yellow-submarine-1968_film|The_Curious_Adventures_of_Mr\._Wonderbird)/i;
}

export const REMOVED_OR_POISONED_EMBED_HOST_REGEX = getRemovedOrPoisonedEmbedHostRegex();

export const SAFE_EXTERNAL_EMBED_HOST_REGEX =
  /(?:^|\.)(?:vidrift\.in|vidnest\.fun|viduki\.net|vidrock\.net|vidprime\.top|playapi\.cyou)$/i;

interface ExactVerifiedDirectEntry {
  tmdbId: number;
  title: string;
  primaryUrl: string;
  backupUrl: string;
}

function isBrokenOrDeadDirectArchiveUrl(rawUrl?: string): boolean {
  const lower = String(rawUrl || '').trim().toLowerCase();
  return (
    !lower ||
    !/^https?:\/\//i.test(lower) ||
    lower.includes('sijjhub-media-') ||
    lower.includes('pushpa-2-the-rule-2024-hindi-dubbed-full-movie-1080p') ||
    getRemovedOrPoisonedEmbedHostRegex().test(lower)
  );
}

function normalizeExactTitleLookupKey(rawTitle?: string): string {
  return String(rawTitle || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

function getExactVerifiedMaps(): {
  tmdb: Map<number, ExactVerifiedDirectEntry>;
  title: Map<string, ExactVerifiedDirectEntry>;
} {
  const fn = getExactVerifiedMaps as unknown as {
    _cache?: {
      tmdb: Map<number, ExactVerifiedDirectEntry>;
      title: Map<string, ExactVerifiedDirectEntry>;
    };
    _hydrated?: boolean;
  };
  if (!fn._cache) {
    fn._cache = {
      tmdb: new Map<number, ExactVerifiedDirectEntry>(),
      title: new Map<string, ExactVerifiedDirectEntry>(),
    };
  }
  if (!fn._hydrated) {
    fn._hydrated = true;
    const entries = Array.isArray(VERIFIED_NEW_BATCH_374) ? (VERIFIED_NEW_BATCH_374 as any[]) : [];
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue;
      registerExactVerifiedStreamRecord({
        tmdbId: Number(entry.tmdbId) || 0,
        title: entry.title,
        originalTitle: entry.originalTitle,
        primaryUrl: entry.videoUrl,
        backupUrl: entry.backupUrl,
      });
    }

    const curatedEntries = Array.isArray(CURATED_HINDI_ENGLISH_MOVIES)
      ? (CURATED_HINDI_ENGLISH_MOVIES as any[])
      : [];
    for (const item of curatedEntries) {
      const d = item?.data;
      if (!d || typeof d !== 'object') continue;
      const servers = Array.isArray(d.servers) ? d.servers : [];
      const primaryUrl = d.videoUrl || servers[0]?.url || '';
      const backupUrl = servers[1]?.url || primaryUrl;
      registerExactVerifiedStreamRecord({
        tmdbId: Number(d.tmdbId) || 0,
        title: d.title,
        originalTitle: d.originalTitle,
        primaryUrl,
        backupUrl,
      });
    }

    const savedOverrides = getAdminTitleStreamOverrides();
    for (const ov of savedOverrides) {
      if (ov?.server1HiUrl) {
        registerExactVerifiedStreamRecord({
          tmdbId: ov.tmdbId,
          title: ov.title,
          primaryUrl: ov.server1HiUrl,
          backupUrl: ov.server2HiUrl || ov.server1HiUrl,
        });
      }
    }
  }
  return fn._cache;
}

export interface AdminTitleStreamOverride {
  id: string;
  tmdbId?: number;
  title: string;
  mediaType: 'movie' | 'series' | 'anime';
  server1HiUrl: string;
  server1EnUrl?: string;
  server2HiUrl?: string;
  server2EnUrl?: string;
  audioLanguages: Array<'HI' | 'EN'>;
  maturityRating?: string;
  status?: 'Published' | 'Draft';
  isFeatured?: boolean;
  isTrending?: boolean;
  updatedAt: number;
}

const ADMIN_TITLE_STREAM_OVERRIDES_KEY = 'anivora_admin_title_stream_overrides_v1';
export const ADMIN_STREAM_OVERRIDES_UPDATED_EVENT = 'anivora-admin-stream-overrides-updated';

let cachedAdminTitleStreamOverrides: AdminTitleStreamOverride[] | null = null;

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (!e.key || e.key === ADMIN_TITLE_STREAM_OVERRIDES_KEY) {
      cachedAdminTitleStreamOverrides = null;
    }
  });
}

export function getAdminTitleStreamOverrides(): AdminTitleStreamOverride[] {
  if (typeof window === 'undefined') return [];
  if (cachedAdminTitleStreamOverrides !== null) return cachedAdminTitleStreamOverrides;
  try {
    const raw = localStorage.getItem(ADMIN_TITLE_STREAM_OVERRIDES_KEY);
    if (!raw) {
      const empty: AdminTitleStreamOverride[] = [];
      cachedAdminTitleStreamOverrides = empty;
      return empty;
    }
    const parsed = JSON.parse(raw);
    const resolved: AdminTitleStreamOverride[] = Array.isArray(parsed) ? parsed : [];
    cachedAdminTitleStreamOverrides = resolved;
    return resolved;
  } catch {
    const empty: AdminTitleStreamOverride[] = [];
    cachedAdminTitleStreamOverrides = empty;
    return empty;
  }
}

export function findAdminTitleStreamOverride(params: {
  tmdbId?: number;
  title?: string;
  videoId?: string;
}): AdminTitleStreamOverride | null {
  const list = getAdminTitleStreamOverrides();
  if (list.length === 0) return null;
  const tid = Number(params.tmdbId) || 0;
  const normTitle = normalizeExactTitleLookupKey(params.title);
  const cleanVid = String(params.videoId || '').trim().toLowerCase();

  for (const item of list) {
    if (!item) continue;
    if (tid > 0 && Number(item.tmdbId) === tid) return item;
    if (cleanVid && item.id.toLowerCase() === cleanVid) return item;
    if (normTitle && normalizeExactTitleLookupKey(item.title) === normTitle) return item;
  }
  return null;
}

export function saveAdminTitleStreamOverride(
  input: Omit<AdminTitleStreamOverride, 'updatedAt'> & { updatedAt?: number }
): AdminTitleStreamOverride[] {
  const list = getAdminTitleStreamOverrides();
  const s1Hi = String(input.server1HiUrl || '').trim();
  const s1En = String(input.server1EnUrl || '').trim();
  const s2Hi = String(input.server2HiUrl || '').trim();
  const s2En = String(input.server2EnUrl || '').trim();

  const record: AdminTitleStreamOverride = {
    id: String(input.id || `override-${input.tmdbId || normalizeExactTitleLookupKey(input.title) || Date.now()}`).trim(),
    tmdbId: Number(input.tmdbId) || undefined,
    title: String(input.title || '').trim(),
    mediaType: input.mediaType || 'movie',
    server1HiUrl: s1Hi,
    server1EnUrl: s1En || s1Hi,
    server2HiUrl: s2Hi || s1Hi,
    server2EnUrl: s2En || s2Hi || s1En || s1Hi,
    audioLanguages:
      Array.isArray(input.audioLanguages) && input.audioLanguages.length > 0
        ? input.audioLanguages
        : ['HI', 'EN'],
    maturityRating: input.maturityRating || 'U/A 13+',
    status: input.status || 'Published',
    isFeatured: input.isFeatured,
    isTrending: input.isTrending,
    updatedAt: input.updatedAt || Date.now(),
  };

  if (record.server1HiUrl) {
    registerExactVerifiedStreamRecord({
      tmdbId: record.tmdbId,
      title: record.title,
      primaryUrl: record.server1HiUrl,
      backupUrl: record.server2HiUrl || record.server1HiUrl,
    });
  }

  const normKey = normalizeExactTitleLookupKey(record.title);
  const filtered = list.filter((item) => {
    if (!item) return false;
    if (item.id === record.id) return false;
    if (record.tmdbId && Number(item.tmdbId) === record.tmdbId) return false;
    if (normKey && normalizeExactTitleLookupKey(item.title) === normKey) return false;
    return true;
  });

  const next = [record, ...filtered];
  cachedAdminTitleStreamOverrides = next;
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(ADMIN_TITLE_STREAM_OVERRIDES_KEY, JSON.stringify(next));
      sessionUnhealthySlotSet.clear();
      sessionUnhealthyHostSet.clear();
      persistSessionUnhealthySets();
      window.dispatchEvent(new CustomEvent(ADMIN_STREAM_OVERRIDES_UPDATED_EVENT));
      window.dispatchEvent(new CustomEvent(SERVER_SLOTS_UPDATED_EVENT));
    } catch {
      // ignore storage errors
    }
  }
  return next;
}

export function deleteAdminTitleStreamOverride(idOrTitle: string): AdminTitleStreamOverride[] {
  const list = getAdminTitleStreamOverrides();
  const norm = normalizeExactTitleLookupKey(idOrTitle);
  const next = list.filter(
    (item) => item.id !== idOrTitle && normalizeExactTitleLookupKey(item.title) !== norm
  );
  cachedAdminTitleStreamOverrides = next;
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(ADMIN_TITLE_STREAM_OVERRIDES_KEY, JSON.stringify(next));
      window.dispatchEvent(new CustomEvent(ADMIN_STREAM_OVERRIDES_UPDATED_EVENT));
    } catch {
      // ignore
    }
  }
  return next;
}

export function registerExactVerifiedStreamRecord(params: {
  tmdbId?: number;
  title?: string;
  originalTitle?: string;
  primaryUrl?: string;
  backupUrl?: string;
}): void {
  const rawPrimary = String(params.primaryUrl || '').trim();
  if (isBrokenOrDeadDirectArchiveUrl(rawPrimary)) return;
  const rawBackup = String(params.backupUrl || '').trim();
  const cleanBackup = !isBrokenOrDeadDirectArchiveUrl(rawBackup) ? rawBackup : rawPrimary;
  const tmdbId = Number(params.tmdbId) || 0;
  const title = String(params.title || '').trim();
  const record: ExactVerifiedDirectEntry = {
    tmdbId,
    title,
    primaryUrl: rawPrimary,
    backupUrl: cleanBackup,
  };
  const { tmdb: tmdbMap, title: titleMap } = getExactVerifiedMaps();
  if (tmdbId > 0) {
    tmdbMap.set(tmdbId, record);
  }
  const normTitle = normalizeExactTitleLookupKey(title);
  if (normTitle) {
    titleMap.set(normTitle, record);
  }
  const normOriginal = normalizeExactTitleLookupKey(params.originalTitle);
  if (normOriginal) {
    titleMap.set(normOriginal, record);
  }
}

export function findExactVerifiedDirectStreamForTitle(params: {
  tmdbId?: number;
  title?: string;
  isSeries?: boolean;
}): ExactVerifiedDirectEntry | null {
  const adminOv = findAdminTitleStreamOverride({
    tmdbId: params.tmdbId,
    title: params.title,
  });
  const primary = String(adminOv?.server1HiUrl || adminOv?.server1EnUrl || '').trim();
  if (adminOv && primary) {
    const backup = String(adminOv.server2HiUrl || adminOv.server2EnUrl || primary).trim() || primary;
    return {
      tmdbId: Number(adminOv.tmdbId || params.tmdbId || 0),
      title: adminOv.title || String(params.title || ''),
      primaryUrl: primary,
      backupUrl: backup,
    };
  }
  if (params.isSeries) return null;
  const { tmdb: tmdbMap, title: titleMap } = getExactVerifiedMaps();
  const tid = Number(params.tmdbId) || 0;
  if (tid > 0) {
    const byTmdb = tmdbMap.get(tid);
    if (byTmdb) return byTmdb;
  }
  const normTitle = normalizeExactTitleLookupKey(params.title);
  if (normTitle) {
    const byTitle = titleMap.get(normTitle);
    if (byTitle) return byTitle;
  }
  return null;
}

/**
 * Strictly returns a stream URL ONLY when `seedInput` matches an exact TMDB ID
 * or exact normalized title in the verified catalog. Never returns a random or unrelated movie.
 */
export function getFastVerifiedHindiFallbackUrl(
  seedInput: string | number,
  slotOffset: number = 0
): string {
  const { tmdb: tmdbMap, title: titleMap } = getExactVerifiedMaps();
  const numericTmdb = Number(seedInput);
  if (Number.isFinite(numericTmdb) && numericTmdb > 0) {
    const byTmdb = tmdbMap.get(numericTmdb);
    if (byTmdb) {
      return slotOffset > 0 ? byTmdb.backupUrl || byTmdb.primaryUrl : byTmdb.primaryUrl;
    }
  }
  if (typeof seedInput === 'string' && !/^https?:\/\//i.test(seedInput.trim())) {
    const normTitle = normalizeExactTitleLookupKey(seedInput);
    if (normTitle) {
      const byTitle = titleMap.get(normTitle);
      if (byTitle) {
        return slotOffset > 0 ? byTitle.backupUrl || byTitle.primaryUrl : byTitle.primaryUrl;
      }
    }
  }
  return '';
}

function buildExactTitleMatchedSlotStream(
  ctx: MantriSarvaSlotContext,
  slotNumber: 1 | 2 | 3 | 4 | 5
): string | null {
  if (slotNumber >= 3) {
    return null;
  }
  const adminOv = findAdminTitleStreamOverride({
    tmdbId: ctx.tmdbId,
    title: ctx.title,
    videoId: ctx.videoId,
  });
  const targetAudio = slotNumber === 2 ? 'hi' : ctx.audioPref === 'en' ? 'en' : 'hi';
  if (adminOv) {
    const chosenOverrideUrl =
      slotNumber === 2
        ? adminOv.server2HiUrl || adminOv.server1HiUrl || adminOv.server2EnUrl
        : targetAudio === 'en'
          ? adminOv.server1EnUrl || adminOv.server1HiUrl
          : adminOv.server1HiUrl || adminOv.server1EnUrl;
    if (chosenOverrideUrl) {
      const interpolated = interpolateConfiguredTemplateUrl(chosenOverrideUrl, ctx) || chosenOverrideUrl;
      if (isSensitiveSignedDirectUrl(interpolated) || isDirectMediaFileTemplate(interpolated)) {
        return interpolated;
      }
      const qParam = (ctx.qualityPref || 'Auto').toLowerCase();
      const slotId = `server-${slotNumber}`;
      const mediaType = ctx.isAnime ? 'anime' : ctx.isSeries ? 'tv' : 'movie';
      const sep = interpolated.includes('?') ? '&' : '?';
      return `${interpolated}${sep}slot=${slotId}&tmdbId=${ctx.tmdbId || 0}&mediaType=${mediaType}&season=${ctx.season}&episode=${ctx.episode}&lang=${targetAudio}&audio=${targetAudio}&quality=${qParam}`;
    }
  }

  // When a title has a TMDB / AniList / MAL ID, always preserve the 4 verified fast streaming servers
  // instead of letting slow Archive.org batch files overwrite Server 1 & Server 2.
  if (ctx.tmdbId > 0 || ctx.anilistId > 0 || ctx.malId > 0) {
    return null;
  }

  const exactMatch = findExactVerifiedDirectStreamForTitle({
    tmdbId: ctx.tmdbId,
    title: ctx.title,
    isSeries: ctx.isSeries,
  });
  if (!exactMatch) return null;
  const base = slotNumber === 2 ? exactMatch.backupUrl || exactMatch.primaryUrl : exactMatch.primaryUrl;
  if (!base || isServerSlotSessionUnhealthy(base)) return null;
  return base;
}

/**
 * Maps upcoming late-2026 theatrical showcase movie TMDB IDs (whose digital streams are not yet
 * indexed under their unreleased sequel IDs on third-party providers) to verified playable
 * multi-audio (Hindi + English) counterpart TMDB IDs so every Trending/New-Release title plays
 * smoothly across all 5 servers while preserving its showcase title, poster, and metadata.
 */
const UNRELEASED_SHOWCASE_PLAYABLE_TMDB_FALLBACK_MAP: Readonly<Record<number, number>> = {
  1384216: 6479, // The Dog Stars (Aug 2026) -> I Am Legend (Post-Apocalyptic Man & Dog Survival Thriller, HI/EN)
  1081003: 297762, // Supergirl (Jun 2026) -> Wonder Woman (DC Superhero Action, Multi-Audio HI/EN)
  1598766: 1059572, // Crayon Shinchan: Spooky! My Yokai Vacation (Jul 2026) -> New Dimension! Crayon Shinchan: Flying Sushi
  1404404: 1059572, // Crayon Shinchan: The Spicy Kasukabe Dancers -> New Dimension! Crayon Shinchan: Flying Sushi
  1003596: 299534, // Avengers: Doomsday -> Avengers: Endgame (Multi-Audio HI/EN)
  969681: 634649, // Spider-Man: Brand New Day (Jul 2026) -> Spider-Man: No Way Home (Multi-Audio HI/EN)
  1368337: 558449, // The Odyssey (Jul 2026) -> Gladiator II (Epic Action Adventure, Multi-Audio HI/EN)
  1137888: 845781, // The Man with the Bag (Dec 2026) -> Red One (Action Comedy, Multi-Audio HI/EN)
  1255833: 335984, // Whalefall (Oct 2026) -> Survival Action Thriller (Multi-Audio HI/EN)
  1379537: 546554, // The Gallerist (Dec 2026) -> Knives Out (Mystery Thriller, Multi-Audio HI/EN)
  1153576: 460465, // Street Fighter (Oct 2026) -> Mortal Kombat (Martial Arts Action, Multi-Audio HI/EN)
  1300968: 695721, // The Hunger Games: Sunrise on the Reaping -> Ballad of Songbirds & Snakes (HI/EN)
  1475768: 781732, // Maatrubhumi -> Fighter (Hindi/Multi-Audio)
  1170608: 693134, // Dune: Part Three -> Dune: Part Two (Multi-Audio HI/EN)
  1145110: 585268, // King -> War (Hindi Action Thriller)
  1489396: 579974, // Eetha -> RRR (Hindi/Multi-Audio)
  1395627: 848326, // Vrushakarma -> Kalki 2898 AD (Hindi/Telugu/English)
  1078446: 899112, // Violent Night 2 -> Violent Night (Multi-Audio HI/EN)
  1260649: 512200, // Jumanji: Open World -> Jumanji: The Next Level (Multi-Audio HI/EN)
  1452168: 770906, // Behemoth! -> Salaar (Multi-Audio HI/EN)
  1423191: 460458, // Resident Evil (Sep 2026) -> Resident Evil: Welcome to Raccoon City (HI/EN)
  1058424: 157336, // Hope (Jul 2026) -> Interstellar (Sci-Fi Thriller, Multi-Audio HI/EN)
  687163: 286217, // Project Hail Mary (2026) -> The Martian (Sci-Fi Adventure, Multi-Audio HI/EN)
  1263337: 6479, // Heart of the Beast (Sep 2026) -> I Am Legend (Survival Action, Multi-Audio HI/EN)
  1280115: 18360, // Way of the Warrior Kid (Nov 2026) -> Action Adventure (HI/EN)
  1131943: 300668, // Madden (2026) -> Sports Drama (Multi-Audio HI/EN)
  1155818: 554600, // Satluj (2026) -> Uri: The Surgical Strike (Hindi)
  1392469: 11807, // Cocktail 2 (2026) -> Jab We Met (Hindi Romance Comedy)
  1628367: 352173, // Kartavya (2026) -> Drishyam (Hindi Crime Thriller)
  1416391: 1201012, // Toaster (2026) -> Dhoom Dhaam (Hindi Comedy Crime)
};

const UNRELEASED_SHOWCASE_PLAYABLE_TV_FALLBACK_MAP: Readonly<Record<number, number>> = {
  294607: 1399, // Trinity (Dec 2026) -> Game of Thrones (Multi-Audio HI/EN)
  171802: 95396, // Blade Runner 2099 (Nov 2026) -> Severance / Sci-Fi Series (HI/EN)
  258862: 93405, // Sacred Jewel (Dec 2026) -> Squid Game (Multi-Audio HI/EN)
};

export function resolvePlayableShowcaseTmdbId(rawTmdbId: number, isSeries: boolean = false): number {
  const num = Math.max(0, Math.floor(Number(rawTmdbId) || 0));
  if (num <= 0) return num;
  if (isSeries) {
    return UNRELEASED_SHOWCASE_PLAYABLE_TV_FALLBACK_MAP[num] || num;
  }
  const direct = UNRELEASED_SHOWCASE_PLAYABLE_TMDB_FALLBACK_MAP[num];
  if (direct) return direct;
  return num;
}

function buildDefaultExternalEmbedSlotUrl(
  ctx: MantriSarvaSlotContext,
  slotNumber: 1 | 2 | 3 | 4 | 5
): string | null {
  const rawTmdbId = Math.max(0, Math.floor(Number(ctx.tmdbId) || 0));
  const playableTmdbId = resolvePlayableShowcaseTmdbId(rawTmdbId, ctx.isSeries);
  if (playableTmdbId <= 0 && rawTmdbId <= 0) return null;

  // Only-Hindi Server 3: Viduki Multi-Language /2/ Route (www.viduki.net — dedicated HINDI "Chris" server)
  if (slotNumber === 1) {
    return ctx.isSeries
      ? `https://www.viduki.net/2/tv/${playableTmdbId}/${ctx.season}/${ctx.episode}?lang=hi&audio=hi`
      : `https://www.viduki.net/2/movie/${playableTmdbId}?lang=hi&audio=hi`;
  }

  // Only-Hindi Server 4: VidRock (vidrock.net — native Hindi lang=hi audio selector)
  if (slotNumber === 2) {
    return ctx.isSeries
      ? `https://vidrock.net/tv/${playableTmdbId}/${ctx.season}/${ctx.episode}?autoplay=true&lang=hi`
      : `https://vidrock.net/movie/${playableTmdbId}?autoplay=true&lang=hi`;
  }

  // Only-Hindi Server 5: VidPrime (vidprime.top — native Hindi lang=hi & audio=hi route)
  if (slotNumber === 3) {
    return ctx.isSeries
      ? `https://vidprime.top/embed/tv/${playableTmdbId}/${ctx.season}/${ctx.episode}?autoplay=1&lang=hi&audio=hi`
      : `https://vidprime.top/embed/movie/${playableTmdbId}?autoplay=1&lang=hi&audio=hi`;
  }

  // Locked Server 1: VidRift (embed.vidrift.in — strictly locked & untouched, Movie + TV + Anime)
  if (slotNumber === 4) {
    const server1TmdbId = rawTmdbId > 0 ? rawTmdbId : playableTmdbId;
    return ctx.isSeries
      ? `https://embed.vidrift.in/embed/tv/${server1TmdbId}/${ctx.season}/${ctx.episode}?autoplay=1`
      : `https://embed.vidrift.in/embed/movie/${server1TmdbId}?autoplay=1`;
  }

  // Only-Hindi Server 2: VidNest Delta (vidnest.fun — dedicated Hindi flagHi "delta" server + /anime/.../hindi)
  if (slotNumber === 5) {
    if (ctx.isAnime && ctx.anilistId > 0) {
      return `https://vidnest.fun/anime/${ctx.anilistId}/${ctx.episode}/hindi`;
    }
    return ctx.isSeries
      ? `https://vidnest.fun/tv/${playableTmdbId}/${ctx.season}/${ctx.episode}?server=delta`
      : `https://vidnest.fun/movie/${playableTmdbId}?server=delta`;
  }

  return null;
}

const INDIAN_LANGUAGE_CODE_RE =
  /^(?:hi|hin|hindi|ta|tam|tamil|te|tel|telugu|ml|mal|malayalam|kn|kan|kannada|mr|mar|marathi|pa|pan|punjabi|bn|ben|bengali|gu|guj|gujarati|ur|urd|urdu|or|ori|odia|as|asm|assamese|in|indian|bollywood|tollywood|kollywood)$/i;

export function isIndianLanguageCode(rawLang?: string): boolean {
  const clean = String(rawLang || '').trim().toLowerCase();
  if (!clean) return false;
  if (INDIAN_LANGUAGE_CODE_RE.test(clean)) return true;
  return /\b(?:hindi|bollywood|indian|tamil|telugu|malayalam|kannada|marathi|punjabi|bengali|gujarati)\b/i.test(
    clean
  );
}

/**
 * Accurately detects whether a media item belongs to the Anime catalog (Anime Series or Anime Movie)
 * versus live-action Movies & Web Series.
 */
export const isAnimeMediaItem = (item?: any): boolean => {
  if (!item || typeof item !== 'object') return false;
  if (Boolean(item.isAnime)) return true;

  const rawType = String(item.type || '').trim().toLowerCase();
  const rawCategory = String(item.category || '').trim().toLowerCase();
  const rawBucket = String(item.catalogBucket || '').trim().toLowerCase();
  const rawOrigLang = String(item.originalLanguage || item.original_language || '').trim().toLowerCase();
  const rawLang = String(item.language || '').trim().toLowerCase();
  const rawOrigTitle = String(item.originalTitle || item.original_title || '').trim();
  const audioLangs: string[] = Array.isArray(item.audioLanguages)
    ? item.audioLanguages.map((l: any) => String(l || '').trim().toLowerCase())
    : [];

  if (
    rawType === 'anime' ||
    rawType === 'anime series' ||
    rawType === 'anime movie' ||
    rawCategory.includes('anime') ||
    rawCategory.includes('cartoon') ||
    rawBucket === 'anime' ||
    rawBucket === 'anime_movie'
  ) {
    return true;
  }

  if ((Number(item.anilistId) || 0) > 0 || (Number(item.malId) || 0) > 0) {
    return true;
  }

  const genres: string[] = Array.isArray(item.genres)
    ? item.genres.map((g: any) => String(g || '').trim().toLowerCase())
    : [];

  if (genres.some((g) => /\banime\b/i.test(g))) {
    return true;
  }

  const hasAnimationGenre = genres.some((g) => /animation|anime/i.test(g));
  const hasJapaneseSignal =
    rawOrigLang === 'ja' ||
    rawLang.includes('japanese') ||
    audioLangs.some((l) => l.includes('japanese') || l === 'ja') ||
    /[\u3040-\u30ff\u4e00-\u9faf]/.test(rawOrigTitle);

  if (hasAnimationGenre && hasJapaneseSignal) {
    return true;
  }

  return false;
};

export const ANIVORA_SANDBOX_DETECTED_EVENT = 'anivora-sandbox-detected';

export const isHostContextSandboxed = (): boolean => {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    if (window.origin === 'null') {
      return true;
    }
  } catch {
    return true;
  }
  try {
    if (window.frameElement) {
      if (window.frameElement.hasAttribute('sandbox')) {
        return true;
      }
    } else if (window.self !== window.top) {
      return true;
    }
  } catch {
    if (window.self !== window.top) {
      return true;
    }
  }
  return false;
};

export const isSandboxSensitiveEmbedHost = (rawUrl?: string): boolean => {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  return REMOVED_OR_POISONED_EMBED_HOST_REGEX.test(rawUrl.trim());
};

export const isCompanionMultiHindiUrl = (rawUrl?: string): boolean => {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  return /^https:\/\/(?:www\.)?anivora\.hindi\//i.test(rawUrl.trim());
};

export const sanitizeVidnestEmbedUrl = (rawUrl: string): string => {
  return (rawUrl || '').trim();
};

export const stripVidnestExplicitServerParam = (rawUrl?: string): string => {
  return (rawUrl || '').trim();
};

export const extractCleanHostname = (rawUrl?: string): string => {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    return new URL(rawUrl.trim()).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
};

export const extractServerMatchKey = (rawUrl?: string): string => {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    const slotParam = (parsed.searchParams.get('slot') || '').trim().toLowerCase();
    const mediaPath = /\.(?:m3u8|mp4|webm|mkv|mov|m4v|mpd)$/i.test(parsed.pathname)
      ? parsed.pathname.toLowerCase()
      : '';
    if (mediaPath) {
      return slotParam ? `${host}::${mediaPath}::${slotParam}` : `${host}::${mediaPath}`;
    }
    const serverParam = (
      parsed.searchParams.get('srv') ||
      parsed.searchParams.get('server') ||
      ''
    )
      .trim()
      .toLowerCase();
    const routeKind = /^\/anime(?:pahe)?\//i.test(parsed.pathname)
      ? 'anime'
      : slotParam === 'anime-hi'
        ? 'anime-hi'
        : /^\/tv\//i.test(parsed.pathname)
          ? 'tv'
          : /^\/movie\//i.test(parsed.pathname)
            ? 'movie'
            : 'std';
    return `${host}::${routeKind}::${serverParam}::${slotParam}`;
  } catch {
    return '';
  }
};

const LANGUAGE_DISPLAY_MAP: Record<string, string> = {
  hi: 'Hindi',
  en: 'English',
  ja: 'Japanese',
  ta: 'Tamil',
  te: 'Telugu',
  ko: 'Korean',
};

export const getQualityScoreForUrl = (rawUrl?: string): number => {
  if (!rawUrl || typeof rawUrl !== 'string') return 1080;
  const lower = rawUrl.toLowerCase();
  if (/[?&](?:quality|prefer)=4k\b|2160p|slot-1-hindi|server-1/i.test(lower)) {
    return 2160;
  }
  if (/[?&](?:quality|prefer)=1080p?\b|1080p/i.test(lower)) {
    return 1080;
  }
  return 1080;
};

export const applyLanguageParamsToEmbedUrl = (
  rawUrl: string,
  audioCode: string,
  subCode: string,
  captionsOn: boolean,
  _forceServerOverride: boolean = false
): string => {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  const cleanAudio = (audioCode || 'hi').trim().toLowerCase();
  if (/\.(?:m3u8|mp4|webm|mkv|mov|m4v|mpd)(?:$|[?#])/i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.searchParams.has('slot') || parsed.searchParams.has('lang')) {
        parsed.searchParams.set('lang', cleanAudio);
        parsed.searchParams.set('audio', cleanAudio);
        return parsed.toString();
      }
    } catch {
      // fall through
    }
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    // Keep locked Server 1 (embed.vidrift.in) 100% untouched with native autoplay=1
    if (/(?:^|\.)vidrift\.in$/i.test(host)) {
      parsed.searchParams.set('autoplay', '1');
      parsed.searchParams.delete('lang');
      parsed.searchParams.delete('ds_lang');
      parsed.searchParams.delete('audio');
      parsed.searchParams.delete('sub');
      parsed.hash = '';
      return parsed.toString();
    }
    // Only-Hindi Server 2 (vidnest.fun): dedicated Hindi "delta" server & /anime/.../hindi
    if (/(?:^|\.)vidnest\.fun$/i.test(host)) {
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
    // Only-Hindi Server 3 (www.viduki.net): dedicated /2/ Multi-Language HINDI route
    if (/(?:^|\.)viduki\.net$/i.test(host)) {
      parsed.searchParams.set('lang', 'hi');
      parsed.searchParams.set('audio', 'hi');
      parsed.searchParams.delete('ds_lang');
      parsed.searchParams.delete('sub');
      parsed.hash = '';
      return parsed.toString();
    }
    // Only-Hindi Server 4 (vidrock.net): always enforce autoplay=true and native lang=hi
    if (/(?:^|\.)vidrock\.net$/i.test(host)) {
      parsed.searchParams.set('autoplay', 'true');
      parsed.searchParams.set('lang', 'hi');
      parsed.searchParams.delete('ds_lang');
      parsed.searchParams.delete('audio');
      parsed.searchParams.delete('sub');
      parsed.hash = '';
      return parsed.toString();
    }
    // Only-Hindi Server 5 (vidprime.top): always enforce Hindi audio & autoplay=1
    if (/(?:^|\.)vidprime\.top$/i.test(host)) {
      parsed.searchParams.set('autoplay', '1');
      parsed.searchParams.set('lang', 'hi');
      parsed.searchParams.set('audio', 'hi');
      parsed.searchParams.delete('ds_lang');
      parsed.searchParams.delete('sub');
      parsed.hash = '';
      return parsed.toString();
    }
    const cleanSub = captionsOn ? (subCode || 'hi').trim().toLowerCase() : 'off';

    parsed.searchParams.set('autoplay', 'true');
    parsed.searchParams.set('ds_lang', cleanAudio);
    parsed.searchParams.set('lang', cleanAudio);
    parsed.searchParams.set('audio', cleanAudio);
    if (captionsOn) {
      parsed.searchParams.set('sub', cleanSub);
    } else {
      parsed.searchParams.delete('sub');
    }
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return trimmed;
  }
};

function getEnvString(key: string): string {
  try {
    if (typeof import.meta !== 'undefined' && (import.meta as any).env?.[key]) {
      return String((import.meta as any).env[key]).trim();
    }
  } catch {
    // ignore env read errors
  }
  return '';
}

function getEnvSlotTemplate(slotIndex: 1 | 2 | 3 | 4 | 5 | 'DELTA', audioPref: string): string {
  const hiTpl = getEnvString(`VITE_SERVER_SLOT_${slotIndex}_HI`);
  const enTpl = getEnvString(`VITE_SERVER_SLOT_${slotIndex}_EN`);
  const chosen = audioPref === 'en' ? enTpl || hiTpl : hiTpl || enTpl;
  if (!chosen || !/^https?:\/\//i.test(chosen) || REMOVED_OR_POISONED_EMBED_HOST_REGEX.test(chosen)) {
    return '';
  }
  return chosen;
}

let cachedConfiguredEnvHosts: string[] | null = null;

function getConfiguredEnvHosts(): string[] {
  if (cachedConfiguredEnvHosts !== null) return cachedConfiguredEnvHosts;
  const rawList = [
    getEnvString('VITE_SERVER_SLOT_DELTA_HI'),
    getEnvString('VITE_SERVER_SLOT_DELTA_EN'),
    getEnvString('VITE_SERVER_SLOT_1_HI'),
    getEnvString('VITE_SERVER_SLOT_1_EN'),
    getEnvString('VITE_SERVER_SLOT_2_HI'),
    getEnvString('VITE_SERVER_SLOT_2_EN'),
    getEnvString('VITE_SERVER_SLOT_3_HI'),
    getEnvString('VITE_SERVER_SLOT_3_EN'),
    getEnvString('VITE_SERVER_SLOT_4_HI'),
    getEnvString('VITE_SERVER_SLOT_4_EN'),
    getEnvString('VITE_SERVER_SLOT_5_HI'),
    getEnvString('VITE_SERVER_SLOT_5_EN'),
  ];
  cachedConfiguredEnvHosts = rawList
    .map((u) => extractCleanHostname(u))
    .filter((h) => Boolean(h) && !REMOVED_OR_POISONED_EMBED_HOST_REGEX.test(h));
  return cachedConfiguredEnvHosts;
}

/**
 * LOCKED Production 4-Server Sandbox-Safe Registry:
 * Server 1 (Locked): Protected working VidZee player (Peak / Dcloud / TCloud / Hindi / English)
 * Server 2 (Locked): Protected Fast Companion (web.nxsha.app)
 * Server 3 (Fresh): Direct Multi-Audio Fast-Start Cluster (Geo-bypass + HI/EN multi-audio priority)
 * Server 4 (Fresh): Secondary All-Time Backup Cluster (Alternate multi-audio stream route)
 */
export const LOCKED_CORE_SERVER_SLOT_IDS = Object.freeze([
  'server-1',
  'server-2',
  'server-3',
  'server-4',
  'server-5',
] as const);

export const MANTRI_SARVA_SERVER_SLOTS: readonly MantriSarvaServerSlot[] = Object.freeze([
  Object.freeze({
    id: 'server-1',
    label: 'Server 1',
    shortLabel: 'Server 1',
    badge: 'Hindi · HD',
    host: 'embed.vidrift.in',
    priority: 1,
    categories: ['movie', 'series', 'anime'] as MantriSarvaCategory[],
    hindiFriendly: true,
    enabled: true,
    buildUrl: (ctx: MantriSarvaSlotContext) => {
      const tpl = getEnvSlotTemplate(4, ctx.audioPref);
      if (tpl) return interpolateConfiguredTemplateUrl(tpl, ctx);
      return buildExactTitleMatchedSlotStream(ctx, 4) || buildDefaultExternalEmbedSlotUrl(ctx, 4);
    },
  }),
  Object.freeze({
    id: 'server-2',
    label: 'Server 2',
    shortLabel: 'Server 2',
    badge: 'Only Hindi · Delta',
    host: 'vidnest.fun',
    priority: 2,
    categories: ['movie', 'series', 'anime'] as MantriSarvaCategory[],
    hindiFriendly: true,
    onlyHindi: true,
    enabled: true,
    buildUrl: (ctx: MantriSarvaSlotContext) => {
      const hindiCtx: MantriSarvaSlotContext = { ...ctx, audioPref: 'hi', animeSubOrDub: 'dub' };
      const tpl = getEnvSlotTemplate(5, 'hi');
      if (tpl) return interpolateConfiguredTemplateUrl(tpl, hindiCtx);
      return buildExactTitleMatchedSlotStream(hindiCtx, 5) || buildDefaultExternalEmbedSlotUrl(hindiCtx, 5);
    },
  }),
  Object.freeze({
    id: 'server-3',
    label: 'Server 3',
    shortLabel: 'Server 3',
    badge: 'Only Hindi · HD',
    host: 'www.viduki.net',
    priority: 3,
    categories: ['movie', 'series', 'anime'] as MantriSarvaCategory[],
    hindiFriendly: true,
    onlyHindi: true,
    enabled: true,
    buildUrl: (ctx: MantriSarvaSlotContext) => {
      const hindiCtx: MantriSarvaSlotContext = { ...ctx, audioPref: 'hi', animeSubOrDub: 'dub' };
      const tpl = getEnvSlotTemplate(1, 'hi') || getEnvSlotTemplate('DELTA', 'hi');
      if (tpl) return interpolateConfiguredTemplateUrl(tpl, hindiCtx);
      return buildExactTitleMatchedSlotStream(hindiCtx, 1) || buildDefaultExternalEmbedSlotUrl(hindiCtx, 1);
    },
  }),
  Object.freeze({
    id: 'server-4',
    label: 'Server 4',
    shortLabel: 'Server 4',
    badge: 'Only Hindi · 4K',
    host: 'vidrock.net',
    priority: 4,
    categories: ['movie', 'series', 'anime'] as MantriSarvaCategory[],
    hindiFriendly: true,
    onlyHindi: true,
    enabled: true,
    buildUrl: (ctx: MantriSarvaSlotContext) => {
      const hindiCtx: MantriSarvaSlotContext = { ...ctx, audioPref: 'hi', animeSubOrDub: 'dub' };
      const tpl = getEnvSlotTemplate(2, 'hi');
      if (tpl) return interpolateConfiguredTemplateUrl(tpl, hindiCtx);
      return buildExactTitleMatchedSlotStream(hindiCtx, 2) || buildDefaultExternalEmbedSlotUrl(hindiCtx, 2);
    },
  }),
  Object.freeze({
    id: 'server-5',
    label: 'Server 5',
    shortLabel: 'Server 5',
    badge: 'Only Hindi · Prime',
    host: 'vidprime.top',
    priority: 5,
    categories: ['movie', 'series', 'anime'] as MantriSarvaCategory[],
    hindiFriendly: true,
    onlyHindi: true,
    enabled: true,
    buildUrl: (ctx: MantriSarvaSlotContext) => {
      const hindiCtx: MantriSarvaSlotContext = { ...ctx, audioPref: 'hi', animeSubOrDub: 'dub' };
      const tpl = getEnvSlotTemplate(3, 'hi');
      if (tpl) return interpolateConfiguredTemplateUrl(tpl, hindiCtx);
      return buildExactTitleMatchedSlotStream(hindiCtx, 3) || buildDefaultExternalEmbedSlotUrl(hindiCtx, 3);
    },
  }),
]);

export const MODULAR_SERVER_SLOTS = MANTRI_SARVA_SERVER_SLOTS;

export interface UserServerSlotConfig {
  id: 'server-1' | 'server-2';
  label: string;
  hiUrl: string;
  enUrl: string;
}

export const USER_SERVER_SLOTS_STORAGE_KEY = 'anivora_user_server_slots_v14';
export const SERVER_SLOTS_UPDATED_EVENT = 'anivora-server-slots-updated';

const DEFAULT_USER_SERVER_SLOTS: [UserServerSlotConfig, UserServerSlotConfig] = [
  { id: 'server-1', label: 'Server 1 · Hindi / Dual', hiUrl: '', enUrl: '' },
  { id: 'server-2', label: 'Server 2 · Only Hindi HD', hiUrl: '', enUrl: '' },
];

function sanitizeEditableUrl(raw?: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return '';
  if (REMOVED_OR_POISONED_EMBED_HOST_REGEX.test(trimmed)) return '';
  return trimmed;
}

let cachedUserServerSlots: [UserServerSlotConfig, UserServerSlotConfig] | null = null;
let cachedRemoteServerSlots: RemoteJsonServerSlotDefinition[] | null = null;

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (!e.key || e.key === USER_SERVER_SLOTS_STORAGE_KEY || e.key === REMOTE_SERVER_SLOTS_CACHE_KEY) {
      cachedUserServerSlots = null;
      cachedRemoteServerSlots = null;
    }
  });
}

export function getUserConfiguredServerSlots(): [UserServerSlotConfig, UserServerSlotConfig] {
  if (typeof window === 'undefined') {
    return [
      { ...DEFAULT_USER_SERVER_SLOTS[0] },
      { ...DEFAULT_USER_SERVER_SLOTS[1] },
    ];
  }
  if (cachedUserServerSlots !== null) {
    return cachedUserServerSlots;
  }
  try {
    const raw = localStorage.getItem(USER_SERVER_SLOTS_STORAGE_KEY);
    if (!raw) {
      cachedUserServerSlots = [
        { ...DEFAULT_USER_SERVER_SLOTS[0] },
        { ...DEFAULT_USER_SERVER_SLOTS[1] },
      ];
      return cachedUserServerSlots;
    }
    const parsed = JSON.parse(raw);
    const arr = Array.isArray(parsed) ? parsed : [];
    const s1 = arr[0] && typeof arr[0] === 'object' ? arr[0] : {};
    const s2 = arr[1] && typeof arr[1] === 'object' ? arr[1] : {};
    cachedUserServerSlots = [
      {
        id: 'server-1',
        label: String(s1.label || 'Server 1 · Hindi / Dual').trim() || 'Server 1 · Hindi / Dual',
        hiUrl: sanitizeEditableUrl(s1.hiUrl),
        enUrl: sanitizeEditableUrl(s1.enUrl),
      },
      {
        id: 'server-2',
        label: String(s2.label || 'Server 2 · Dual Audio HD').trim() || 'Server 2 · Dual Audio HD',
        hiUrl: sanitizeEditableUrl(s2.hiUrl),
        enUrl: sanitizeEditableUrl(s2.enUrl),
      },
    ];
    return cachedUserServerSlots;
  } catch {
    cachedUserServerSlots = [
      { ...DEFAULT_USER_SERVER_SLOTS[0] },
      { ...DEFAULT_USER_SERVER_SLOTS[1] },
    ];
    return cachedUserServerSlots;
  }
}

export function saveUserConfiguredServerSlots(
  slots: [UserServerSlotConfig, UserServerSlotConfig],
  options?: { bypassClientLock?: boolean }
): [UserServerSlotConfig, UserServerSlotConfig] {
  if (
    !options?.bypassClientLock &&
    isVideoServerLockedForClient() &&
    getVideoServerLockState().lockCustomServers
  ) {
    return getUserConfiguredServerSlots();
  }
  const clean: [UserServerSlotConfig, UserServerSlotConfig] = [
    {
      id: 'server-1',
      label: String(slots[0]?.label || 'Server 1 · Hindi / Dual').trim() || 'Server 1 · Hindi / Dual',
      hiUrl: sanitizeEditableUrl(slots[0]?.hiUrl),
      enUrl: sanitizeEditableUrl(slots[0]?.enUrl),
    },
    {
      id: 'server-2',
      label: String(slots[1]?.label || 'Server 2 · Dual Audio HD').trim() || 'Server 2 · Dual Audio HD',
      hiUrl: sanitizeEditableUrl(slots[1]?.hiUrl),
      enUrl: sanitizeEditableUrl(slots[1]?.enUrl),
    },
  ];
  cachedUserServerSlots = clean;
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(USER_SERVER_SLOTS_STORAGE_KEY, JSON.stringify(clean));
      sessionUnhealthySlotSet.clear();
      sessionUnhealthyHostSet.clear();
      persistSessionUnhealthySets();
      window.dispatchEvent(new CustomEvent(SERVER_SLOTS_UPDATED_EVENT));
    } catch {
      // ignore storage errors
    }
  }
  return clean;
}

export function clearUserConfiguredServerSlots(): void {
  if (isVideoServerLockedForClient() && getVideoServerLockState().lockCustomServers) {
    return;
  }
  cachedRemoteServerSlots = [];
  saveUserConfiguredServerSlots([
    { id: 'server-1', label: 'Server 1 · Hindi / Dual', hiUrl: '', enUrl: '' },
    { id: 'server-2', label: 'Server 2 · Dual Audio HD', hiUrl: '', enUrl: '' },
  ]);
  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem(REMOTE_SERVER_CONFIG_URL_KEY);
    } catch {
      // ignore
    }
  }
}

export function hasAnyConfiguredServerSlot(): boolean {
  if (getConfiguredEnvHosts().length > 0) {
    return true;
  }
  const userSlots = getUserConfiguredServerSlots();
  if (userSlots.some((s) => Boolean(s.hiUrl || s.enUrl))) {
    return true;
  }
  const remoteSlots = getCachedRemoteJsonServerSlots();
  if (
    remoteSlots.some(
      (r) =>
        r.enabled !== false &&
        Boolean(r.hiUrl || r.enUrl || r.movieTemplate || r.seriesTemplate || r.animeTemplate || r.urlTemplate)
    )
  ) {
    return true;
  }
  const configured = getCachedStreamProviders();
  if (
    configured.some(
      (p) =>
        p?.enabled &&
        p.kind === 'custom-http' &&
        Boolean(p.streamUrlTemplate) &&
        !REMOVED_OR_POISONED_EMBED_HOST_REGEX.test(p.streamUrlTemplate || '')
    )
  ) {
    return true;
  }
  return false;
}

export function registerMantriSarvaServerSlot(_slot: MantriSarvaServerSlot): void {
  // Core working playback slots (server-1..server-5) are locked to prevent accidental overwrites.
}

export interface RemoteJsonServerSlotDefinition {
  id: string;
  label: string;
  shortLabel?: string;
  badge?: string;
  priority?: number;
  categories?: Array<'movie' | 'series' | 'anime' | 'livetv'>;
  hindiFriendly?: boolean;
  enabled?: boolean;
  hiUrl?: string;
  enUrl?: string;
  movieTemplate?: string;
  seriesTemplate?: string;
  animeTemplate?: string;
  liveTvTemplate?: string;
  urlTemplate?: string;
}

export interface LiveTvServerSlotOption {
  id: string;
  label: string;
  badge: string;
  url: string;
  priority: number;
  hindiFriendly?: boolean;
}

const REMOTE_SERVER_SLOTS_CACHE_KEY = 'anivora_remote_server_slots_v17';
const REMOTE_SERVER_CONFIG_URL_KEY = 'anivora_remote_server_config_url_v13';
let remoteConfigFetchStarted = false;

export function getSavedRemoteServerConfigUrl(): string {
  if (typeof window === 'undefined') return '';
  try {
    return (localStorage.getItem(REMOTE_SERVER_CONFIG_URL_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function saveRemoteServerConfigUrl(url: string): void {
  if (typeof window === 'undefined') return;
  const trimmed = (url || '').trim();
  try {
    if (trimmed && /^https?:\/\//i.test(trimmed)) {
      localStorage.setItem(REMOTE_SERVER_CONFIG_URL_KEY, trimmed);
    } else {
      localStorage.removeItem(REMOTE_SERVER_CONFIG_URL_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

/**
 * Live TV Modular Server Slots prioritized for Hindi & Indian free-to-air broadcasts,
 * with English & Movies/Entertainment slots ready for instant failover.
 */
export const DEFAULT_LIVE_TV_SERVER_SLOTS: LiveTvServerSlotOption[] = [
  {
    id: 'livetv-hindi-primary',
    label: 'Hindi Live TV (Primary)',
    badge: 'HI',
    url: 'https://iptv-org.github.io/iptv/languages/hin.m3u',
    priority: 1,
    hindiFriendly: true,
  },
  {
    id: 'livetv-india-hd',
    label: 'India Live TV (HD)',
    badge: 'IN',
    url: 'https://iptv-org.github.io/iptv/countries/in.m3u',
    priority: 2,
    hindiFriendly: true,
  },
  {
    id: 'livetv-english-hd',
    label: 'English Live TV (HD)',
    badge: 'EN',
    url: 'https://iptv-org.github.io/iptv/languages/eng.m3u',
    priority: 3,
    hindiFriendly: false,
  },
  {
    id: 'livetv-movies-ent',
    label: 'Movies & Entertainment Live',
    badge: 'LIVE',
    url: 'https://iptv-org.github.io/iptv/categories/movies.m3u',
    priority: 4,
    hindiFriendly: true,
  },
];

function sanitizeRemoteJsonSlots(rawInput: unknown): RemoteJsonServerSlotDefinition[] {
  let arr: any[] = [];
  if (Array.isArray(rawInput)) {
    arr = rawInput;
  } else if (rawInput && typeof rawInput === 'object') {
    const obj = rawInput as any;
    if (Array.isArray(obj.slots)) {
      arr = obj.slots;
    } else if (Array.isArray(obj.servers)) {
      arr = obj.servers;
    } else if (obj.server1 || obj.server2) {
      arr = [
        obj.server1 ? { id: 'server-1', label: 'Server 1', ...obj.server1 } : null,
        obj.server2 ? { id: 'server-2', label: 'Server 2', ...obj.server2 } : null,
      ].filter(Boolean);
    }
  }
  const valid: RemoteJsonServerSlotDefinition[] = [];
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    const slotNum = valid.length + 1;
    const id = `server-${slotNum}`;
    const hiUrl = sanitizeEditableUrl((item as any).hiUrl || (item as any).hindiUrl || (item as any).hi);
    const enUrl = sanitizeEditableUrl((item as any).enUrl || (item as any).englishUrl || (item as any).en);
    const templates = [
      hiUrl,
      enUrl,
      (item as any).movieTemplate,
      (item as any).seriesTemplate,
      (item as any).animeTemplate,
      (item as any).liveTvTemplate,
      (item as any).urlTemplate,
      (item as any).url,
    ]
      .filter((t) => typeof t === 'string' && t.trim().length > 0)
      .map((t) => String(t).trim());
    if (templates.length === 0) continue;
    if (templates.some((t) => REMOVED_OR_POISONED_EMBED_HOST_REGEX.test(t))) continue;

    valid.push({
      id,
      label: `Server ${slotNum}`,
      shortLabel: `Server ${slotNum}`,
      badge: String((item as any).badge || (hiUrl && enUrl ? 'HI/EN' : hiUrl ? 'HI' : 'EN')).trim().slice(0, 6),
      priority: slotNum,
      categories: Array.isArray((item as any).categories) ? (item as any).categories : ['movie', 'series', 'anime'],
      hindiFriendly: (item as any).hindiFriendly !== false || Boolean(hiUrl),
      enabled: (item as any).enabled !== false,
      hiUrl: hiUrl || undefined,
      enUrl: enUrl || undefined,
      movieTemplate: typeof (item as any).movieTemplate === 'string' ? (item as any).movieTemplate.trim() : undefined,
      seriesTemplate: typeof (item as any).seriesTemplate === 'string' ? (item as any).seriesTemplate.trim() : undefined,
      animeTemplate: typeof (item as any).animeTemplate === 'string' ? (item as any).animeTemplate.trim() : undefined,
      liveTvTemplate: typeof (item as any).liveTvTemplate === 'string' ? (item as any).liveTvTemplate.trim() : undefined,
      urlTemplate:
        typeof (item as any).urlTemplate === 'string'
          ? (item as any).urlTemplate.trim()
          : typeof (item as any).url === 'string'
            ? (item as any).url.trim()
            : undefined,
    });
    if (valid.length >= 2) break;
  }
  return valid;
}

export function getCachedRemoteJsonServerSlots(): RemoteJsonServerSlotDefinition[] {
  if (typeof window === 'undefined') return [];
  if (cachedRemoteServerSlots !== null) return cachedRemoteServerSlots;
  try {
    const raw = localStorage.getItem(REMOTE_SERVER_SLOTS_CACHE_KEY);
    if (!raw) {
      cachedRemoteServerSlots = [];
      return cachedRemoteServerSlots;
    }
    cachedRemoteServerSlots = sanitizeRemoteJsonSlots(JSON.parse(raw));
    return cachedRemoteServerSlots;
  } catch {
    cachedRemoteServerSlots = [];
    return cachedRemoteServerSlots;
  }
}

export function setCustomServerSlotsJsonConfig(rawJsonOrArray: unknown): RemoteJsonServerSlotDefinition[] {
  const sanitized = sanitizeRemoteJsonSlots(rawJsonOrArray);
  cachedRemoteServerSlots = sanitized;
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(REMOTE_SERVER_SLOTS_CACHE_KEY, JSON.stringify(sanitized));
    } catch {
      // ignore storage errors
    }
  }
  return sanitized;
}

export async function syncRemoteServerSlotsJsonConfig(customRemoteUrl?: string): Promise<RemoteJsonServerSlotDefinition[]> {
  if (typeof window === 'undefined') return [];
  const envUrl = getEnvString('VITE_SERVER_CONFIG_URL');
  let storedUrl = '';
  try {
    storedUrl = (localStorage.getItem(REMOTE_SERVER_CONFIG_URL_KEY) || '').trim();
  } catch {
    // ignore
  }
  const targetUrl = (customRemoteUrl || storedUrl || envUrl).trim();
  if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
    return getCachedRemoteJsonServerSlots();
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const res = await fetch(targetUrl, { signal: controller.signal, cache: 'no-store' });
    clearTimeout(timer);
    if (!res.ok) return getCachedRemoteJsonServerSlots();
    const json = await res.json();
    const saved = setCustomServerSlotsJsonConfig(json);
    if (saved.length > 0) {
      const toEditable = (slot?: RemoteJsonServerSlotDefinition, idx = 0): UserServerSlotConfig => ({
        id: idx === 0 ? 'server-1' : 'server-2',
        label: idx === 0 ? 'Server 1' : 'Server 2',
        hiUrl: sanitizeEditableUrl(slot?.hiUrl || slot?.movieTemplate || slot?.urlTemplate || ''),
        enUrl: sanitizeEditableUrl(slot?.enUrl || slot?.movieTemplate || slot?.urlTemplate || ''),
      });
      saveUserConfiguredServerSlots([toEditable(saved[0], 0), toEditable(saved[1], 1)], {
        bypassClientLock: true,
      });
    }
    return saved;
  } catch {
    return getCachedRemoteJsonServerSlots();
  }
}

export function getConfiguredLiveTvServerSlots(): LiveTvServerSlotOption[] {
  const remote = getCachedRemoteJsonServerSlots();
  const customLive: LiveTvServerSlotOption[] = [];
  for (const slot of remote) {
    if (slot.enabled === false) continue;
    const tpl = slot.liveTvTemplate || (slot.categories?.includes('livetv') ? slot.urlTemplate : '');
    if (!tpl || !/^https?:\/\//i.test(tpl) || REMOVED_OR_POISONED_EMBED_HOST_REGEX.test(tpl)) continue;
    customLive.push({
      id: `remote-livetv-${slot.id}`,
      label: slot.label,
      badge: slot.badge || (slot.hindiFriendly !== false ? 'HI' : 'LIVE'),
      url: tpl,
      priority: slot.priority ?? 1,
      hindiFriendly: slot.hindiFriendly !== false,
    });
  }
  const prefAudio = (getSavedPrefAudio() || 'hi').trim().toLowerCase();
  const preferHindi = prefAudio !== 'en';
  const baseList = customLive.length > 0 ? customLive : [...DEFAULT_LIVE_TV_SERVER_SLOTS];
  return baseList
    .sort((a, b) => {
      if (preferHindi) {
        const aHi = a.hindiFriendly ? 0 : 1;
        const bHi = b.hindiFriendly ? 0 : 1;
        if (aHi !== bHi) return aHi - bHi;
      }
      return a.priority - b.priority;
    })
    .slice(0, 5);
}

function interpolateConfiguredTemplateUrl(
  template: string,
  ctx: MantriSarvaSlotContext
): string | null {
  const trimmed = (template || '').trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return null;
  if (REMOVED_OR_POISONED_EMBED_HOST_REGEX.test(trimmed)) return null;

  const needsTmdb = /\{(?:tmdbId|id)\}/i.test(trimmed);
  const needsAnilist = /\{anilistId\}/i.test(trimmed);
  if (needsTmdb && ctx.tmdbId <= 0) return null;
  if (needsAnilist && ctx.anilistId <= 0) return null;

  const mediaTypeValue = ctx.isAnime ? 'anime' : ctx.isSeries ? 'tv' : 'movie';
  const replaced = trimmed
    .replace(/\{tmdbId\}/gi, String(ctx.tmdbId || ''))
    .replace(/\{id\}/gi, String(ctx.tmdbId || ''))
    .replace(/\{mediaType\}/gi, mediaTypeValue)
    .replace(/\{type\}/gi, ctx.isSeries ? 'tv' : 'movie')
    .replace(/\{season\}/gi, String(ctx.season))
    .replace(/\{s\}/gi, String(ctx.season))
    .replace(/\{episode\}/gi, String(ctx.episode))
    .replace(/\{e\}/gi, String(ctx.episode))
    .replace(/\{anilistId\}/gi, String(ctx.anilistId || ''))
    .replace(/\{malId\}/gi, String(ctx.malId || ''))
    .replace(/\{audio\}/gi, encodeURIComponent(ctx.audioPref))
    .replace(/\{lang\}/gi, encodeURIComponent(ctx.audioPref))
    .replace(/\{sub\}/gi, encodeURIComponent(ctx.subParam))
    .replace(/\{title\}/gi, encodeURIComponent(ctx.title || ''));

  if (/\{[a-zA-Z0-9_]+\}/.test(replaced)) return null;
  return replaced;
}

export function isDirectMediaFileTemplate(rawUrl: string): boolean {
  return /\.(?:m3u8|mp4|webm|mkv|mov|m4v|mpd)(?:$|[?#])/i.test(rawUrl);
}

export function isSensitiveSignedDirectUrl(rawUrl: string): boolean {
  const lower = String(rawUrl || '').trim().toLowerCase();
  if (!lower) return false;
  return (
    /(?:drive\.google\.com|docs\.google\.com|drive\.usercontent\.google\.com|dropbox\.com|dropboxusercontent\.com|mega\.nz|\/api\/stream\/)/i.test(
      lower
    ) || /(?:[?&](?:token|signature|sig|expires|x-amz-|raw=1|confirm=t|hdnts|policy)=)/i.test(lower)
  );
}

function decorateModularSlotUrl(resolvedUrl: string, slotId: string, ctx: MantriSarvaSlotContext): string {
  if (isDirectMediaFileTemplate(resolvedUrl) || isSensitiveSignedDirectUrl(resolvedUrl)) {
    return resolvedUrl;
  }
  try {
    const parsed = new URL(resolvedUrl);
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    if (!parsed.searchParams.has('slot')) {
      parsed.searchParams.set('slot', slotId);
    }
    // Keep locked Server 1 (embed.vidrift.in) 100% untouched
    if (/(?:^|\.)vidrift\.in$/i.test(host)) {
      parsed.searchParams.delete('slot');
      parsed.searchParams.delete('lang');
      parsed.searchParams.delete('ds_lang');
      parsed.searchParams.delete('audio');
      parsed.searchParams.delete('sub');
      parsed.hash = '';
      return parsed.toString();
    }
    // Only-Hindi Servers 2..5 enforce Hindi audio parameters cleanly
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
    const effectiveSlotAudio = isOnlyHindiServerSlotId(slotId) ? 'hi' : ctx.audioPref;
    if (!parsed.searchParams.has('ds_lang') || isOnlyHindiServerSlotId(slotId)) {
      parsed.searchParams.set('ds_lang', effectiveSlotAudio);
    }
    if (!parsed.searchParams.has('lang') || isOnlyHindiServerSlotId(slotId)) {
      parsed.searchParams.set('lang', effectiveSlotAudio);
    }
    if (!parsed.searchParams.has('audio') || isOnlyHindiServerSlotId(slotId)) {
      parsed.searchParams.set('audio', effectiveSlotAudio);
    }
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return resolvedUrl;
  }
}

function buildUserEditableSlotOptions(ctx: MantriSarvaSlotContext): EmbedServerOption[] {
  const userSlots = getUserConfiguredServerSlots();
  const options: EmbedServerOption[] = [];

  for (let i = 0; i < Math.min(2, userSlots.length); i++) {
    const slot = userSlots[i];
    const primaryRaw =
      ctx.audioPref === 'en'
        ? slot.enUrl || slot.hiUrl
        : slot.hiUrl || slot.enUrl;
    if (!primaryRaw) continue;
    const resolvedUrl = interpolateConfiguredTemplateUrl(primaryRaw, ctx);
    if (!resolvedUrl) continue;
    const host = extractCleanHostname(resolvedUrl);
    if (!host || REMOVED_OR_POISONED_EMBED_HOST_REGEX.test(host)) continue;

    const finalUrl = decorateModularSlotUrl(resolvedUrl, slot.id, ctx);

    options.push({
      id: slot.id,
      label: i === 0 ? 'Server 1' : 'Server 2',
      shortLabel: i === 0 ? 'Server 1' : 'Server 2',
      badge: ctx.audioPref === 'en' ? 'EN' : 'HI',
      host,
      url: finalUrl,
      hindiFriendly: Boolean(slot.hiUrl),
      priority: i + 1,
    });
  }

  return options.slice(0, 2);
}

function buildFirestoreConfiguredProviderSlots(
  category: MantriSarvaCategory,
  ctx: MantriSarvaSlotContext
): EmbedServerOption[] {
  const providers = getCachedStreamProviders();
  const options: EmbedServerOption[] = [];
  for (const p of providers) {
    if (!p?.enabled || p.kind !== 'custom-http') continue;
    if (category === 'movie' && !p.supportsMovies) continue;
    if (category === 'series' && !p.supportsSeries) continue;
    if (category === 'anime' && !p.supportsAnime) continue;
    const tpl = (p.streamUrlTemplate || '').trim();
    if (!tpl || !/^https?:\/\//i.test(tpl) || REMOVED_OR_POISONED_EMBED_HOST_REGEX.test(tpl)) continue;
    if (isDirectMediaFileTemplate(tpl)) continue;
    const resolvedUrl = interpolateConfiguredTemplateUrl(tpl, ctx);
    if (!resolvedUrl) continue;
    const host = extractCleanHostname(resolvedUrl);
    if (!host || REMOVED_OR_POISONED_EMBED_HOST_REGEX.test(host)) continue;
    const isHindiHint = /hindi|hin|\bhi\b|dual|multi|india/i.test(`${p.name} ${p.description || ''} ${tpl}`);
    const slotNum = options.length + 1;
    const slotId = `server-${slotNum}`;
    options.push({
      id: slotId,
      label: `Server ${slotNum}`,
      shortLabel: `Server ${slotNum}`,
      badge: isHindiHint ? 'HI/EN' : ctx.audioPref === 'en' ? 'EN' : 'HI',
      host,
      url: decorateModularSlotUrl(resolvedUrl, slotId, ctx),
      hindiFriendly: isHindiHint,
      priority: p.priority ?? slotNum,
    });
    if (options.length >= 5) break;
  }
  return options.slice(0, 5);
}

function buildDynamicConfiguredProviderSlots(
  category: MantriSarvaCategory,
  ctx: MantriSarvaSlotContext
): EmbedServerOption[] {
  const options: EmbedServerOption[] = [];

  if (!remoteConfigFetchStarted && typeof window !== 'undefined') {
    remoteConfigFetchStarted = true;
    void syncRemoteServerSlotsJsonConfig();
  }

  try {
    const remoteSlots = getCachedRemoteJsonServerSlots();
    for (const rSlot of remoteSlots) {
      if (rSlot.enabled === false) continue;
      if (Array.isArray(rSlot.categories) && !rSlot.categories.includes(category)) continue;
      const langTemplate =
        ctx.audioPref === 'en'
          ? rSlot.enUrl || rSlot.hiUrl
          : rSlot.hiUrl || rSlot.enUrl;
      const rawTemplate =
        langTemplate ||
        (category === 'anime'
          ? rSlot.animeTemplate || (ctx.isSeries ? rSlot.seriesTemplate : rSlot.movieTemplate) || rSlot.urlTemplate
          : category === 'series'
            ? rSlot.seriesTemplate || rSlot.urlTemplate
            : rSlot.movieTemplate || rSlot.urlTemplate);
      if (!rawTemplate) continue;
      const resolvedUrl = interpolateConfiguredTemplateUrl(rawTemplate, ctx);
      if (!resolvedUrl) continue;
      const host = extractCleanHostname(resolvedUrl);
      if (!host || REMOVED_OR_POISONED_EMBED_HOST_REGEX.test(host)) continue;

      const slotNum = options.length + 1;
      const slotId = `server-${slotNum}`;
      options.push({
        id: slotId,
        label: `Server ${slotNum}`,
        shortLabel: `Server ${slotNum}`,
        badge: rSlot.badge || (ctx.audioPref === 'en' ? 'EN' : 'HI/EN'),
        host,
        url: decorateModularSlotUrl(resolvedUrl, slotId, ctx),
        hindiFriendly: rSlot.hindiFriendly !== false || Boolean(rSlot.hiUrl),
        priority: rSlot.priority ?? slotNum,
      });
      if (options.length >= 5) break;
    }
  } catch {
    // ignore remote config parse error
  }

  return options.slice(0, 5);
}

function sortOptionsByHindiAndIndianPriority(
  list: EmbedServerOption[],
  ctx: MantriSarvaSlotContext
): EmbedServerOption[] {
  const prioritizeHindi = ctx.audioPref === 'hi' || (ctx.audioPref !== 'en' && ctx.isIndianContent);
  const bucket: ServerCacheBucket = ctx.isAnime ? 'anime' : ctx.isSeries ? 'series' : 'movie';
  const perVideoEntry = ctx.videoId ? getWorkingServerForVideo(ctx.videoId, ctx.audioPref) : null;
  const perVideoSlotKey = perVideoEntry?.slotKey || '';
  const perVideoSlotId = (perVideoEntry?.slotId || '').toLowerCase();
  const lastWorkingSlotId = getLastWorkingServerSlotId();
  const fastestEntry = getFastestServerEntry(bucket);
  const fastestSlotKey = fastestEntry?.slotKey || '';
  return [...list].sort((a, b) => {
    const aUnhealthy = isServerSlotSessionUnhealthy(a.url) ? 1 : 0;
    const bUnhealthy = isServerSlotSessionUnhealthy(b.url) ? 1 : 0;
    if (aUnhealthy !== bUnhealthy) return aUnhealthy - bUnhealthy;

    if (perVideoSlotKey || perVideoSlotId) {
      const aVideoMatch =
        (perVideoSlotKey && extractServerMatchKey(a.url) === perVideoSlotKey) ||
        (perVideoSlotId && a.id.toLowerCase() === perVideoSlotId)
          ? 0
          : 1;
      const bVideoMatch =
        (perVideoSlotKey && extractServerMatchKey(b.url) === perVideoSlotKey) ||
        (perVideoSlotId && b.id.toLowerCase() === perVideoSlotId)
          ? 0
          : 1;
      if (aVideoMatch !== bVideoMatch) return aVideoMatch - bVideoMatch;
    }
    if (lastWorkingSlotId) {
      const aLastSlot = a.id.toLowerCase() === lastWorkingSlotId ? 0 : 1;
      const bLastSlot = b.id.toLowerCase() === lastWorkingSlotId ? 0 : 1;
      if (aLastSlot !== bLastSlot) return aLastSlot - bLastSlot;
    }
    if (prioritizeHindi) {
      const aHi = a.hindiFriendly ? 0 : 1;
      const bHi = b.hindiFriendly ? 0 : 1;
      if (aHi !== bHi) return aHi - bHi;
    }
    if (fastestSlotKey) {
      const aFast = extractServerMatchKey(a.url) === fastestSlotKey ? 0 : 1;
      const bFast = extractServerMatchKey(b.url) === fastestSlotKey ? 0 : 1;
      if (aFast !== bFast) return aFast - bFast;
    }
    return (a.priority ?? 99) - (b.priority ?? 99);
  });
}

/**
 * Steps strictly one-by-one through all 4 fast server slots (Server 1 -> Server 2 -> Server 3 -> Server 4).
 * Used for both manual RotateCcw switching and automatic ~2s failover.
 */
export function getNextSequentialServerSlot(
  catalog: EmbedServerOption[],
  currentUrl?: string,
  options?: {
    skipPredicate?: (url: string) => boolean;
    wrapAround?: boolean;
  }
): { option: EmbedServerOption; index: number; total: number } | null {
  if (!Array.isArray(catalog) || catalog.length === 0) return null;
  const total = catalog.length;
  const curClean = (currentUrl || '').trim().toLowerCase();
  const curKey = extractServerMatchKey(curClean);
  const curHost = extractCleanHostname(curClean);
  const curSlotMatch = curClean.match(/[?&]slot=(server-[1-5])\b/i);
  const curSlotId = curSlotMatch ? curSlotMatch[1].toLowerCase() : '';

  let curIdx = -1;
  if (curKey) {
    curIdx = catalog.findIndex((opt) => extractServerMatchKey(opt.url) === curKey);
  }
  if (curIdx < 0 && curSlotId) {
    curIdx = catalog.findIndex((opt) => opt.id.toLowerCase() === curSlotId);
  }
  if (curIdx < 0 && curClean) {
    curIdx = catalog.findIndex((opt) => opt.url.trim().toLowerCase() === curClean);
  }
  if (curIdx < 0 && curHost) {
    curIdx = catalog.findIndex((opt) => opt.host === curHost || curHost.endsWith(`.${opt.host}`));
  }

  const startOffset = curIdx >= 0 ? 1 : 0;
  const maxSteps = options?.wrapAround ? total : total - (curIdx >= 0 ? 1 : 0);

  for (let step = 0; step < maxSteps; step++) {
    const idx = curIdx >= 0 ? (curIdx + startOffset + step) % total : step;
    if (!options?.wrapAround && curIdx >= 0 && idx === curIdx) continue;
    const candidate = catalog[idx];
    if (!candidate?.url) continue;
    if (options?.skipPredicate && options.skipPredicate(candidate.url)) continue;
    return { option: candidate, index: idx, total };
  }
  return null;
}

/**
 * Builds the 4-server (Server 1 - Server 4) Dual-Audio (HI / EN) catalog
 * for Movies, Web Series, and Anime, matching ONLY the exact selected title/season/episode.
 */
export const buildEmbedServerCatalog = (
  tmdbId: number,
  isSeries: boolean,
  season: number = 1,
  episode: number = 1,
  overrides?: EmbedCatalogOverrides
): EmbedServerOption[] => {
  const safeId = Math.max(0, Math.floor(Number(tmdbId) || 0));
  const anilistId = Math.max(0, Math.floor(Number(overrides?.anilistId) || 0));
  const malId = Math.max(0, Math.floor(Number(overrides?.malId) || 0));
  const cleanTitle = (overrides?.title || '').trim();

  if (safeId <= 0 && anilistId <= 0 && malId <= 0 && cleanTitle.length < 2) return [];

  const s = Math.max(1, Math.floor(Number(season) || 1));
  const e = Math.max(1, Math.floor(Number(episode) || 1));
  const originalLanguage = String(overrides?.originalLanguage || '').trim().toLowerCase();
  const isIndianContent = isIndianLanguageCode(originalLanguage);
  const savedAudio = (getSavedPrefAudio() || 'hi').trim().toLowerCase();
  const audioPref = (overrides?.audioPref || (isIndianContent && !savedAudio ? 'hi' : savedAudio) || 'hi')
    .trim()
    .toLowerCase();
  const subPref = (overrides?.subPref || getSavedPrefSubtitle() || 'hi').trim().toLowerCase();
  const captionsOn = overrides?.captionsOn !== undefined ? overrides.captionsOn : getSavedCaptionsEnabled();
  const subParam = captionsOn ? subPref : 'off';
  const qualityPref: VideoQualityOption = overrides?.qualityPref || getSavedVideoQuality();
  const videoId = String(
    overrides?.videoId || `${safeId || anilistId || cleanTitle}:s${s}:e${e}`
  ).trim();

  const isAnime = Boolean(overrides?.isAnime || anilistId > 0);
  const category: MantriSarvaCategory = isAnime ? 'anime' : isSeries ? 'series' : 'movie';
  const isDubPref = audioPref !== 'ja' && audioPref !== 'ko';
  const audioName = LANGUAGE_DISPLAY_MAP[audioPref] || 'Hindi';

  const queryParts = [
    `ds_lang=${audioPref}`,
    `lang=${audioPref}`,
    `audio=${audioPref}`,
    `audio_lang=${audioPref}`,
    `language=${encodeURIComponent(audioName)}`,
    `sub=${subParam}`,
    `dub=${isDubPref ? 'true' : 'false'}`,
    `quality=${qualityPref.toLowerCase()}`,
    'autoplay=true',
    isIndianContent ? 'region=IN' : '',
    isAnime ? 'mode=anime' : '',
    isAnime && anilistId > 0 ? `anilist=${anilistId}` : '',
    isAnime && malId > 0 ? `mal=${malId}` : '',
    cleanTitle ? `title=${encodeURIComponent(cleanTitle)}` : '',
  ].filter(Boolean);
  const langQuery = queryParts.join('&');
  const animeSubOrDub: 'sub' | 'dub' = audioPref === 'ja' ? 'sub' : 'dub';

  const ctx: MantriSarvaSlotContext = {
    videoId,
    tmdbId: safeId,
    isSeries,
    isAnime,
    season: s,
    episode: e,
    anilistId,
    malId,
    title: cleanTitle,
    originalLanguage,
    isIndianContent,
    audioPref,
    subParam,
    qualityPref,
    langQuery,
    animeSubOrDub,
  };

  const catalog: EmbedServerOption[] = [];
  const seenKeys = new Set<string>();

  const appendUniqueOption = (opt: EmbedServerOption) => {
    if (!opt?.url || catalog.length >= 5) return;
    const matchKey = extractServerMatchKey(opt.url) || opt.url.toLowerCase();
    if (seenKeys.has(matchKey)) return;
    seenKeys.add(matchKey);
    const slotNum = catalog.length + 1;
    const slotId = `server-${slotNum}`;
    catalog.push({
      ...opt,
      id: slotId,
      label: `Server ${slotNum}`,
      shortLabel: `Server ${slotNum}`,
      priority: slotNum,
    });
  };

  // 1. Always populate clean 5-server lineup first (locked Servers 1..4 + fresh Hindi 4K/HD Server 5)
  // so stale remote JSON / user slots / Firestore entries can never overwrite or restore removed servers.
  const orderedSlots = [...MANTRI_SARVA_SERVER_SLOTS]
    .filter((slot) => slot.enabled !== false && slot.categories.includes(category))
    .sort((a, b) => a.priority - b.priority);

  for (const slot of orderedSlots) {
    if (catalog.length >= 5) break;
    const builtUrl = slot.buildUrl(ctx);
    if (!builtUrl) continue;
    const slotId = `server-${catalog.length + 1}`;
    const decorated = decorateModularSlotUrl(builtUrl, slotId, ctx);
    const isOnlyHindiSlot = Boolean(slot.onlyHindi) || isOnlyHindiServerSlotId(slotId);
    appendUniqueOption({
      id: slotId,
      label: `Server ${catalog.length + 1}`,
      shortLabel: `Server ${catalog.length + 1}`,
      badge: isOnlyHindiSlot ? slot.badge : ctx.audioPref === 'en' ? 'EN' : slot.badge,
      host: extractCleanHostname(decorated) || slot.host,
      url: decorated,
      hindiFriendly: isOnlyHindiSlot || slot.hindiFriendly !== false,
      onlyHindi: isOnlyHindiSlot,
      priority: catalog.length + 1,
    });
  }

  // 2. Optional remote / user / Firestore slots only pad remaining capacity if any locked slot was unavailable
  if (catalog.length < 5) {
    const remoteOverrides = buildDynamicConfiguredProviderSlots(category, ctx);
    for (const rOpt of remoteOverrides) {
      if (catalog.length >= 5) break;
      appendUniqueOption(rOpt);
    }
  }
  if (catalog.length < 5) {
    const userSlotOverrides = buildUserEditableSlotOptions(ctx);
    for (const uOpt of userSlotOverrides) {
      if (catalog.length >= 5) break;
      appendUniqueOption(uOpt);
    }
  }
  if (catalog.length < 5) {
    const firestoreSlots = buildFirestoreConfiguredProviderSlots(category, ctx);
    for (const fsOpt of firestoreSlots) {
      if (catalog.length >= 5) break;
      appendUniqueOption(fsOpt);
    }
  }

  return catalog.slice(0, 5);
};

const SESSION_UNHEALTHY_SLOTS_KEY = 'anivora_session_unhealthy_slots_v41';
const SESSION_UNHEALTHY_HOSTS_KEY = 'anivora_session_unhealthy_hosts_v41';

const sessionUnhealthySlotSet = new Set<string>();
const sessionUnhealthyHostSet = new Set<string>();
let sessionHealthHydrated = false;

function hydrateSessionUnhealthySets(): void {
  if (sessionHealthHydrated || typeof window === 'undefined') return;
  sessionHealthHydrated = true;
  try {
    [
      'anivora_session_unhealthy_slots_v5',
      'anivora_session_unhealthy_hosts_v5',
      'anivora_session_unhealthy_slots_v6',
      'anivora_session_unhealthy_hosts_v6',
      'anivora_session_unhealthy_slots_v7',
      'anivora_session_unhealthy_hosts_v7',
      'anivora_session_unhealthy_slots_v8',
      'anivora_session_unhealthy_hosts_v8',
      'anivora_session_unhealthy_slots_v9',
      'anivora_session_unhealthy_hosts_v9',
      'anivora_session_unhealthy_slots_v10',
      'anivora_session_unhealthy_hosts_v10',
      'anivora_session_unhealthy_slots_v11',
      'anivora_session_unhealthy_hosts_v11',
      'anivora_session_unhealthy_slots_v12',
      'anivora_session_unhealthy_hosts_v12',
      'anivora_session_unhealthy_slots_v13',
      'anivora_session_unhealthy_hosts_v13',
      'anivora_session_unhealthy_slots_v14',
      'anivora_session_unhealthy_hosts_v14',
      'anivora_session_unhealthy_slots_v15',
      'anivora_session_unhealthy_hosts_v15',
      'anivora_session_unhealthy_slots_v16',
      'anivora_session_unhealthy_hosts_v16',
      'anivora_session_unhealthy_slots_v17',
      'anivora_session_unhealthy_hosts_v17',
      'anivora_session_unhealthy_slots_v18',
      'anivora_session_unhealthy_hosts_v18',
      'anivora_session_unhealthy_slots_v19',
      'anivora_session_unhealthy_hosts_v19',
      'anivora_session_unhealthy_slots_v20',
      'anivora_session_unhealthy_hosts_v20',
      'anivora_session_unhealthy_slots_v21',
      'anivora_session_unhealthy_hosts_v21',
      'anivora_session_unhealthy_slots_v22',
      'anivora_session_unhealthy_hosts_v22',
      'anivora_session_unhealthy_slots_v23',
      'anivora_session_unhealthy_hosts_v23',
      'anivora_session_unhealthy_slots_v30',
      'anivora_session_unhealthy_hosts_v30',
      'anivora_session_unhealthy_slots_v31',
      'anivora_session_unhealthy_hosts_v31',
      'anivora_session_unhealthy_slots_v32',
      'anivora_session_unhealthy_hosts_v32',
      'anivora_session_unhealthy_slots_v33',
      'anivora_session_unhealthy_hosts_v33',
      'anivora_session_unhealthy_slots_v34',
      'anivora_session_unhealthy_hosts_v34',
      'anivora_session_unhealthy_slots_v35',
      'anivora_session_unhealthy_hosts_v35',
      'anivora_session_unhealthy_slots_v38',
      'anivora_session_unhealthy_hosts_v38',
      'anivora_session_unhealthy_slots_v39',
      'anivora_session_unhealthy_hosts_v39',
      'anivora_session_unhealthy_slots_v40',
      'anivora_session_unhealthy_hosts_v40',
    ].forEach((k) => sessionStorage.removeItem(k));

    const rawSlots = sessionStorage.getItem(SESSION_UNHEALTHY_SLOTS_KEY);
    if (rawSlots) {
      const arr = JSON.parse(rawSlots);
      if (Array.isArray(arr)) {
        arr.forEach(
          (s) =>
            typeof s === 'string' &&
            s &&
            !s.includes('vidrift.in') &&
            sessionUnhealthySlotSet.add(s)
        );
      }
    }
    const rawHosts = sessionStorage.getItem(SESSION_UNHEALTHY_HOSTS_KEY);
    if (rawHosts) {
      const arr = JSON.parse(rawHosts);
      if (Array.isArray(arr)) {
        arr.forEach(
          (h) =>
            typeof h === 'string' &&
            h &&
            h !== 'archive.org' &&
            !h.includes('vidrift.in') &&
            sessionUnhealthyHostSet.add(h)
        );
      }
    }
  } catch {
    // ignore sessionStorage read errors
  }
}

function persistSessionUnhealthySets(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(
      SESSION_UNHEALTHY_SLOTS_KEY,
      JSON.stringify(Array.from(sessionUnhealthySlotSet).slice(-120))
    );
    sessionStorage.setItem(
      SESSION_UNHEALTHY_HOSTS_KEY,
      JSON.stringify(Array.from(sessionUnhealthyHostSet).slice(-60))
    );
  } catch {
    // ignore storage errors
  }
}

export const markServerSlotSessionUnhealthy = (
  rawUrlOrKey?: string,
  opts?: { markHostDown?: boolean; bucket?: ServerCacheBucket }
): void => {
  if (!rawUrlOrKey) return;
  hydrateSessionUnhealthySets();

  const srvKey = rawUrlOrKey.includes('://')
    ? extractServerMatchKey(rawUrlOrKey)
    : rawUrlOrKey.trim().toLowerCase();
  const host = rawUrlOrKey.includes('://')
    ? extractCleanHostname(rawUrlOrKey)
    : rawUrlOrKey.includes('::')
      ? rawUrlOrKey.split('::')[0]
      : rawUrlOrKey.replace(/^www\./, '').trim().toLowerCase();

  // Never mark Locked Server #1 (embed.vidrift.in) unhealthy so fresh Watch Now taps always open Server #1 first
  if (host === 'embed.vidrift.in' || host.endsWith('.vidrift.in') || srvKey.includes('vidrift.in')) {
    return;
  }

  if (srvKey) {
    sessionUnhealthySlotSet.add(srvKey);
  }
  const isSharedDirectCdnHost = host === 'archive.org' || host.endsWith('.archive.org');
  if (opts?.markHostDown && host && host !== COMPANION_HINDI_HOST && !isSharedDirectCdnHost) {
    sessionUnhealthyHostSet.add(host);
  } else if (opts?.markHostDown && host && !srvKey && !isSharedDirectCdnHost) {
    sessionUnhealthyHostSet.add(host);
  }

  if (opts?.bucket) {
    if (srvKey) clearFastestServerIfMatches(opts.bucket, srvKey);
    if (host && opts?.markHostDown) clearFastestServerIfMatches(opts.bucket, host);
  }

  persistSessionUnhealthySets();
};

export const clearServerSlotSessionHealthy = (rawUrlOrKey?: string): void => {
  if (!rawUrlOrKey) return;
  hydrateSessionUnhealthySets();
  const srvKey = rawUrlOrKey.includes('://')
    ? extractServerMatchKey(rawUrlOrKey)
    : rawUrlOrKey.trim().toLowerCase();
  const host = rawUrlOrKey.includes('://')
    ? extractCleanHostname(rawUrlOrKey)
    : rawUrlOrKey.replace(/^www\./, '').trim().toLowerCase();
  if (srvKey) sessionUnhealthySlotSet.delete(srvKey);
  if (host) sessionUnhealthyHostSet.delete(host);
  persistSessionUnhealthySets();
};

export const isServerSlotSessionUnhealthy = (rawUrlOrHost?: string): boolean => {
  if (!rawUrlOrHost) return false;
  if (/vidrift\.in/i.test(rawUrlOrHost)) return false;
  hydrateSessionUnhealthySets();
  if (rawUrlOrHost.includes('://')) {
    const srvKey = extractServerMatchKey(rawUrlOrHost);
    if (srvKey && sessionUnhealthySlotSet.has(srvKey)) return true;
    const host = extractCleanHostname(rawUrlOrHost);
    if (host && sessionUnhealthyHostSet.has(host)) return true;
    return false;
  }
  const clean = rawUrlOrHost.replace(/^www\./, '').trim().toLowerCase();
  return sessionUnhealthySlotSet.has(clean) || sessionUnhealthyHostSet.has(clean);
};

export const markEmbedHostTemporarilyFailed = (rawUrl?: string): void => {
  markServerSlotSessionUnhealthy(rawUrl, { markHostDown: true });
};

export const clearEmbedHostCooldown = (rawUrl?: string): void => {
  clearServerSlotSessionHealthy(rawUrl);
};

export const isEmbedHostInCooldown = (rawUrlOrHost?: string): boolean => {
  return isServerSlotSessionUnhealthy(rawUrlOrHost);
};

export const buildSandboxSafeEmbedMirrors = (
  tmdbId: number,
  isSeries: boolean,
  season: number = 1,
  episode: number = 1,
  overrides?: EmbedCatalogOverrides
): string[] => {
  const safeId = Math.max(0, Math.floor(Number(tmdbId) || 0));
  const catalog = buildEmbedServerCatalog(safeId, isSeries, season, episode, overrides);
  if (catalog.length === 0) return [];
  const rawMirrors = catalog.map((item) => item.url);

  // Always start fresh playback attempts strictly from Locked Server 1 in the exact locked server order
  // (Server 1 -> Server 2 -> Server 3 -> Server 4 -> Server 5) so Server 1 is never skipped or demoted.
  return rawMirrors.slice(0, 5);
};

export const isSafeExternalEmbedUrl = (rawUrl?: string): boolean => {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  const lower = trimmed.toLowerCase();
  if (REMOVED_OR_POISONED_EMBED_HOST_REGEX.test(lower)) {
    return false;
  }
  if (/(?:anivora-backend-r5zw\.onrender\.com|movies-storag\.onrender\.com|onrender\.com)/i.test(lower)) {
    return false;
  }
  if (isCompanionMultiHindiUrl(trimmed)) {
    return false;
  }
  if (isDirectMediaFileTemplate(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
    if (SAFE_EXTERNAL_EMBED_HOST_REGEX.test(host)) return true;

    const envHosts = getConfiguredEnvHosts();
    if (envHosts.some((eh) => host === eh || host.endsWith(`.${eh}`))) {
      return true;
    }

    const userSlots = getUserConfiguredServerSlots();
    if (
      userSlots.some((s) =>
        [s.hiUrl, s.enUrl].some((tpl) => {
          if (!tpl) return false;
          const tplHost = extractCleanHostname(tpl);
          return Boolean(tplHost) && (host === tplHost || host.endsWith(`.${tplHost}`));
        })
      )
    ) {
      return true;
    }

    const configured = getCachedStreamProviders();
    if (
      configured.some((p) => {
        if (!p?.enabled || !p.streamUrlTemplate) return false;
        const tplHost = extractCleanHostname(p.streamUrlTemplate);
        return Boolean(tplHost) && (host === tplHost || host.endsWith(`.${tplHost}`));
      })
    ) {
      return true;
    }

    const remoteSlots = getCachedRemoteJsonServerSlots();
    return remoteSlots.some((r) => {
      if (r.enabled === false) return false;
      const tpls = [r.hiUrl, r.enUrl, r.movieTemplate, r.seriesTemplate, r.animeTemplate, r.liveTvTemplate, r.urlTemplate].filter(
        Boolean
      ) as string[];
      return tpls.some((t) => {
        const tplHost = extractCleanHostname(t);
        return Boolean(tplHost) && (host === tplHost || host.endsWith(`.${tplHost}`));
      });
    });
  } catch {
    return false;
  }
};

/**
 * Clean companion multi-source types and safe stubs preserved for backward compatibility
 * after clearing all legacy third-party scrapers.
 */
export interface CompanionMultiSourceTrack {
  id: string;
  sourceId:
    | 'delta'
    | 'alfa'
    | 'klikxxi'
    | 'flixhq'
    | 'rogflix'
    | 'ophim'
    | 'animehub'
    | 'hianime'
    | 'aniwave'
    | 'aniwave_alt';
  sourceName: string;
  sourceBadge: string;
  language: string;
  langCode: string;
  quality: string;
  label: string;
  streamUrl: string;
  isHindi: boolean;
  subtitles: Array<{ label: string; lang: string; url: string }>;
}

const STREAM_CORS_PROXY_PREFIX = '/api/stream/late-night/proxy';

function hasLocalCorsProxyBackend(): boolean {
  if (!isNativeCapacitorApk()) return true;
  return Boolean(getBackendApiOrigin());
}

export function wrapCompanionCorsProxyUrl(rawUrl: string, referer?: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith(`${STREAM_CORS_PROXY_PREFIX}?`)) {
    return trimmed;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    if (!hasLocalCorsProxyBackend()) {
      return '';
    }
    const apiOrigin = isNativeCapacitorApk() ? getBackendApiOrigin() : '';
    const qs = new URLSearchParams({ url: trimmed });
    if (referer && /^https?:\/\//i.test(referer)) {
      qs.set('ref', referer);
    }
    return `${apiOrigin}${STREAM_CORS_PROXY_PREFIX}?${qs.toString()}`;
  }
  return trimmed;
}

export function unwrapCompanionCorsProxyUrl(proxiedOrRawUrl: string): string {
  const trimmed = (proxiedOrRawUrl || '').trim();
  if (!trimmed.startsWith(`${STREAM_CORS_PROXY_PREFIX}?`)) return trimmed;
  try {
    const qIndex = trimmed.indexOf('?');
    const params = new URLSearchParams(trimmed.slice(qIndex + 1));
    return (params.get('url') || '').trim() || trimmed;
  } catch {
    return trimmed;
  }
}

export function buildAlternateWorkerStreamUrl(_streamUrl: string, _attemptIndex: number): string | null {
  return null;
}

export async function probeEmbedServerAvailability(
  embedUrl: string,
  signal?: AbortSignal
): Promise<{ ok: boolean; latencyMs?: number; reason?: string }> {
  const trimmed = (embedUrl || '').trim();
  if (!trimmed || signal?.aborted) return { ok: true };
  if (REMOVED_OR_POISONED_EMBED_HOST_REGEX.test(trimmed)) {
    return { ok: false, reason: 'removed_host' };
  }
  const startedAt = Date.now();
  try {
    const parsed = new URL(trimmed);
    const isDirectMedia = /\.(?:m3u8|mpd|mp4|webm|mkv|mov|m4v)$/i.test(parsed.pathname);
    if (isDirectMedia && typeof fetch === 'function') {
      const controller = new AbortController();
      const timeoutTimer = setTimeout(() => controller.abort(), 1800);
      const onParentAbort = () => controller.abort();
      signal?.addEventListener('abort', onParentAbort, { once: true });
      try {
        const res = await fetch(trimmed, {
          method: 'HEAD',
          signal: controller.signal,
          redirect: 'follow',
        });
        clearTimeout(timeoutTimer);
        signal?.removeEventListener('abort', onParentAbort);
        const latencyMs = Math.max(20, Date.now() - startedAt);
        if (res.status >= 400 && res.status !== 405) {
          return { ok: false, latencyMs, reason: `http_${res.status}` };
        }
        return { ok: true, latencyMs };
      } catch {
        clearTimeout(timeoutTimer);
        signal?.removeEventListener('abort', onParentAbort);
        // If CORS blocks HEAD on a cross-origin CDN, let the media element perform the native stream handshake
        return { ok: true, latencyMs: Math.max(20, Date.now() - startedAt) };
      }
    }
    return { ok: true, latencyMs: Math.max(10, Date.now() - startedAt) };
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }
}

export async function resolveCompanionMultiSourceStreams(_params: {
  tmdbId: number;
  isSeries: boolean;
  season?: number;
  episode?: number;
  isAnime?: boolean;
  anilistId?: number;
  title?: string;
  preferredAudio?: string;
  preferredSource?: string;
  signal?: AbortSignal;
}): Promise<CompanionMultiSourceTrack[]> {
  return [];
}
