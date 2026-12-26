import { isValidJsonResponse, resolveBackendApiUrl } from '../utils/apiBaseUrl';

/**
 * No-op: discontinued Render storage hosts are no longer pinged on startup.
 */
export function prewarmExternalStreamBackend(_force = false): void {
  // Discontinued Render hosts removed; active streams resolve directly from Firestore & authorized catalogs.
}

export interface ExternalStreamResult {
  success: boolean;
  videoUrl?: string;
  fallbackUrl1?: string;
  fallbackUrl2?: string;
  fallbackUrl3?: string;
  streamType?: 'mp4' | 'hls' | 'embed';
  source?: string;
  title?: string;
  error?: string;
}

export interface ExternalSearchItem {
  id: string;
  tmdbId?: number;
  title: string;
  posterUrl: string;
  bannerUrl?: string;
  releaseYear: number;
  rating: number;
  category: string;
  type: 'Movie' | 'TV Series';
  overview: string;
  videoUrl?: string;
  fallbackUrl1?: string;
  fallbackUrl2?: string;
}

/**
 * External stream fallback resolver (never calls deprecated Render backend host).
 */
export async function fetchExternalMovieStream(
  title: string,
  _year?: string | number,
  _tmdbId?: number,
  _mediaType: string = 'Movie',
  _seasonNumber: number = 1,
  _episodeNumber: number = 1
): Promise<ExternalStreamResult> {
  const cleanTitle = title?.trim() || 'Movie';
  return {
    success: false,
    title: cleanTitle,
    error: 'Use direct storage or multi-provider resolver',
  };
}

export async function searchExternalMediaCatalog(query: string): Promise<ExternalSearchItem[]> {
  if (!query || typeof query !== 'string' || !query.trim()) {
    return [];
  }

  const cleanQuery = query.trim();

  try {
    const fallbackRes = await fetch(
      resolveBackendApiUrl(`/api/tmdb/search?query=${encodeURIComponent(cleanQuery)}`)
    );
    if (isValidJsonResponse(fallbackRes)) {
      const data = await fallbackRes.json();
      if (data && Array.isArray(data.results)) {
        return data.results.map((item: any) => {
          const isSeries = item.media_type === 'tv';
          const tmdbId = Number(item.id) || undefined;
          return {
            id: `ext-${item.id}`,
            tmdbId,
            title: item.title || item.name || cleanQuery,
            posterUrl: item.poster_path ? `https://image.tmdb.org/t/p/w500${item.poster_path}` : '',
            bannerUrl: item.backdrop_path ? `https://image.tmdb.org/t/p/w1280${item.backdrop_path}` : '',
            releaseYear: Number((item.release_date || item.first_air_date || '2025').split('-')[0]) || 2025,
            rating: item.vote_average ? Number((item.vote_average / 2).toFixed(1)) : 4.8,
            category: isSeries ? 'TV Series' : 'Hollywood Movies',
            type: isSeries ? 'TV Series' : 'Movie',
            overview: item.overview || 'AniVora search result.',
            videoUrl: '',
          };
        });
      }
    }
  } catch {
    // ignore
  }
  return [];
}

export function resolveEmbedStreamUrl(
  _tmdbId?: number,
  _mediaType: 'Movie' | 'TV Series' | string = 'Movie',
  _seasonNumber: number = 1,
  _episodeNumber: number = 1
): string {
  return '';
}
