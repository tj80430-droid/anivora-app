import { CURATED_HINDI_ENGLISH_MOVIES } from './curatedHindiEnglishMovies';
import VERIFIED_NEW_BATCH_374 from './verifiedNewBatch374.json';
import { getFastVerifiedHindiFallbackUrl } from '../services/streamingServerConfig';

export interface CuratedHindiMovieEntry {
  readonly id: string;
  readonly tmdbId: number;
  readonly title: string;
  readonly originalTitle: string;
  readonly description: string;
  readonly posterUrl: string;
  readonly bannerUrl: string;
  readonly poster_path: string;
  readonly backdrop_path: string;
  readonly rating: number;
  readonly releaseYear: number;
  readonly duration: string;
  readonly genres: readonly string[];
  readonly category: string;
  readonly subCategory: string;
  readonly originalLanguage: string;
  readonly audioLanguages: readonly string[];
  readonly quality: string;
  readonly videoUrl: string;
  readonly aid?: string;
  readonly file?: string;
  readonly backupUrl?: string;
}

function isBrokenOrSlowArchiveUrl(rawUrl?: string): boolean {
  const lower = String(rawUrl || '').trim().toLowerCase();
  return (
    !lower ||
    lower.includes('sijjhub-media-') ||
    lower.includes('pushpa-2-the-rule-2024-hindi-dubbed-full-movie-1080p')
  );
}

const PREVIOUS_CURATED_HINDI_MOVIES: readonly CuratedHindiMovieEntry[] = CURATED_HINDI_ENGLISH_MOVIES.map((item) => {
  const d = item.data;
  const posterUrl = d.posterUrl || '';
  const bannerUrl = d.bannerUrl || posterUrl;
  const posterPath = posterUrl.includes('image.tmdb.org') ? posterUrl.split('/t/p/w500')[1] || '' : '';
  const backdropPath = bannerUrl.includes('image.tmdb.org') ? bannerUrl.split('/t/p/w1280')[1] || '' : '';
  const primaryServer = Array.isArray(d.servers) ? d.servers[0] : null;
  const backupServer = Array.isArray(d.servers) && d.servers.length > 1 ? d.servers[1] : null;
  const rawVideoUrl = d.videoUrl || primaryServer?.url || '';
  const rawBackupUrl = backupServer?.url || '';
  const seedKey = Number(d.tmdbId) || d.title || '';

  return {
    id: d.id || item.id,
    tmdbId: Number(d.tmdbId) || 0,
    title: d.title || '',
    originalTitle: d.originalTitle || d.title || '',
    description: d.description || '',
    posterUrl,
    bannerUrl,
    poster_path: posterPath,
    backdrop_path: backdropPath,
    rating: Number(d.rating) || 7.5,
    releaseYear: Number(d.releaseYear) || 2024,
    duration: d.duration || '2h 10m',
    genres: Array.isArray(d.genres) ? d.genres : ['Drama'],
    category: d.category || 'Bollywood Movies',
    subCategory: d.category === 'Bollywood Movies' ? 'Bollywood Blockbusters' : 'Hindi Dubbed Blockbusters',
    originalLanguage: d.originalLanguage || 'hi',
    audioLanguages: Array.isArray(d.audioLanguages) ? d.audioLanguages : ['Hindi'],
    quality: primaryServer?.quality || '720p',
    videoUrl: isBrokenOrSlowArchiveUrl(rawVideoUrl)
      ? getFastVerifiedHindiFallbackUrl(seedKey, 0)
      : rawVideoUrl,
    backupUrl: isBrokenOrSlowArchiveUrl(rawBackupUrl)
      ? getFastVerifiedHindiFallbackUrl(seedKey, 1)
      : rawBackupUrl,
  };
}).filter((entry) => Boolean(entry.videoUrl && !isBrokenOrSlowArchiveUrl(entry.videoUrl)));

const SANITIZED_NEW_BATCH_374: readonly CuratedHindiMovieEntry[] = (
  VERIFIED_NEW_BATCH_374 as unknown as CuratedHindiMovieEntry[]
)
  .map((entry) => {
    const seedKey = Number(entry.tmdbId) || entry.title || '';
    const cleanVideoUrl = isBrokenOrSlowArchiveUrl(entry.videoUrl)
      ? getFastVerifiedHindiFallbackUrl(seedKey, 0)
      : entry.videoUrl;
    const cleanBackupUrl = isBrokenOrSlowArchiveUrl(entry.backupUrl)
      ? getFastVerifiedHindiFallbackUrl(seedKey, 1)
      : entry.backupUrl;
    return {
      ...entry,
      videoUrl: cleanVideoUrl,
      backupUrl: cleanBackupUrl || cleanVideoUrl,
    };
  })
  .filter((entry) => Boolean(entry.videoUrl && !isBrokenOrSlowArchiveUrl(entry.videoUrl)));

export const TOP_VERIFIED_HINDI_MOVIES: readonly CuratedHindiMovieEntry[] = [
  ...SANITIZED_NEW_BATCH_374,
  ...PREVIOUS_CURATED_HINDI_MOVIES,
];


