import { Anime, Episode } from '../types';

const FASTAPI_BASE_URL_KEY = 'anivora_fastapi_base_url';

export function getFastApiBaseUrl(): string {
  if (typeof window === 'undefined') return 'https://api.anivora.stream';
  const custom = localStorage.getItem(FASTAPI_BASE_URL_KEY);
  return custom ? custom.trim() : 'https://api.anivora.stream';
}

export function setFastApiBaseUrl(url: string): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(FASTAPI_BASE_URL_KEY, url.trim());
}

export interface FastApiCatalogResponse {
  success: boolean;
  movies?: Anime[];
  hollywood?: Anime[];
  bollywood?: Anime[];
  anime?: Anime[];
  trending?: Anime[];
  error?: string;
}

export interface FastApiDetailResponse {
  success: boolean;
  movie?: Anime;
  error?: string;
}

export interface FastApiEpisodesResponse {
  success: boolean;
  episodes?: Episode[];
  error?: string;
}

/**
 * Helper to perform fetch with timeout, retry, and graceful fallback.
 */
async function fetchWithRetry<T>(endpoint: string, options?: RequestInit, retries: number = 2): Promise<T | null> {
  const baseUrl = getFastApiBaseUrl();
  const url = `${baseUrl}${endpoint}`;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 6000);

      const res = await fetch(url, {
        ...options,
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(options?.headers || {}),
        },
      });

      clearTimeout(timeoutId);

      if (res.ok) {
        const data = await res.json();
        return data as T;
      }
    } catch (err) {
      if (attempt === retries) {
        console.warn(`[FastAPI Service] Failed to fetch ${endpoint} after ${retries} retries:`, err);
      }
    }
  }
  return null;
}

/**
 * 1. Load Homepage Catalog from /home
 */
export async function fetchFastApiHome(): Promise<FastApiCatalogResponse | null> {
  return fetchWithRetry<FastApiCatalogResponse>('/home');
}

/**
 * 2. Load Movie Catalog from /movies
 */
export async function fetchFastApiMovies(): Promise<FastApiCatalogResponse | null> {
  return fetchWithRetry<FastApiCatalogResponse>('/movies');
}

/**
 * 3. Load TV Series from /tv-series
 */
export async function fetchFastApiTvSeries(): Promise<FastApiCatalogResponse | null> {
  return fetchWithRetry<FastApiCatalogResponse>('/tv-series');
}

/**
 * 4. Search Catalog from /search?q={query}
 */
export async function searchFastApiCatalog(query: string): Promise<Anime[]> {
  if (!query || !query.trim()) return [];
  const res = await fetchWithRetry<{ success: boolean; results?: Anime[]; movies?: Anime[] }>(
    `/search?q=${encodeURIComponent(query.trim())}`
  );
  if (res && res.success) {
    return res.results || res.movies || [];
  }
  return [];
}

/**
 * 5. Get Movie Details from /detail/{id}
 */
export async function fetchFastApiMovieDetails(id: string | number): Promise<Anime | null> {
  const res = await fetchWithRetry<FastApiDetailResponse>(`/detail/${id}`);
  if (res && res.success && res.movie) {
    return res.movie;
  }
  return null;
}

/**
 * 6. Get Episodes from /episodes/{id}
 */
export async function fetchFastApiEpisodes(id: string | number): Promise<Episode[]> {
  const res = await fetchWithRetry<FastApiEpisodesResponse>(`/episodes/${id}`);
  if (res && res.success && Array.isArray(res.episodes)) {
    return res.episodes;
  }
  return [];
}
