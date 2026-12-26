import { Anime, AuthorizedServer, Episode } from '../types';
import biggBossBannerImg from '../assets/images/bigg_boss_hero_banner_1794908674428.jpg';
import biggBossPosterImg from '../assets/images/bigg_boss_poster_art_1794908673368.jpg';

export const BIGG_BOSS_CANONICAL_ID = 'bigg-boss-salman-khan';
export const BIGG_BOSS_TMDB_ID = 15065; // Official TMDB TV ID for Bigg Boss (Hindi - India)

export const BIGG_BOSS_BANNER_IMAGE = biggBossBannerImg;
export const BIGG_BOSS_POSTER_IMAGE = biggBossPosterImg;

/**
 * Detects ANY Bigg Boss show (for Home Bigg Boss tab, badges & Search discovery).
 */
export function isBiggBossCatalogShow(input: any): boolean {
  if (!input) return false;
  if (typeof input === 'string') {
    const s = input.toLowerCase().trim();
    return (
      s === BIGG_BOSS_CANONICAL_ID ||
      s.includes('bigg-boss') ||
      s.includes('biggboss') ||
      /\bbigg?\s*boss\b/i.test(s)
    );
  }
  const idStr = String(input.id || input.animeId || '').toLowerCase().trim();
  const titleStr = String(input.title || input.originalTitle || '').toLowerCase().trim();
  const catStr = String(input.category || '').toLowerCase().trim();
  const tmdbId = Number(input.tmdbId || 0);

  if (
    Boolean((input as any).isBiggBossShow) ||
    idStr === BIGG_BOSS_CANONICAL_ID ||
    idStr.startsWith('bigg-boss') ||
    idStr.includes('biggboss')
  ) {
    return true;
  }
  if (tmdbId === BIGG_BOSS_TMDB_ID) {
    return true;
  }
  if (catStr === 'bigg boss' || catStr.includes('bigg boss')) {
    return true;
  }
  if (/\bbigg?\s*boss\b/i.test(titleStr)) {
    return true;
  }
  return false;
}

/**
 * Strictly checks whether an item is the legacy Admin-stream-only Bigg Boss record.
 * TMDB-verified Bigg Boss catalog shows (with `isTmdbAutoCatalog: true`) return false here
 * so they route smoothly through the existing untouched server setup with full TMDB seasons & episodes.
 */
export function isBiggBossItem(input: any): boolean {
  if (!input) return false;
  if (typeof input === 'object' && Boolean((input as any).isTmdbAutoCatalog)) {
    return false;
  }
  return isBiggBossCatalogShow(input);
}

export interface BiggBossEpisodeBlueprint {
  episodeNumber: number;
  title: string;
  subtitle: string;
  duration: string;
  youtubeQuery: string;
  servers: AuthorizedServer[];
  videoUrl: string;
}

const BIGG_BOSS_CURATED_EPISODE_BLUEPRINTS: Array<{
  episodeNumber: number;
  title: string;
  subtitle: string;
  duration: string;
}> = [
  {
    episodeNumber: 1,
    title: 'Grand Premiere Night with Salman Khan',
    subtitle: 'Salman Khan welcomes the 18 housemates into the Bigg Boss house with high-voltage twists.',
    duration: '1h 45m',
  },
  {
    episodeNumber: 2,
    title: 'Day 1: First Nominations & Ration Clash',
    subtitle: 'Bigg Boss announces the first nomination task as tempers flare over house duties and ration.',
    duration: '1h 12m',
  },
  {
    episodeNumber: 3,
    title: 'Time God Task & Mind Games',
    subtitle: 'Housemates compete in the ultimate Time God challenge to seize immunity and special powers.',
    duration: '1h 08m',
  },
  {
    episodeNumber: 4,
    title: 'Midnight Showdown in the Living Area',
    subtitle: 'Alliances fracture after a secret confession room twist shakes the entire Bigg Boss house.',
    duration: '1h 05m',
  },
  {
    episodeNumber: 5,
    title: 'Shukravaar Ka Vaar — Salman Khan Takes Class',
    subtitle: 'Salman Khan confronts the housemates over fake alliances and rule violations.',
    duration: '1h 28m',
  },
  {
    episodeNumber: 6,
    title: 'Shanivaar Ka Vaar & Shocking Eviction',
    subtitle: 'Salman Khan hosts special celebrity guests before announcing the first weekend elimination.',
    duration: '1h 32m',
  },
  {
    episodeNumber: 7,
    title: 'Wildcard Entry & Captaincy Battle',
    subtitle: 'Two fiery wildcard contestants enter the house and challenge the reigning Captain.',
    duration: '1h 15m',
  },
  {
    episodeNumber: 8,
    title: 'Torture Task: Endurance Limit',
    subtitle: 'Two rival teams face off in the classic Bigg Boss endurance task to save their friends.',
    duration: '1h 10m',
  },
  {
    episodeNumber: 9,
    title: 'Family Week Emotional Reunion',
    subtitle: 'Bigg Boss freezes the housemates as family members enter the house after months apart.',
    duration: '1h 24m',
  },
  {
    episodeNumber: 10,
    title: 'Media Press Conference Special',
    subtitle: 'Top finalists face tough questions from national entertainment journalists inside the house.',
    duration: '1h 18m',
  },
  {
    episodeNumber: 11,
    title: 'Ticket To Finale — Ultimate Showdown',
    subtitle: 'Salman Khan raises the stakes as housemates battle for the direct Ticket to Finale.',
    duration: '1h 20m',
  },
  {
    episodeNumber: 12,
    title: 'Grand Finale Night with Salman Khan',
    subtitle: 'Salman Khan crowns the season winner in a star-studded Bigg Boss Grand Finale.',
    duration: '2h 15m',
  },
];

export const OFFICIAL_BIGG_BOSS_SHOW: Anime = {
  id: BIGG_BOSS_CANONICAL_ID,
  tmdbId: BIGG_BOSS_TMDB_ID,
  title: 'Bigg Boss (Salman Khan)',
  originalTitle: 'Bigg Boss India • Hosted by Salman Khan',
  description:
    'Hosted by megastar Salman Khan, India’s biggest reality television phenomenon locks celebrity contestants inside the iconic Bigg Boss house under 24x7 camera surveillance. Experience high-voltage tasks, mind games, emotional bonds, and Salman Khan’s blockbuster Weekend Ka Vaar showdowns.',
  posterUrl: BIGG_BOSS_POSTER_IMAGE,
  bannerUrl: BIGG_BOSS_BANNER_IMAGE,
  rating: 4.9,
  releaseYear: 2025,
  type: 'TV Series',
  category: 'Bigg Boss',
  originalLanguage: 'hi',
  genres: ['Reality TV', 'Bigg Boss', 'Salman Khan', 'Indian Television'],
  audioLanguages: ['Hindi'],
  totalSeasons: 18,
  totalEpisodes: 12,
  duration: '18 Seasons • Full Episodes',
  status: 'Ongoing',
  director: 'Salman Khan (Host) • Endemol Shine India',
  cast: [
    'Salman Khan',
    'Karan Veer Mehra',
    'Vivian Dsena',
    'Rajat Dalal',
    'Avinash Mishra',
    'Chum Darang',
    'Eisha Singh',
    'Shilpa Shirodkar',
  ],
  videoUrl: '',
  streamType: 'hls',
  servers: [],
  isFeatured: true,
  isTrending: true,
  isPopular: true,
  published: true,
  isAdminPost: true,
  createdAt: '2026-11-17T09:00:00.000Z',
  updatedAt: '2026-11-17T10:54:00.000Z',
};

/**
 * Returns the canonical Bigg Boss show merged with any custom Admin overrides from the catalog.
 */
export function resolveCanonicalBiggBossShow(catalogList?: Anime[]): Anime {
  if (!Array.isArray(catalogList) || catalogList.length === 0) {
    return OFFICIAL_BIGG_BOSS_SHOW;
  }
  const adminMatch = catalogList.find((item) => item && isBiggBossItem(item));
  if (!adminMatch) {
    return OFFICIAL_BIGG_BOSS_SHOW;
  }

  const mergedServers = Array.isArray(adminMatch.servers)
    ? adminMatch.servers.filter((s) => s && typeof s.url === 'string' && s.url.trim().length > 0)
    : [];

  return {
    ...OFFICIAL_BIGG_BOSS_SHOW,
    ...adminMatch,
    id: adminMatch.id || BIGG_BOSS_CANONICAL_ID,
    tmdbId: adminMatch.tmdbId || BIGG_BOSS_TMDB_ID,
    title: adminMatch.title || OFFICIAL_BIGG_BOSS_SHOW.title,
    category: 'Bigg Boss',
    type: 'TV Series',
    posterUrl: adminMatch.posterUrl || BIGG_BOSS_POSTER_IMAGE,
    bannerUrl: adminMatch.bannerUrl || BIGG_BOSS_BANNER_IMAGE,
    totalSeasons: Math.max(18, Number(adminMatch.totalSeasons) || 18),
    totalEpisodes: Math.max(12, Number(adminMatch.totalEpisodes) || 12),
    servers: mergedServers,
    isFeatured: true,
    isAdminPost: true,
    published: true,
    videoUrl:
      adminMatch.videoUrl && adminMatch.videoUrl.trim()
        ? adminMatch.videoUrl.trim()
        : mergedServers[0]?.url || '',
  };
}

/**
 * Builds the strictly isolated episode list for Bigg Boss for a given season,
 * merging any Admin-saved Firestore episodes and real stream URLs (never dummy/test/random YouTube videos).
 */
export function buildBiggBossSeasonEpisodes(
  seasonNumber: number = 18,
  savedEpisodes?: Episode[],
  parentShow?: Anime
): Episode[] {
  const sNum = Math.max(1, Number(seasonNumber) || 18);
  const showId = parentShow?.id || BIGG_BOSS_CANONICAL_ID;
  const showServers = Array.isArray(parentShow?.servers)
    ? parentShow!.servers.filter((s) => s && typeof s.url === 'string' && s.url.trim().length > 0)
    : [];

  const validSaved = Array.isArray(savedEpisodes)
    ? savedEpisodes.filter(
        (ep) =>
          ep &&
          (String(ep.animeId || '').trim() === showId || isBiggBossItem(ep.animeId || ep.title))
      )
    : [];

  const result: Episode[] = BIGG_BOSS_CURATED_EPISODE_BLUEPRINTS.map((bp, idx) => {
    const epNum = bp.episodeNumber;
    const matchedSaved = validSaved.find(
      (s) =>
        Number(s.episodeNumber) === epNum &&
        (Number(s.seasonNumber) === sNum || (!s.seasonNumber && sNum === 18) || (!s.seasonNumber && sNum === 1))
    );

    const epServers: AuthorizedServer[] =
      matchedSaved?.servers && matchedSaved.servers.length > 0
        ? matchedSaved.servers.filter((s) => s && typeof s.url === 'string' && s.url.trim().length > 0)
        : showServers.length > 0
          ? showServers
          : [];

    const primaryUrl =
      (matchedSaved?.videoUrl && matchedSaved.videoUrl.trim()) ||
      (parentShow?.videoUrl ? parentShow.videoUrl.trim() : '') ||
      epServers[0]?.url ||
      '';

    const inferredType: 'mp4' | 'hls' | 'embed' =
      matchedSaved?.streamType ||
      (primaryUrl.toLowerCase().includes('.m3u8')
        ? 'hls'
        : primaryUrl.toLowerCase().includes('youtube.com') || primaryUrl.toLowerCase().includes('youtu.be')
          ? 'embed'
          : 'mp4');

    return {
      id: matchedSaved?.id || `${showId}-s${sNum}e${epNum}`,
      animeId: showId,
      seasonNumber: sNum,
      episodeNumber: epNum,
      title: matchedSaved?.title || `Bigg Boss S${sNum} E${epNum}: ${bp.title}`,
      duration: matchedSaved?.duration || bp.duration,
      thumbnailUrl:
        matchedSaved?.thumbnailUrl ||
        (idx % 2 === 0 ? BIGG_BOSS_BANNER_IMAGE : BIGG_BOSS_POSTER_IMAGE),
      videoUrl: primaryUrl,
      streamType: inferredType,
      servers: epServers.length > 0 ? epServers : undefined,
      subtitleUrl: matchedSaved?.subtitleUrl || parentShow?.subtitleUrl,
      audioLanguage: 'Hindi',
      quality: '1080p',
      published: true,
    };
  });

  // Append any additional Admin-saved episodes beyond episode 12 for this season
  const coveredNums = new Set(result.map((r) => Number(r.episodeNumber)));
  for (const extra of validSaved) {
    const extraSeason = Number(extra.seasonNumber) || sNum;
    const extraEpNum = Number(extra.episodeNumber) || 0;
    if (extraSeason === sNum && extraEpNum > 0 && !coveredNums.has(extraEpNum)) {
      coveredNums.add(extraEpNum);
      result.push({
        ...extra,
        id: extra.id || `${showId}-s${sNum}e${extraEpNum}`,
        animeId: showId,
        seasonNumber: sNum,
        episodeNumber: extraEpNum,
        thumbnailUrl: extra.thumbnailUrl || BIGG_BOSS_BANNER_IMAGE,
        servers:
          extra.servers && extra.servers.length > 0
            ? extra.servers
            : showServers.length > 0
              ? showServers
              : undefined,
      });
    }
  }

  return result.sort((a, b) => a.episodeNumber - b.episodeNumber);
}
