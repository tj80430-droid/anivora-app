import React, { useId } from 'react';

export interface InfinityLoaderProps {
  label?: string;
  subLabel?: string | null;
  size?: 'sm' | 'md' | 'lg';
  fullScreen?: boolean;
  showLabel?: boolean;
  className?: string;
}

const SIZE_MAP: Record<NonNullable<InfinityLoaderProps['size']>, { svg: string; text: string; gap: string }> = {
  sm: {
    svg: 'w-[76px] h-[38px]',
    text: 'text-[11px]',
    gap: 'gap-2',
  },
  md: {
    svg: 'w-[96px] h-[48px]',
    text: 'text-[12px]',
    gap: 'gap-2.5',
  },
  lg: {
    svg: 'w-[116px] h-[58px]',
    text: 'text-[13px]',
    gap: 'gap-3',
  },
};

const INFINITY_PATH =
  'M 60,30 C 48,10 14,10 14,30 C 14,50 48,50 60,30 C 72,10 106,10 106,30 C 106,50 72,50 60,30 Z';

export const InfinityLoader: React.FC<InfinityLoaderProps> = React.memo(
  ({
    label = 'Loading...',
    subLabel = null,
    size = 'md',
    fullScreen = false,
    showLabel = true,
    className = '',
  }) => {
    const dims = SIZE_MAP[size];
    const uid = useId().replace(/:/g, '');
    const gradId = `anivoraInfinityBlueGrad_${uid}`;

    const content = (
      <div
        role="status"
        aria-live="polite"
        aria-label={label || 'Loading'}
        className={`flex flex-col items-center justify-center select-none ${dims.gap} ${className}`}
        style={{ contain: 'layout style' }}
      >
        <div
          className="relative flex items-center justify-center"
          style={{
            filter: 'drop-shadow(0 0 12px rgba(56, 189, 248, 0.72))',
            transform: 'translate3d(0, 0, 0)',
            WebkitBackfaceVisibility: 'hidden',
            backfaceVisibility: 'hidden',
          }}
        >
          <svg
            viewBox="0 0 120 60"
            fill="none"
            className={`${dims.svg} overflow-visible`}
            shapeRendering="geometricPrecision"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#1d4ed8" />
                <stop offset="45%" stopColor="#38bdf8" />
                <stop offset="82%" stopColor="#bae6fd" />
                <stop offset="100%" stopColor="#ffffff" />
              </linearGradient>
            </defs>

            {/* Subtle dark-blue recessed infinity track */}
            <path
              d={INFINITY_PATH}
              stroke="rgba(56, 189, 248, 0.18)"
              strokeWidth="4.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {/* Soft electric-blue outer glow envelope */}
            <path
              d={INFINITY_PATH}
              pathLength={100}
              stroke="#0ea5e9"
              strokeOpacity="0.44"
              strokeWidth="7.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeDasharray="36 64"
              className="anivora-infinity-dash"
            />

            {/* Luminous blue-to-ice-cyan primary arc */}
            <path
              d={INFINITY_PATH}
              pathLength={100}
              stroke={`url(#${gradId})`}
              strokeWidth="4.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeDasharray="34 66"
              className="anivora-infinity-dash"
            />

            {/* Crisp white-hot core highlight riding inside the blue beam */}
            <path
              d={INFINITY_PATH}
              pathLength={100}
              stroke="#ffffff"
              strokeOpacity="0.96"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeDasharray="16 84"
              className="anivora-infinity-core"
            />
          </svg>
        </div>

        {showLabel && (
          <div className="flex flex-col items-center gap-1.5 text-center px-4">
            <span
              className={`${dims.text} font-medium tracking-[0.04em] text-white/95 leading-none`}
              style={{
                textShadow: '0 0 12px rgba(56, 189, 248, 0.35)',
              }}
            >
              {label}
            </span>
            {subLabel && subLabel !== label && (
              <span className="text-[11px] font-medium tracking-[0.02em] text-white/75 leading-snug transition-opacity duration-200">
                {subLabel}
              </span>
            )}
          </div>
        )}
      </div>
    );

    if (fullScreen) {
      return (
        <div
          className="fixed inset-0 z-50 bg-[#000000] flex items-center justify-center px-6"
          style={{ backgroundColor: '#000000' }}
        >
          {content}
        </div>
      );
    }

    return content;
  }
);

InfinityLoader.displayName = 'InfinityLoader';

export default InfinityLoader;
