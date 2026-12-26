import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { RefreshCw, Wifi, WifiOff } from 'lucide-react';
import {
  NetworkTier,
  probeConnectivity,
  useAdaptiveLoadingVisible,
  useNetworkStatus,
} from '../hooks/useNetworkStatus';
import { CompactGlassLoader } from './CompactGlassLoader';
import { SmoothSpinner } from './SmoothSpinner';

interface NetworkStatusOverlayProps {
  onRetry?: () => void;
}

/**
 * Global, non-blocking iOS glassmorphism connectivity overlay.
 * - Offline: shows a crisp frosted bar with an interactive Retry button.
 * - Reconnected: briefly confirms "Back online" and auto-dismisses with GPU opacity/transform.
 * - Fast/Online: renders nothing so the viewport stays 100% clean.
 */
export const NetworkStatusOverlay: React.FC<NetworkStatusOverlayProps> = React.memo(({ onRetry }) => {
  const { tier, justReconnected } = useNetworkStatus();
  const [isRetrying, setIsRetrying] = useState(false);

  const handleRetry = useCallback(async () => {
    if (isRetrying) return;
    setIsRetrying(true);
    try {
      const online = await probeConnectivity(3500);
      if (online && onRetry) {
        onRetry();
      }
    } finally {
      setIsRetrying(false);
    }
  }, [isRetrying, onRetry]);

  if (tier !== 'offline' && !justReconnected) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed top-[calc(env(safe-area-inset-top,0px)+12px)] left-0 right-0 z-[75] px-3 sm:px-4 pointer-events-none flex justify-center"
    >
      {tier === 'offline' ? (
        <div className="pointer-events-auto anivora-net-glass-bar anivora-net-slide-in w-full max-w-[420px] rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-xl bg-[#E50914]/18 border border-[#E50914]/35 flex items-center justify-center shrink-0">
              <WifiOff className="w-4 h-4 text-[#ff6b72]" />
            </span>
            <div className="min-w-0">
              <p className="text-[12.5px] font-bold text-white leading-tight truncate">
                No internet connection
              </p>
              <p className="text-[11px] text-white/65 leading-snug truncate">
                Reconnect to refresh titles and posters
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleRetry()}
            disabled={isRetrying}
            className="iphone-glass-btn-red min-h-[38px] px-3.5 rounded-xl text-[11.5px] font-bold text-white flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-65 touch-manipulation"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRetrying ? 'anivora-gpu-spinner' : ''}`} />
            <span>{isRetrying ? 'Checking' : 'Retry'}</span>
          </button>
        </div>
      ) : (
        <div className="pointer-events-none anivora-net-glass-bar anivora-net-slide-in rounded-full px-4 py-2 flex items-center gap-2">
          <Wifi className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span className="text-[12px] font-semibold text-white/95 whitespace-nowrap">
            Back online · Refreshing
          </span>
        </div>
      )}
    </div>
  );
});
NetworkStatusOverlay.displayName = 'NetworkStatusOverlay';

interface AdaptivePosterGridSkeletonProps {
  count?: number;
  columnsClass?: string;
  tier?: NetworkTier;
  onRetry?: () => void;
  slowHint?: string;
  offlineTitle?: string;
  offlineDescription?: string;
  timeoutMs?: number;
}

/**
 * Network-adaptive poster grid skeleton:
 * - Fast: waits ~160ms before mounting so instant loads never flicker, then fades in smoothly.
 * - Slow: renders frosted skeletons immediately with calm non-blocking feedback + safe Retry timeout.
 * - Offline: renders a clean frosted no-connection card with Retry.
 */
export const AdaptivePosterGridSkeleton: React.FC<AdaptivePosterGridSkeletonProps> = React.memo(
  ({
    count = 12,
    columnsClass = 'grid grid-cols-3 gap-2.5 sm:gap-3.5 lg:gap-4 w-full',
    tier: tierProp,
    onRetry,
    slowHint = 'Slow connection · Loading titles...',
    offlineTitle = "You're offline",
    offlineDescription = 'Check your connection and tap Retry to load titles.',
    timeoutMs,
  }) => {
    const net = useNetworkStatus();
    const tier = tierProp ?? net.tier;
    const isVisible = useAdaptiveLoadingVisible(true, tier, 30);
    const [timedOut, setTimedOut] = useState(false);
    const [isRetrying, setIsRetrying] = useState(false);

    const effectiveTimeout = timeoutMs ?? (tier === 'slow' ? 7500 : 4800);

    useEffect(() => {
      if (tier === 'offline') {
        setTimedOut(false);
        return;
      }
      setTimedOut(false);
      const timer = window.setTimeout(() => {
        setTimedOut(true);
      }, effectiveTimeout);
      return () => {
        window.clearTimeout(timer);
      };
    }, [tier, effectiveTimeout]);

    const handleRetryClick = useCallback(async () => {
      if (isRetrying) return;
      setIsRetrying(true);
      setTimedOut(false);
      try {
        await probeConnectivity(3500);
        onRetry?.();
      } finally {
        setIsRetrying(false);
      }
    }, [isRetrying, onRetry]);

    if (tier === 'offline') {
      return (
        <div className="anivora-adaptive-reveal py-12 px-6 rounded-2xl ios-frosted-skeleton flex flex-col items-center justify-center text-center space-y-3">
          <div className="w-11 h-11 rounded-2xl bg-[#E50914]/15 border border-[#E50914]/30 flex items-center justify-center">
            <WifiOff className="w-5 h-5 text-[#ff6b72]" />
          </div>
          <div className="space-y-1">
            <p className="text-sm font-bold text-white">{offlineTitle}</p>
            <p className="text-xs text-white/65 max-w-xs">{offlineDescription}</p>
          </div>
          {onRetry && (
            <button
              type="button"
              onClick={() => void handleRetryClick()}
              disabled={isRetrying}
              className="mt-1 px-5 min-h-[44px] rounded-xl iphone-glass-btn-red text-white text-xs font-bold flex items-center gap-2 cursor-pointer disabled:opacity-65 touch-manipulation"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRetrying ? 'anivora-gpu-spinner' : ''}`} />
              <span>{isRetrying ? 'Checking...' : 'Retry'}</span>
            </button>
          )}
        </div>
      );
    }

    if (!isVisible) {
      // Reserve clean vertical rhythm on fast connections during the brief 160ms grace window
      return <div className="min-h-[260px] w-full" aria-hidden="true" />;
    }

    return (
      <div className="space-y-4 anivora-adaptive-reveal">
        {(tier === 'slow' || timedOut) && (
          <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-2xl anivora-net-glass-bar">
            <div className="flex items-center gap-2.5 min-w-0">
              <SmoothSpinner size="xs" tone="red" label="Loading" />
              <span className="text-[11.5px] font-semibold text-white/85 truncate">
                {timedOut ? 'Taking longer than usual...' : slowHint}
              </span>
            </div>
            {onRetry && (
              <button
                type="button"
                onClick={() => void handleRetryClick()}
                disabled={isRetrying}
                className="iphone-glass-btn px-3 min-h-[36px] rounded-xl text-[11px] font-bold text-white flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-60 touch-manipulation"
              >
                <RefreshCw className={`w-3 h-3 ${isRetrying ? 'anivora-gpu-spinner' : ''}`} />
                <span>Retry</span>
              </button>
            )}
          </div>
        )}

        <div className="space-y-2 px-0.5" aria-hidden="true">
          <div className="h-3 w-44 rounded-full skeleton-shimmer ios-frosted-skeleton" />
          <div className="h-2.5 w-28 rounded-full skeleton-shimmer ios-frosted-skeleton opacity-80" />
        </div>

        <div className={columnsClass} aria-hidden="true">
          {Array.from({ length: count }).map((_, idx) => (
            <div key={`adaptive-skel-${idx}`} className="flex flex-col gap-1.5">
              <div className="aspect-[2/3] w-full rounded-[14px] overflow-hidden ios-frosted-skeleton skeleton-shimmer" />
              <div className="h-2.5 w-4/5 rounded-full ios-frosted-skeleton skeleton-shimmer opacity-90" />
              <div className="h-2 w-1/2 rounded-full ios-frosted-skeleton skeleton-shimmer opacity-65" />
            </div>
          ))}
        </div>

        <div className="flex items-center gap-2 overflow-hidden pt-0.5" aria-hidden="true">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div
              key={`adaptive-pill-skel-${idx}`}
              className="h-8 w-20 shrink-0 rounded-full ios-frosted-skeleton skeleton-shimmer"
            />
          ))}
        </div>
      </div>
    );
  }
);
AdaptivePosterGridSkeleton.displayName = 'AdaptivePosterGridSkeleton';

interface AdaptiveSuspenseFallbackProps {
  mode?: 'tab' | 'modal';
  onRetry?: () => void;
}

/**
 * Network-adaptive React.Suspense fallback for lazy tabs & detail modals.
 * - Fast networks: waits 160ms before showing the compact glass loader (zero flicker on cached chunks).
 * - Slow networks: immediately shows the compact glass loader with a clear label.
 * - Offline: surfaces a clean non-blocking retry prompt.
 */
export const AdaptiveSuspenseFallback: React.FC<AdaptiveSuspenseFallbackProps> = React.memo(
  ({ mode = 'tab', onRetry }) => {
    const { tier } = useNetworkStatus();
    const visible = useAdaptiveLoadingVisible(true, tier, 160);
    const [retrying, setRetrying] = useState(false);

    const handleRetry = useCallback(async () => {
      if (retrying) return;
      setRetrying(true);
      try {
        await probeConnectivity(3500);
        onRetry?.();
      } finally {
        setRetrying(false);
      }
    }, [retrying, onRetry]);

    if (tier === 'offline') {
      const offlineNotice = (
        <div
          className={`fixed inset-0 ${
            mode === 'modal' ? 'z-[100020]' : 'z-[60]'
          } min-h-[100dvh] w-full pointer-events-none flex items-center justify-center pt-[env(safe-area-inset-top,0px)] pb-[env(safe-area-inset-bottom,0px)] pl-[calc(1rem+env(safe-area-inset-left,0px))] pr-[calc(1rem+env(safe-area-inset-right,0px))]`}
        >
          <div className="pointer-events-auto anivora-net-glass-bar anivora-net-slide-in rounded-2xl px-4 py-3.5 flex items-center gap-3 max-w-[340px]">
            <WifiOff className="w-4 h-4 text-[#ff6b72] shrink-0" />
            <span className="text-xs font-semibold text-white/90">Offline · Unable to load screen</span>
            <button
              type="button"
              onClick={() => void handleRetry()}
              disabled={retrying}
              className="iphone-glass-btn-red px-3 min-h-[36px] rounded-xl text-[11px] font-bold text-white shrink-0 cursor-pointer touch-manipulation"
            >
              Retry
            </button>
          </div>
        </div>
      );

      if (typeof document !== 'undefined' && document.body) {
        return createPortal(offlineNotice, document.body);
      }
      return offlineNotice;
    }

    if (!visible) {
      if (mode === 'modal') {
        return (
          <div
            className="fixed inset-0 z-[100020] bg-[#07080c]/90 pointer-events-none"
            aria-hidden="true"
          />
        );
      }
      return null;
    }

    return (
      <CompactGlassLoader
        mode={mode}
        label={tier === 'slow' ? 'Loading...' : undefined}
      />
    );
  }
);
AdaptiveSuspenseFallback.displayName = 'AdaptiveSuspenseFallback';
