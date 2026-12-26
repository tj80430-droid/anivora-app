import React from 'react';

export interface SmoothSpinnerProps {
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  tone?: 'red' | 'white' | 'purple' | 'amber' | 'muted';
  className?: string;
  label?: string;
}

const SIZE_CLASSES: Record<NonNullable<SmoothSpinnerProps['size']>, string> = {
  xs: 'w-3.5 h-3.5 border-[2px]',
  sm: 'w-5 h-5 border-[2px]',
  md: 'w-9 h-9 border-[2.5px]',
  lg: 'w-11 h-11 sm:w-12 sm:h-12 border-[3px]',
  xl: 'w-14 h-14 border-[3px]',
};

const TONE_CLASSES: Record<NonNullable<SmoothSpinnerProps['tone']>, string> = {
  red: 'border-white/15 border-t-[#E50914]',
  white: 'border-white/25 border-t-white',
  purple: 'border-white/15 border-t-purple-500',
  amber: 'border-white/15 border-t-amber-400',
  muted: 'border-white/15 border-t-neutral-300',
};

/**
 * Pure GPU-composited 120fps loading spinner isolated in its own React.memo boundary.
 * Uses only transform: rotate(360deg) on a promoted GPU layer so network checks or React
 * state updates never cause frame drops or spinner stutters.
 */
export const SmoothSpinner: React.FC<SmoothSpinnerProps> = React.memo(
  ({ size = 'md', tone = 'red', className = '', label = 'Loading' }) => {
    return (
      <span
        role="status"
        aria-label={label}
        className={`inline-block shrink-0 rounded-full anivora-gpu-spinner ${SIZE_CLASSES[size]} ${TONE_CLASSES[tone]} ${className}`}
      />
    );
  }
);

SmoothSpinner.displayName = 'SmoothSpinner';
export default SmoothSpinner;
