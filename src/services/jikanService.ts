// ==========================================================
// KEYLESS JIKAN (MyAnimeList v4) ANIME METADATA, CAST & EPISODES SERVICE
// Fetches clean textless posters, real MAL scores, release year,
// episode count, genres, synopsis, characters/voice actors, & episode list.
// ==========================================================

import { resolveInstantTmdbIdSync } from './tmdbService';

export interface JikanCastMember {
  id: string;
  name: string;
  role: string;
  photoUrl: string;
}

export interface JikanStaffMember {
  id: string;
  name: string;
  role: string;
  photoUrl: string;
}

export interface JikanEpisodeItem {
  episodeNumber: number;
  title: string;
  duration: string;
}

export interface JikanAnimeDetails {
  malId: number;
  title: string;
  type: 'TV' | 'Movie' | 'OVA' | 'Special' | 'ONA';
  posterUrl: string;
  score?: number;
  year?: number;
  episodesCount?: number;
  duration?: string;
  synopsis?: string;
  genres: string[];
  trailerUrl?: string;
  cast: JikanCastMember[];
  staff: JikanStaffMember[];
  studios: string[];
  episodes: JikanEpisodeItem[];
}

const JIKAN_L2_STORAGE_KEY = 'anivora_jikan_l2_v1';
const JIKAN_L2_TTL_MS = 48 * 60 * 60 * 1000;
const JIKAN_L2_MAX_ENTRIES = 40;

const jikanCache = new Map<string, JikanAnimeDetails | null>();
const jikanInFlight = new Map<string, Promise<JikanAnimeDetails | null>>();
let jikanL2Hydrated = false;
let jikanPersistTimer: number | null = null;

function hydrateJikanL2Cache(): void {
  if (jikanL2Hydrated || typeof window === 'undefined') return;
  jikanL2Hydrated = true;
  try {
    const raw = localStorage.getItem(JIKAN_L2_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, { ts: number; data: JikanAnimeDetails }>;
    if (!parsed || typeof parsed !== 'object') return;
    const now = Date.now();
    for (const [key, entry] of Object.entries(parsed)) {
      if (
        entry &&
        typeof entry.ts === 'number' &&
        now - entry.ts < JIKAN_L2_TTL_MS &&
        entry.data &&
        typeof entry.data === 'object'
      ) {
        jikanCache.set(key, entry.data);
      }
    }
  } catch {
    // ignore storage errors
  }
}

function schedulePersistJikanL2(): void {
  if (typeof window === 'undefined') return;
  if (jikanPersistTimer !== null) {
    window.clearTimeout(jikanPersistTimer);
  }
  const flush = () => {
    jikanPersistTimer = null;
    try {
      const payload: Record<string, { ts: number; data: JikanAnimeDetails }> = {};
      const entries = Array.from(jikanCache.entries()).filter(
        (pair): pair is [string, JikanAnimeDetails] => Boolean(pair[1])
      );
      const recent = entries.slice(-JIKAN_L2_MAX_ENTRIES);
      const now = Date.now();
      for (const [k, data] of recent) {
        payload[k] = { ts: now, data };
      }
      localStorage.setItem(JIKAN_L2_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // ignore storage quota errors
    }
  };
  const win = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  };
  if (typeof win.requestIdleCallback === 'function') {
    jikanPersistTimer = window.setTimeout(() => {
      win.requestIdleCallback(flush, { timeout: 1200 });
    }, 350);
  } else {
    jikanPersistTimer = window.setTimeout(flush, 450);
  }
}

function setJikanCacheEntry(key: string, value: JikanAnimeDetails | null): void {
  jikanCache.set(key, value);
  if (value) {
    schedulePersistJikanL2();
  }
}

async function fetchJikanWithTimeout(url: string, timeoutMs: number = 4500): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function normalizeMalImageUrl(rawUrl?: string | null): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith('http')) return '';
  const lower = trimmed.toLowerCase();
  if (lower.includes('questionmark') || lower.includes('qm_50') || lower.includes('apple-touch-icon')) {
    return '';
  }
  return trimmed.replace(/^http:\/\//i, 'https://');
}

function isValidMalImage(url?: string | null): boolean {
  return Boolean(normalizeMalImageUrl(url));
}

function normalizeDurationString(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  const hrMatch = raw.match(/(\d+)\s*hr/i);
  const minMatch = raw.match(/(\d+)\s*min/i);
  const hrs = hrMatch ? Number(hrMatch[1]) : 0;
  const mins = minMatch ? Number(minMatch[1]) : 0;
  if (hrs > 0 && mins > 0) return `${hrs}h ${mins}m`;
  if (hrs > 0) return `${hrs}h`;
  if (mins > 0) return `${mins}m`;
  return '';
}

function cleanJikanSynopsis(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/\[Written by MAL Rewrite\]/gi, '')
    .replace(/\(Source:.*?\)/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

async function fetchAnilistAnimeFallback(query: string): Promise<JikanAnimeDetails | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3800);
  try {
    const gql = `
      query ($search: String) {
        Media(search: $search, type: ANIME, isAdult: false) {
          id
          idMal
          title { english romaji }
          format
          coverImage { extraLarge large }
          averageScore
          seasonYear
          episodes
          duration
          description(asHtml: false)
          genres
          studios(isMain: true) { nodes { name } }
          characters(perPage: 18, sort: [ROLE, FAVOURITES_DESC]) {
            edges {
              role
              node {
                id
                name { full }
                image { large medium }
              }
              voiceActors(language: JAPANESE, sort: [FAVOURITES_DESC]) {
                id
                name { full }
                image { large medium }
              }
            }
          }
          staff(perPage: 10, sort: [RELEVANCE, FAVOURITES_DESC]) {
            edges {
              role
              node {
                id
                name { full }
                image { large medium }
              }
            }
          }
        }
      }
    `;
    const res = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query: gql, variables: { search: query } }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const json = await res.json();
    const media = json?.data?.Media;
    if (!media) return null;

    const cast: JikanCastMember[] = [];
    const seenCast = new Set<string>();
    const charEdges: any[] = Array.isArray(media?.characters?.edges) ? media.characters.edges : [];
    for (const edge of charEdges) {
      const charName = String(edge?.node?.name?.full || '').trim();
      const charImg = normalizeMalImageUrl(edge?.node?.image?.large || edge?.node?.image?.medium);
      const va = Array.isArray(edge?.voiceActors) ? edge.voiceActors[0] : null;
      const vaName = String(va?.name?.full || '').trim();
      const vaImg = normalizeMalImageUrl(va?.image?.large || va?.image?.medium);
      const displayName = charName || vaName;
      if (!displayName) continue;
      const key = displayName.toLowerCase();
      if (seenCast.has(key)) continue;
      seenCast.add(key);
      const roleLabel =
        charName && vaName
          ? `${edge?.role === 'MAIN' ? 'Main' : 'Voice'} • ${vaName}`
          : edge?.role === 'MAIN'
            ? 'Main'
            : 'Character';
      cast.push({
        id: `anilist-char-${media.id}-${edge?.node?.id || cast.length}`,
        name: displayName,
        role: roleLabel,
        photoUrl: charImg || vaImg || '',
      });
    }

    const staff: JikanStaffMember[] = [];
    const seenStaff = new Set<string>();
    const staffEdges: any[] = Array.isArray(media?.staff?.edges) ? media.staff.edges : [];
    for (const edge of staffEdges) {
      const sName = String(edge?.node?.name?.full || '').trim();
      if (!sName) continue;
      const key = sName.toLowerCase();
      if (seenStaff.has(key)) continue;
      seenStaff.add(key);
      staff.push({
        id: `anilist-staff-${media.id}-${edge?.node?.id || staff.length}`,
        name: sName,
        role: String(edge?.role || 'Production Team').trim(),
        photoUrl: normalizeMalImageUrl(edge?.node?.image?.large || edge?.node?.image?.medium),
      });
    }

    const studios: string[] = Array.isArray(media?.studios?.nodes)
      ? media.studios.nodes.map((n: any) => String(n?.name || '').trim()).filter(Boolean).slice(0, 4)
      : [];

    const fmt = String(media?.format || 'TV').toUpperCase();
    return {
      malId: Number(media?.idMal || media?.id) || 0,
      title: String(media?.title?.english || media?.title?.romaji || query).trim(),
      type: fmt === 'MOVIE' ? 'Movie' : fmt === 'OVA' ? 'OVA' : fmt === 'SPECIAL' ? 'Special' : fmt === 'ONA' ? 'ONA' : 'TV',
      posterUrl: normalizeMalImageUrl(media?.coverImage?.extraLarge || media?.coverImage?.large),
      score: typeof media?.averageScore === 'number' && media.averageScore > 0 ? Number((media.averageScore / 10).toFixed(1)) : undefined,
      year: typeof media?.seasonYear === 'number' && media.seasonYear > 1960 ? media.seasonYear : undefined,
      episodesCount: typeof media?.episodes === 'number' && media.episodes > 0 ? media.episodes : undefined,
      duration: typeof media?.duration === 'number' && media.duration > 0 ? `${media.duration}m` : undefined,
      synopsis: typeof media?.description === 'string' ? cleanJikanSynopsis(media.description.replace(/<[^>]+>/g, ' ')) : undefined,
      genres: Array.isArray(media?.genres) ? media.genres.slice(0, 4) : [],
      cast,
      staff,
      studios,
      episodes: [],
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchJikanAnimeDetails(cleanTitle: string): Promise<JikanAnimeDetails | null> {
  const query = String(cleanTitle || '')
    .replace(/\b(?:season\s*\d+|part\s*\d+|cour\s*\d+|hindi\s*dub(?:bed)?|dual\s*audio|subbed|dubbed)\b/gi, ' ')
    .replace(/:\s*(?:beerus|battle of gods|resurrection|broly|super hero)\b/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!query || query.length < 2) return null;

  hydrateJikanL2Cache();
  const cacheKey = `${query.toLowerCase()}:v3`;
  if (jikanCache.has(cacheKey)) {
    return jikanCache.get(cacheKey) || null;
  }
  if (jikanInFlight.has(cacheKey)) {
    return jikanInFlight.get(cacheKey)!;
  }

  const task = (async (): Promise<JikanAnimeDetails | null> => {
    try {
      const searchRes = await fetchJikanWithTimeout(
        `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(query)}&limit=6&sfw=true`,
        4000
      );
      if (!searchRes || !searchRes.ok) {
        const anilistRes = await fetchAnilistAnimeFallback(query);
        if (anilistRes) setJikanCacheEntry(cacheKey, anilistRes);
        return anilistRes;
      }

      const searchJson = await searchRes.json();
      const rows: any[] = Array.isArray(searchJson?.data) ? searchJson.data : [];
      if (rows.length === 0) {
        const anilistRes = await fetchAnilistAnimeFallback(query);
        setJikanCacheEntry(cacheKey, anilistRes);
        return anilistRes;
      }

      const jikanStopwords = new Set([
        'the', 'a', 'an', 'of', 'with', 'in', 'on', 'to', 'and', 'or', 'for', 'from', 'at', 'by', 'is', 'it', 'as',
      ]);
      const normalizeJikanTitle = (s: string) =>
        String(s || '')
          .toLowerCase()
          .replace(/[^a-z0-9\s]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
      const qNorm = normalizeJikanTitle(query);
      const qContentTokens = qNorm
        .split(' ')
        .filter((w) => w.length >= 2 && !jikanStopwords.has(w));

      const doesJikanRowMatch = (row: any): boolean => {
        const names: string[] = [
          row?.title_english,
          row?.title,
          row?.title_japanese,
          ...(Array.isArray(row?.title_synonyms) ? row.title_synonyms : []),
          ...(Array.isArray(row?.titles) ? row.titles.map((t: any) => t?.title) : []),
        ].filter((n): n is string => typeof n === 'string' && n.trim().length > 0);

        for (const n of names) {
          const nNorm = normalizeJikanTitle(n);
          if (!nNorm) continue;
          if (nNorm === qNorm || nNorm.includes(qNorm) || qNorm.includes(nNorm)) return true;
          if (qContentTokens.length > 0) {
            const nSet = new Set(nNorm.split(' ').filter(Boolean));
            const hits = qContentTokens.filter((w) => nSet.has(w)).length;
            if (hits >= Math.ceil(qContentTokens.length * 0.75)) return true;
          }
        }
        return false;
      };

      const matched =
        rows.find((r) => {
          const tEng = normalizeJikanTitle(String(r?.title_english || ''));
          const tDef = normalizeJikanTitle(String(r?.title || ''));
          return tEng === qNorm || tDef === qNorm;
        }) || rows.find((r) => doesJikanRowMatch(r));

      if (!matched) {
        const anilistRes = await fetchAnilistAnimeFallback(query);
        setJikanCacheEntry(cacheKey, anilistRes);
        return anilistRes;
      }

      const malId = Number(matched?.mal_id);
      if (!malId) {
        const anilistRes = await fetchAnilistAnimeFallback(query);
        setJikanCacheEntry(cacheKey, anilistRes);
        return anilistRes;
      }

      const rawPoster =
        matched?.images?.jpg?.large_image_url ||
        matched?.images?.webp?.large_image_url ||
        matched?.images?.jpg?.image_url ||
        matched?.images?.webp?.image_url ||
        '';

      const posterUrl = normalizeMalImageUrl(rawPoster);
      const rawYear =
        Number(matched?.year) ||
        Number(matched?.aired?.prop?.from?.year) ||
        (matched?.aired?.from ? Number(String(matched.aired.from).slice(0, 4)) : 0);

      const genres: string[] = Array.from(
        new Set(
          [
            ...(Array.isArray(matched?.genres) ? matched.genres : []),
            ...(Array.isArray(matched?.themes) ? matched.themes : []),
          ]
            .map((g: any) => String(g?.name || '').trim())
            .filter(Boolean)
        )
      ).slice(0, 4);

      const studios: string[] = Array.from(
        new Set(
          [
            ...(Array.isArray(matched?.studios) ? matched.studios : []),
            ...((!Array.isArray(matched?.studios) || matched.studios.length === 0) &&
            Array.isArray(matched?.producers)
              ? matched.producers.slice(0, 2)
              : []),
          ]
            .map((s: any) => String(s?.name || '').trim())
            .filter(Boolean)
        )
      ).slice(0, 4);

      const perEpDuration = normalizeDurationString(matched?.duration) || '24m';

      // Fetch Characters/Voice Actors, Staff/Production Team & Episodes in parallel with timeout guard
      const [charsRes, staffRes, epsRes] = await Promise.all([
        fetchJikanWithTimeout(`https://api.jikan.moe/v4/anime/${malId}/characters`, 4500),
        fetchJikanWithTimeout(`https://api.jikan.moe/v4/anime/${malId}/staff`, 4500),
        fetchJikanWithTimeout(`https://api.jikan.moe/v4/anime/${malId}/episodes?page=1`, 4500),
      ]);

      const cast: JikanCastMember[] = [];
      const seenCast = new Set<string>();

      if (charsRes && charsRes.ok) {
        try {
          const charsJson = await charsRes.json();
          const charRows: any[] = Array.isArray(charsJson?.data) ? charsJson.data : [];
          // Sort Main characters first
          const sortedChars = [...charRows].sort((a, b) => {
            if (a?.role === 'Main' && b?.role !== 'Main') return -1;
            if (a?.role !== 'Main' && b?.role === 'Main') return 1;
            return (Number(b?.favorites) || 0) - (Number(a?.favorites) || 0);
          });

          for (const entry of sortedChars.slice(0, 24)) {
            const charName = String(entry?.character?.name || '').replace(/,\s*/, ' ').trim();
            const charImgRaw =
              entry?.character?.images?.jpg?.image_url ||
              entry?.character?.images?.webp?.image_url ||
              '';
            const voiceActors: any[] = Array.isArray(entry?.voice_actors) ? entry.voice_actors : [];
            const preferredVa =
              voiceActors.find((va) => va?.language === 'Japanese') ||
              voiceActors.find((va) => va?.language === 'English') ||
              voiceActors[0];

            const vaName = String(preferredVa?.person?.name || '').replace(/,\s*/, ' ').trim();
            const vaImgRaw = preferredVa?.person?.images?.jpg?.image_url || '';

            const charImgUrl = normalizeMalImageUrl(charImgRaw);
            const vaImgUrl = normalizeMalImageUrl(vaImgRaw);

            // Prefer real Voice Actor portrait & name with Character name as the clean role label
            const hasCharPhoto = Boolean(charImgUrl);
            const hasVaPhoto = Boolean(vaImgUrl);
            if (!hasCharPhoto && !hasVaPhoto && entry?.role !== 'Main') continue;

            const displayName = vaName || charName;
            const roleTitle = charName || `${entry?.role || 'Voice Cast'}`;
            const directPhoto = hasVaPhoto ? vaImgUrl : charImgUrl;

            if (!displayName) continue;
            const key = `${displayName.toLowerCase()}::${roleTitle.toLowerCase()}`;
            if (seenCast.has(displayName.toLowerCase()) || seenCast.has(key)) continue;
            seenCast.add(displayName.toLowerCase());
            seenCast.add(key);

            cast.push({
              id: `jikan-cast-${malId}-${entry?.character?.mal_id || cast.length}`,
              name: displayName,
              role: roleTitle,
              photoUrl: directPhoto,
            });
          }
        } catch {
          // ignore character parse errors
        }
      }

      const staff: JikanStaffMember[] = [];
      const seenStaff = new Set<string>();
      if (staffRes && staffRes.ok) {
        try {
          const staffJson = await staffRes.json();
          const staffRows: any[] = Array.isArray(staffJson?.data) ? staffJson.data : [];
          const priorityScore = (positions: string[]): number => {
            const joined = positions.join(' ').toLowerCase();
            if (joined.includes('director')) return 10;
            if (joined.includes('original creator')) return 9;
            if (joined.includes('character design')) return 8;
            if (joined.includes('music')) return 7;
            if (joined.includes('series composition') || joined.includes('script')) return 6;
            if (joined.includes('producer')) return 5;
            return 1;
          };

          const sortedStaff = [...staffRows].sort(
            (a, b) =>
              priorityScore(Array.isArray(b?.positions) ? b.positions : []) -
              priorityScore(Array.isArray(a?.positions) ? a.positions : [])
          );

          for (const member of sortedStaff.slice(0, 16)) {
            const personName = String(member?.person?.name || '').replace(/,\s*/, ' ').trim();
            const positions: string[] = Array.isArray(member?.positions)
              ? member.positions.map((p: any) => String(p || '').trim()).filter(Boolean)
              : [];
            const roleLabel = positions.slice(0, 2).join(', ') || 'Production Team';
            const rawImg = member?.person?.images?.jpg?.image_url || '';
            const photoUrl = normalizeMalImageUrl(rawImg);

            if (!personName) continue;
            const key = personName.toLowerCase();
            if (seenStaff.has(key)) continue;
            seenStaff.add(key);

            staff.push({
              id: `jikan-staff-${malId}-${member?.person?.mal_id || staff.length}`,
              name: personName,
              role: roleLabel,
              photoUrl,
            });
          }
        } catch {
          // ignore staff parse errors
        }
      }

      const episodes: JikanEpisodeItem[] = [];
      if (epsRes && epsRes.ok) {
        try {
          const epsJson = await epsRes.json();
          const epRows: any[] = Array.isArray(epsJson?.data) ? epsJson.data : [];
          for (let i = 0; i < epRows.length; i++) {
            const ep = epRows[i];
            const epNum = Number(ep?.mal_id) || i + 1;
            const epTitle = String(ep?.title || ep?.title_romanji || `Episode ${epNum}`).trim();
            episodes.push({
              episodeNumber: epNum,
              title: epTitle,
              duration: perEpDuration,
            });
          }
          episodes.sort((a, b) => a.episodeNumber - b.episodeNumber);
        } catch {
          // ignore episodes parse errors
        }
      }

      const result: JikanAnimeDetails = {
        malId,
        title: String(matched?.title_english || matched?.title || query).trim(),
        type:
          matched?.type === 'Movie'
            ? 'Movie'
            : matched?.type === 'OVA'
              ? 'OVA'
              : matched?.type === 'Special'
                ? 'Special'
                : matched?.type === 'ONA'
                  ? 'ONA'
                  : 'TV',
        posterUrl,
        score: typeof matched?.score === 'number' && matched.score > 0 ? Number(matched.score.toFixed(1)) : undefined,
        year: rawYear > 1960 ? rawYear : undefined,
        episodesCount:
          typeof matched?.episodes === 'number' && matched.episodes > 0 ? matched.episodes : episodes.length || undefined,
        duration: perEpDuration || undefined,
        synopsis: cleanJikanSynopsis(matched?.synopsis) || undefined,
        genres,
        trailerUrl:
          matched?.trailer?.youtube_id
            ? `https://www.youtube.com/watch?v=${matched.trailer.youtube_id}`
            : matched?.trailer?.url || undefined,
        cast,
        staff,
        studios,
        episodes,
      };

      if (result.cast.length === 0) {
        const anilistRes = await fetchAnilistAnimeFallback(query);
        if (anilistRes && anilistRes.cast.length > 0) {
          result.cast = anilistRes.cast;
          if (result.staff.length === 0) result.staff = anilistRes.staff;
        }
      }

      setJikanCacheEntry(cacheKey, result);
      return result;
    } catch {
      const anilistRes = await fetchAnilistAnimeFallback(query);
      setJikanCacheEntry(cacheKey, anilistRes);
      return anilistRes;
    } finally {
      jikanInFlight.delete(cacheKey);
    }
  })();

  jikanInFlight.set(cacheKey, task);
  return task;
}

export interface JikanTopAnimeFeed {
  topAnime: import('../types').Anime[];
  airingAnime: import('../types').Anime[];
  animeMovies: import('../types').Anime[];
  updatedAt: number;
}

const JIKAN_FEED_SWR_KEY = 'anivora_jikan_feed_swr_v1';
const JIKAN_FEED_SOFT_TTL_MS = 25 * 60 * 1000;
const JIKAN_FEED_HARD_TTL_MS = 48 * 60 * 60 * 1000;

let jikanFeedMemoryCache: JikanTopAnimeFeed | null = null;
let jikanFeedInFlight: Promise<JikanTopAnimeFeed> | null = null;

function mapJikanRowToAnime(
  row: any,
  idx: number,
  options?: { isAiring?: boolean; forceMovie?: boolean }
): import('../types').Anime | null {
  if (!row || !row.mal_id) return null;
  const malId = Number(row.mal_id);
  const rawTitle = String(row.title_english || row.title || '').trim();
  if (!rawTitle || rawTitle.length < 2) return null;

  const rawPoster =
    row?.images?.jpg?.large_image_url ||
    row?.images?.webp?.large_image_url ||
    row?.images?.jpg?.image_url ||
    row?.images?.webp?.image_url ||
    '';
  const posterUrl = normalizeMalImageUrl(rawPoster);
  if (!posterUrl) return null;

  const rawBanner =
    row?.trailer?.images?.maximum_image_url ||
    row?.trailer?.images?.large_image_url ||
    posterUrl;
  const bannerUrl = normalizeMalImageUrl(rawBanner) || posterUrl;

  const rowType = String(row?.type || '').toUpperCase();
  const isMovie = Boolean(options?.forceMovie || rowType === 'MOVIE');
  const rawYear =
    Number(row?.year) ||
    Number(row?.aired?.prop?.from?.year) ||
    (row?.aired?.from ? Number(String(row.aired.from).slice(0, 4)) : 0) ||
    2024;
  const currentYear = new Date().getFullYear();
  if (rawYear > currentYear) return null;

  const ratingRaw = Number(row?.score);
  const rating =
    Number.isFinite(ratingRaw) && ratingRaw > 0
      ? Math.min(9.9, Math.max(5.5, Math.round(ratingRaw * 10) / 10))
      : 8.1;

  const genres: string[] = Array.from(
    new Set(
      [
        ...(Array.isArray(row?.genres) ? row.genres : []),
        ...(Array.isArray(row?.themes) ? row.themes : []),
      ]
        .map((g: any) => String(g?.name || '').trim())
        .filter(Boolean)
    )
  ).slice(0, 3);
  if (genres.length === 0) genres.push('Action', 'Fantasy');

  const episodesCount =
    Number(row?.episodes) > 0 ? Number(row.episodes) : isMovie ? 1 : 12;

  const ts = new Date(Date.now() - idx * 45_000).toISOString();
  const resolvedSyncTmdbId =
    resolveInstantTmdbIdSync(rawTitle, isMovie) ||
    resolveInstantTmdbIdSync(String(row.title || '').trim(), isMovie) ||
    0;
  const item: import('../types').Anime = {
    id: `jikan-mal-${malId}`,
    malId,
    ...(resolvedSyncTmdbId > 0 ? { tmdbId: resolvedSyncTmdbId } : {}),
    title: rawTitle,
    originalTitle: String(row.title || rawTitle).trim(),
    description:
      cleanJikanSynopsis(row?.synopsis) ||
      `${rawTitle} (${rawYear}) — top-rated anime streaming on AniVora.`,
    posterUrl,
    bannerUrl,
    rating,
    releaseYear: rawYear,
    genres,
    category: isMovie ? 'Anime Movies' : 'Anime Series',
    originalLanguage: 'ja',
    totalSeasons: 1,
    totalEpisodes: episodesCount,
    audioLanguages: ['Japanese', 'English', 'Hindi Dub'],
    type: isMovie ? 'Movie' : 'TV Series',
    status:
      options?.isAiring || row?.airing || row?.status === 'Currently Airing'
        ? 'Ongoing'
        : 'Completed',
    isFeatured: idx < 6,
    isPopular: true,
    isTrending: true,
    published: true,
    isAdminPost: true,
    tagline: isMovie ? 'Crunchyroll Anime Movie • MAL Verified' : 'Crunchyroll Anime • MAL Top Rated',
    trailerUrl: row?.trailer?.youtube_id
      ? `https://www.youtube.com/watch?v=${row.trailer.youtube_id}`
      : undefined,
    videoUrl: '',
    streamType: 'mp4',
    duration: normalizeDurationString(row?.duration) || (isMovie ? '1h 48m' : '24m'),
    createdAt: ts,
    updatedAt: ts,
  };

  (item as any).catalogBucket = isMovie ? 'anime_movie' : 'anime';
  (item as any).platformId = 'crunchyroll';
  (item as any).isJikanFeedItem = true;
  (item as any).isExpandedCatalog = true;
  (item as any).isPreCleanedSeed = true;
  (item as any).isAiringAnime = Boolean(options?.isAiring || row?.airing);
  return item;
}

function readJikanFeedSwr(): JikanTopAnimeFeed | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(JIKAN_FEED_SWR_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as JikanTopAnimeFeed;
    if (!parsed || typeof parsed !== 'object') return null;
    const updatedAt = Number(parsed.updatedAt) || 0;
    if (updatedAt > 0 && Date.now() - updatedAt > JIKAN_FEED_HARD_TTL_MS) {
      return null;
    }
    const topAnime = Array.isArray(parsed.topAnime) ? parsed.topAnime.filter((x) => x?.id && x?.posterUrl) : [];
    const airingAnime = Array.isArray(parsed.airingAnime) ? parsed.airingAnime.filter((x) => x?.id && x?.posterUrl) : [];
    const animeMovies = Array.isArray(parsed.animeMovies) ? parsed.animeMovies.filter((x) => x?.id && x?.posterUrl) : [];
    if (topAnime.length === 0 && airingAnime.length === 0 && animeMovies.length === 0) {
      return null;
    }
    return { topAnime, airingAnime, animeMovies, updatedAt };
  } catch {
    return null;
  }
}

function writeJikanFeedSwr(feed: JikanTopAnimeFeed): void {
  if (typeof window === 'undefined') return;
  try {
    const payload: JikanTopAnimeFeed = {
      topAnime: feed.topAnime.slice(0, 24),
      airingAnime: feed.airingAnime.slice(0, 20),
      animeMovies: feed.animeMovies.slice(0, 18),
      updatedAt: feed.updatedAt,
    };
    localStorage.setItem(JIKAN_FEED_SWR_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage quota errors
  }
}

export function getCachedJikanTopAnimeFeed(): JikanTopAnimeFeed {
  if (jikanFeedMemoryCache) return jikanFeedMemoryCache;
  const fromDisk = readJikanFeedSwr();
  if (fromDisk) {
    jikanFeedMemoryCache = fromDisk;
    return fromDisk;
  }
  return { topAnime: [], airingAnime: [], animeMovies: [], updatedAt: 0 };
}

export async function fetchJikanTopAnimeFeed(forceRefresh: boolean = false): Promise<JikanTopAnimeFeed> {
  const cached = getCachedJikanTopAnimeFeed();
  if (
    !forceRefresh &&
    cached.updatedAt > 0 &&
    Date.now() - cached.updatedAt < JIKAN_FEED_SOFT_TTL_MS &&
    cached.topAnime.length > 0
  ) {
    return cached;
  }

  if (jikanFeedInFlight) return jikanFeedInFlight;

  jikanFeedInFlight = (async (): Promise<JikanTopAnimeFeed> => {
    try {
      const topRes = await fetchJikanWithTimeout(
        'https://api.jikan.moe/v4/top/anime?filter=bypopularity&limit=24&sfw=true',
        5500
      );
      await new Promise((r) => setTimeout(r, 360));
      const airingRes = await fetchJikanWithTimeout(
        'https://api.jikan.moe/v4/seasons/now?limit=20&sfw=true',
        5500
      );
      await new Promise((r) => setTimeout(r, 360));
      const moviesRes = await fetchJikanWithTimeout(
        'https://api.jikan.moe/v4/top/anime?type=movie&filter=bypopularity&limit=18&sfw=true',
        5500
      );

      const parseList = async (
        res: Response | null,
        opts?: { isAiring?: boolean; forceMovie?: boolean }
      ): Promise<import('../types').Anime[]> => {
        if (!res || !res.ok) return [];
        try {
          const json = await res.json();
          const rows: any[] = Array.isArray(json?.data) ? json.data : [];
          const out: import('../types').Anime[] = [];
          const seenMal = new Set<number>();
          for (let i = 0; i < rows.length; i++) {
            const mapped = mapJikanRowToAnime(rows[i], i, opts);
            if (mapped && mapped.malId && !seenMal.has(mapped.malId)) {
              seenMal.add(mapped.malId);
              out.push(mapped);
            }
          }
          return out;
        } catch {
          return [];
        }
      };

      const [topAnime, airingAnime, animeMovies] = await Promise.all([
        parseList(topRes),
        parseList(airingRes, { isAiring: true }),
        parseList(moviesRes, { forceMovie: true }),
      ]);

      const nextFeed: JikanTopAnimeFeed = {
        topAnime: topAnime.length > 0 ? topAnime : cached.topAnime,
        airingAnime: airingAnime.length > 0 ? airingAnime : cached.airingAnime,
        animeMovies: animeMovies.length > 0 ? animeMovies : cached.animeMovies,
        updatedAt: Date.now(),
      };

      if (
        nextFeed.topAnime.length > 0 ||
        nextFeed.airingAnime.length > 0 ||
        nextFeed.animeMovies.length > 0
      ) {
        jikanFeedMemoryCache = nextFeed;
        writeJikanFeedSwr(nextFeed);
      }
      return nextFeed;
    } catch {
      return cached;
    } finally {
      jikanFeedInFlight = null;
    }
  })();

  return jikanFeedInFlight;
}

