// ==========================================================
// MODULAR MULTI-EXTRACTOR & SMART AUTO-SERVER TYPES
// ==========================================================

export type ProviderKind =
  | 'direct-storage'
  | 'archive-org'
  | 'custom-http'
  | 'metadata-discovery';

export type StreamPlayerMode = 'native';

export type StreamFormat = 'mp4' | 'hls' | 'dash';

export interface ProviderErrorEntry {
  at: string;
  reason: string;
  url?: string;
}

export interface ProviderHealthStats {
  successCount: number;
  failureCount: number;
  avgResponseMs: number;
  lastCheckedAt?: string;
  lastSuccessAt?: string;
  lastError?: string;
  recentErrors: ProviderErrorEntry[];
}

export interface StreamProviderConfig {
  id: string;
  name: string;
  kind: ProviderKind;
  enabled: boolean;
  priority: number; // Lower number = higher priority (1 is highest)
  timeoutMs: number;
  baseUrl: string;
  streamUrlTemplate?: string;
  playerMode: StreamPlayerMode;
  supportsMovies: boolean;
  supportsSeries: boolean;
  supportsAnime: boolean;
  supportsLiveTv: boolean;
  description?: string;
  updatedAt: string;
  updatedBy?: string;
  stats: ProviderHealthStats;
}

export interface StreamResolutionRequest {
  animeId: string;
  title: string;
  releaseYear?: number;
  mediaType: 'movie' | 'tv' | 'anime';
  seasonNumber?: number;
  episodeNumber?: number;
  tmdbId?: number;
  imdbId?: string;
  malId?: number;
  anilistId?: number;
  // Already configured direct URLs / server entries on the item or episode
  configuredUrls?: Array<{
    name?: string;
    url: string;
    quality?: string;
    language?: string;
    streamType?: string;
  }>;
  allowWebFallback?: boolean;
  forceRefresh?: boolean;
  signal?: AbortSignal;
}

export interface ResolvedStreamCandidate {
  id: string;
  providerId: string;
  providerName: string;
  providerKind: ProviderKind;
  url: string;
  format: StreamFormat;
  playerMode: StreamPlayerMode;
  quality: string; // e.g., 'Auto', '4K', '1080p', '720p', '480p'
  language: string; // e.g., 'Multi Audio', 'Hindi Dub', 'Japanese', 'English'
  subtitleUrl?: string;
  latencyMs: number;
  priority: number;
  score: number;
  isFallbackEmbed: boolean;
  isVerifiedHistory?: boolean;
  status: 'ready' | 'active' | 'failed';
}

export interface StreamResolutionResult {
  contentKey: string;
  candidates: ResolvedStreamCandidate[];
  tmdbId?: number;
  imdbId?: string;
  resolvedAt: number;
  fromCache: boolean;
}

export interface ProviderConnectivityTestResult {
  providerId: string;
  ok: boolean;
  latencyMs: number;
  statusCode?: number;
  message: string;
  checkedAt: string;
}
