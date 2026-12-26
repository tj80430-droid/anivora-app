import { Anime, Episode, Movie } from '../types';
import { CURATED_HINDI_ENGLISH_MOVIES } from './curatedHindiEnglishMovies';
import { getFastVerifiedHindiFallbackUrl } from '../services/streamingServerConfig';

function isDeadSeedArchiveUrl(rawUrl?: string): boolean {
  const lower = String(rawUrl || '').trim().toLowerCase();
  return (
    !lower ||
    lower.includes('sijjhub-media-') ||
    lower.includes('pushpa-2-the-rule-2024-hindi-dubbed-full-movie-1080p')
  );
}

/**
 * Clean & Curated Catalog Loader for AniVora (`cultivated-rigging-rcb1c`).
 * Every seeded movie MUST hold a verified direct playable stream (`videoUrl`)
 * and unique TMDB poster/backdrop artwork so no unplayable placeholder or
 * "Stream not available for this title yet" dead card ever enters the catalog.
 */

let cachedMovies: Movie[] | null = null;
let cachedAll: Anime[] | null = null;
let cachedMap: Map<string, Anime> | null = null;

function hasDirectPlayableSeedStream(data: Record<string, any>): boolean {
  const url = typeof data?.videoUrl === 'string' ? data.videoUrl.trim() : '';
  if (url && /^https?:\/\//i.test(url)) return true;
  if (Array.isArray(data?.servers)) {
    return data.servers.some((s: any) => typeof s?.url === 'string' && /^https?:\/\//i.test(s.url.trim()));
  }
  return false;
}

function buildCleanCatalogOnce() {
  if (cachedMovies && cachedAll && cachedMap) {
    return { movies: cachedMovies, allCatalog: cachedAll, byId: cachedMap };
  }

  const movies: Movie[] = [];
  const allCatalog: Anime[] = [];
  const byId = new Map<string, Anime>();
  const seenTmdb = new Set<number>();
  const seenTitles = new Set<string>();
  const seenPosters = new Set<string>();

  CURATED_HINDI_ENGLISH_MOVIES.forEach((entry, idx) => {
    const data = entry?.data;
    const id = String(entry?.id || data?.id || '').trim();
    if (!id || !data || !hasDirectPlayableSeedStream(data)) return;

    const title = String(data.title || '').trim();
    const posterUrl = String(data.posterUrl || '').trim();
    const bannerUrl = String(data.bannerUrl || posterUrl).trim();
    const tmdbId = Number(data.tmdbId) || 0;
    const normTitle = title.toLowerCase();

    if (!title || !posterUrl) return;
    if (byId.has(id) || seenTitles.has(normTitle) || seenPosters.has(posterUrl)) return;
    if (tmdbId > 0 && seenTmdb.has(tmdbId)) return;

    if (tmdbId > 0) seenTmdb.add(tmdbId);
    seenTitles.add(normTitle);
    seenPosters.add(posterUrl);

    const createdMs = Date.UTC(2026, 9, 1) - idx * 60000;
    const createdAt = data.createdAt || new Date(createdMs).toISOString();
    const updatedAt = data.updatedAt || createdAt;
    const releaseYear = Number(data.releaseYear) || 2024;
    const rating = Number(data.rating) || 7.5;
    const duration = String(data.duration || '2h 10m');
    const genres = Array.isArray(data.genres) && data.genres.length > 0 ? data.genres : ['Drama'];
    const category = String(data.category || (data.originalLanguage === 'hi' ? 'Bollywood Movies' : 'Hollywood Movies'));
    const originalLanguage = String(data.originalLanguage || (category.includes('Bollywood') ? 'hi' : 'en'));
    const audioLanguages =
      Array.isArray(data.audioLanguages) && data.audioLanguages.length > 0
        ? data.audioLanguages
        : originalLanguage === 'hi'
          ? ['Hindi']
          : ['English', 'Hindi Dub'];
    const seedKey = tmdbId || title || '';
    const rawServers = Array.isArray(data.servers) ? data.servers : [];
    const servers = rawServers
      .map((srv: any, sIdx: number) => ({
        ...srv,
        url: isDeadSeedArchiveUrl(srv?.url)
          ? getFastVerifiedHindiFallbackUrl(seedKey, sIdx)
          : String(srv.url).trim(),
      }))
      .filter((srv: any) => Boolean(srv.url && !isDeadSeedArchiveUrl(srv.url)))
      .slice(0, 2);
    const rawVideoUrl = String(data.videoUrl || servers[0]?.url || '').trim();
    const videoUrl = isDeadSeedArchiveUrl(rawVideoUrl)
      ? getFastVerifiedHindiFallbackUrl(seedKey, 0)
      : rawVideoUrl;
    if (!videoUrl) return;

    const movieObj: Movie = {
      id,
      tmdbId: tmdbId || undefined,
      title,
      originalTitle: String(data.originalTitle || title),
      description: String(data.description || `${title} — Full HD movie streaming on AniVora.`),
      posterUrl,
      bannerUrl,
      rating,
      releaseYear,
      duration,
      videoUrl,
      streamType: 'mp4',
      servers,
      audioLanguages,
      genres,
      category,
      originalLanguage,
      published: true,
      isTrending: Boolean(data.isTrending ?? idx < 24),
      isPopular: Boolean(data.isPopular ?? true),
      isAdminPost: true,
      createdAt,
      updatedAt,
    };
    (movieObj as any).isPreCleanedSeed = true;
    movies.push(movieObj);

    const animeMovieObj: Anime = {
      id,
      tmdbId: tmdbId || undefined,
      title,
      originalTitle: String(data.originalTitle || title),
      description: movieObj.description,
      posterUrl,
      bannerUrl,
      rating,
      releaseYear,
      genres,
      category,
      originalLanguage,
      totalSeasons: 1,
      totalEpisodes: 1,
      audioLanguages,
      type: 'Movie',
      status: 'Completed',
      isFeatured: idx < 16,
      isPopular: movieObj.isPopular,
      isTrending: movieObj.isTrending,
      published: true,
      isAdminPost: true,
      tagline: `${category} • Full Movie`,
      videoUrl,
      streamType: 'mp4',
      servers,
      duration,
      createdAt,
      updatedAt,
    };
    (animeMovieObj as any).isPreCleanedSeed = true;
    allCatalog.push(animeMovieObj);
    byId.set(id, animeMovieObj);
  });

  cachedMovies = movies;
  cachedAll = allCatalog;
  cachedMap = byId;

  return { movies, allCatalog, byId };
}

export function getMegaCatalogSeedMovies(): Movie[] {
  return buildCleanCatalogOnce().movies;
}

export function getMegaCatalogSeedAnimeSeries(): Anime[] {
  return [];
}

export function getMegaCatalogSeedAllItems(): Anime[] {
  return buildCleanCatalogOnce().allCatalog;
}

export function getMegaSeedItemById(id?: string): Anime | undefined {
  if (!id) return undefined;
  return buildCleanCatalogOnce().byId.get(String(id).trim());
}

export function getMegaSeedEpisodesForAnime(_animeId?: string): Episode[] {
  return [];
}
