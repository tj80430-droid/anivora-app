// Persistent Saved Playback Preferences (Hindi Audio & Captions) for AniVora
export const STORAGE_KEY_PREF_AUDIO = 'anivora_pref_audio';
export const STORAGE_KEY_PREF_SUBTITLE = 'anivora_pref_subtitle';
export const STORAGE_KEY_CAPTIONS_ENABLED = 'anivora_captions_enabled';
export const STORAGE_KEY_CAPTION_SIZE = 'anivora_caption_size';

// Legacy keys for cross-module compatibility
const LEGACY_DEFAULT_AUDIO_KEY = 'anivora_default_audio_v1';
const LEGACY_DEFAULT_SUBS_KEY = 'anivora_default_subs_v1';
const LEGACY_PURGE_DONE_KEY = 'anivora_legacy_purged_v40';

export type CaptionSize = 'small' | 'normal' | 'large';
export type ServerSlotId =
  | 'server-1'
  | 'server-2'
  | 'server-3'
  | 'server-4'
  | 'server-5';
export type VideoQualityOption = 'Auto' | '1080p' | '720p' | '480p' | '360p';

export const STORAGE_KEY_PINNED_EMBED_HOST = 'anivora_pinned_embed_host_v40';
export const STORAGE_KEY_FASTEST_SERVER_CACHE = 'anivora_server_fastest_v40';
export const STORAGE_KEY_LAST_WORKING_SERVER_SLOT = 'anivora_last_working_server_slot_v40';
export const STORAGE_KEY_LIVETV_FASTEST_MAP = 'anivora_livetv_fastest_v3';
export const STORAGE_KEY_PREF_QUALITY = 'anivora_pref_quality_v1';
export const STORAGE_KEY_PER_VIDEO_SERVER = 'anivora_per_video_server_v40';
export const PLAYBACK_PREFS_CHANGED_EVENT = 'anivora-playback-prefs-changed';

export type ServerCacheBucket = 'movie' | 'series' | 'anime' | 'livetv';

export interface FastestServerRecord {
  slotKey: string;
  host: string;
  url: string;
  latencyMs: number;
  qualityScore?: number;
  audioLang?: string;
  hindiPriority?: boolean;
  updatedAt: number;
}

export interface PerVideoServerRecord {
  videoId: string;
  slotId?: string;
  slotKey: string;
  host: string;
  url: string;
  audioLang: string;
  quality?: VideoQualityOption;
  updatedAt: number;
}

// ============================================================================
// In-Memory Read-Through Cache (Eliminates synchronous localStorage/JSON churn)
// ============================================================================
let memPrefAudio: string | null = null;
let memPrefSubtitle: string | null = null;
let memCaptionsEnabled: boolean | null = null;
let memCaptionSize: CaptionSize | null = null;
let memVideoQuality: VideoQualityOption | null = null;
let memLastWorkingSlot: ServerSlotId | null = null;
let memPinnedEmbedHost: string | null = null;
let memFastestServerMap: Partial<Record<ServerCacheBucket, FastestServerRecord>> | null = null;
let memPerVideoServerMap: Record<string, PerVideoServerRecord> | null = null;
let memLiveTvFastestMap: Record<string, { url: string; latencyMs?: number; updatedAt: number }> | null = null;
let cachedFramedSandbox: boolean | null = null;

function invalidatePlaybackPrefMemoryCaches(): void {
  memPrefAudio = null;
  memPrefSubtitle = null;
  memCaptionsEnabled = null;
  memCaptionSize = null;
  memVideoQuality = null;
  memLastWorkingSlot = null;
  memPinnedEmbedHost = null;
  memFastestServerMap = null;
  memPerVideoServerMap = null;
  memLiveTvFastestMap = null;
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (!e.key || e.key.startsWith('anivora_')) {
      invalidatePlaybackPrefMemoryCaches();
    }
  });
}

export function getSavedPrefAudio(): string {
  if (typeof window === 'undefined') return 'hi';
  if (memPrefAudio !== null) return memPrefAudio;
  try {
    const val = localStorage.getItem(STORAGE_KEY_PREF_AUDIO);
    if (val && typeof val === 'string' && val.trim()) {
      memPrefAudio = val.trim();
      return memPrefAudio;
    }
    const legacy = localStorage.getItem(LEGACY_DEFAULT_AUDIO_KEY);
    if (legacy === 'Hindi Dub') {
      memPrefAudio = 'hi';
      return 'hi';
    }
    if (legacy === 'English Dub') {
      memPrefAudio = 'en';
      return 'en';
    }
    if (legacy === 'Japanese') {
      memPrefAudio = 'ja';
      return 'ja';
    }
  } catch {
    // ignore storage read error
  }
  memPrefAudio = 'hi';
  return 'hi';
}

export function getSavedPrefSubtitle(): string {
  if (typeof window === 'undefined') return 'hi';
  if (memPrefSubtitle !== null) return memPrefSubtitle;
  try {
    const val = localStorage.getItem(STORAGE_KEY_PREF_SUBTITLE);
    if (val && typeof val === 'string' && val.trim()) {
      memPrefSubtitle = val.trim();
      return memPrefSubtitle;
    }
    const legacy = localStorage.getItem(LEGACY_DEFAULT_SUBS_KEY);
    if (legacy === 'Hindi Sub') {
      memPrefSubtitle = 'hi';
      return 'hi';
    }
    if (legacy === 'English Sub') {
      memPrefSubtitle = 'en';
      return 'en';
    }
  } catch {
    // ignore storage read error
  }
  memPrefSubtitle = 'hi';
  return 'hi';
}

export function getSavedCaptionsEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  if (memCaptionsEnabled !== null) return memCaptionsEnabled;
  try {
    const val = localStorage.getItem(STORAGE_KEY_CAPTIONS_ENABLED);
    if (val !== null) {
      memCaptionsEnabled = val === 'true';
      return memCaptionsEnabled;
    }
  } catch {
    // ignore
  }
  memCaptionsEnabled = true;
  return true;
}

export function getSavedCaptionSize(): CaptionSize {
  if (typeof window === 'undefined') return 'normal';
  if (memCaptionSize !== null) return memCaptionSize;
  try {
    const val = localStorage.getItem(STORAGE_KEY_CAPTION_SIZE);
    if (val === 'small' || val === 'normal' || val === 'large') {
      memCaptionSize = val;
      return val;
    }
  } catch {
    // ignore
  }
  memCaptionSize = 'normal';
  return 'normal';
}

const FASTEST_SERVER_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const BROKEN_OR_DEPRECATED_EMBED_HOSTS_REGEX =
  /(?:4movie\.in|bingeapi\.st|nxsha\.app|framextv\.fun|youplex\.site|zxcstream\.cc|gdriveplayer\.us|vidzee\.wtf|xpass\.top|vidout\.pages\.dev|vidqueen\.st|vidbolt\.xyz|vidlux\.xyz|proton(?:movies|embed|stream|video|player)?\.|protonmovies|protonembed|protonstream|nebula(?:movies|embed|stream|video|player)?\.|nebulaembed|nebulastream|light(?:movies|embed|stream|video|player)?\.|lightembed|lightstream|embedwave\.cc|cinesrc\.st|cinemaos\.(?:tech|live)|123embed\.net|vsembed\.ru|vidsrcme\.ru|vidsrc-embed\.(?:ru|su)|vidsrc\.(?:sh|to|me|net|xyz|in|pm|cc|su|wtf|pk|icu|vip|rip|buzz|dev|win)|vidlink\.pro|multiembed\.mov|streamingnow\.mov|superembed\.stream|stream-hub\.co|embed-api\.stream|yapgrid\.com|moviesapi\.(?:to|club)|primesrc\.me|anyembed\.xyz|anivora\.hindi|vidcore\.(?:io|net)|flixer\.cx|111movies\.(?:net|com)|vidspark\.to|nontongo\.win|mappletv\.uk|mapple\.(?:uk|tv|fun)|2embed\.(?:stream|cc|skin|org)|autoembed\.(?:me|co|cc|pro)|smashystream\.(?:com|xyz)|videm\.buzz|vidmario\.net|vixsrc\.to|megaplay\.buzz|vidplus\.to|videasy\.(?:to|net)|vidking\.net|rivestream\.(?:org|net|live|xyz)|embed\.su|spencerdevs\.xyz|vidfast\.(?:vc|pro|in)|vidstorm\.(?:to|ru)|vidup\.to|embedmaster\.link|vidora\.su|vidjoy\.pro|movietvapi\.stream|screenscape\.fun|vidstream\.pro|fantastic-planet__1973|yellow-submarine-1968_film|The_Curious_Adventures_of_Mr\._Wonderbird)/i;

const SANDBOX_SENSITIVE_PINNED_HOSTS_REGEX =
  /(?:proton|nebula|lightembed|lightstream|embedwave\.cc|cinesrc\.st|cinemaos\.|123embed\.net|vsembed\.ru|vidsrcme\.ru|vidsrc\.|vidlink\.pro|multiembed\.mov|streamingnow\.mov|superembed\.stream|anyembed\.xyz|2embed\.|vidfast\.|vidup\.to|mapple\.|moviesapi\.|autoembed\.|smashystream\.)/i;

const isFramedSandboxContext = (): boolean => {
  if (cachedFramedSandbox !== null) return cachedFramedSandbox;
  try {
    if (window.origin === 'null') {
      cachedFramedSandbox = true;
      return true;
    }
    if (window.frameElement?.hasAttribute('sandbox')) {
      cachedFramedSandbox = true;
      return true;
    }
    if (window.self !== window.top && !window.frameElement) {
      cachedFramedSandbox = true;
      return true;
    }
  } catch {
    if (window.self !== window.top) {
      cachedFramedSandbox = true;
      return true;
    }
  }
  cachedFramedSandbox = false;
  return false;
};

let legacyStorageCleaned = false;
function purgeLegacySixServerStorageKeys(): void {
  if (legacyStorageCleaned || typeof window === 'undefined') return;
  legacyStorageCleaned = true;
  try {
    if (localStorage.getItem(LEGACY_PURGE_DONE_KEY) === '1') return;
  } catch {
    return;
  }
  // Defer cleanup of ~60 legacy keys to idle time so taps & video playback start with 0ms storage stall
  const runPurge = () => {
    try {
      const legacyKeys = [
        'anivora_pinned_embed_host_v4',
        'anivora_pinned_embed_host_v5',
        'anivora_pinned_embed_host_v6',
        'anivora_pinned_embed_host_v7',
        'anivora_pinned_embed_host_v8',
        'anivora_pinned_embed_host_v9',
        'anivora_pinned_embed_host_v10',
        'anivora_pinned_embed_host_v11',
        'anivora_pinned_embed_host_v12',
        'anivora_mantri_sarva_fastest_v3',
        'anivora_mantri_sarva_fastest_v4',
        'anivora_mantri_sarva_fastest_v5',
        'anivora_mantri_sarva_fastest_v6',
        'anivora_mantri_sarva_fastest_v7',
        'anivora_mantri_sarva_fastest_v8',
        'anivora_mantri_sarva_fastest_v9',
        'anivora_server_fastest_v10',
        'anivora_server_fastest_v11',
        'anivora_server_fastest_v12',
        'anivora_last_working_embed_host_v4',
        'anivora_last_working_embed_host_v5',
        'anivora_last_working_embed_host_v6',
        'anivora_last_working_embed_host_v7',
        'anivora_last_working_embed_host_v8',
        'anivora_last_working_embed_host_v9',
        'anivora_last_working_embed_host_v10',
        'anivora_last_working_embed_host_v11',
        'anivora_last_working_embed_host_v12',
        'anivora_fastest_source_slot',
        'anivora_fastest_source_slot_v6',
        'anivora_fastest_source_slot_v7',
        'anivora_fastest_source_slot_v8',
        'anivora_fastest_source_slot_v9',
        'anivora_fastest_source_slot_v10',
        'anivora_fastest_source_slot_v11',
        'anivora_fastest_source_slot_v12',
        'anivora_remote_server_slots_v10',
        'anivora_remote_server_slots_v11',
        'anivora_remote_server_slots_v12',
        'anivora_remote_server_config_url_v10',
        'anivora_remote_server_config_url_v11',
        'anivora_remote_server_config_url_v12',
        'anivora_user_server_slots_v1',
        'anivora_user_server_slots_v11',
        'anivora_user_server_slots_v12',
        'anivora_pinned_embed_host_v13',
        'anivora_server_fastest_v13',
        'anivora_last_working_embed_host_v13',
        'anivora_fastest_source_slot_v13',
        'anivora_per_video_server_v14',
        'anivora_pinned_embed_host_v15',
        'anivora_server_fastest_v15',
        'anivora_per_video_server_v15',
        'anivora_pinned_embed_host_v16',
        'anivora_server_fastest_v16',
        'anivora_per_video_server_v16',
        'anivora_last_working_server_slot_v16',
        'anivora_pinned_embed_host_v17',
        'anivora_server_fastest_v17',
        'anivora_per_video_server_v17',
        'anivora_last_working_server_slot_v17',
        'anivora_pinned_embed_host_v18',
        'anivora_server_fastest_v18',
        'anivora_per_video_server_v18',
        'anivora_last_working_server_slot_v18',
        'anivora_pinned_embed_host_v19',
        'anivora_server_fastest_v19',
        'anivora_per_video_server_v19',
        'anivora_last_working_server_slot_v19',
        'anivora_pinned_embed_host_v20',
        'anivora_server_fastest_v20',
        'anivora_per_video_server_v20',
        'anivora_last_working_server_slot_v20',
        'anivora_pinned_embed_host_v21',
        'anivora_server_fastest_v21',
        'anivora_per_video_server_v21',
        'anivora_last_working_server_slot_v21',
        'anivora_pinned_embed_host_v22',
        'anivora_server_fastest_v22',
        'anivora_per_video_server_v22',
        'anivora_last_working_server_slot_v22',
        'anivora_pinned_embed_host_v23',
        'anivora_server_fastest_v23',
        'anivora_per_video_server_v23',
        'anivora_last_working_server_slot_v23',
        'anivora_pinned_embed_host_v27',
        'anivora_server_fastest_v27',
        'anivora_per_video_server_v27',
        'anivora_last_working_server_slot_v27',
        'anivora_pinned_embed_host_v28',
        'anivora_server_fastest_v28',
        'anivora_per_video_server_v28',
        'anivora_last_working_server_slot_v28',
        'anivora_pinned_embed_host_v29',
        'anivora_server_fastest_v29',
        'anivora_per_video_server_v29',
        'anivora_last_working_server_slot_v29',
        'anivora_pinned_embed_host_v30',
        'anivora_server_fastest_v30',
        'anivora_per_video_server_v30',
        'anivora_last_working_server_slot_v30',
        'anivora_pinned_embed_host_v31',
        'anivora_server_fastest_v31',
        'anivora_per_video_server_v31',
        'anivora_last_working_server_slot_v31',
        'anivora_pinned_embed_host_v32',
        'anivora_server_fastest_v32',
        'anivora_per_video_server_v32',
        'anivora_last_working_server_slot_v32',
        'anivora_pinned_embed_host_v33',
        'anivora_server_fastest_v33',
        'anivora_per_video_server_v33',
        'anivora_last_working_server_slot_v33',
        'anivora_pinned_embed_host_v34',
        'anivora_server_fastest_v34',
        'anivora_per_video_server_v34',
        'anivora_last_working_server_slot_v34',
        'anivora_pinned_embed_host_v35',
        'anivora_server_fastest_v35',
        'anivora_per_video_server_v35',
        'anivora_last_working_server_slot_v35',
        'anivora_pinned_embed_host_v36',
        'anivora_server_fastest_v36',
        'anivora_per_video_server_v36',
        'anivora_last_working_server_slot_v36',
        'anivora_pinned_embed_host_v37',
        'anivora_server_fastest_v37',
        'anivora_per_video_server_v37',
        'anivora_last_working_server_slot_v37',
        'anivora_pinned_embed_host_v38',
        'anivora_server_fastest_v38',
        'anivora_per_video_server_v38',
        'anivora_last_working_server_slot_v38',
        'anivora_pinned_embed_host_v39',
        'anivora_server_fastest_v39',
        'anivora_per_video_server_v39',
        'anivora_last_working_server_slot_v39',
        'anivora_remote_server_slots_v16',
        'anivora_user_server_slots_v13',
        'anivora_livetv_fastest_v1',
        'anivora_livetv_fastest_v2',
      ];
      for (const k of legacyKeys) {
        localStorage.removeItem(k);
        sessionStorage.removeItem(k);
      }
      localStorage.setItem(LEGACY_PURGE_DONE_KEY, '1');
    } catch {
      // ignore storage errors
    }
  };
  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  };
  if (typeof win.requestIdleCallback === 'function') {
    win.requestIdleCallback(runPurge, { timeout: 3000 });
  } else {
    window.setTimeout(runPurge, 1500);
  }
}

export function getLastWorkingServerSlotId(): ServerSlotId {
  if (typeof window === 'undefined') return 'server-1';
  purgeLegacySixServerStorageKeys();
  if (memLastWorkingSlot !== null) return memLastWorkingSlot;
  try {
    const val = (localStorage.getItem(STORAGE_KEY_LAST_WORKING_SERVER_SLOT) || '').trim().toLowerCase();
    if (
      val === 'server-2' ||
      val === 'server-3' ||
      val === 'server-4' ||
      val === 'server-5'
    ) {
      memLastWorkingSlot = val;
      return val;
    }
  } catch {
    // ignore
  }
  memLastWorkingSlot = 'server-1';
  return 'server-1';
}

export function inferFastServerSlotId(raw?: string | null): ServerSlotId | null {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return null;

  // 1. Always honor explicit slot markers first so URLs with ?slot=server-X never mis-map
  const explicitMatch = s.match(/(?:^|[?&]slot=|::)(server-[1-5])\b/);
  if (explicitMatch) {
    return explicitMatch[1] as ServerSlotId;
  }
  if (s === 'server-1' || s === 's1' || s.endsWith('-1')) return 'server-1';
  if (s === 'server-2' || s === 's2' || s.endsWith('-2')) return 'server-2';
  if (s === 'server-3' || s === 's3' || s.endsWith('-3')) return 'server-3';
  if (s === 'server-4' || s === 's4' || s.endsWith('-4')) return 'server-4';
  if (s === 'server-5' || s === 's5' || s.endsWith('-5')) return 'server-5';

  // 2. Fallback to the 5-server clean routes (#1 locked embed.vidrift.in, #2-#5 Only-Hindi verified servers)
  if (/(?:^|\.|\/\/)(?:embed\.)?vidrift\.in\b/.test(s)) return 'server-1';
  if (/(?:^|\.|\/\/)vidnest\.fun\b/.test(s)) return 'server-2';
  if (/(?:^|\.|\/\/)(?:www\.)?viduki\.net\b/.test(s)) return 'server-3';
  if (/(?:^|\.|\/\/)vidrock\.net\b/.test(s)) return 'server-4';
  if (/(?:^|\.|\/\/)vidprime\.top\b/.test(s)) return 'server-5';

  return null;
}

export function saveLastWorkingServerSlotId(slotId?: string): void {
  if (typeof window === 'undefined' || !slotId) return;
  const normalized: ServerSlotId = inferFastServerSlotId(slotId) || 'server-1';
  memLastWorkingSlot = normalized;
  try {
    localStorage.setItem(STORAGE_KEY_LAST_WORKING_SERVER_SLOT, normalized);
    sessionStorage.setItem(STORAGE_KEY_LAST_WORKING_SERVER_SLOT, normalized);
  } catch {
    // ignore
  }
}

export function getPinnedEmbedHost(): string {
  if (typeof window === 'undefined') return '';
  purgeLegacySixServerStorageKeys();
  if (memPinnedEmbedHost !== null) return memPinnedEmbedHost;
  const framedSandbox = isFramedSandboxContext();
  const isInvalidPinned = (h: string): boolean =>
    BROKEN_OR_DEPRECATED_EMBED_HOSTS_REGEX.test(h) ||
    (framedSandbox && SANDBOX_SENSITIVE_PINNED_HOSTS_REGEX.test(h));
  try {
    const localVal = (localStorage.getItem(STORAGE_KEY_PINNED_EMBED_HOST) || '').toLowerCase().trim();
    if (localVal) {
      if (isInvalidPinned(localVal)) {
        localStorage.removeItem(STORAGE_KEY_PINNED_EMBED_HOST);
        sessionStorage.removeItem(STORAGE_KEY_PINNED_EMBED_HOST);
      } else {
        memPinnedEmbedHost = localVal;
        return localVal;
      }
    }
    const sessionVal = (sessionStorage.getItem(STORAGE_KEY_PINNED_EMBED_HOST) || '').toLowerCase().trim();
    if (sessionVal) {
      if (isInvalidPinned(sessionVal)) {
        sessionStorage.removeItem(STORAGE_KEY_PINNED_EMBED_HOST);
      } else {
        memPinnedEmbedHost = sessionVal;
        return sessionVal;
      }
    }
  } catch {
    // ignore storage read error
  }
  memPinnedEmbedHost = '';
  return '';
}

export function setPinnedEmbedHost(host: string): void {
  if (typeof window === 'undefined') return;
  purgeLegacySixServerStorageKeys();
  const clean = String(host || '')
    .toLowerCase()
    .trim()
    .replace(/^www\./, '');
  try {
    if (clean && !BROKEN_OR_DEPRECATED_EMBED_HOSTS_REGEX.test(clean)) {
      memPinnedEmbedHost = clean;
      localStorage.setItem(STORAGE_KEY_PINNED_EMBED_HOST, clean);
      sessionStorage.setItem(STORAGE_KEY_PINNED_EMBED_HOST, clean);
    } else {
      memPinnedEmbedHost = '';
      localStorage.removeItem(STORAGE_KEY_PINNED_EMBED_HOST);
      sessionStorage.removeItem(STORAGE_KEY_PINNED_EMBED_HOST);
    }
  } catch {
    // ignore storage write error
  }
}

export function clearPinnedEmbedHost(): void {
  setPinnedEmbedHost('');
}

function readFastestServerCacheMap(): Partial<Record<ServerCacheBucket, FastestServerRecord>> {
  if (typeof window === 'undefined') return {};
  if (memFastestServerMap !== null) return memFastestServerMap;
  try {
    const raw = localStorage.getItem(STORAGE_KEY_FASTEST_SERVER_CACHE);
    if (!raw) {
      const empty: Partial<Record<ServerCacheBucket, FastestServerRecord>> = {};
      memFastestServerMap = empty;
      return empty;
    }
    const parsed = JSON.parse(raw);
    const resolved: Partial<Record<ServerCacheBucket, FastestServerRecord>> =
      parsed && typeof parsed === 'object' ? parsed : {};
    memFastestServerMap = resolved;
    return resolved;
  } catch {
    const empty: Partial<Record<ServerCacheBucket, FastestServerRecord>> = {};
    memFastestServerMap = empty;
    return empty;
  }
}

export function getFastestServerEntry(bucket: ServerCacheBucket): FastestServerRecord | null {
  if (typeof window === 'undefined') return null;
  purgeLegacySixServerStorageKeys();
  try {
    const map = readFastestServerCacheMap();
    const rec = map[bucket];
    if (!rec || typeof rec !== 'object') return null;
    if (Date.now() - (Number(rec.updatedAt) || 0) > FASTEST_SERVER_CACHE_TTL_MS) {
      delete map[bucket];
      localStorage.setItem(STORAGE_KEY_FASTEST_SERVER_CACHE, JSON.stringify(map));
      return null;
    }
    const hostCheck = `${rec.host || ''} ${rec.url || ''}`;
    const isRemovedSlot = /\bserver-[6-9]\b/i.test(String(rec.slotKey || ''));
    if (isRemovedSlot || (hostCheck && BROKEN_OR_DEPRECATED_EMBED_HOSTS_REGEX.test(hostCheck))) {
      delete map[bucket];
      localStorage.setItem(STORAGE_KEY_FASTEST_SERVER_CACHE, JSON.stringify(map));
      return null;
    }
    return rec;
  } catch {
    return null;
  }
}

export function saveFastestServerEntry(
  bucket: ServerCacheBucket,
  entry: {
    slotKey?: string;
    host?: string;
    url?: string;
    latencyMs?: number;
    qualityScore?: number;
    audioLang?: string;
    hindiPriority?: boolean;
    force?: boolean;
  }
): void {
  if (typeof window === 'undefined') return;
  purgeLegacySixServerStorageKeys();
  const cleanHost = String(entry.host || '').toLowerCase().trim().replace(/^www\./, '');
  const cleanUrl = String(entry.url || '').trim();
  const cleanSlotKey = String(entry.slotKey || '').toLowerCase().trim();
  if (!cleanHost && !cleanUrl && !cleanSlotKey) return;
  if (BROKEN_OR_DEPRECATED_EMBED_HOSTS_REGEX.test(`${cleanHost} ${cleanUrl}`)) return;

  try {
    const map = readFastestServerCacheMap();
    const existing = map[bucket];
    const nextLatency = Math.max(40, Math.min(20000, Math.round(Number(entry.latencyMs) || 600)));
    const nextQuality = Math.max(480, Math.min(4320, Math.round(Number(entry.qualityScore) || 1080)));
    const existingQuality = Math.max(480, Math.min(4320, Math.round(Number(existing?.qualityScore) || 1080)));
    const nextAudio = (entry.audioLang || getSavedPrefAudio() || 'hi').trim().toLowerCase();
    const nextHindiBonus = entry.hindiPriority || nextAudio === 'hi' ? 120 : 0;
    const existingHindiBonus = existing?.hindiPriority || existing?.audioLang === 'hi' ? 120 : 0;

    // Keep the fastest working dual-audio (HI / EN) slot cached in localStorage so subsequent plays start
    // immediately on the highest-priority fast source unless the user explicitly switches slots.
    const existingIsFresh =
      Boolean(existing) && Date.now() - (Number(existing?.updatedAt) || 0) < 24 * 60 * 60 * 1000;
    const isDifferentSlot =
      Boolean(existing) &&
      ((cleanSlotKey && existing?.slotKey && existing.slotKey !== cleanSlotKey) ||
        (cleanHost && existing?.host && existing.host !== cleanHost));
    const existingRank = existingQuality + existingHindiBonus - Math.round((Number(existing?.latencyMs) || 600) * 0.45);
    const nextRank = nextQuality + nextHindiBonus - Math.round(nextLatency * 0.45);
    if (!entry.force && existingIsFresh && isDifferentSlot && nextRank < existingRank - 80) {
      return;
    }

    map[bucket] = {
      slotKey: cleanSlotKey,
      host: cleanHost,
      url: cleanUrl,
      latencyMs: nextLatency,
      qualityScore: nextQuality,
      audioLang: nextAudio,
      hindiPriority: Boolean(entry.hindiPriority || nextAudio === 'hi'),
      updatedAt: Date.now(),
    };
    memFastestServerMap = map;
    localStorage.setItem(STORAGE_KEY_FASTEST_SERVER_CACHE, JSON.stringify(map));
    if (bucket !== 'livetv') {
      const inferredSlot =
        inferFastServerSlotId(cleanSlotKey) ||
        inferFastServerSlotId(cleanUrl) ||
        inferFastServerSlotId(cleanHost);
      if (inferredSlot) {
        saveLastWorkingServerSlotId(inferredSlot);
      }
    }
  } catch {
    // ignore storage quota errors
  }
}

export function clearFastestServerIfMatches(
  bucket: ServerCacheBucket,
  slotKeyOrHostOrUrl: string
): void {
  if (typeof window === 'undefined' || !slotKeyOrHostOrUrl) return;
  const target = slotKeyOrHostOrUrl.toLowerCase().trim();
  try {
    const map = readFastestServerCacheMap();
    const current = map[bucket];
    if (!current) return;
    if (
      (current.slotKey && current.slotKey === target) ||
      (current.host && current.host === target) ||
      (current.url && current.url.toLowerCase() === target)
    ) {
      delete map[bucket];
      memFastestServerMap = map;
      localStorage.setItem(STORAGE_KEY_FASTEST_SERVER_CACHE, JSON.stringify(map));
    }
  } catch {
    // ignore
  }
}

function readLiveTvFastestMap(): Record<string, { url: string; latencyMs?: number; updatedAt: number }> {
  if (typeof window === 'undefined') return {};
  if (memLiveTvFastestMap !== null) return memLiveTvFastestMap;
  try {
    const raw = localStorage.getItem(STORAGE_KEY_LIVETV_FASTEST_MAP);
    if (!raw) {
      const empty: Record<string, { url: string; latencyMs?: number; updatedAt: number }> = {};
      memLiveTvFastestMap = empty;
      return empty;
    }
    const parsed = JSON.parse(raw);
    const resolved: Record<string, { url: string; latencyMs?: number; updatedAt: number }> =
      parsed && typeof parsed === 'object' ? parsed : {};
    memLiveTvFastestMap = resolved;
    return resolved;
  } catch {
    const empty: Record<string, { url: string; latencyMs?: number; updatedAt: number }> = {};
    memLiveTvFastestMap = empty;
    return empty;
  }
}

export function getFastestLiveStreamForChannel(channelId: string): string {
  if (typeof window === 'undefined' || !channelId) return '';
  try {
    const map = readLiveTvFastestMap();
    const entry = map?.[channelId];
    if (!entry?.url || typeof entry.url !== 'string') return '';
    if (Date.now() - (Number(entry.updatedAt) || 0) > FASTEST_SERVER_CACHE_TTL_MS) {
      return '';
    }
    return entry.url.trim();
  } catch {
    return '';
  }
}

export function saveFastestLiveStreamForChannel(
  channelId: string,
  streamUrl: string,
  latencyMs?: number
): void {
  if (typeof window === 'undefined' || !channelId || !streamUrl) return;
  const cleanUrl = streamUrl.trim();
  if (!/^https?:\/\//i.test(cleanUrl)) return;
  try {
    const map = readLiveTvFastestMap();
    map[channelId] = {
      url: cleanUrl,
      latencyMs: Math.max(40, Math.round(Number(latencyMs) || 500)),
      updatedAt: Date.now(),
    };
    const keys = Object.keys(map);
    if (keys.length > 120) {
      keys
        .sort((a, b) => (map[a]?.updatedAt || 0) - (map[b]?.updatedAt || 0))
        .slice(0, keys.length - 120)
        .forEach((k) => delete map[k]);
    }
    memLiveTvFastestMap = map;
    localStorage.setItem(STORAGE_KEY_LIVETV_FASTEST_MAP, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

export function getSavedVideoQuality(): VideoQualityOption {
  if (typeof window === 'undefined') return 'Auto';
  if (memVideoQuality !== null) return memVideoQuality;
  try {
    const val = (localStorage.getItem(STORAGE_KEY_PREF_QUALITY) || '').trim();
    if (val === 'Auto' || val === '1080p' || val === '720p' || val === '480p' || val === '360p') {
      memVideoQuality = val;
      return val;
    }
  } catch {
    // ignore
  }
  memVideoQuality = 'Auto';
  return 'Auto';
}

export function saveVideoQuality(quality: VideoQualityOption): void {
  if (typeof window === 'undefined') return;
  memVideoQuality = quality;
  try {
    localStorage.setItem(STORAGE_KEY_PREF_QUALITY, quality);
    window.dispatchEvent(new CustomEvent(PLAYBACK_PREFS_CHANGED_EVENT));
  } catch {
    // ignore
  }
}

function readPerVideoServerMap(): Record<string, PerVideoServerRecord> {
  if (typeof window === 'undefined') return {};
  if (memPerVideoServerMap !== null) return memPerVideoServerMap;
  try {
    const raw = localStorage.getItem(STORAGE_KEY_PER_VIDEO_SERVER);
    if (!raw) {
      const empty: Record<string, PerVideoServerRecord> = {};
      memPerVideoServerMap = empty;
      return empty;
    }
    const parsed = JSON.parse(raw);
    const resolved: Record<string, PerVideoServerRecord> =
      parsed && typeof parsed === 'object' ? parsed : {};
    memPerVideoServerMap = resolved;
    return resolved;
  } catch {
    const empty: Record<string, PerVideoServerRecord> = {};
    memPerVideoServerMap = empty;
    return empty;
  }
}

export function getWorkingServerForVideo(
  videoId: string,
  audioLang?: string
): PerVideoServerRecord | null {
  if (typeof window === 'undefined' || !videoId) return null;
  const cleanId = String(videoId).trim().toLowerCase();
  if (!cleanId) return null;
  try {
    const map = readPerVideoServerMap();
    const rec = map[cleanId];
    if (!rec || typeof rec !== 'object' || !rec.url) return null;
    if (Date.now() - (Number(rec.updatedAt) || 0) > FASTEST_SERVER_CACHE_TTL_MS) {
      delete map[cleanId];
      localStorage.setItem(STORAGE_KEY_PER_VIDEO_SERVER, JSON.stringify(map));
      return null;
    }
    if (
      /\bserver-[6-9]\b/i.test(`${rec.slotId || ''} ${rec.slotKey || ''}`) ||
      BROKEN_OR_DEPRECATED_EMBED_HOSTS_REGEX.test(`${rec.host || ''} ${rec.url || ''}`) ||
      /sijjhub-media-|pushpa-2-the-rule-2024-hindi-dubbed-full-movie-1080p/i.test(rec.url || '')
    ) {
      delete map[cleanId];
      localStorage.setItem(STORAGE_KEY_PER_VIDEO_SERVER, JSON.stringify(map));
      return null;
    }
    if (audioLang && rec.audioLang && rec.audioLang !== audioLang.trim().toLowerCase()) {
      return null;
    }
    return rec;
  } catch {
    return null;
  }
}

export function saveWorkingServerForVideo(
  videoId: string,
  entry: {
    slotId?: string;
    slotKey?: string;
    host?: string;
    url: string;
    audioLang?: string;
    quality?: VideoQualityOption;
  }
): void {
  if (typeof window === 'undefined' || !videoId || !entry?.url) return;
  const cleanId = String(videoId).trim().toLowerCase();
  const cleanUrl = String(entry.url).trim();
  const cleanHost = String(entry.host || '').toLowerCase().trim().replace(/^www\./, '');
  if (!cleanId || !cleanUrl) return;
  if (BROKEN_OR_DEPRECATED_EMBED_HOSTS_REGEX.test(`${cleanHost} ${cleanUrl}`)) return;
  try {
    const map = readPerVideoServerMap();
    map[cleanId] = {
      videoId: cleanId,
      slotId: entry.slotId ? String(entry.slotId).trim() : undefined,
      slotKey: String(entry.slotKey || '').trim().toLowerCase(),
      host: cleanHost,
      url: cleanUrl,
      audioLang: String(entry.audioLang || getSavedPrefAudio() || 'hi').trim().toLowerCase(),
      quality: entry.quality || getSavedVideoQuality(),
      updatedAt: Date.now(),
    };
    const keys = Object.keys(map);
    if (keys.length > 200) {
      keys
        .sort((a, b) => (map[a]?.updatedAt || 0) - (map[b]?.updatedAt || 0))
        .slice(0, keys.length - 200)
        .forEach((k) => delete map[k]);
    }
    memPerVideoServerMap = map;
    localStorage.setItem(STORAGE_KEY_PER_VIDEO_SERVER, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

export function clearWorkingServerForVideo(
  videoId: string,
  failedUrlOrSlotKey?: string
): void {
  if (typeof window === 'undefined' || !videoId) return;
  const cleanId = String(videoId).trim().toLowerCase();
  if (!cleanId) return;
  try {
    const map = readPerVideoServerMap();
    const existing = map[cleanId];
    if (!existing) return;
    if (failedUrlOrSlotKey) {
      const target = failedUrlOrSlotKey.trim().toLowerCase();
      const matches =
        existing.url.toLowerCase() === target ||
        (existing.slotKey && existing.slotKey === target) ||
        (existing.slotId && existing.slotId.toLowerCase() === target);
      if (!matches) return;
    }
    delete map[cleanId];
    memPerVideoServerMap = map;
    localStorage.setItem(STORAGE_KEY_PER_VIDEO_SERVER, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function savePlaybackPreferences(opts: {
  audio?: string;
  subtitle?: string;
  captionsEnabled?: boolean;
  captionSize?: CaptionSize;
}): void {
  if (typeof window === 'undefined') return;
  try {
    if (opts.audio !== undefined) {
      const audioCode = opts.audio.trim();
      memPrefAudio = audioCode || 'hi';
      localStorage.setItem(STORAGE_KEY_PREF_AUDIO, audioCode);
      const legacyAudio =
        audioCode === 'hi' ? 'Hindi Dub' : audioCode === 'en' ? 'English Dub' : 'Japanese';
      localStorage.setItem(LEGACY_DEFAULT_AUDIO_KEY, legacyAudio);
    }
    if (opts.subtitle !== undefined) {
      const subCode = opts.subtitle.trim();
      memPrefSubtitle = subCode || 'hi';
      localStorage.setItem(STORAGE_KEY_PREF_SUBTITLE, subCode);
      const legacySub = subCode === 'hi' ? 'Hindi Sub' : subCode === 'en' ? 'English Sub' : 'Off';
      localStorage.setItem(LEGACY_DEFAULT_SUBS_KEY, legacySub);
    }
    if (opts.captionsEnabled !== undefined) {
      memCaptionsEnabled = Boolean(opts.captionsEnabled);
      localStorage.setItem(STORAGE_KEY_CAPTIONS_ENABLED, opts.captionsEnabled ? 'true' : 'false');
    }
    if (opts.captionSize !== undefined) {
      memCaptionSize = opts.captionSize;
      localStorage.setItem(STORAGE_KEY_CAPTION_SIZE, opts.captionSize);
    }
    window.dispatchEvent(new CustomEvent(PLAYBACK_PREFS_CHANGED_EVENT));
  } catch {
    // ignore storage write errors
  }
}
