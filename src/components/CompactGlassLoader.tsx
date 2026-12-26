import React from 'react';
import { createPortal } from 'react-dom';

interface CompactGlassLoaderProps {
  mode?: 'tab' | 'modal' | 'overlay';
  isExiting?: boolean;
  label?: string;
}

export const CompactGlassLoader: React.FC<CompactGlassLoaderProps> = React.memo(({
  mode = 'overlay',
  isExiting = false,
  label,
}) => {
  const isModal = mode === 'modal';

  const overlayContent = (
    <div
      role="status"
      aria-live="polite"
      aria-label={label || 'Loading'}
      className={
        isModal
          ? `fixed inset-0 z-[100020] min-h-[100dvh] w-full flex items-center justify-center pt-[env(safe-area-inset-top,0px)] pb-[env(safe-area-inset-bottom,0px)] pl-[env(safe-area-inset-left,0px)] pr-[env(safe-area-inset-right,0px)] bg-black/48 backdrop-blur-[6px] select-none transition-opacity duration-150 ${
              isExiting ? 'opacity-0 pointer-events-none' : 'opacity-100'
            }`
          : 'fixed inset-0 z-[60] min-h-[100dvh] w-full pointer-events-none flex items-center justify-center pt-[env(safe-area-inset-top,0px)] pb-[env(safe-area-inset-bottom,0px)] pl-[env(safe-area-inset-left,0px)] pr-[env(safe-area-inset-right,0px)] select-none'
      }
    >
      <div
        className={`anivora-compact-glass-hud flex items-center justify-center ${
          isExiting ? 'anivora-compact-loader-exit' : 'anivora-compact-loader-enter'
        } ${
          label ? 'gap-2.5 px-4 py-3 rounded-[18px]' : 'w-[56px] h-[56px] rounded-[18px]'
        }`}
      >
        <svg
          viewBox="0 0 28 28"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className="w-[24px] h-[24px] anivora-compact-spinner shrink-0"
          aria-hidden="true"
        >
          <circle
            cx="14"
            cy="14"
            r="10.5"
            stroke="rgba(255, 255, 255, 0.16)"
            strokeWidth="2.4"
          />
          <path
            d="M14 3.5A10.5 10.5 0 0 1 24.5 14"
            stroke="#FFFFFF"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
          <path
            d="M24.5 14A10.5 10.5 0 0 1 21.42 21.42"
            stroke="#E50914"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeOpacity="0.88"
          />
        </svg>
        {label && (
          <span className="text-[12px] font-semibold tracking-[-0.01em] text-white/90 whitespace-nowrap leading-none">
            {label}
          </span>
        )}
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(overlayContent, document.body);
  }

  return overlayContent;
});

CompactGlassLoader.displayName = 'CompactGlassLoader';

