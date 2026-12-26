import React from 'react';

export type PlatformHeroVariant =
  | 'netflix-poster'
  | 'prime-carousel'
  | 'hotstar-spotlight'
  | 'sonyliv-showcase'
  | 'zee5-velvet'
  | 'crunchyroll-anime';

export interface PlatformVisualTheme {
  id: string;
  canvasBg: string;
  topGlowGradient: string;
  headerBgGradient: string;
  headerBarClass: string;
  heroVariant: PlatformHeroVariant;
  heroRadiusClass: string;
  accentHex: string;
  secondaryHex: string;
  progressBarClass: string;
  primaryCtaClass: string;
  secondaryCtaClass: string;
  tabRadiusClass: string;
  activeTabClass: string;
  inactiveTabClass: string;
  cardBorderHoverClass: string;
  cardRadiusClass: string;
  rankNumberStyle: React.CSSProperties;
  top10Heading: string;
  trendingHeading: string;
  seriesHeading: string;
  moviesHeading: string;
  animeHeading: string;
  wideRailHeading: string;
  useWideSeriesRail: boolean;
  useWideFeaturedRail: boolean;
  kickerLabel: string;
  subtitleText: string;
}

export const PLATFORM_VISUAL_THEMES: Record<string, PlatformVisualTheme> = {
  netflix: {
    id: 'netflix',
    canvasBg: '#0A0A0C',
    topGlowGradient:
      'radial-gradient(ellipse 96% 42% at 50% -4%, rgba(229, 9, 20, 0.24) 0%, rgba(120, 8, 14, 0.10) 44%, rgba(10, 10, 12, 0) 78%)',
    headerBgGradient:
      'linear-gradient(180deg, rgba(10, 10, 12, 0.96) 0%, rgba(10, 10, 12, 0.88) 78%, rgba(10, 10, 12, 0) 100%)',
    headerBarClass: 'bg-[#0A0A0C]/92 border-b border-white/[0.08]',
    heroVariant: 'netflix-poster',
    heroRadiusClass: 'rounded-[18px]',
    accentHex: '#E50914',
    secondaryHex: '#B20710',
    progressBarClass: 'bg-[#E50914]',
    primaryCtaClass:
      'bg-white text-[#0A0A0C] hover:bg-neutral-100 font-extrabold shadow-[0_8px_22px_-6px_rgba(255,255,255,0.38)]',
    secondaryCtaClass:
      'bg-white/[0.16] hover:bg-white/[0.24] text-white font-semibold backdrop-blur-md',
    tabRadiusClass: 'rounded-full',
    activeTabClass:
      'bg-white text-[#0A0A0C] border-white font-bold',
    inactiveTabClass:
      'bg-transparent text-neutral-300 border-white/[0.24] hover:border-white/55 hover:text-white font-medium',
    cardBorderHoverClass: 'group-hover:border-[#E50914]/65',
    cardRadiusClass: 'rounded-[8px]',
    rankNumberStyle: {
      color: '#0A0A0C',
      WebkitTextStroke: '2px rgba(255, 255, 255, 0.85)',
      textShadow: '0 6px 18px rgba(0, 0, 0, 0.9)',
    },
    top10Heading: 'Top 10 on Netflix Today',
    trendingHeading: 'Trending Now',
    seriesHeading: 'Binge-Worthy TV Shows',
    moviesHeading: 'Popular Movies on Netflix',
    animeHeading: 'Anime on Netflix',
    wideRailHeading: 'Only on Netflix',
    useWideSeriesRail: false,
    useWideFeaturedRail: false,
    kickerLabel: 'N FEATURED',
    subtitleText: 'Originals · Series · Films',
  },

  prime: {
    id: 'prime',
    canvasBg: '#0F171E',
    topGlowGradient:
      'radial-gradient(ellipse 92% 45% at 50% -6%, rgba(0, 168, 225, 0.22) 0%, rgba(15, 42, 74, 0.22) 48%, rgba(15, 23, 30, 0) 80%)',
    headerBgGradient:
      'linear-gradient(180deg, rgba(15, 23, 30, 0.98) 0%, rgba(15, 23, 30, 0.90) 78%, rgba(15, 23, 30, 0) 100%)',
    headerBarClass: 'bg-[#0F171E]/95 border-b border-[#00A8E1]/[0.18]',
    heroVariant: 'prime-carousel',
    heroRadiusClass: 'rounded-[16px]',
    accentHex: '#00A8E1',
    secondaryHex: '#1A98FF',
    progressBarClass: 'bg-[#00A8E1]',
    primaryCtaClass:
      'bg-white text-[#0F171E] hover:bg-[#E8F6FC] font-extrabold shadow-[0_8px_22px_-6px_rgba(0,168,225,0.42)]',
    secondaryCtaClass:
      'bg-[#1B2B3A]/85 hover:bg-[#23374A] text-white font-semibold backdrop-blur-md',
    tabRadiusClass: 'rounded-full',
    activeTabClass:
      'bg-[#00A8E1] text-[#08131B] border-[#00A8E1] font-bold shadow-[0_4px_14px_rgba(0,168,225,0.34)]',
    inactiveTabClass:
      'bg-[#192634]/85 text-[#B9D2E6] border-white/[0.1] hover:border-[#00A8E1]/45 hover:text-white font-semibold',
    cardBorderHoverClass: 'group-hover:border-[#00A8E1]/70',
    cardRadiusClass: 'rounded-[10px]',
    rankNumberStyle: {
      color: '#00A8E1',
      WebkitTextStroke: '1px rgba(255, 255, 255, 0.22)',
      textShadow: '0 8px 20px rgba(0, 168, 225, 0.28)',
    },
    top10Heading: 'Top 10 in India',
    trendingHeading: 'Recommended Movies & Shows',
    seriesHeading: 'Amazon-Style Series & Originals',
    moviesHeading: 'Top Movies on Prime',
    animeHeading: 'Anime on Prime Video',
    wideRailHeading: 'Featured in HD',
    useWideSeriesRail: true,
    useWideFeaturedRail: true,
    kickerLabel: 'Included with Prime',
    subtitleText: 'Movies · TV Shows · Originals',
  },

  hotstar: {
    id: 'hotstar',
    canvasBg: '#0B1020',
    topGlowGradient:
      'radial-gradient(ellipse 90% 48% at 25% -5%, rgba(37, 99, 235, 0.28) 0%, rgba(219, 39, 119, 0.16) 46%, rgba(11, 16, 32, 0) 80%)',
    headerBgGradient:
      'linear-gradient(180deg, rgba(11, 16, 32, 0.96) 0%, rgba(11, 16, 32, 0.88) 78%, rgba(11, 16, 32, 0) 100%)',
    headerBarClass: 'bg-[#0B1020]/94 border-b border-blue-400/[0.15]',
    heroVariant: 'hotstar-spotlight',
    heroRadiusClass: 'rounded-[20px]',
    accentHex: '#3B82F6',
    secondaryHex: '#EC4899',
    progressBarClass: 'bg-gradient-to-r from-[#2563EB] to-[#EC4899]',
    primaryCtaClass:
      'bg-gradient-to-r from-[#2563EB] via-[#5B52F0] to-[#DB2777] text-white hover:brightness-110 font-bold shadow-[0_10px_26px_-6px_rgba(91,82,240,0.62)]',
    secondaryCtaClass:
      'bg-white/[0.14] hover:bg-white/[0.22] text-white font-semibold backdrop-blur-md',
    tabRadiusClass: 'rounded-full',
    activeTabClass:
      'bg-gradient-to-r from-[#2563EB] to-[#DB2777] text-white border-transparent font-bold shadow-[0_6px_16px_rgba(91,82,240,0.40)]',
    inactiveTabClass:
      'bg-[#151D38]/90 text-blue-100/80 border-white/[0.1] hover:border-blue-400/40 hover:text-white font-semibold',
    cardBorderHoverClass: 'group-hover:border-blue-400/65',
    cardRadiusClass: 'rounded-[12px]',
    rankNumberStyle: {
      background: 'linear-gradient(180deg, #60A5FA 0%, #EC4899 100%)',
      WebkitBackgroundClip: 'text',
      WebkitTextFillColor: 'transparent',
      filter: 'drop-shadow(0 6px 14px rgba(0, 0, 0, 0.8))',
    },
    top10Heading: 'Top 10 in India Today',
    trendingHeading: 'Latest Releases',
    seriesHeading: 'Hotstar Specials & Shows',
    moviesHeading: 'Blockbuster Movies',
    animeHeading: 'Anime & Kids Favorites',
    wideRailHeading: 'Specials Showcase',
    useWideSeriesRail: true,
    useWideFeaturedRail: false,
    kickerLabel: 'JioHotstar Special',
    subtitleText: 'Specials · Movies · Shows',
  },

  sonyliv: {
    id: 'sonyliv',
    canvasBg: '#09090D',
    topGlowGradient:
      'radial-gradient(ellipse 92% 46% at 50% -4%, rgba(245, 180, 39, 0.22) 0%, rgba(139, 92, 246, 0.13) 48%, rgba(9, 9, 13, 0) 80%)',
    headerBgGradient:
      'linear-gradient(180deg, rgba(9, 9, 13, 0.96) 0%, rgba(9, 9, 13, 0.88) 78%, rgba(9, 9, 13, 0) 100%)',
    headerBarClass: 'bg-[#09090D]/95 border-b border-amber-400/[0.16]',
    heroVariant: 'sonyliv-showcase',
    heroRadiusClass: 'rounded-[18px]',
    accentHex: '#F5B427',
    secondaryHex: '#A855F7',
    progressBarClass: 'bg-gradient-to-r from-[#F59E0B] to-[#FDE047]',
    primaryCtaClass:
      'bg-gradient-to-r from-[#F59E0B] via-[#FBBF24] to-[#F59E0B] text-[#0A0A0E] hover:brightness-105 font-extrabold shadow-[0_10px_24px_-6px_rgba(245,180,39,0.52)]',
    secondaryCtaClass:
      'bg-white/[0.14] hover:bg-white/[0.22] text-white font-semibold backdrop-blur-md',
    tabRadiusClass: 'rounded-full',
    activeTabClass:
      'bg-gradient-to-r from-[#F59E0B] to-[#FBBF24] text-[#0A0A0E] border-transparent font-extrabold shadow-[0_5px_14px_rgba(245,180,39,0.36)]',
    inactiveTabClass:
      'bg-[#17161F]/90 text-neutral-300 border-white/[0.1] hover:border-amber-400/40 hover:text-white font-semibold',
    cardBorderHoverClass: 'group-hover:border-amber-400/65',
    cardRadiusClass: 'rounded-[11px]',
    rankNumberStyle: {
      background: 'linear-gradient(180deg, #FDE68A 0%, #F59E0B 65%, #B45309 100%)',
      WebkitBackgroundClip: 'text',
      WebkitTextFillColor: 'transparent',
      filter: 'drop-shadow(0 6px 16px rgba(0, 0, 0, 0.85))',
    },
    top10Heading: 'LIV Top 10 Trending',
    trendingHeading: 'Trending on SonyLIV',
    seriesHeading: 'LIV Originals & Web Series',
    moviesHeading: 'Hit Movies on SonyLIV',
    animeHeading: 'Animation & Action',
    wideRailHeading: 'Featured Originals',
    useWideSeriesRail: false,
    useWideFeaturedRail: true,
    kickerLabel: 'LIV Original',
    subtitleText: 'Originals · Thrillers · Films',
  },

  zee5: {
    id: 'zee5',
    canvasBg: '#0E0816',
    topGlowGradient:
      'radial-gradient(ellipse 90% 45% at 50% -4%, rgba(168, 85, 247, 0.26) 0%, rgba(126, 34, 206, 0.14) 48%, rgba(14, 8, 22, 0) 80%)',
    headerBgGradient:
      'linear-gradient(180deg, rgba(14, 8, 22, 0.96) 0%, rgba(14, 8, 22, 0.88) 78%, rgba(14, 8, 22, 0) 100%)',
    headerBarClass: 'bg-[#0E0816]/95 border-b border-purple-400/[0.16]',
    heroVariant: 'zee5-velvet',
    heroRadiusClass: 'rounded-[18px]',
    accentHex: '#A855F7',
    secondaryHex: '#D946EF',
    progressBarClass: 'bg-gradient-to-r from-[#9333EA] to-[#E879F9]',
    primaryCtaClass:
      'bg-gradient-to-r from-[#9333EA] to-[#C026D3] text-white hover:brightness-110 font-bold shadow-[0_10px_24px_-6px_rgba(168,85,247,0.58)]',
    secondaryCtaClass:
      'bg-white/[0.14] hover:bg-white/[0.22] text-white font-semibold backdrop-blur-md',
    tabRadiusClass: 'rounded-full',
    activeTabClass:
      'bg-[#9333EA] text-white border-[#C084FC]/50 font-bold shadow-[0_5px_14px_rgba(147,51,234,0.42)]',
    inactiveTabClass:
      'bg-[#1B112A]/90 text-purple-100/80 border-white/[0.1] hover:border-purple-400/45 hover:text-white font-semibold',
    cardBorderHoverClass: 'group-hover:border-purple-400/65',
    cardRadiusClass: 'rounded-[12px]',
    rankNumberStyle: {
      background: 'linear-gradient(180deg, #E9D5FF 0%, #A855F7 100%)',
      WebkitBackgroundClip: 'text',
      WebkitTextFillColor: 'transparent',
      filter: 'drop-shadow(0 6px 14px rgba(0, 0, 0, 0.85))',
    },
    top10Heading: 'Top 10 Desi Hits on ZEE5',
    trendingHeading: 'Trending on ZEE5',
    seriesHeading: 'ZEE5 Original Series',
    moviesHeading: 'Bollywood & Regional Hits',
    animeHeading: 'Animation & Family',
    wideRailHeading: 'ZEE5 Premieres',
    useWideSeriesRail: false,
    useWideFeaturedRail: false,
    kickerLabel: 'ZEE5 Original',
    subtitleText: 'Bollywood · Originals · Regional',
  },

  crunchyroll: {
    id: 'crunchyroll',
    canvasBg: '#0B0B0D',
    topGlowGradient:
      'radial-gradient(ellipse 90% 46% at 50% -5%, rgba(244, 117, 33, 0.25) 0%, rgba(234, 88, 12, 0.11) 46%, rgba(11, 11, 13, 0) 78%)',
    headerBgGradient:
      'linear-gradient(180deg, rgba(11, 11, 13, 0.97) 0%, rgba(11, 11, 13, 0.88) 78%, rgba(11, 11, 13, 0) 100%)',
    headerBarClass: 'bg-[#0B0B0D]/95 border-b border-[#F47521]/[0.2]',
    heroVariant: 'crunchyroll-anime',
    heroRadiusClass: 'rounded-[10px]',
    accentHex: '#F47521',
    secondaryHex: '#FAB818',
    progressBarClass: 'bg-[#F47521]',
    primaryCtaClass:
      'bg-[#F47521] hover:bg-[#FF8533] text-[#0B0B0D] font-black shadow-[0_8px_22px_-6px_rgba(244,117,33,0.58)]',
    secondaryCtaClass:
      'bg-[#0B0B0D]/70 hover:bg-[#F47521]/18 text-[#F47521] border-2 border-[#F47521]/85 font-bold',
    tabRadiusClass: 'rounded-[6px]',
    activeTabClass:
      'bg-[#F47521] text-[#0B0B0D] border-[#F47521] font-extrabold shadow-[0_4px_12px_rgba(244,117,33,0.38)]',
    inactiveTabClass:
      'bg-[#17171C] text-neutral-300 border-white/[0.1] hover:border-[#F47521]/50 hover:text-white font-semibold',
    cardBorderHoverClass: 'group-hover:border-[#F47521]/75',
    cardRadiusClass: 'rounded-[6px]',
    rankNumberStyle: {
      color: '#F47521',
      WebkitTextStroke: '1px rgba(255, 255, 255, 0.25)',
      textShadow: '0 6px 16px rgba(244, 117, 33, 0.35)',
    },
    top10Heading: 'Top 10 Popular Anime',
    trendingHeading: 'Top Picks For You',
    seriesHeading: 'Simulcast & Series',
    moviesHeading: 'Anime Feature Films',
    animeHeading: 'Most Popular Anime',
    wideRailHeading: 'Featured Episodes',
    useWideSeriesRail: false,
    useWideFeaturedRail: false,
    kickerLabel: 'Sub | Dub',
    subtitleText: 'Simulcasts · Sub & Dub · Films',
  },
};

export function getPlatformVisualTheme(platformId: string, fallbackAccent = '#E50914'): PlatformVisualTheme {
  const key = String(platformId || '').toLowerCase();
  if (PLATFORM_VISUAL_THEMES[key]) {
    return PLATFORM_VISUAL_THEMES[key];
  }
  return {
    ...PLATFORM_VISUAL_THEMES.netflix,
    id: key || 'platform',
    accentHex: fallbackAccent,
    topGlowGradient: `radial-gradient(ellipse 90% 45% at 50% -5%, ${fallbackAccent}38 0%, rgba(11,11,13,0) 78%)`,
    top10Heading: 'Top 10 Today',
    trendingHeading: 'Trending Now',
    seriesHeading: 'Web Series & Shows',
    moviesHeading: 'Popular Movies',
    animeHeading: 'Anime & Animation',
    wideRailHeading: 'Featured Picks',
    kickerLabel: 'Featured',
    subtitleText: 'Movies · Web Series · Shows',
  };
}

/** Authentic typographic brand wordmark rendered inside each platform's dedicated top bar */
export const PlatformBrandWordmark: React.FC<{ platformId: string; fallbackName: string }> = React.memo(
  ({ platformId, fallbackName }) => {
    switch (platformId) {
      case 'netflix':
        return (
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[20px] sm:text-[22px] font-black tracking-[0.07em] text-[#E50914] leading-none uppercase">
              NETFLIX
            </span>
          </div>
        );

      case 'prime':
        return (
          <div className="flex flex-col leading-none min-w-0">
            <div className="flex items-baseline gap-1">
              <span className="text-[18px] sm:text-[20px] font-extrabold tracking-tight text-white">
                prime
              </span>
              <span className="text-[18px] sm:text-[20px] font-semibold tracking-tight text-[#00A8E1]">
                video
              </span>
            </div>
            <svg
              viewBox="0 0 88 12"
              className="w-[56px] h-[8px] -mt-[1px] text-[#00A8E1]"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M4 3.5C22 11 54 11.2 76 4.2"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
              />
              <path
                d="M72 2.2L80.5 3.6L76.4 9.5"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
        );

      case 'hotstar':
        return (
          <div className="flex items-center gap-1 min-w-0">
            <span className="text-[18px] sm:text-[20px] font-black tracking-tight text-white leading-none">
              Jio
            </span>
            <span className="text-[18px] sm:text-[20px] font-black tracking-tight bg-gradient-to-r from-[#60A5FA] via-[#818CF8] to-[#F472B6] bg-clip-text text-transparent leading-none">
              Hotstar
            </span>
          </div>
        );

      case 'sonyliv':
        return (
          <div className="flex items-baseline gap-1 min-w-0">
            <span className="text-[17px] sm:text-[19px] font-black tracking-[0.1em] text-white leading-none">
              SONY
            </span>
            <span className="text-[19px] sm:text-[21px] font-black tracking-tight bg-gradient-to-b from-[#FDE68A] via-[#FBBF24] to-[#D97706] bg-clip-text text-transparent leading-none">
              LIV
            </span>
          </div>
        );

      case 'zee5':
        return (
          <div className="flex items-center gap-0.5 min-w-0">
            <span className="text-[19px] sm:text-[21px] font-black tracking-[0.04em] text-white leading-none">
              ZEE
            </span>
            <span className="text-[20px] sm:text-[22px] font-black text-[#C084FC] leading-none">
              5
            </span>
          </div>
        );

      case 'crunchyroll':
        return (
          <span className="text-[19px] sm:text-[21px] font-black tracking-tight text-[#F47521] leading-none lowercase">
            crunchyroll
          </span>
        );

      default:
        return (
          <span className="text-[18px] sm:text-[20px] font-black tracking-tight text-white leading-none truncate">
            {fallbackName}
          </span>
        );
    }
  }
);
PlatformBrandWordmark.displayName = 'PlatformBrandWordmark';
