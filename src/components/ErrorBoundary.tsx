import React from 'react';
import { ChevronLeft, RefreshCw, AlertTriangle } from 'lucide-react';
import { exitFullscreenAndUnlock } from '../utils/fullscreenLandscape';
import { isNativeCapacitorApk } from '../utils/apiBaseUrl';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  fallbackTitle?: string;
  onBack?: () => void;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

function cleanupStuckOverlayState(): void {
  if (typeof document === 'undefined') return;
  try {
    delete document.documentElement.dataset.anivoraPlayerOpen;
    delete document.documentElement.dataset.anivoraLivePlayerOpen;
    document.body.style.overflow = '';
  } catch {
    // ignore DOM cleanup errors
  }
  try {
    window.dispatchEvent(
      new CustomEvent('anivora-player-visibility-change', { detail: { open: false } })
    );
  } catch {
    // ignore
  }
  try {
    void exitFullscreenAndUnlock();
  } catch {
    // ignore
  }
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
    };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const msg =
      error instanceof Error
        ? error.message
        : typeof error === 'string'
          ? error
          : 'Unexpected display error';
    return {
      hasError: true,
      errorMessage: msg,
    };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    console.warn('AniVora ErrorBoundary caught render error:', error, info?.componentStack);
    cleanupStuckOverlayState();
  }

  handleRetry = () => {
    const lower = (this.state.errorMessage || '').toLowerCase();
    const isDynamicModuleError =
      lower.includes('failed to fetch dynamically imported module') ||
      lower.includes('error loading dynamically imported module') ||
      lower.includes('importing a module script failed') ||
      lower.includes('chunkloaderror') ||
      lower.includes('loading chunk');

    cleanupStuckOverlayState();

    if (isDynamicModuleError && typeof window !== 'undefined' && !isNativeCapacitorApk()) {
      window.location.reload();
      return;
    }

    this.setState({ hasError: false, errorMessage: '' }, () => {
      try {
        this.props.onReset?.();
      } catch (err) {
        console.warn('ErrorBoundary onReset callback threw:', err);
      }
    });
  };

  handleBack = () => {
    cleanupStuckOverlayState();
    // Always reset hasError so ErrorBoundary unmounts the recovery screen cleanly
    // instead of looping back onto "AniVora Screen Recovery".
    this.setState({ hasError: false, errorMessage: '' }, () => {
      try {
        this.props.onBack?.();
      } catch (err) {
        console.warn('ErrorBoundary onBack callback threw:', err);
      }
    });
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="fixed inset-0 z-[9990] bg-[#0a0a0d] text-white flex flex-col items-center justify-center p-6 select-none">
        {this.props.onBack && (
          <button
            type="button"
            onClick={this.handleBack}
            style={{ zIndex: 9999 }}
            aria-label="Back to Home"
            className="fixed top-[calc(0.85rem+env(safe-area-inset-top,0px))] left-4 w-11 h-11 rounded-full bg-black/85 hover:bg-white/20 border border-white/25 flex items-center justify-center text-white shadow-xl cursor-pointer transition active:scale-95"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
        )}

        <div className="w-full max-w-sm rounded-3xl bg-[#14141a] border border-white/15 p-6 text-center space-y-4 shadow-2xl">
          <div className="w-14 h-14 rounded-2xl bg-red-500/15 border border-red-500/35 flex items-center justify-center mx-auto text-red-400">
            <AlertTriangle className="w-7 h-7" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-base font-bold text-white">
              {this.props.fallbackTitle || 'Unable to load screen'}
            </h2>
            <p className="text-xs text-neutral-400 leading-relaxed">
              Something interrupted playback or data loading. Tap Retry or go back to Home.
            </p>
          </div>
          <div className="flex items-center justify-center gap-3 pt-1">
            <button
              type="button"
              onClick={this.handleRetry}
              className="px-4 py-2.5 rounded-xl bg-[#E50914] hover:bg-red-700 text-xs font-bold text-white flex items-center gap-1.5 cursor-pointer transition active:scale-95"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry</span>
            </button>
            {this.props.onBack && (
              <button
                type="button"
                onClick={this.handleBack}
                className="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-bold text-white cursor-pointer transition active:scale-95"
              >
                Back to Home
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
}
