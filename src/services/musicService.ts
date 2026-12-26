import { isNativeCapacitorApk, isValidJsonResponse, resolveBackendApiUrl } from '../utils/apiBaseUrl';

export type MusicAudioQuality = 'high' | 'medium' | 'low';

export interface MusicTrack {
  id: string;
  title: string;
  artist: string;
  album: string;
  artwork: string;
  durationSec: number;
  year?: string;
  language?: string;
  playCount?: number;
  streamUrl: string;
  streamUrls?: {
    high: string;
    medium: string;
    low: string;
  };
  source?: 'saavn' | 'itunes';
}

export interface MusicPlaylist {
  id: string;
  title: string;
  subtitle: string;
  category: 'sidhu' | 'punjabi' | 'hindi' | 'lofi' | 'anime' | 'global' | string;
  accent: string;
  coverUrl: string;
  tracks: MusicTrack[];
}

const LIKED_TRACKS_STORAGE_KEY = 'anivora_spotify_liked_tracks_v1';
const RECENT_TRACKS_STORAGE_KEY = 'anivora_spotify_recent_tracks_v1';
const MUSIC_HOME_CACHE_KEY = 'anivora_spotify_home_cache_v4';

const upgradeMediaUrlToHttps = (raw: unknown): string => {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^http:\/\//i.test(s)) {
    return `https://${s.slice(7)}`;
  }
  return s;
};

const SAAVN_SEARCH_ENDPOINTS = [
  (q: string, limit: number, page: number) =>
    `https://jiosaavn-api-privatecvc2.vercel.app/search/songs?query=${encodeURIComponent(q)}&limit=${limit}&page=${page}`,
  (q: string, limit: number, page: number) =>
    `https://saavn.sumit.co/api/search/songs?query=${encodeURIComponent(q)}&limit=${limit}&page=${page}`,
];

const decodeEntities = (raw: unknown): string => {
  const s = String(raw || '').trim();
  if (!s) return '';
  return s
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
};

const normalizeDirectSaavnTracks = (results: any[]): MusicTrack[] => {
  if (!Array.isArray(results)) return [];
  const seen = new Set<string>();
  const out: MusicTrack[] = [];
  for (const item of results) {
    if (!item || typeof item !== 'object') continue;
    const dlList = Array.isArray(item.downloadUrl) ? item.downloadUrl : [];
    const pick = (q: string) => {
      const match = dlList.find((d: any) => String(d?.quality || '').toLowerCase() === q);
      return upgradeMediaUrlToHttps(match?.url || match?.link || '');
    };
    const lastEntry = dlList[dlList.length - 1];
    const lastUrl = upgradeMediaUrlToHttps(lastEntry?.url || lastEntry?.link || '');
    const high = pick('320kbps') || pick('160kbps') || pick('96kbps') || lastUrl;
    const medium = pick('160kbps') || pick('96kbps') || high;
    const low = pick('96kbps') || pick('48kbps') || medium;
    if (!high || !/^https?:\/\//i.test(high)) continue;

    const title = decodeEntities(item.name || item.title);
    if (!title) continue;
    const primaryArtists = Array.isArray(item.artists?.primary)
      ? item.artists.primary.map((a: any) => decodeEntities(a?.name)).filter(Boolean)
      : [];
    const artist = primaryArtists.slice(0, 3).join(', ') || decodeEntities(item.primaryArtists) || 'Unknown Artist';
    const key = `${title.toLowerCase()}::${artist.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const imgs = Array.isArray(item.image) ? item.image : [];
    const bestImg =
      imgs.find((im: any) => im?.quality === '500x500') ||
      imgs[imgs.length - 1];
    const artwork = upgradeMediaUrlToHttps(bestImg?.url || bestImg?.link || '');
    out.push({
      id: `sv-${String(item.id || out.length)}`,
      title,
      artist,
      album: decodeEntities(item.album?.name || item.album || title),
      artwork,
      durationSec: Math.max(0, Math.round(Number(item.duration) || 0)),
      year: String(item.year || ''),
      language: String(item.language || 'hindi'),
      playCount: Number(item.playCount) || 0,
      streamUrl: high,
      streamUrls: { high, medium, low },
      source: 'saavn',
    });
  }
  return out;
};

async function fetchJsonWithTimeout(
  url: string,
  timeoutMs: number,
  parentSignal?: AbortSignal
): Promise<any | null> {
  if (parentSignal?.aborted) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  parentSignal?.addEventListener('abort', onParentAbort, { once: true });
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    if (!isValidJsonResponse(res)) {
      const text = await res.text();
      if (!text || text.trim().startsWith('<')) return null;
      return JSON.parse(text);
    }
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener('abort', onParentAbort);
  }
}

async function fetchDirectSaavnOrItunes(
  query: string,
  limit: number = 24,
  page: number = 1,
  signal?: AbortSignal
): Promise<MusicTrack[]> {
  const q = query.trim();
  if (!q) return [];

  for (const buildUrl of SAAVN_SEARCH_ENDPOINTS) {
    if (signal?.aborted) return [];
    const json = await fetchJsonWithTimeout(buildUrl(q, limit, page), 5200, signal);
    const rawResults = json?.data?.results || json?.results;
    if (Array.isArray(rawResults) && rawResults.length > 0) {
      const tracks = normalizeDirectSaavnTracks(rawResults);
      if (tracks.length > 0) return tracks;
    }
  }

  if (page > 1 || signal?.aborted) return [];

  const itunesJson = await fetchJsonWithTimeout(
    `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&media=music&entity=song&limit=${limit}`,
    5000,
    signal
  );
  const rows = Array.isArray(itunesJson?.results) ? itunesJson.results : [];
  return rows
    .filter((r: any) => Boolean(r?.previewUrl))
    .map((r: any, idx: number) => {
      const previewUrl = upgradeMediaUrlToHttps(r.previewUrl);
      return {
        id: `it-${String(r.trackId || idx)}`,
        title: String(r.trackName || 'Untitled Track').trim(),
        artist: String(r.artistName || 'Unknown Artist').trim(),
        album: String(r.collectionName || r.trackName || '').trim(),
        artwork: upgradeMediaUrlToHttps(String(r.artworkUrl100 || '').replace(/100x100bb/i, '500x500bb')),
        durationSec: Math.round((Number(r.trackTimeMillis) || 30000) / 1000),
        year: r.releaseDate ? String(r.releaseDate).slice(0, 4) : '',
        language: 'global',
        playCount: 0,
        streamUrl: previewUrl,
        streamUrls: {
          high: previewUrl,
          medium: previewUrl,
          low: previewUrl,
        },
        source: 'itunes' as const,
      };
    });
}

export async function resolveFallbackAudioStream(
  track: MusicTrack,
  excludeUrls: Set<string>,
  signal?: AbortSignal
): Promise<string> {
  const cleanTitle = String(track?.title || '').trim();
  const primaryArtist = String(track?.artist || '').split(',')[0]?.trim() || '';
  const query = [cleanTitle, primaryArtist].filter(Boolean).join(' ').trim();
  if (!query) return '';

  const candidates = await fetchDirectSaavnOrItunes(query, 8, 1, signal).catch(() => []);
  for (const cand of candidates) {
    const urls = [
      cand.streamUrls?.high,
      cand.streamUrls?.medium,
      cand.streamUrls?.low,
      cand.streamUrl,
    ]
      .map((u) => upgradeMediaUrlToHttps(u))
      .filter(Boolean);
    for (const u of urls) {
      if (!excludeUrls.has(u)) {
        return u;
      }
    }
  }
  return '';
}

let inMemoryHomePlaylists: MusicPlaylist[] | null = null;

export function getCachedMusicHomePlaylists(): MusicPlaylist[] {
  if (inMemoryHomePlaylists && inMemoryHomePlaylists.length > 0) {
    return inMemoryHomePlaylists;
  }
  if (typeof window === 'undefined') return [];
  try {
    const raw = sessionStorage.getItem(MUSIC_HOME_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (
      Array.isArray(parsed?.playlists) &&
      parsed.playlists.length > 0 &&
      Date.now() - (Number(parsed.ts) || 0) < 30 * 60 * 1000
    ) {
      inMemoryHomePlaylists = parsed.playlists;
      return parsed.playlists;
    }
  } catch {
    // ignore
  }
  return [];
}

export async function fetchMusicHomePlaylists(signal?: AbortSignal): Promise<MusicPlaylist[]> {
  const cached = getCachedMusicHomePlaylists();
  if (cached.length > 0) return cached;

  const backendUrl = resolveBackendApiUrl('/api/music/home');
  if (backendUrl && (!isNativeCapacitorApk() || /^https?:\/\//i.test(backendUrl))) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 9000);
      const onParentAbort = () => controller.abort();
      signal?.addEventListener('abort', onParentAbort, { once: true });
      try {
        const res = await fetch(backendUrl, { signal: controller.signal });
        if (res.ok && isValidJsonResponse(res)) {
          const json = await res.json();
          if (Array.isArray(json?.playlists) && json.playlists.length > 0) {
            inMemoryHomePlaylists = json.playlists;
            try {
              sessionStorage.setItem(
                MUSIC_HOME_CACHE_KEY,
                JSON.stringify({ playlists: json.playlists, ts: Date.now() })
              );
            } catch {
              // ignore quota
            }
            return json.playlists;
          }
        }
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onParentAbort);
      }
    } catch {
      if (signal?.aborted) return [];
    }
  }

  // Direct APK / offline-proxy fallback with rich multi-query playlists
  const fetchDirectMergedTracks = async (
    queries: Array<{ q: string; page?: number; limit?: number }>,
    maxCount: number
  ): Promise<MusicTrack[]> => {
    const batches = await Promise.all(
      queries.map((entry) =>
        fetchDirectSaavnOrItunes(entry.q, entry.limit || 26, entry.page || 1, signal).catch(() => [])
      )
    );
    const seenIds = new Set<string>();
    const seenTitleArtist = new Set<string>();
    const merged: MusicTrack[] = [];
    for (const batch of batches) {
      for (const t of batch) {
        if (!t || !t.id || seenIds.has(t.id)) continue;
        const normKey = `${t.title.toLowerCase().replace(/[^a-z0-9]/g, '')}::${t.artist
          .toLowerCase()
          .split(',')[0]
          .replace(/[^a-z0-9]/g, '')}`;
        if (seenTitleArtist.has(normKey)) continue;
        seenIds.add(t.id);
        seenTitleArtist.add(normKey);
        merged.push(t);
        if (merged.length >= maxCount) return merged;
      }
    }
    return merged;
  };

  const fallbackDefs = [
    {
      id: 'sidhu-legend',
      title: 'Sidhu Moose Wala · Legend',
      subtitle: '295, So High, Same Beef, The Last Ride, Levels & Moosetape',
      category: 'sidhu',
      accent: '#1DB954',
      queries: [
        { q: 'Sidhu Moose Wala', page: 1, limit: 32 },
        { q: 'Sidhu Moose Wala', page: 2, limit: 28 },
      ],
      maxCount: 52,
    },
    {
      id: 'sidhu-unstoppable',
      title: 'Sidhu · Moosetape & Anthems',
      subtitle: 'Moosetape, Old Skool, SYL, Drippy, Calaboose & Regret',
      category: 'sidhu',
      accent: '#F59E0B',
      queries: [
        { q: 'Sidhu Moose Wala Moosetape', page: 1, limit: 28 },
        { q: 'Sidhu Moose Wala Same Beef Old Skool', page: 1, limit: 24 },
      ],
      maxCount: 46,
    },
    {
      id: 'sidhu-albums',
      title: 'Sidhu · PBX 1 & No Name',
      subtitle: 'PBX 1, No Name, Snitches Get Stitches & Rare Tracks',
      category: 'sidhu',
      accent: '#10B981',
      queries: [
        { q: 'Sidhu Moose Wala PBX 1', page: 1, limit: 26 },
        { q: 'Sidhu Moose Wala No Name', page: 1, limit: 24 },
      ],
      maxCount: 44,
    },
    {
      id: 'sidhu-collabs',
      title: 'Sidhu · Collabs & Raw Bars',
      subtitle: 'Same Beef, Famous, Dollar, Just Listen, Scapegoat & B-Town',
      category: 'sidhu',
      accent: '#22C55E',
      queries: [
        { q: 'Sidhu Moose Wala BYG Byrd', page: 1, limit: 24 },
        { q: 'Sidhu Moose Wala Dollar Famous', page: 1, limit: 24 },
      ],
      maxCount: 42,
    },
    {
      id: 'punjabi-top',
      title: 'Punjabi Top 50',
      subtitle: 'Karan Aujla, Diljit Dosanjh, Shubh & AP Dhillon',
      category: 'punjabi',
      accent: '#E11D48',
      queries: [
        { q: 'Punjabi Hits 2025', page: 1, limit: 30 },
        { q: 'Punjabi Trending Songs', page: 1, limit: 26 },
      ],
      maxCount: 48,
    },
    {
      id: 'punjabi-aujla-diljit',
      title: 'Karan Aujla & Diljit Hits',
      subtitle: 'Softly, Tauba Tauba, Lover, G.O.A.T., Winning Speech & 52 Bars',
      category: 'punjabi',
      accent: '#F97316',
      queries: [
        { q: 'Karan Aujla Punjabi Songs', page: 1, limit: 28 },
        { q: 'Diljit Dosanjh Punjabi Hits', page: 1, limit: 28 },
      ],
      maxCount: 48,
    },
    {
      id: 'punjabi-drive',
      title: 'Shubh, AP Dhillon & Drive',
      subtitle: 'Cheques, Excuses, Brown Munde, Arjan Dhillon & Talwiinder',
      category: 'punjabi',
      accent: '#EC4899',
      queries: [
        { q: 'Shubh Punjabi Songs', page: 1, limit: 26 },
        { q: 'AP Dhillon Gurinder Gill', page: 1, limit: 24 },
      ],
      maxCount: 44,
    },
    {
      id: 'punjabi-bhangra',
      title: 'Punjabi Bhangra & Bass',
      subtitle: 'Guru Randhawa, Parmish Verma, Ammy Virk & Harrdy Sandhu',
      category: 'punjabi',
      accent: '#EF4444',
      queries: [
        { q: 'Guru Randhawa Harrdy Sandhu Punjabi', page: 1, limit: 24 },
        { q: 'Parmish Verma Ammy Virk Jass Manak', page: 1, limit: 24 },
      ],
      maxCount: 42,
    },
    {
      id: 'hindi-trending',
      title: 'Top Hindi Hits 2025',
      subtitle: 'Bollywood Trending, Pritam, Vishal Mishra & New Releases',
      category: 'hindi',
      accent: '#1DB954',
      queries: [
        { q: 'Bollywood Hits 2025 Hindi', page: 1, limit: 30 },
        { q: 'Hindi Trending Songs Pritam', page: 1, limit: 26 },
      ],
      maxCount: 48,
    },
    {
      id: 'hindi-arijit',
      title: 'Arijit Singh · Best Collection',
      subtitle: 'Tum Hi Ho, Kesariya, Chaleya, Apna Bana Le & Agar Tum Saath Ho',
      category: 'hindi',
      accent: '#14B8A6',
      queries: [
        { q: 'Arijit Singh Best Hindi Songs', page: 1, limit: 30 },
        { q: 'Arijit Singh Sad Romantic Hindi', page: 1, limit: 26 },
      ],
      maxCount: 48,
    },
    {
      id: 'hindi-romance',
      title: 'Bollywood Love & Heartbreak',
      subtitle: 'Atif Aslam, Shreya Ghoshal, Jubin Nautiyal & Darshan Raval',
      category: 'hindi',
      accent: '#F43F5E',
      queries: [
        { q: 'Atif Aslam Shreya Ghoshal Hindi', page: 1, limit: 26 },
        { q: 'Jubin Nautiyal Vishal Mishra Hindi', page: 1, limit: 26 },
      ],
      maxCount: 46,
    },
    {
      id: 'hindi-party',
      title: 'Bollywood Dance & Party',
      subtitle: 'Badshah, Yo Yo Honey Singh, Neha Kakkar & Club Anthems',
      category: 'hindi',
      accent: '#A855F7',
      queries: [
        { q: 'Badshah Yo Yo Honey Singh Hindi', page: 1, limit: 26 },
        { q: 'Bollywood Party Dance Hits', page: 1, limit: 24 },
      ],
      maxCount: 44,
    },
    {
      id: 'hindi-evergreen',
      title: 'Evergreen Hindi Classics',
      subtitle: 'KK, Sonu Nigam, Udit Narayan, Kumar Sanu & 2000s Gold',
      category: 'hindi',
      accent: '#FB923C',
      queries: [
        { q: 'KK Sonu Nigam Hindi Hits', page: 1, limit: 26 },
        { q: '2000s Bollywood Evergreen Hindi', page: 1, limit: 24 },
      ],
      maxCount: 44,
    },
    {
      id: 'lofi-chill',
      title: 'Hindi Lo-Fi & Slowed',
      subtitle: 'Slowed Reverb, Midnight Chill & Study Beats',
      category: 'lofi',
      accent: '#8B5CF6',
      queries: [{ q: 'Hindi Lofi Slowed Reverb', page: 1, limit: 30 }],
      maxCount: 30,
    },
    {
      id: 'lofi-punjabi',
      title: 'Midnight Punjabi Lo-Fi',
      subtitle: 'Slowed Punjabi Vibes, Late Night Acoustic & Reverb',
      category: 'lofi',
      accent: '#6366F1',
      queries: [{ q: 'Punjabi Lofi Slowed Reverb', page: 1, limit: 28 }],
      maxCount: 28,
    },
    {
      id: 'anime-ost',
      title: 'Anime & Phonk OST',
      subtitle: 'Demon Slayer, Naruto, Jujutsu Kaisen & High Energy',
      category: 'anime',
      accent: '#F47521',
      queries: [{ q: 'Anime Opening OST', page: 1, limit: 26 }],
      maxCount: 26,
    },
    {
      id: 'global-pop',
      title: 'Global Top Hits',
      subtitle: 'The Weeknd, Billie Eilish, Dua Lipa & Ed Sheeran',
      category: 'global',
      accent: '#3B82F6',
      queries: [{ q: 'The Weeknd Billie Eilish Dua Lipa', page: 1, limit: 28 }],
      maxCount: 28,
    },
  ];

  const resolved: MusicPlaylist[] = [];
  for (let i = 0; i < fallbackDefs.length; i += 4) {
    if (signal?.aborted) break;
    const batch = fallbackDefs.slice(i, i + 4);
    const batchResults = await Promise.all(
      batch.map(async (pl) => {
        const tracks = await fetchDirectMergedTracks(pl.queries, pl.maxCount);
        return {
          id: pl.id,
          title: pl.title,
          subtitle: pl.subtitle,
          category: pl.category,
          accent: pl.accent,
          coverUrl: tracks[0]?.artwork || '',
          tracks,
        };
      })
    );
    resolved.push(...batchResults);
  }
  const nonEmpty = resolved.filter((p) => p.tracks.length > 0);
  if (nonEmpty.length > 0) {
    inMemoryHomePlaylists = nonEmpty;
    try {
      sessionStorage.setItem(
        MUSIC_HOME_CACHE_KEY,
        JSON.stringify({ playlists: nonEmpty, ts: Date.now() })
      );
    } catch {
      // ignore
    }
  }
  return nonEmpty;
}

export async function searchFreeMusicTracks(
  query: string,
  limit: number = 28,
  signal?: AbortSignal,
  page: number = 1
): Promise<MusicTrack[]> {
  const cleanQ = query.trim();
  if (cleanQ.length < 2) return [];

  const backendUrl = resolveBackendApiUrl(
    `/api/music/search?q=${encodeURIComponent(cleanQ)}&limit=${limit}&page=${page}`
  );
  if (backendUrl && (!isNativeCapacitorApk() || /^https?:\/\//i.test(backendUrl))) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5500);
      const onParentAbort = () => controller.abort();
      signal?.addEventListener('abort', onParentAbort, { once: true });
      try {
        const res = await fetch(backendUrl, { signal: controller.signal });
        if (res.ok && isValidJsonResponse(res)) {
          const json = await res.json();
          if (Array.isArray(json?.tracks) && json.tracks.length > 0) {
            return json.tracks;
          }
        }
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onParentAbort);
      }
    } catch {
      if (signal?.aborted) return [];
    }
  }

  return fetchDirectSaavnOrItunes(cleanQ, limit, page, signal);
}

export function getTrackStreamUrlForQuality(
  track: MusicTrack,
  quality: MusicAudioQuality = 'high'
): string {
  if (!track) return '';
  if (track.streamUrls) {
    return (
      track.streamUrls[quality] ||
      track.streamUrls.high ||
      track.streamUrls.medium ||
      track.streamUrls.low ||
      track.streamUrl
    );
  }
  return track.streamUrl || '';
}

export function getSavedLikedTracks(): MusicTrack[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(LIKED_TRACKS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function toggleSavedLikedTrack(track: MusicTrack): MusicTrack[] {
  const current = getSavedLikedTracks();
  const exists = current.some((t) => t.id === track.id);
  const next = exists ? current.filter((t) => t.id !== track.id) : [track, ...current].slice(0, 150);
  try {
    localStorage.setItem(LIKED_TRACKS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

export function getSavedRecentTracks(): MusicTrack[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(RECENT_TRACKS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function pushSavedRecentTrack(track: MusicTrack): MusicTrack[] {
  const current = getSavedRecentTracks();
  const next = [track, ...current.filter((t) => t.id !== track.id)].slice(0, 24);
  try {
    localStorage.setItem(RECENT_TRACKS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

export function formatMusicDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number(seconds) || 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}
