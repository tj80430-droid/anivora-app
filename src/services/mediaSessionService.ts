export interface MediaSessionTrackInfo {
  id: string;
  title: string;
  artist: string;
  album?: string;
  artwork?: string;
  durationSec?: number;
}

export interface MediaSessionActionHandlers {
  onPlay: () => void;
  onPause: () => void;
  onPreviousTrack: () => void;
  onNextTrack: () => void;
  onSeekTo: (positionSec: number) => void;
  onSeekBackward?: (offsetSec: number) => void;
  onSeekForward?: (offsetSec: number) => void;
  onStop?: () => void;
}

interface AniVoraMediaNativeBridge {
  updateMediaPlaybackState?: (
    title: string,
    artist: string,
    album: string,
    artworkUrl: string,
    isPlaying: boolean,
    positionMs: number,
    durationMs: number
  ) => void;
  updateMediaPlaybackPosition?: (
    isPlaying: boolean,
    positionMs: number,
    durationMs: number
  ) => void;
  clearMediaPlaybackState?: () => void;
}

interface MediaWindow extends Window {
  AniVoraNative?: AniVoraMediaNativeBridge;
}

let currentHandlers: MediaSessionActionHandlers | null = null;
let nativeListenerAttached = false;
let lastNativePositionSyncAt = 0;
let lastNativePlayingState: boolean | null = null;
let lastNativePositionMs = -1;

const ALL_MEDIA_ACTIONS: MediaSessionAction[] = [
  'play',
  'pause',
  'previoustrack',
  'nexttrack',
  'seekto',
  'seekbackward',
  'seekforward',
  'stop',
];

function guessImageMimeType(url: string): string {
  const clean = url.toLowerCase().split(/[?#]/)[0];
  if (clean.endsWith('.png')) return 'image/png';
  if (clean.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

function resizeArtworkUrl(url: string, targetSize: 96 | 192 | 512): string {
  const trimmed = url.trim();
  if (!trimmed) return '';

  // JioSaavn CDN artwork patterns: _50x50.jpg / _150x150.jpg / _500x500.jpg
  if (/saavncdn\.com/i.test(trimmed)) {
    const mapped = targetSize === 96 ? '150x150' : targetSize === 192 ? '150x150' : '500x500';
    return trimmed.replace(/_\d+x\d+(?=\.(?:jpe?g|png|webp)(?:$|[?#]))/i, `_${mapped}`);
  }

  // iTunes artwork patterns: 100x100bb.jpg / 500x500bb.jpg
  if (/mzstatic\.com/i.test(trimmed)) {
    const mapped = targetSize === 96 ? '100x100bb' : targetSize === 192 ? '300x300bb' : '512x512bb';
    return trimmed.replace(/\d+x\d+bb/i, mapped);
  }

  return trimmed;
}

export function buildMediaArtworkVariants(rawArtwork?: string): {
  mediaImages: MediaImage[];
  bestHttpsUrl: string;
} {
  const clean = typeof rawArtwork === 'string' ? rawArtwork.trim() : '';
  if (clean && /^https?:\/\//i.test(clean)) {
    const img96 = resizeArtworkUrl(clean, 96);
    const img192 = resizeArtworkUrl(clean, 192);
    const img512 = resizeArtworkUrl(clean, 512);
    const mime = guessImageMimeType(img512);
    return {
      mediaImages: [
        { src: img96, sizes: '96x96', type: mime },
        { src: img192, sizes: '192x192', type: mime },
        { src: img512, sizes: '512x512', type: mime },
      ],
      bestHttpsUrl: img512,
    };
  }

  return {
    mediaImages: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    bestHttpsUrl: '',
  };
}

function safeSetActionHandler(action: MediaSessionAction, handler: MediaSessionActionHandler | null): void {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.setActionHandler(action, handler);
  } catch {
    // Some browsers/WebViews do not support every optional MediaSessionAction
  }
}

function ensureNativeMediaActionListener(): void {
  if (typeof window === 'undefined' || nativeListenerAttached) return;
  nativeListenerAttached = true;

  window.addEventListener('anivora-native-media-action', (ev: Event) => {
    const detail = (ev as CustomEvent<{ action?: string; positionSec?: number }>).detail;
    const action = String(detail?.action || '').trim();
    const handlers = currentHandlers;
    if (!handlers || !action) return;

    switch (action) {
      case 'play':
        handlers.onPlay();
        break;
      case 'pause':
        handlers.onPause();
        break;
      case 'previoustrack':
        handlers.onPreviousTrack();
        break;
      case 'nexttrack':
        handlers.onNextTrack();
        break;
      case 'seekto':
        if (typeof detail?.positionSec === 'number' && Number.isFinite(detail.positionSec)) {
          handlers.onSeekTo(Math.max(0, detail.positionSec));
        }
        break;
      case 'seekbackward':
        handlers.onSeekBackward?.(10);
        break;
      case 'seekforward':
        handlers.onSeekForward?.(10);
        break;
      case 'stop':
        if (handlers.onStop) {
          handlers.onStop();
        } else {
          handlers.onPause();
        }
        break;
      default:
        break;
    }
  });
}

export function registerMediaSessionHandlers(handlers: MediaSessionActionHandlers): () => void {
  currentHandlers = handlers;
  ensureNativeMediaActionListener();

  safeSetActionHandler('play', () => currentHandlers?.onPlay());
  safeSetActionHandler('pause', () => currentHandlers?.onPause());
  safeSetActionHandler('previoustrack', () => currentHandlers?.onPreviousTrack());
  safeSetActionHandler('nexttrack', () => currentHandlers?.onNextTrack());
  safeSetActionHandler('seekto', (details) => {
    if (typeof details?.seekTime === 'number' && Number.isFinite(details.seekTime)) {
      currentHandlers?.onSeekTo(Math.max(0, details.seekTime));
    }
  });
  safeSetActionHandler('seekbackward', (details) => {
    const offset =
      typeof details?.seekOffset === 'number' && Number.isFinite(details.seekOffset) && details.seekOffset > 0
        ? details.seekOffset
        : 10;
    currentHandlers?.onSeekBackward?.(offset);
  });
  safeSetActionHandler('seekforward', (details) => {
    const offset =
      typeof details?.seekOffset === 'number' && Number.isFinite(details.seekOffset) && details.seekOffset > 0
        ? details.seekOffset
        : 10;
    currentHandlers?.onSeekForward?.(offset);
  });
  safeSetActionHandler('stop', () => {
    if (currentHandlers?.onStop) {
      currentHandlers.onStop();
    } else {
      currentHandlers?.onPause();
    }
  });

  return () => {
    if (currentHandlers === handlers) {
      currentHandlers = null;
      for (const action of ALL_MEDIA_ACTIONS) {
        safeSetActionHandler(action, null);
      }
    }
  };
}

export function updateMediaSessionTrackAndPlayback(
  track: MediaSessionTrackInfo,
  options: {
    isPlaying: boolean;
    positionSec: number;
    durationSec: number;
  }
): void {
  const { isPlaying, positionSec, durationSec } = options;
  const safeDuration = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : track.durationSec || 0;
  const safePosition =
    Number.isFinite(positionSec) && positionSec >= 0
      ? safeDuration > 0
        ? Math.min(positionSec, safeDuration)
        : positionSec
      : 0;
  const { mediaImages, bestHttpsUrl } = buildMediaArtworkVariants(track.artwork);
  const albumTitle = (track.album || '').trim() || 'AniVora Music';

  if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
    try {
      if (typeof MediaMetadata !== 'undefined') {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: track.title || 'AniVora Music',
          artist: track.artist || 'AniVora',
          album: albumTitle,
          artwork: mediaImages,
        });
      }
      navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
      if (typeof navigator.mediaSession.setPositionState === 'function' && safeDuration > 0) {
        navigator.mediaSession.setPositionState({
          duration: safeDuration,
          playbackRate: isPlaying ? 1 : 0,
          position: safePosition,
        });
      }
    } catch {
      // ignore unsupported MediaSession properties
    }
  }

  if (typeof window !== 'undefined') {
    const w = window as MediaWindow;
    const posMs = Math.max(0, Math.round(safePosition * 1000));
    const durMs = Math.max(0, Math.round(safeDuration * 1000));
    lastNativePositionSyncAt = Date.now();
    lastNativePlayingState = isPlaying;
    lastNativePositionMs = posMs;
    try {
      w.AniVoraNative?.updateMediaPlaybackState?.(
        track.title || 'AniVora Music',
        track.artist || 'AniVora',
        albumTitle,
        bestHttpsUrl,
        Boolean(isPlaying),
        posMs,
        durMs
      );
    } catch {
      // ignore native bridge failures
    }
  }
}

export function updateMediaSessionProgress(options: {
  isPlaying: boolean;
  positionSec: number;
  durationSec: number;
  forceNativeSync?: boolean;
}): void {
  const { isPlaying, positionSec, durationSec, forceNativeSync = false } = options;
  const safeDuration = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  const safePosition =
    Number.isFinite(positionSec) && positionSec >= 0
      ? safeDuration > 0
        ? Math.min(positionSec, safeDuration)
        : positionSec
      : 0;

  if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
    try {
      navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
      if (typeof navigator.mediaSession.setPositionState === 'function' && safeDuration > 0) {
        navigator.mediaSession.setPositionState({
          duration: safeDuration,
          playbackRate: isPlaying ? 1 : 0,
          position: safePosition,
        });
      }
    } catch {
      // ignore
    }
  }

  if (typeof window !== 'undefined') {
    const w = window as MediaWindow;
    if (typeof w.AniVoraNative?.updateMediaPlaybackPosition !== 'function') return;

    const now = Date.now();
    const posMs = Math.max(0, Math.round(safePosition * 1000));
    const durMs = Math.max(0, Math.round(safeDuration * 1000));
    const stateChanged = lastNativePlayingState !== isPlaying;
    const driftExceeded = Math.abs(posMs - lastNativePositionMs) >= 3500;
    const intervalElapsed = now - lastNativePositionSyncAt >= 4500;

    if (forceNativeSync || stateChanged || driftExceeded || intervalElapsed) {
      lastNativePositionSyncAt = now;
      lastNativePlayingState = isPlaying;
      lastNativePositionMs = posMs;
      try {
        w.AniVoraNative.updateMediaPlaybackPosition(Boolean(isPlaying), posMs, durMs);
      } catch {
        // ignore
      }
    }
  }
}

export function clearMediaSessionMetadata(): void {
  lastNativePlayingState = null;
  lastNativePositionMs = -1;

  if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
    try {
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = 'none';
      if (typeof navigator.mediaSession.setPositionState === 'function') {
        navigator.mediaSession.setPositionState();
      }
    } catch {
      // ignore
    }
  }

  if (typeof window !== 'undefined') {
    const w = window as MediaWindow;
    try {
      w.AniVoraNative?.clearMediaPlaybackState?.();
    } catch {
      // ignore
    }
  }
}
