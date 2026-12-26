import React, { useState } from 'react';
import anivoraLogoImg from '../assets/anivora-logo.png';

export const PERMANENT_ANIVORA_LOGO_PATH = '/anivora-logo.png';
export const PERMANENT_ANIVORA_LOGO_ASSET = anivoraLogoImg;

export const AniVoraInlineLogoSvg: React.FC<{ className?: string }> = ({
  className = 'w-full h-full block',
}) => <img src={anivoraLogoImg} alt="AniVora" className={className} />;

interface AniVoraEmblemProps {
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  customLogoUrl?: string;
  className?: string;
}

export const AniVoraEmblem: React.FC<AniVoraEmblemProps> = React.memo(({
  size = 'lg',
  className = '',
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  const pixelSize =
    size === 'xs' ? 32 : size === 'sm' ? 40 : size === 'md' ? 56 : size === 'xl' ? 88 : 76;
  const radiusClass =
    size === 'xs'
      ? 'rounded-[10px]'
      : size === 'sm'
      ? 'rounded-xl'
      : size === 'md'
      ? 'rounded-2xl'
      : 'rounded-[24px]';
  const innerRadiusClass =
    size === 'xs'
      ? 'rounded-[8.5px]'
      : size === 'sm'
      ? 'rounded-[10px]'
      : size === 'md'
      ? 'rounded-[14px]'
      : 'rounded-[22px]';

  const boxStyle: React.CSSProperties = {
    width: `${pixelSize}px`,
    height: `${pixelSize}px`,
    minWidth: `${pixelSize}px`,
    minHeight: `${pixelSize}px`,
    maxWidth: `${pixelSize}px`,
    maxHeight: `${pixelSize}px`,
    boxShadow: '0 4px 12px rgba(0, 0, 0, 0.55)',
  };

  return (
    <div
      style={boxStyle}
      className={`relative ${radiusClass} p-[1.5px] bg-gradient-to-br from-white/40 via-white/20 to-white/10 shrink-0 overflow-hidden select-none ${className}`}
    >
      {!imgFailed ? (
        <img
          src={anivoraLogoImg}
          alt="AniVora"
          decoding="async"
          onError={() => setImgFailed(true)}
          className={`w-full h-full object-cover ${innerRadiusClass} bg-black block`}
        />
      ) : (
        <div className={`w-full h-full ${innerRadiusClass} overflow-hidden bg-black`}>
          <AniVoraInlineLogoSvg className="w-full h-full block" />
        </div>
      )}
    </div>
  );
});
AniVoraEmblem.displayName = 'AniVoraEmblem';
