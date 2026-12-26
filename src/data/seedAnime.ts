import { Anime, Episode } from '../types';
import { buildBiggBossSeasonEpisodes, isBiggBossItem } from './biggBossCatalog';
import { getMegaCatalogSeedAllItems } from './megaCatalogSeed';

export const SEED_ANIME: Anime[] = getMegaCatalogSeedAllItems();

export const getSeedEpisodes = (animeId: string): Episode[] => {
  if (isBiggBossItem(animeId)) {
    return buildBiggBossSeasonEpisodes(18);
  }
  return [];
};


