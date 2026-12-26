// ==========================================================
// UNIFIED AUTOMATIC CONTENT DISCOVERY & EXACT ID RESOLUTION
// Authorized metadata endpoints:
// 1. TMDB API (https://api.themoviedb.org/3/)
// 2. IMDb Suggestion API (https://v3.sg.media-imdb.com/suggestion/x/)
// 3. Jikan v4 API (https://api.jikan.moe/v4/anime?q=)
// 4. AniList GraphQL API (https://graphql.anilist.co)
// 5. Cinemeta API (https://v3-cinemeta.strem.io/meta/)
// ==========================================================

import { Anime } from '../types';
import { TMDB_API_KEY, TMDB_BASE_URL, resolveTmdbIdForAnime, searchTmdbByIdOrQuery } from './tmdbService';
import { fetchJikanAnimeDetails } from './jikanService';
import { isNativeCapacitorApk, resolveBackendApiUrl } from '../utils/apiBaseUrl';
import { isExcludedBiggBossItem } from './blockedMoviesService';

export interface DiscoveredCastMember {
  name: string;
  role?: string;
  photoUrl?: string;
}

export interface DiscoveredEpisodeMeta {
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  overview?: string;
  thumbnailUrl?: string;
  released?: string;
}

export interface ExactContentIds {
  tmdbId?: number;
  imdbId?: string;
  malId?: number;
  anilistId?: number;
  mediaType: 'movie' | 'tv' | 'anime';
  canonicalTitle?: string;
  releaseYear?: number;
  resolvedSources: string[];
  ts: number;
}

export interface EnrichedContentMetadata {
  ids: ExactContentIds;
  title?: string;
  posterUrl?: string;
  bannerUrl?: string;
  releaseYear?: number;
  description?: string;
  genres: string[];
  rating?: number;
  cast: DiscoveredCastMember[];
  totalSeasons?: number;
  totalEpisodes?: number;
  episodes: DiscoveredEpisodeMeta[];
  sourcesUsed: string[];
}

const EXACT_ID_CACHE_KEY = 'anivora_exact_content_ids_v1';
const EXACT_ID_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DISCOVERY_SEARCH_TTL_MS = 4 * 60 * 1000;

const inFlightIdResolutions = new Map<string, Promise<ExactContentIds>>();
const inFlightSearches = new Map<string, Promise<Anime[]>>();
const searchResultCache = new Map<string, { items: Anime[]; ts: number }>();
const memoryIdCache = new Map<string, ExactContentIds>();

const STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'in', 'on', 'to', 'and', 'or', 'for', 'from', 'at', 'by', 'is', 'it', 'as', 'movie', 'full', 'hindi', 'dub', 'dubbed', 'sub', 'hd', '4k',
]);

export function normalizeDiscoveryTitle(raw?: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((?:[^)]*\b(?:hindi|dub|dubbed|sub|tamil|telugu|full\s*movie|hd|4k|1080p|720p)\b[^)]*)\)/gi, ' ')
    .replace(/\b(?:s\d{1,2}\s*e\d{1,3}|season\s*\d+|episode\s*\d+|ep\.?\s*\d+)\b/gi, ' ')
    .replace(/[^a-z0-9\u0900-\u097f\u3040-\u30ff\u4e00-\u9faf\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function scoreTitleYearMatch(
  queryTitle: string,
  candidateTitles: Array<string | undefined | null>,
  queryYear?: number,
  candidateYear?: number
): number {
  const q = normalizeDiscoveryTitle(queryTitle);
  if (!q) return 0;

  let bestTextScore = 0;
  const qTokens = q
    .split(' ')
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w));

  for (const rawCand of candidateTitles) {
    const c = normalizeDiscoveryTitle(rawCand || '');
    if (!c) continue;
    if (c === q) {
      bestTextScore = Math.max(bestTextScore, 100);
      continue;
    }
    if (c.startsWith(q) || q.startsWith(c)) {
      const lenRatio = Math.min(c.length, q.length) / Math.max(c.length, q.length);
      bestTextScore = Math.max(bestTextScore, Math.round(78 + lenRatio * 18));
      continue;
    }
    if (c.includes(q) || q.includes(c)) {
      const lenRatio = Math.min(c.length, q.length) / Math.max(c.length, q.length);
      bestTextScore = Math.max(bestTextScore, Math.round(68 + lenRatio * 16));
      continue;
    }
    if (qTokens.length > 0) {
      const cWords = new Set(c.split(' ').filter(Boolean));
      const matched = qTokens.filter((t) => cWords.has(t) || c.includes(t)).length;
      const ratio = matched / qTokens.length;
      if (ratio > 0) {
        bestTextScore = Math.max(bestTextScore, Math.round(ratio * 72));
      }
    }
  }

  if (bestTextScore === 0) return 0;

  if (queryYear && candidateYear && queryYear > 1920 && candidateYear > 1920) {
    const diff = Math.abs(queryYear - candidateYear);
    if (diff === 0) bestTextScore += 12;
    else if (diff === 1) bestTextScore += 6;
    else if (diff >= 5) bestTextScore -= 18;
  }

  return bestTextScore;
}

async function fetchJsonWithTimeout<T = any>(
  url: string,
  options?: RequestInit & { timeoutMs?: number }
): Promise<T | null> {
  const controller = new AbortController();
  const timeoutMs = options?.timeoutMs ?? 4500;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('json') && !ct.includes('javascript') && !ct.includes('text/plain')) {
      // IMDb suggestion returns application/json or text/javascript; guard against HTML error pages
      const text = await res.text();
      if (!text.trim().startsWith('{') && !text.trim().startsWith('[')) return null;
      return JSON.parse(text) as T;
    }
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function readStoredIdCache(): Record<string, ExactContentIds> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(EXACT_ID_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeStoredIdCache(key: string, value: ExactContentIds): void {
  memoryIdCache.set(key, value);
  if (typeof window === 'undefined') return;
  try {
    const map = readStoredIdCache();
    map[key] = value;
    const keys = Object.keys(map);
    if (keys.length > 250) {
      keys
        .sort((a, b) => (map[a]?.ts || 0) - (map[b]?.ts || 0))
        .slice(0, keys.length - 250)
        .forEach((k) => delete map[k]);
    }
    localStorage.setItem(EXACT_ID_CACHE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

function getCachedExactIds(key: string): ExactContentIds | null {
  const mem = memoryIdCache.get(key);
  if (mem && Date.now() - mem.ts < EXACT_ID_TTL_MS) return mem;
  const stored = readStoredIdCache()[key];
  if (stored && Date.now() - stored.ts < EXACT_ID_TTL_MS) {
    memoryIdCache.set(key, stored);
    return stored;
  }
  return null;
}

// ==========================================================
// 1. IMDb Suggestion API (https://v3.sg.media-imdb.com/suggestion/x/)
// ==========================================================
export interface ImdbSuggestionHit {
  imdbId: string;
  title: string;
  year?: number;
  mediaType: 'movie' | 'tv';
  posterUrl?: string;
  stars?: string[];
  rank?: number;
}

export async function searchImdbSuggestions(
  query: string,
  timeoutMs: number = 4200
): Promise<ImdbSuggestionHit[]> {
  const cleaned = normalizeDiscoveryTitle(query);
  if (!cleaned || cleaned.length < 2) return [];

  const encoded = encodeURIComponent(cleaned.slice(0, 64));
  const urlsToTry: string[] = [];

  if (!isNativeCapacitorApk()) {
    urlsToTry.push(resolveBackendApiUrl(`/api/discovery/imdb?q=${encoded}`));
  }
  urlsToTry.push(`https://v3.sg.media-imdb.com/suggestion/x/${encoded}.json`);

  for (const targetUrl of urlsToTry) {
    const data = await fetchJsonWithTimeout<any>(targetUrl, { timeoutMs });
    const rows: any[] = Array.isArray(data?.d) ? data.d : Array.isArray(data?.results) ? data.results : [];
    if (rows.length === 0) continue;

    const hits: ImdbSuggestionHit[] = [];
    for (const row of rows) {
      const id = String(row?.id || '').trim();
      if (!/^tt\d{5,}$/i.test(id)) continue;
      const qid = String(row?.qid || row?.q || '').toLowerCase();
      if (qid.includes('video game') || qid === 'videogame' || qid === 'podcastseries') continue;
      const isTv = qid.includes('tv') || qid.includes('series') || qid.includes('mini');
      const title = String(row?.l || '').trim();
      if (!title) continue;
      const year = Number(row?.y) || undefined;
      const posterUrl = typeof row?.i?.imageUrl === 'string' ? row.i.imageUrl.trim() : undefined;
      const stars =
        typeof row?.s === 'string'
          ? row.s
              .split(',')
              .map((s: string) => s.trim())
              .filter(Boolean)
          : undefined;
      hits.push({
        imdbId: id,
        title,
        year,
        mediaType: isTv ? 'tv' : 'movie',
        posterUrl,
        stars,
        rank: Number(row?.rank) || undefined,
      });
    }
    if (hits.length > 0) return hits;
  }

  return [];
}

// ==========================================================
// 2. AniList GraphQL API (https://graphql.anilist.co)
// ==========================================================
export interface AniListMediaHit {
  anilistId: number;
  malId?: number;
  title: string;
  romajiTitle?: string;
  nativeTitle?: string;
  year?: number;
  episodes?: number;
  score?: number;
  format?: string;
  posterUrl?: string;
  bannerUrl?: string;
  description?: string;
  genres: string[];
  studios: string[];
}

const ANILIST_SEARCH_QUERY = `
query ($search: String, $perPage: Int) {
  Page(page: 1, perPage: $perPage) {
    media(search: $search, type: ANIME, sort: [SEARCH_MATCH, POPULARITY_DESC]) {
      id
      idMal
      format
      seasonYear
      episodes
      averageScore
      genres
      description(asHtml: false)
      title {
        english
        romaji
        native
      }
      coverImage {
        large
        extraLarge
      }
      bannerImage
      studios(isMain: true) {
        nodes {
          name
        }
      }
    }
  }
}
`;

function stripHtmlTags(raw?: string | null): string {
  if (!raw) return '';
  return String(raw)
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function searchAniListAnime(
  query: string,
  perPage: number = 8,
  timeoutMs: number = 4500
): Promise<AniListMediaHit[]> {
  const clean = query.trim();
  if (clean.length < 2) return [];

  const data = await fetchJsonWithTimeout<any>('https://graphql.anilist.co', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      query: ANILIST_SEARCH_QUERY,
      variables: { search: clean, perPage },
    }),
    timeoutMs,
  });

  const rows: any[] = Array.isArray(data?.data?.Page?.media) ? data.data.Page.media : [];
  return rows
    .filter((m) => m && Number(m.id) > 0)
    .map((m) => {
      const displayTitle = String(m.title?.english || m.title?.romaji || m.title?.native || '').trim();
      return {
        anilistId: Number(m.id),
        malId: Number(m.idMal) || undefined,
        title: displayTitle,
        romajiTitle: m.title?.romaji || undefined,
        nativeTitle: m.title?.native || undefined,
        year: Number(m.seasonYear) || undefined,
        episodes: Number(m.episodes) || undefined,
        score: typeof m.averageScore === 'number' && m.averageScore > 0 ? Number((m.averageScore / 20).toFixed(1)) : undefined,
        format: String(m.format || 'TV'),
        posterUrl: m.coverImage?.extraLarge || m.coverImage?.large || undefined,
        bannerUrl: m.bannerImage || m.coverImage?.extraLarge || m.coverImage?.large || undefined,
        description: stripHtmlTags(m.description) || undefined,
        genres: Array.isArray(m.genres) ? m.genres.filter(Boolean).slice(0, 5) : ['Anime'],
        studios: Array.isArray(m.studios?.nodes)
          ? m.studios.nodes.map((n: any) => String(n?.name || '').trim()).filter(Boolean)
          : [],
      };
    })
    .filter((hit) => Boolean(hit.title));
}

// ==========================================================
// 3. Cinemeta API (https://v3-cinemeta.strem.io/meta/)
// ==========================================================
export interface CinemetaMetaResult {
  imdbId: string;
  type: 'movie' | 'series';
  name: string;
  year?: number;
  poster?: string;
  background?: string;
  description?: string;
  imdbRating?: number;
  genres: string[];
  cast: string[];
  director?: string;
  episodes: DiscoveredEpisodeMeta[];
  totalSeasons: number;
}

export async function fetchCinemetaMeta(
  imdbId: string,
  mediaType: 'movie' | 'tv' | 'anime',
  timeoutMs: number = 4200
): Promise<CinemetaMetaResult | null> {
  const cleanId = String(imdbId || '').trim();
  if (!/^tt\d{5,}$/i.test(cleanId)) return null;

  const primaryType: 'movie' | 'series' = mediaType === 'movie' ? 'movie' : 'series';
  const fallbackType: 'movie' | 'series' = primaryType === 'movie' ? 'series' : 'movie';

  for (const cType of [primaryType, fallbackType]) {
    const data = await fetchJsonWithTimeout<any>(
      `https://v3-cinemeta.strem.io/meta/${cType}/${encodeURIComponent(cleanId)}.json`,
      { timeoutMs }
    );
    const meta = data?.meta;
    if (!meta || !meta.name) continue;

    const rawVideos: any[] = Array.isArray(meta.videos) ? meta.videos : [];
    const episodes: DiscoveredEpisodeMeta[] = rawVideos
      .filter((v) => v && (Number(v.season) > 0 || Number(v.episode) > 0))
      .map((v, idx) => ({
        seasonNumber: Math.max(1, Number(v.season) || 1),
        episodeNumber: Math.max(1, Number(v.episode) || Number(v.number) || idx + 1),
        title: String(v.name || v.title || `Episode ${Number(v.episode) || idx + 1}`).trim(),
        overview: typeof v.overview === 'string' ? v.overview.trim() : undefined,
        thumbnailUrl: typeof v.thumbnail === 'string' ? v.thumbnail.trim() : undefined,
        released: typeof v.released === 'string' ? v.released : undefined,
      }))
      .sort((a, b) => a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber);

    const maxSeason = episodes.reduce((acc, ep) => Math.max(acc, ep.seasonNumber), 1);
    const yearMatch = String(meta.year || meta.releaseInfo || '').match(/(19\d{2}|20\d{2})/);
    const rawRating = Number(meta.imdbRating);

    return {
      imdbId: cleanId,
      type: cType,
      name: String(meta.name).trim(),
      year: yearMatch ? Number(yearMatch[1]) : undefined,
      poster: typeof meta.poster === 'string' ? meta.poster : undefined,
      background: typeof meta.background === 'string' ? meta.background : undefined,
      description: typeof meta.description === 'string' ? meta.description.trim() : undefined,
      imdbRating: Number.isFinite(rawRating) && rawRating > 0 ? Number((rawRating / 2).toFixed(1)) : undefined,
      genres: Array.isArray(meta.genres) ? meta.genres.filter(Boolean).slice(0, 5) : [],
      cast: Array.isArray(meta.cast) ? meta.cast.filter(Boolean).slice(0, 15) : [],
      director: Array.isArray(meta.director) ? meta.director[0] : typeof meta.director === 'string' ? meta.director : undefined,
      episodes,
      totalSeasons: maxSeason,
    };
  }

  return null;
}

// ==========================================================
// 4. TMDB External IDs (TMDB ID -> IMDb tt... ID)
// ==========================================================
export async function fetchTmdbExternalIds(
  tmdbId: number,
  mediaType: 'movie' | 'tv',
  timeoutMs: number = 4000
): Promise<{ imdbId?: string; tvdbId?: number } | null> {
  if (!tmdbId || !Number.isFinite(tmdbId) || tmdbId <= 0) return null;
  const data = await fetchJsonWithTimeout<any>(
    `${TMDB_BASE_URL}/${mediaType}/${tmdbId}/external_ids?api_key=${TMDB_API_KEY}`,
    { timeoutMs }
  );
  if (!data) return null;
  const imdbId = typeof data.imdb_id === 'string' && /^tt\d{5,}$/i.test(data.imdb_id.trim())
    ? data.imdb_id.trim()
    : undefined;
  return {
    imdbId,
    tvdbId: Number(data.tvdb_id) || undefined,
  };
}

// ==========================================================
// 5. Exact Content ID Resolver (Prevents Wrong Movie Matches)
// ==========================================================
export function isSuspiciousNonTmdbId(input: {
  id?: string;
  tmdbId?: number;
  malId?: number;
  anilistId?: number;
}): boolean {
  const tid = Number(input.tmdbId || 0);
  if (!tid || !Number.isFinite(tid) || tid <= 0) return true;
  const rawId = String(input.id || '').toLowerCase();
  if (input.malId && Number(input.malId) === tid) return true;
  if (input.anilistId && Number(input.anilistId) === tid) return true;
  if (
    rawId.startsWith('jikan-') ||
    rawId.startsWith('mal-') ||
    rawId.startsWith('anilist-')
  ) {
    const numericSuffix = Number(rawId.replace(/^(?:jikan|mal|anilist)-/, ''));
    if (numericSuffix > 0 && numericSuffix === tid) return true;
  }
  return false;
}

export async function resolveExactContentIds(input: {
  id?: string;
  title: string;
  releaseYear?: number;
  mediaType?: 'movie' | 'tv' | 'anime';
  tmdbId?: number;
  imdbId?: string;
  malId?: number;
  anilistId?: number;
  preferAnimeIds?: boolean;
}): Promise<ExactContentIds> {
  const cleanTitle = normalizeDiscoveryTitle(input.title);
  const targetType: 'movie' | 'tv' | 'anime' = input.mediaType || 'movie';
  const wantsAnimeIds = targetType === 'anime' || Boolean(input.preferAnimeIds);
  const trustedInputTmdbId =
    input.tmdbId && Number(input.tmdbId) > 0 && !isSuspiciousNonTmdbId(input)
      ? Number(input.tmdbId)
      : undefined;
  const cacheKey = `${targetType}:${trustedInputTmdbId || ''}:${input.imdbId || ''}:${cleanTitle}:${input.releaseYear || ''}`;

  const cached = getCachedExactIds(cacheKey);
  const missingCachedAnimeIds = wantsAnimeIds && (!cached?.anilistId || !cached?.malId);
  if (cached && (cached.tmdbId || cached.imdbId) && !missingCachedAnimeIds) {
    return cached;
  }

  const inflight = inFlightIdResolutions.get(cacheKey);
  if (inflight) return inflight;

  const task = (async (): Promise<ExactContentIds> => {
    const rawIdStr = String(input.id || '').trim();
    const idImdbMatch = rawIdStr.match(/^(?:imdb-)?(tt\d{5,})$/i);
    const idTmdbMatch = rawIdStr.match(/^tmdb-(?:movie-|tv-)?(\d+)$/i);

    let tmdbId =
      trustedInputTmdbId ||
      (idTmdbMatch?.[1] && !isSuspiciousNonTmdbId({ ...input, tmdbId: Number(idTmdbMatch[1]) })
        ? Number(idTmdbMatch[1])
        : undefined);
    let imdbId =
      input.imdbId && /^tt\d{5,}$/i.test(input.imdbId.trim())
        ? input.imdbId.trim()
        : idImdbMatch?.[1]
          ? idImdbMatch[1]
          : undefined;
    let malId = input.malId;
    let anilistId = input.anilistId;
    let canonicalTitle = input.title;
    let releaseYear = input.releaseYear;
    const resolvedSources: string[] = [];

    const tmdbType: 'movie' | 'tv' = targetType === 'movie' ? 'movie' : 'tv';

    // Step A: If we have a trusted TMDB ID but no IMDb ID, fetch exact external_ids from TMDB
    if (tmdbId && !imdbId) {
      const ext = await fetchTmdbExternalIds(tmdbId, tmdbType);
      if (ext?.imdbId) {
        imdbId = ext.imdbId;
        resolvedSources.push('tmdb-external-ids');
      }
    }

    // Step B: If missing TMDB ID or IMDb ID, search TMDB (/search/tv or /search/movie + /search/multi fallback) & IMDb concurrently
    if ((!tmdbId || !imdbId) && cleanTitle.length >= 2) {
      const yearParam =
        input.releaseYear && input.releaseYear > 1920
          ? tmdbType === 'movie'
            ? `&year=${input.releaseYear}`
            : `&first_air_date_year=${input.releaseYear}`
          : '';

      const pickBestTmdbHit = (results: any[], queryForScore: string, desiredType: 'movie' | 'tv') => {
        if (!Array.isArray(results) || results.length === 0) return null;
        const scored = results
          .filter((r: any) => !r?.media_type || r.media_type === 'tv' || r.media_type === 'movie')
          .map((r: any) => {
            const cYear = Number((r.release_date || r.first_air_date || '').split('-')[0]) || undefined;
            let score = scoreTitleYearMatch(
              queryForScore,
              [r.title, r.name, r.original_title, r.original_name],
              input.releaseYear,
              cYear
            );
            if (r.media_type && r.media_type === desiredType) score += 6;
            return { r, score, cYear };
          })
          .filter((x: any) => x.score >= 64)
          .sort((a: any, b: any) => b.score - a.score || (b.r.popularity || 0) - (a.r.popularity || 0));
        return scored[0] || null;
      };

      const [tmdbData, imdbHits] = await Promise.all([
        !tmdbId
          ? fetchJsonWithTimeout<any>(
              `${TMDB_BASE_URL}/search/${tmdbType}?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(cleanTitle)}${yearParam}`,
              { timeoutMs: 4200 }
            )
          : Promise.resolve(null),
        !imdbId ? searchImdbSuggestions(cleanTitle, 4200) : Promise.resolve([]),
      ]);

      let bestTmdb = !tmdbId ? pickBestTmdbHit(tmdbData?.results || [], cleanTitle, tmdbType) : null;

      // Fallback 1: TMDB /search/multi without year constraint (catches anime seasons/arc titles like "Bleach: Thousand-Year Blood War" or regional air dates)
      if (!tmdbId && !bestTmdb) {
        const multiData = await fetchJsonWithTimeout<any>(
          `${TMDB_BASE_URL}/search/multi?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(cleanTitle)}`,
          { timeoutMs: 4200 }
        );
        bestTmdb = pickBestTmdbHit(multiData?.results || [], cleanTitle, tmdbType);
      }

      // Fallback 2: Strip subtitle after colon/dash (e.g., "Jujutsu Kaisen: Hidden Inventory" -> "Jujutsu Kaisen")
      if (!tmdbId && !bestTmdb && /[:\-–—]/.test(input.title)) {
        const baseTitle = normalizeDiscoveryTitle(input.title.split(/[:\-–—]/)[0]);
        if (baseTitle.length >= 2 && baseTitle !== cleanTitle) {
          const baseMulti = await fetchJsonWithTimeout<any>(
            `${TMDB_BASE_URL}/search/multi?api_key=${TMDB_API_KEY}&query=${encodeURIComponent(baseTitle)}`,
            { timeoutMs: 4200 }
          );
          bestTmdb = pickBestTmdbHit(baseMulti?.results || [], baseTitle, tmdbType);
        }
      }

      if (!tmdbId && bestTmdb) {
        tmdbId = Number(bestTmdb.r.id);
        canonicalTitle = bestTmdb.r.title || bestTmdb.r.name || canonicalTitle;
        releaseYear = bestTmdb.cYear || releaseYear;
        resolvedSources.push('tmdb');
      }

      // Fallback 3: Curated & multi-pass TMDB anime/series resolver
      if (!tmdbId && input.title) {
        const fallbackTid = await resolveTmdbIdForAnime(
          input.title,
          tmdbType === 'movie',
          undefined,
          input.id
        ).catch(() => undefined);
        if (
          fallbackTid &&
          fallbackTid > 0 &&
          !isSuspiciousNonTmdbId({ ...input, tmdbId: fallbackTid })
        ) {
          tmdbId = Number(fallbackTid);
          resolvedSources.push('tmdb-anime-resolver');
        }
      }

      if (!imdbId && imdbHits.length > 0) {
        const desiredImdbType = targetType === 'movie' ? 'movie' : 'tv';
        const scoredImdb = imdbHits
          .map((h) => {
            let score = scoreTitleYearMatch(cleanTitle, [h.title], input.releaseYear, h.year);
            if (h.mediaType === desiredImdbType) score += 8;
            return { h, score };
          })
          .filter((x) => x.score >= 66)
          .sort((a, b) => b.score - a.score);

        if (scoredImdb[0]) {
          imdbId = scoredImdb[0].h.imdbId;
          if (!canonicalTitle) canonicalTitle = scoredImdb[0].h.title;
          if (!releaseYear && scoredImdb[0].h.year) releaseYear = scoredImdb[0].h.year;
          resolvedSources.push('imdb');
        }
      }

      // If TMDB resolved now and IMDb still missing, fetch exact TMDB external_ids
      if (tmdbId && !imdbId) {
        const resolvedTmdbKind: 'movie' | 'tv' =
          bestTmdb?.r?.media_type === 'movie' ? 'movie' : bestTmdb?.r?.media_type === 'tv' ? 'tv' : tmdbType;
        const ext = await fetchTmdbExternalIds(tmdbId, resolvedTmdbKind);
        if (ext?.imdbId) {
          imdbId = ext.imdbId;
          resolvedSources.push('tmdb-external-ids');
        }
      }

      // If IMDb resolved but TMDB still missing, convert IMDb ID -> exact TMDB ID via /find/{imdbId}
      if (imdbId && !tmdbId) {
        const findData = await fetchJsonWithTimeout<any>(
          `${TMDB_BASE_URL}/find/${encodeURIComponent(imdbId)}?api_key=${TMDB_API_KEY}&external_source=imdb_id`,
          { timeoutMs: 3800 }
        );
        const foundList =
          tmdbType === 'movie'
            ? [...(findData?.movie_results || []), ...(findData?.tv_results || [])]
            : [...(findData?.tv_results || []), ...(findData?.movie_results || [])];
        if (foundList[0]?.id) {
          tmdbId = Number(foundList[0].id);
          resolvedSources.push('tmdb-find-imdb');
        }
      }
    }

    // Step C: For anime (series & movies), also resolve AniList / MAL IDs when missing
    if (wantsAnimeIds && (!anilistId || !malId) && cleanTitle.length >= 2) {
      const alHits = await searchAniListAnime(cleanTitle, 6, 3800);
      const bestAl = alHits
        .map((h) => ({
          h,
          score: scoreTitleYearMatch(
            cleanTitle,
            [h.title, h.romajiTitle, h.nativeTitle],
            input.releaseYear,
            h.year
          ),
        }))
        .filter((x) => x.score >= 60)
        .sort((a, b) => b.score - a.score)[0];

      if (bestAl) {
        anilistId = bestAl.h.anilistId;
        malId = bestAl.h.malId || malId;
        resolvedSources.push('anilist');
      }
    }

    const result: ExactContentIds = {
      tmdbId,
      imdbId,
      malId,
      anilistId,
      mediaType: targetType,
      canonicalTitle,
      releaseYear,
      resolvedSources: Array.from(new Set(resolvedSources)),
      ts: Date.now(),
    };

    if (tmdbId || imdbId || anilistId || malId) {
      writeStoredIdCache(cacheKey, result);
    }
    return result;
  })().finally(() => {
    inFlightIdResolutions.delete(cacheKey);
  });

  inFlightIdResolutions.set(cacheKey, task);
  return task;
}

// ==========================================================
// 6. Live Multi-Source Search Discovery (TMDB + AniList + IMDb + Jikan)
// ==========================================================
export async function discoverContentMultiSource(
  query: string,
  options?: {
    enabledSources?: {
      tmdb?: boolean;
      imdb?: boolean;
      jikan?: boolean;
      anilist?: boolean;
    };
  }
): Promise<Anime[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];

  const cacheKey = trimmed.toLowerCase();
  const cached = searchResultCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < DISCOVERY_SEARCH_TTL_MS) {
    return cached.items;
  }

  const inflight = inFlightSearches.get(cacheKey);
  if (inflight) return inflight;

  const sources = {
    tmdb: options?.enabledSources?.tmdb !== false,
    imdb: options?.enabledSources?.imdb !== false,
    jikan: false,
    anilist: false,
  };

  const task = (async (): Promise<Anime[]> => {
    const [tmdbRes, imdbRes] = await Promise.allSettled([
      sources.tmdb ? searchTmdbByIdOrQuery(trimmed, 'all', 'en-US') : Promise.resolve([]),
      sources.imdb ? searchImdbSuggestions(trimmed, 3800) : Promise.resolve([]),
    ]);

    const tmdbItems: Anime[] = tmdbRes.status === 'fulfilled' && Array.isArray(tmdbRes.value) ? tmdbRes.value : [];
    const imdbHits: ImdbSuggestionHit[] = imdbRes.status === 'fulfilled' && Array.isArray(imdbRes.value) ? imdbRes.value : [];

    const mergedByKey = new Map<string, Anime>();

    const makeTitleKey = (title: string, type: string) =>
      `${normalizeDiscoveryTitle(title)}::${type === 'Movie' ? 'movie' : 'series'}`;

    // 1. Seed with TMDB hits (highest accuracy posters/backdrops + TMDB IDs)
    for (const item of tmdbItems) {
      if (isExcludedBiggBossItem(item)) continue;
      const k = makeTitleKey(item.title, item.type || 'Movie');
      if (!mergedByKey.has(k)) {
        mergedByKey.set(k, { ...item, source: item.source || 'tmdb' });
      }
    }

    // 2. Attach IMDb IDs to matching items AND include unmatched IMDb hits with posters
    for (const im of imdbHits.slice(0, 10)) {
      if (isExcludedBiggBossItem({ id: im.imdbId, title: im.title })) continue;
      const itemType: Anime['type'] = im.mediaType === 'tv' ? 'TV Series' : 'Movie';
      const k = makeTitleKey(im.title, itemType);
      const existing = mergedByKey.get(k);
      if (existing) {
        mergedByKey.set(k, {
          ...existing,
          imdbId: existing.imdbId || im.imdbId,
          cast: existing.cast && existing.cast.length > 0 ? existing.cast : im.stars,
        });
      } else if (im.posterUrl) {
        mergedByKey.set(k, {
          id: `imdb-${im.imdbId}`,
          imdbId: im.imdbId,
          title: im.title,
          description: im.stars?.length ? `Starring ${im.stars.join(', ')}.` : `${im.title} (${im.year || 'HD'})`,
          posterUrl: im.posterUrl,
          bannerUrl: im.posterUrl,
          rating: 4.4,
          releaseYear: im.year || 2025,
          genres: [itemType === 'Movie' ? 'Movie' : 'TV Series'],
          totalSeasons: 1,
          totalEpisodes: itemType === 'Movie' ? 1 : 10,
          type: itemType,
          category: itemType === 'Movie' ? 'Hollywood Movies' : 'TV Series',
          status: 'Completed',
          cast: im.stars,
          published: true,
          source: 'imdb',
        });
      }
    }

    const finalList = Array.from(mergedByKey.values())
      .filter((item) => !isExcludedBiggBossItem(item))
      .slice(0, 32);
    searchResultCache.set(cacheKey, { items: finalList, ts: Date.now() });
    return finalList;
  })().finally(() => {
    inFlightSearches.delete(cacheKey);
  });

  inFlightSearches.set(cacheKey, task);
  return task;
}

// ==========================================================
// 7. Full Multi-Source Metadata Enrichment (Details Modal / Player)
// ==========================================================
export async function enrichContentMetadata(anime: {
  id?: string;
  title: string;
  releaseYear?: number;
  type?: string;
  category?: string;
  tmdbId?: number;
  imdbId?: string;
  malId?: number;
  anilistId?: number;
}): Promise<EnrichedContentMetadata> {
  const lowerCat = String(anime.category || '').toLowerCase();
  const lowerType = String(anime.type || '').toLowerCase();
  const mediaType: 'movie' | 'tv' | 'anime' =
    lowerCat.includes('anime') || lowerType === 'anime'
      ? 'anime'
      : lowerType === 'movie' || lowerType === 'film'
        ? 'movie'
        : 'tv';

  const ids = await resolveExactContentIds({
    id: anime.id,
    title: anime.title,
    releaseYear: anime.releaseYear,
    mediaType,
    tmdbId: anime.tmdbId,
    imdbId: anime.imdbId,
    malId: anime.malId,
    anilistId: anime.anilistId,
  });

  const sourcesUsed = [...ids.resolvedSources];
  const [cinemetaRes, anilistRes] = await Promise.allSettled([
    ids.imdbId ? fetchCinemetaMeta(ids.imdbId, mediaType, 4200) : Promise.resolve(null),
    mediaType === 'anime' ? searchAniListAnime(anime.title, 3, 4000) : Promise.resolve([]),
  ]);

  const cinemeta = cinemetaRes.status === 'fulfilled' ? cinemetaRes.value : null;
  const alList = anilistRes.status === 'fulfilled' ? anilistRes.value : [];
  const alMatch = alList[0];

  if (cinemeta) sourcesUsed.push('cinemeta');
  if (alMatch) sourcesUsed.push('anilist');

  const genres = Array.from(
    new Set([...(cinemeta?.genres || []), ...(alMatch?.genres || [])])
  ).slice(0, 6);

  const cast: DiscoveredCastMember[] = (cinemeta?.cast || []).map((name) => ({ name }));

  return {
    ids,
    title: cinemeta?.name || alMatch?.title || ids.canonicalTitle || anime.title,
    posterUrl: cinemeta?.poster || alMatch?.posterUrl,
    bannerUrl: cinemeta?.background || alMatch?.bannerUrl,
    releaseYear: cinemeta?.year || alMatch?.year || ids.releaseYear,
    description: cinemeta?.description || alMatch?.description,
    genres,
    rating: cinemeta?.imdbRating || alMatch?.score,
    cast,
    totalSeasons: cinemeta?.totalSeasons,
    totalEpisodes: cinemeta?.episodes?.length || alMatch?.episodes,
    episodes: cinemeta?.episodes || [],
    sourcesUsed: Array.from(new Set(sourcesUsed)),
  };
}
