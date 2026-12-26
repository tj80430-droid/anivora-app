export type MembershipTier = 'free' | 'plus' | 'pro';

export interface UserProfile {
  uid: string;
  email: string;
  username: string;
  avatar: string;
  avatarUrl?: string;
  avatarId?: string;
  role: 'user' | 'master_admin';
  membershipTier?: MembershipTier;
  membershipUpdatedAt?: number;
  createdAt: string;
  passVerifiedAt?: number;
  passExpiresAt?: number;
  profilePickerCompleted?: boolean;
}

export interface AdminRole {
  uid: string;
  email: string;
  role: 'master_admin';
  assignedAt: string;
}

export interface AuthorizedServer {
  id: string;
  name: string;
  url: string;
  streamType?: 'mp4' | 'hls';
  quality?: string;
  language?: string;
}

export interface Anime {
  id: string;
  title: string;
  originalTitle?: string;
  description: string;
  posterUrl: string;
  poster_path?: string;
  poster_url?: string;
  bannerUrl: string;
  rating: number;
  releaseYear: number;
  genres: string[];
  totalSeasons: number;
  totalEpisodes: number;
  isFeatured?: boolean;
  isTrending?: boolean;
  isPopular?: boolean;
  tagline?: string;
  audioLanguages?: string[]; // e.g. ['Japanese', 'Hindi Dub', 'English Sub', 'English Dub']
  type?: 'TV Series' | 'Movie' | 'OVA' | 'Special';
  status?: 'Ongoing' | 'Completed' | 'Upcoming';
  published?: boolean;
  trailerUrl?: string;
  videoUrl?: string;
  hindiStreamUrl?: string;
  primaryStreamUrl?: string;
  backupStreamUrls?: string[];
  streamType?: 'mp4' | 'hls' | 'embed';
  subtitleUrl?: string;
  servers?: AuthorizedServer[];
  duration?: string;
  tmdbId?: number;
  imdbId?: string;
  malId?: number;
  anilistId?: number;
  category?: string;
  originalLanguage?: string;
  director?: string;
  producer?: string;
  cast?: string[];
  createdAt?: string;
  updatedAt?: string;
  isAdminPost?: boolean;
  youtubePlaylistId?: string;
  youtubeVideoId?: string;
  durationSeconds?: number;
  channelTitle?: string;
  source?: string;
  aliasIds?: string[];
  streamUrl?: string;
  archiveId?: string;
  isDailyAutoMovie?: boolean;
  postedAt?: number;
  postedDate?: string;
  fileSizeBytes?: number;
}

export interface Episode {
  id: string;
  animeId: string;
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  duration: string;
  thumbnailUrl: string;
  videoUrl: string; // authorized video hosting or CDN stream (HLS / MP4 / Embed)
  hindiStreamUrl?: string;
  primaryStreamUrl?: string;
  backupStreamUrls?: string[];
  streamType?: 'mp4' | 'hls' | 'embed';
  subtitleUrl?: string;
  servers?: AuthorizedServer[];
  audioLanguage?: string; // e.g. 'Hindi Dub', 'Japanese', 'English Dub'
  quality?: '1080p' | '720p' | '480p' | '4K HDR' | 'Auto';
  published?: boolean;
  locked?: boolean;
  isLocked?: boolean;
  isPaid?: boolean;
  youtubeVideoId?: string;
}

export interface Movie {
  id: string;
  tmdbId?: number;
  title: string;
  originalTitle?: string;
  description: string;
  posterUrl: string;
  poster_path?: string;
  poster_url?: string;
  bannerUrl: string;
  backdropUrl?: string;
  backdrop_path?: string;
  rating: number;
  releaseYear: number;
  releaseDate?: string;
  duration: string;
  videoUrl?: string; // Authorized streaming URL (MP4 / HLS / Embed)
  hindiStreamUrl?: string;
  primaryStreamUrl?: string;
  backupStreamUrls?: string[];
  streamType?: 'mp4' | 'hls' | 'embed';
  trailerUrl?: string; // Official TMDB trailer
  subtitleUrl?: string;
  servers?: AuthorizedServer[];
  audioLanguages: string[];
  genres: string[];
  category?: string;
  originalLanguage?: string;
  isApproved?: boolean;
  published?: boolean;
  isTrending?: boolean;
  isPopular?: boolean;
  director?: string;
  producer?: string;
  cast?: string[];
  createdAt?: string;
  updatedAt?: string;
  isAdminPost?: boolean;
  isFeatured?: boolean;
  type?: string;
  status?: string;
}

export interface SyncHistory {
  id: string;
  timestamp: string;
  moviesFound: number;
  moviesImported: number;
  status: 'success' | 'error';
  error?: string;
  trigger: 'manual' | 'automatic';
}

export interface CategoryItem {
  id: string;
  name: string;
  slug: string;
  active?: boolean;
}

export interface BannerItem {
  id: string;
  animeId: string;
  title: string;
  description?: string;
  imageUrl: string;
  active: boolean;
  order: number;
}

export interface Watchlist {
  id?: string;
  userId: string;
  animeId: string;
  addedAt: string;
}

export interface WatchHistory {
  id?: string;
  userId: string;
  animeId: string;
  episodeId: string;
  progressSeconds: number;
  durationSeconds: number;
  updatedAt: string;
}

export interface NotificationItem {
  id: string;
  title: string;
  message: string;
  createdAt: string;
  target?: string;
}

export interface AppSettingItem {
  key: string;
  value: any;
}

export interface LiveChannel {
  id: string;
  name: string;
  category:
    | 'Kids/Cartoon'
    | 'Movies'
    | 'News'
    | 'Entertainment'
    | 'Sports'
    | 'Music'
    | 'Lifestyle'
    | 'Bangla Natok'
    | 'Bangla Serial'
    | 'Hindi Serial'
    | 'Hindi News'
    | 'Regional News'
    | 'Kids & Cartoons'
    | 'Anime & Movies'
    | 'World News'
    | 'Business News'
    | 'Tech News'
    | 'National News'
    | string;
  groupTitle?: string;
  logoUrl: string;
  streamUrl: string; // .m3u8 HLS, MP4 direct stream, or embed URL
  fallbackStreamUrls?: string[]; // Ordered active backup streams for automatic failover
  streamType?: 'hls' | 'mp4' | 'embed';
  language?: string;
  isLive?: boolean;
  viewerCount?: string;
  currentProgram?: string;
  sortOrder?: number;
}

export interface SupportTicket {
  id: string;
  userId: string;
  userEmail: string;
  message: string;
  aiReply?: string;
  status: 'open' | 'Pending Admin Review' | 'resolved' | 'dismissed';
  createdAt: string;
}

