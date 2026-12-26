import React, { useRef, useEffect } from 'react';
import { Check } from 'lucide-react';

export interface OttPlatform {
  id: string;
  name: string;
  shortName: string;
  subtitle: string;
  accentHex: string;
  brandColor: string;
  activeBorderClass: string;
  activeGlowStyle: string;
  svgMarkup: string;
}

export const OTT_PLATFORMS: OttPlatform[] = [
  {
    id: 'netflix',
    name: 'Netflix',
    shortName: 'Netflix',
    subtitle: 'Originals & Films',
    accentHex: '#E50914',
    brandColor: '#E50914',
    activeBorderClass: 'ring-2 ring-[#E50914]',
    activeGlowStyle: '0 10px 24px -4px rgba(229, 9, 20, 0.5)',
    svgMarkup: '',
  },
  {
    id: 'prime',
    name: 'Prime Video',
    shortName: 'Prime Video',
    subtitle: 'Blockbusters',
    accentHex: '#00A8E1',
    brandColor: '#00A8E1',
    activeBorderClass: 'ring-2 ring-[#00A8E1]',
    activeGlowStyle: '0 10px 24px -4px rgba(0, 168, 225, 0.5)',
    svgMarkup: '',
  },
  {
    id: 'hotstar',
    name: 'JioHotstar',
    shortName: 'JioHotstar',
    subtitle: 'Hindi & Specials',
    accentHex: '#3B82F6',
    brandColor: '#3B82F6',
    activeBorderClass: 'ring-2 ring-blue-500',
    activeGlowStyle: '0 10px 24px -4px rgba(59, 130, 246, 0.5)',
    svgMarkup: '',
  },
  {
    id: 'sonyliv',
    name: 'SonyLIV',
    shortName: 'SonyLIV',
    subtitle: 'Originals & Hits',
    accentHex: '#8B5CF6',
    brandColor: '#8B5CF6',
    activeBorderClass: 'ring-2 ring-violet-500',
    activeGlowStyle: '0 10px 24px -4px rgba(139, 92, 246, 0.5)',
    svgMarkup: '',
  },
  {
    id: 'zee5',
    name: 'ZEE5',
    shortName: 'ZEE5',
    subtitle: 'Bollywood & Desi',
    accentHex: '#A855F7',
    brandColor: '#A855F7',
    activeBorderClass: 'ring-2 ring-purple-500',
    activeGlowStyle: '0 10px 24px -4px rgba(168, 85, 247, 0.5)',
    svgMarkup: '',
  },
  {
    id: 'crunchyroll',
    name: 'Crunchyroll',
    shortName: 'Crunchyroll',
    subtitle: 'Anime Hub',
    accentHex: '#F47521',
    brandColor: '#F47521',
    activeBorderClass: 'ring-2 ring-[#F47521]',
    activeGlowStyle: '0 10px 24px -4px rgba(244, 117, 33, 0.5)',
    svgMarkup: '',
  },
  {
    id: 'spotify',
    name: 'Spotify',
    shortName: 'Spotify',
    subtitle: 'Free Music & Audio',
    accentHex: '#1DB954',
    brandColor: '#1DB954',
    activeBorderClass: 'ring-2 ring-[#1DB954]',
    activeGlowStyle: '0 10px 24px -4px rgba(29, 185, 84, 0.5)',
    svgMarkup: '',
  },
];

interface PlatformReferenceImageSpec {
  src: string;
  alt: string;
  bgColor: string;
  imgStyle?: React.CSSProperties;
}

const PLATFORM_REFERENCE_IMAGES: Record<string, PlatformReferenceImageSpec> = {
  prime: {
    src: '/assets/platforms/prime-video.jpg',
    alt: 'Prime Video',
    bgColor: '#0076C0',
    // Inner squircle crop to remove outer padding
    imgStyle: {
      position: 'absolute',
      width: '143.75%',
      height: '143.75%',
      maxWidth: 'none',
      left: '-22.85%',
      top: '-20.7%',
    },
  },
  hotstar: {
    src: '/assets/platforms/jiohotstar.jpg',
    alt: 'JioHotstar',
    bgColor: '#2563EB',
  },
  sonyliv: {
    src: '/assets/platforms/sonyliv.jpg',
    alt: 'SonyLIV',
    bgColor: '#05050A',
    // Inner frame crop for edge-to-edge logo alignment
    imgStyle: {
      position: 'absolute',
      width: '109.05%',
      height: '109.64%',
      maxWidth: 'none',
      left: '-4.45%',
      top: '-4.6%',
    },
  },
  zee5: {
    src: '/assets/platforms/zee5.jpg',
    alt: 'ZEE5',
    bgColor: '#242936',
    // Center emblem crop to isolate the dark squircle mark
    imgStyle: {
      position: 'absolute',
      width: '165.77%',
      height: '261.94%',
      maxWidth: 'none',
      left: '-31.98%',
      top: '-99.32%',
    },
  },
  crunchyroll: {
    src: '/assets/platforms/crunchyroll.jpg',
    alt: 'Crunchyroll',
    bgColor: '#F47521',
  },
  spotify: {
    src: '/assets/platforms/spotify.jpg',
    alt: 'Spotify',
    bgColor: '#0E0B0B',
  },
};

const PlatformVectorEmblem: React.FC<{ platformId: string }> = React.memo(({ platformId }) => {
  // Unique gradient ids per instance so the Netflix logo never loses its gradients when another copy unmounts
  const emblemUid = React.useId().replace(/[^a-zA-Z0-9]/g, '');
  const refAsset = PLATFORM_REFERENCE_IMAGES[platformId];
  if (refAsset) {
    return (
      <div
        className="relative w-full h-full overflow-hidden select-none pointer-events-none"
        style={{ backgroundColor: refAsset.bgColor }}
      >
        <img
          src={refAsset.src}
          alt={refAsset.alt}
          loading="eager"
          decoding="async"
          draggable={false}
          style={refAsset.imgStyle}
          className={
            refAsset.imgStyle
              ? 'select-none pointer-events-none'
              : 'w-full h-full object-cover select-none pointer-events-none'
          }
        />
      </div>
    );
  }

  switch (platformId) {
    case 'netflix':
      return (
        <svg viewBox="0 0 160 160" className="w-full h-full select-none pointer-events-none" aria-hidden="true">
          <defs>
            <radialGradient id={`av-nf-bg-${emblemUid}`} cx="50%" cy="32%" r="78%">
              <stop offset="0%" stopColor="#26070A" />
              <stop offset="52%" stopColor="#0E0B0E" />
              <stop offset="100%" stopColor="#050507" />
            </radialGradient>
            <linearGradient id={`av-nf-stem-${emblemUid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#B80610" />
              <stop offset="50%" stopColor="#8F040B" />
              <stop offset="100%" stopColor="#630207" />
            </linearGradient>
            <linearGradient id={`av-nf-ribbon-${emblemUid}`} x1="0.15" y1="0" x2="0.85" y2="1">
              <stop offset="0%" stopColor="#FF2A32" />
              <stop offset="48%" stopColor="#E50914" />
              <stop offset="100%" stopColor="#B2060F" />
            </linearGradient>
            <linearGradient id={`av-nf-shadow-${emblemUid}`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#000000" stopOpacity="0.5" />
              <stop offset="25%" stopColor="#000000" stopOpacity="0" />
              <stop offset="75%" stopColor="#000000" stopOpacity="0" />
              <stop offset="100%" stopColor="#000000" stopOpacity="0.55" />
            </linearGradient>
          </defs>
          <rect width="160" height="160" fill={`url(#av-nf-bg-${emblemUid})`} />
          <ellipse cx="80" cy="138" rx="46" ry="8" fill="#000000" opacity="0.55" />
          <path d="M44 26h22v108c-7.4-1.1-14.8-1.4-22-1V26z" fill={`url(#av-nf-stem-${emblemUid})`} />
          <path d="M94 26h22v107c-7.2-.4-14.6-.1-22 1V26z" fill={`url(#av-nf-stem-${emblemUid})`} />
          <path d="M44 26h22.5L116 133c-7.4-.4-14.8-.1-22 1L44 26z" fill={`url(#av-nf-ribbon-${emblemUid})`} />
          <path d="M44 26h22.5L116 133c-7.4-.4-14.8-.1-22 1L44 26z" fill={`url(#av-nf-shadow-${emblemUid})`} />
        </svg>
      );

    case 'korean':
    default:
      return (
        <svg viewBox="0 0 160 160" className="w-full h-full select-none pointer-events-none" aria-hidden="true">
          <defs>
            <linearGradient id="av-kr-bg" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#1F081C" />
              <stop offset="50%" stopColor="#0E122B" />
              <stop offset="100%" stopColor="#061A33" />
            </linearGradient>
            <linearGradient id="av-kr-top" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#FF335C" />
              <stop offset="100%" stopColor="#E11D48" />
            </linearGradient>
            <linearGradient id="av-kr-bot" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#0EA5E9" />
              <stop offset="100%" stopColor="#2563EB" />
            </linearGradient>
          </defs>
          <rect width="160" height="160" fill="url(#av-kr-bg)" />
          <circle
            cx="80"
            cy="80"
            r="49"
            fill="none"
            stroke="#FFFFFF"
            strokeOpacity="0.16"
            strokeWidth="2.5"
          />
          <g transform="translate(80, 80) rotate(-18)">
            <path
              d="M-38,0 A38,38 0 0,1 38,0 A19,19 0 0,1 0,0 A19,19 0 0,0 -38,0 Z"
              fill="url(#av-kr-top)"
            />
            <path
              d="M-38,0 A38,38 0 0,0 38,0 A19,19 0 0,1 0,0 A19,19 0 0,0 -38,0 Z"
              fill="url(#av-kr-bot)"
            />
          </g>
          {/* Glossy highlight on Taegeuk */}
          <ellipse cx="80" cy="54" rx="22" ry="8" fill="#FFFFFF" opacity="0.14" />
        </svg>
      );
  }
});
PlatformVectorEmblem.displayName = 'PlatformVectorEmblem';

export const PlatformIconArtwork: React.FC<{
  platform: OttPlatform;
  isSelected?: boolean;
  sizeClass?: string;
  radiusClass?: string;
  hideCheck?: boolean;
}> = React.memo(
  ({
    platform,
    isSelected = false,
    sizeClass = 'w-[76px] h-[76px] sm:w-[84px] sm:h-[84px]',
    radiusClass = 'rounded-[22px] sm:rounded-[24px]',
    hideCheck = false,
  }) => {
    return (
      <div
        style={{
          boxShadow: isSelected
            ? `${platform.activeGlowStyle}, inset 0 1px 1px rgba(255,255,255,0.42)`
            : '0 8px 18px -4px rgba(0,0,0,0.62), inset 0 1px 1px rgba(255,255,255,0.22)',
        }}
        className={`relative ${sizeClass} ${radiusClass} overflow-hidden shrink-0 bg-[#0b0c12] border transition-transform duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] transform-gpu group-hover:scale-[1.04] ${
          isSelected
            ? `${platform.activeBorderClass} border-white/40 scale-[1.04]`
            : 'border-white/[0.15] group-hover:border-white/30'
        }`}
      >
        <PlatformVectorEmblem platformId={platform.id} />

        {/* Subtle iOS / Apple TV glass edge sheen preserving true brand colors */}
        <div
          className={`pointer-events-none absolute inset-0 ${radiusClass}`}
          style={{
            background:
              'linear-gradient(180deg, rgba(255,255,255,0.12) 0%, rgba(255,255,255,0) 28%, rgba(0,0,0,0) 76%, rgba(0,0,0,0.12) 100%)',
          }}
          aria-hidden="true"
        />

        {isSelected && !hideCheck && (
          <span
            className="absolute top-1.5 right-1.5 w-4.5 h-4.5 rounded-full flex items-center justify-center shadow-md border border-white/30"
            style={{ backgroundColor: platform.accentHex }}
          >
            <Check className="w-2.5 h-2.5 text-white stroke-[3]" />
          </span>
        )}
      </div>
    );
  }
);
PlatformIconArtwork.displayName = 'PlatformIconArtwork';

interface PlatformTileButtonProps {
  platform: OttPlatform;
  isSelected: boolean;
  onSelectPlatform: (platformId: string) => void;
}

let prewarmedPlatformHub = false;
let prewarmedSpotifyHub = false;

const prewarmPlatformChunk = (platformId: string) => {
  if (platformId === 'spotify') {
    if (prewarmedSpotifyHub) return;
    prewarmedSpotifyHub = true;
    void import('./SpotifyMusicView').catch(() => {
      prewarmedSpotifyHub = false;
    });
    return;
  }
  if (prewarmedPlatformHub) return;
  prewarmedPlatformHub = true;
  void import('./PlatformFullScreenView').catch(() => {
    prewarmedPlatformHub = false;
  });
};

const PlatformTileButton: React.FC<PlatformTileButtonProps> = React.memo(
  ({ platform, isSelected, onSelectPlatform }) => {
    const handlePointerDown = React.useCallback(() => {
      prewarmPlatformChunk(platform.id);
    }, [platform.id]);

    const handleClick = React.useCallback(() => {
      onSelectPlatform(isSelected ? 'all' : platform.id);
    }, [isSelected, onSelectPlatform, platform.id]);

    return (
      <button
        type="button"
        onPointerDown={handlePointerDown}
        onClick={handleClick}
        aria-pressed={isSelected}
        className="ios-spring-press group relative shrink-0 flex flex-col items-center justify-start gap-1.5 cursor-pointer min-w-[78px] sm:min-w-[88px] touch-manipulation focus:outline-none"
      >
        <PlatformIconArtwork platform={platform} isSelected={isSelected} />
        <div className="flex flex-col items-center gap-0.5 min-w-0">
          <span
            className={`text-[12px] sm:text-[13px] font-bold tracking-tight whitespace-nowrap text-center leading-tight transition-colors ${
              isSelected ? 'text-white' : 'text-neutral-200 group-hover:text-white'
            }`}
          >
            {platform.shortName}
          </span>
          <span
            className="w-4 h-1 rounded-full origin-center transition-[transform,opacity] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)]"
            style={{
              transform: isSelected ? 'translate3d(0,0,0) scaleX(1)' : 'translate3d(0,0,0) scaleX(0)',
              opacity: isSelected ? 1 : 0,
              backgroundColor: platform.accentHex,
            }}
            aria-hidden="true"
          />
        </div>
      </button>
    );
  }
);
PlatformTileButton.displayName = 'PlatformTileButton';

interface PlatformsChannelsSectionProps {
  selectedPlatformId: string;
  onSelectPlatform: (platformId: string) => void;
}

export const PlatformsChannelsSection: React.FC<PlatformsChannelsSectionProps> = React.memo(({
  selectedPlatformId,
  onSelectPlatform,
}) => {
  const scrollRowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleScrollTop = () => {
      if (scrollRowRef.current && scrollRowRef.current.scrollLeft > 0) {
        scrollRowRef.current.scrollTo({ left: 0, behavior: 'smooth' });
      }
    };
    window.addEventListener('anivora-home-scroll-top', handleScrollTop);
    return () => window.removeEventListener('anivora-home-scroll-top', handleScrollTop);
  }, []);

  return (
    <div className="relative z-10 py-0">
      <div
        ref={scrollRowRef}
        className="flex items-start justify-between sm:justify-start gap-3 sm:gap-4 overflow-x-auto no-scrollbar scroll-x-touch py-0.5 -mx-3 px-3 sm:mx-0 sm:px-0.5"
        style={{
          WebkitOverflowScrolling: 'touch',
          touchAction: 'pan-x pan-y',
          contain: 'content',
          transform: 'translate3d(0, 0, 0)',
        }}
      >
        {OTT_PLATFORMS.map((plat) => (
          <PlatformTileButton
            key={plat.id}
            platform={plat}
            isSelected={selectedPlatformId === plat.id}
            onSelectPlatform={onSelectPlatform}
          />
        ))}
      </div>
    </div>
  );
});
PlatformsChannelsSection.displayName = 'PlatformsChannelsSection';
