import { useEffect, useState } from 'react';

export interface CastMediaPayload {
  title?: string;
  subtitle?: string;
  url?: string;
  streamUrl?: string;
  posterUrl?: string;
  isDirectStream?: boolean;
}

export type CastProtocolKind =
  | 'chromecast'
  | 'remote_playback'
  | 'airplay'
  | 'presentation'
  | 'android_wireless';

export interface DiscoveredCastDevice {
  id: string;
  name: string;
  subtitle: string;
  protocol: CastProtocolKind;
  isConnected?: boolean;
}

export interface CastSessionState {
  isConnected: boolean;
  isConnecting: boolean;
  deviceName: string;
  protocol: CastProtocolKind | null;
  statusText: string;
  isMediaPaused: boolean;
  hasActiveRemoteMedia: boolean;
}

export interface CastEnvironmentCapabilities {
  hasAndroidNativeBridge: boolean;
  hasAndroidExternalCast: boolean;
  hasGoogleCastSdk: boolean;
  hasRemotePlayback: boolean;
  hasActiveRemoteVideo: boolean;
  hasAirPlay: boolean;
  hasPresentationApi: boolean;
}

type VideoElementCastLike = HTMLVideoElement & {
  webkitShowPlaybackTargetPicker?: () => void;
  webkitCurrentPlaybackTargetIsWireless?: boolean;
};

interface PresentationConnectionLike {
  state?: string;
  send?: (data: string) => void;
  close?: () => void;
  terminate?: () => void;
  addEventListener?: (type: string, listener: EventListenerOrEventListenerObject) => void;
}

interface PresentationAvailabilityLike {
  value: boolean;
  addEventListener?: (type: string, listener: EventListenerOrEventListenerObject) => void;
}

interface PresentationRequestLike {
  getAvailability?: () => Promise<PresentationAvailabilityLike>;
  start: () => Promise<PresentationConnectionLike>;
}

interface GoogleCastMediaSessionLike {
  playerState?: string;
  play?: (
    request: unknown,
    successCallback?: () => void,
    errorCallback?: (err: unknown) => void
  ) => void;
  pause?: (
    request: unknown,
    successCallback?: () => void,
    errorCallback?: (err: unknown) => void
  ) => void;
  addUpdateListener?: (listener: (isAlive: boolean) => void) => void;
  removeUpdateListener?: (listener: (isAlive: boolean) => void) => void;
}

interface GoogleCastSessionLike {
  getCastDevice?: () => { friendlyName?: string };
  getMediaSession?: () => GoogleCastMediaSessionLike | null;
  loadMedia?: (request: unknown) => Promise<unknown>;
  endSession?: (stopCasting: boolean) => void;
}

interface GoogleCastContextLike {
  setOptions: (options: { receiverApplicationId: string; autoJoinPolicy?: string }) => void;
  getCastState: () => string;
  getCurrentSession: () => GoogleCastSessionLike | null;
  requestSession: () => Promise<string | null>;
  endCurrentSession: (stopCasting: boolean) => void;
  addEventListener: (type: string, listener: (event: unknown) => void) => void;
}

interface ChromeCastWindow extends Window {
  __onGCastApiAvailable?: (isAvailable: boolean) => void;
  cast?: {
    framework?: {
      CastContext?: {
        getInstance: () => GoogleCastContextLike;
      };
      CastContextEventType?: {
        CAST_STATE_CHANGED: string;
        SESSION_STATE_CHANGED: string;
      };
      CastState?: {
        NO_DEVICES_AVAILABLE: string;
        NOT_CONNECTED: string;
        CONNECTING: string;
        CONNECTED: string;
      };
    };
  };
  chrome?: {
    cast?: {
      AutoJoinPolicy?: {
        ORIGIN_SCOPED: string;
      };
      media?: {
        DEFAULT_MEDIA_RECEIVER_APP_ID: string;
        MediaInfo: new (contentId: string, contentType: string) => {
          metadata?: unknown;
          streamType?: string;
        };
        GenericMediaMetadata: new () => {
          title?: string;
          subtitle?: string;
          images?: Array<{ url: string }>;
        };
        LoadRequest: new (mediaInfo: unknown) => {
          autoplay?: boolean;
          currentTime?: number;
        };
        StreamType?: {
          BUFFERED: string;
          LIVE: string;
        };
      };
      Image?: new (url: string) => { url: string };
    };
  };
  PresentationRequest?: new (urls: string[]) => PresentationRequestLike;
  AniVoraNative?: {
    openCastSettings?: () => boolean;
    openExternalVideoCast?: (streamUrl: string, title: string) => boolean;
    shareStreamLink?: (shareUrl: string, title: string) => boolean;
  };
}

let activeCastMediaState: CastMediaPayload | null = null;
let castSessionState: CastSessionState = {
  isConnected: false,
  isConnecting: false,
  deviceName: '',
  protocol: null,
  statusText: '',
  isMediaPaused: false,
  hasActiveRemoteMedia: false,
};

let activePresentationConnection: PresentationConnectionLike | null = null;
let castSdkInitialized = false;
let castSdkLoadPromise: Promise<boolean> | null = null;
let lastLoadedCastMediaKey = '';
const boundVideoElements = new WeakSet<HTMLVideoElement>();
const boundGoogleMediaSessions = new WeakSet<object>();
const sessionListeners = new Set<(state: CastSessionState) => void>();

function notifySessionListeners(): void {
  const snapshot: CastSessionState = { ...castSessionState };
  sessionListeners.forEach((listener) => {
    try {
      listener(snapshot);
    } catch {
      // ignore subscriber errors
    }
  });
}

function updateCastSessionState(patch: Partial<CastSessionState>): void {
  castSessionState = { ...castSessionState, ...patch };
  notifySessionListeners();
}

export function getCastSessionState(): CastSessionState {
  return { ...castSessionState };
}

export function subscribeCastSessionState(
  listener: (state: CastSessionState) => void
): () => void {
  sessionListeners.add(listener);
  listener({ ...castSessionState });
  return () => {
    sessionListeners.delete(listener);
  };
}

export function useCastSessionState(): CastSessionState {
  const [state, setState] = useState<CastSessionState>(() => getCastSessionState());
  useEffect(() => subscribeCastSessionState(setState), []);
  return state;
}

export function isLikelyDirectVideoStreamUrl(url?: string | null): boolean {
  if (!url) return false;
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed) || trimmed.startsWith('blob:')) return false;
  const clean = trimmed.toLowerCase().split(/[?#]/)[0];
  if (
    clean.endsWith('.mp4') ||
    clean.endsWith('.m3u8') ||
    clean.endsWith('.webm') ||
    clean.endsWith('.mpd') ||
    clean.endsWith('.mkv') ||
    clean.endsWith('.mov')
  ) {
    return true;
  }
  if (/\/(hls|m3u8|stream|video|master\.txt)\b/i.test(trimmed) && !/\.(html?|php|aspx?)$/i.test(clean)) {
    return true;
  }
  return false;
}

function resolveCastableStreamUrl(media?: CastMediaPayload | null): string {
  const videoEl = getActiveVideoElement();
  const candidates = [
    media?.streamUrl,
    videoEl?.currentSrc,
    videoEl?.src,
  ];
  for (const raw of candidates) {
    const clean = String(raw || '').trim();
    if (clean && /^https?:\/\//i.test(clean) && !clean.startsWith('blob:')) {
      return clean;
    }
  }
  return '';
}

export function isCastableDirectMedia(media?: CastMediaPayload | null): boolean {
  const videoEl = getActiveVideoElement();
  if (videoEl && (videoEl.currentSrc || videoEl.src)) {
    const src = (videoEl.currentSrc || videoEl.src || '').trim();
    if (/^https?:\/\//i.test(src) && !src.startsWith('blob:')) {
      return true;
    }
  }
  if (media?.isDirectStream) {
    return Boolean(resolveCastableStreamUrl(media));
  }
  const stream = resolveCastableStreamUrl(media);
  return Boolean(stream && isLikelyDirectVideoStreamUrl(stream));
}

export function setActiveCastMedia(media: CastMediaPayload | null): void {
  activeCastMediaState = media ? { ...media } : null;
  if (!activeCastMediaState) {
    lastLoadedCastMediaKey = '';
    return;
  }
  if (castSessionState.isConnected && castSessionState.protocol === 'chromecast') {
    const streamKey = `${activeCastMediaState.title || ''}|${activeCastMediaState.subtitle || ''}|${activeCastMediaState.streamUrl || ''}`;
    if (streamKey !== lastLoadedCastMediaKey && isCastableDirectMedia(activeCastMediaState)) {
      lastLoadedCastMediaKey = streamKey;
      void loadMediaIntoGoogleCastSession(activeCastMediaState);
    }
  }
}

export function getActiveCastMedia(): CastMediaPayload | null {
  return activeCastMediaState ? { ...activeCastMediaState } : null;
}

function getActiveVideoElement(): VideoElementCastLike | null {
  if (typeof document === 'undefined') return null;
  const videos = Array.from(document.querySelectorAll('video')) as VideoElementCastLike[];
  if (videos.length === 0) return null;
  const withSrc = videos.find((v) => Boolean(v.currentSrc || v.src));
  return withSrc || videos[0];
}

export function bindCastVideoElementListeners(videoEl: HTMLVideoElement | null): void {
  if (!videoEl || boundVideoElements.has(videoEl)) return;
  boundVideoElements.add(videoEl);

  const castVid = videoEl as VideoElementCastLike;
  const remote = castVid.remote;
  if (remote && typeof remote.addEventListener === 'function') {
    const syncRemoteState = () => {
      if (remote.state === 'connected') {
        updateCastSessionState({
          isConnected: true,
          isConnecting: false,
          deviceName: castSessionState.deviceName || 'Wireless TV Display',
          protocol: 'remote_playback',
          statusText: 'Streaming on Wireless TV Display',
          isMediaPaused: castVid.paused,
          hasActiveRemoteMedia: true,
        });
      } else if (remote.state === 'connecting') {
        updateCastSessionState({
          isConnected: false,
          isConnecting: true,
          protocol: 'remote_playback',
          statusText: 'Connecting to TV Display...',
        });
      } else if (castSessionState.protocol === 'remote_playback') {
        updateCastSessionState({
          isConnected: false,
          isConnecting: false,
          deviceName: '',
          protocol: null,
          statusText: '',
          isMediaPaused: false,
          hasActiveRemoteMedia: false,
        });
      }
    };
    remote.addEventListener('connecting', syncRemoteState);
    remote.addEventListener('connect', syncRemoteState);
    remote.addEventListener('disconnect', syncRemoteState);
  }

  const onAirPlayWirelessChange = () => {
    if (castVid.webkitCurrentPlaybackTargetIsWireless) {
      updateCastSessionState({
        isConnected: true,
        isConnecting: false,
        deviceName: 'AirPlay TV',
        protocol: 'airplay',
        statusText: 'Streaming via AirPlay',
        isMediaPaused: castVid.paused,
        hasActiveRemoteMedia: true,
      });
    } else if (castSessionState.protocol === 'airplay') {
      updateCastSessionState({
        isConnected: false,
        isConnecting: false,
        deviceName: '',
        protocol: null,
        statusText: '',
        isMediaPaused: false,
        hasActiveRemoteMedia: false,
      });
    }
  };
  castVid.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', onAirPlayWirelessChange);
}

function isNativeAndroidWebView(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as ChromeCastWindow;
  if (typeof w.AniVoraNative?.openCastSettings === 'function') return true;
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  return /\bwv\b/i.test(ua);
}

export function getCastEnvironmentCapabilities(): CastEnvironmentCapabilities {
  if (typeof window === 'undefined') {
    return {
      hasAndroidNativeBridge: false,
      hasAndroidExternalCast: false,
      hasGoogleCastSdk: false,
      hasRemotePlayback: false,
      hasActiveRemoteVideo: false,
      hasAirPlay: false,
      hasPresentationApi: false,
    };
  }
  const w = window as ChromeCastWindow;
  const videoEl = getActiveVideoElement();
  const hasGoogleCastSdk = Boolean(w.cast?.framework?.CastContext && w.chrome?.cast);
  const hasActiveRemoteVideo = Boolean(
    videoEl && (videoEl.currentSrc || videoEl.src) && videoEl.remote && typeof videoEl.remote.prompt === 'function'
  );
  const hasRemotePlayback = Boolean(hasActiveRemoteVideo || 'RemotePlayback' in window);
  const hasAirPlay = Boolean(
    (videoEl && typeof videoEl.webkitShowPlaybackTargetPicker === 'function') ||
      'WebKitPlaybackTargetAvailabilityEvent' in window
  );
  const hasPresentationApi = typeof w.PresentationRequest === 'function';
  const hasAndroidNativeBridge = typeof w.AniVoraNative?.openCastSettings === 'function';
  const hasAndroidExternalCast = typeof w.AniVoraNative?.openExternalVideoCast === 'function';

  return {
    hasAndroidNativeBridge,
    hasAndroidExternalCast,
    hasGoogleCastSdk,
    hasRemotePlayback,
    hasActiveRemoteVideo,
    hasAirPlay,
    hasPresentationApi,
  };
}

function attachGoogleMediaSessionListener(session: GoogleCastSessionLike | null | undefined): void {
  const mediaSession = session?.getMediaSession?.();
  if (!mediaSession) {
    if (castSessionState.protocol === 'chromecast') {
      updateCastSessionState({
        hasActiveRemoteMedia: false,
        isMediaPaused: false,
      });
    }
    return;
  }

  const paused = mediaSession.playerState === 'PAUSED' || mediaSession.playerState === 'IDLE';
  updateCastSessionState({
    hasActiveRemoteMedia: true,
    isMediaPaused: paused,
  });

  if (!boundGoogleMediaSessions.has(mediaSession) && typeof mediaSession.addUpdateListener === 'function') {
    boundGoogleMediaSessions.add(mediaSession);
    mediaSession.addUpdateListener((isAlive) => {
      if (!isAlive) {
        updateCastSessionState({ hasActiveRemoteMedia: false, isMediaPaused: false });
        return;
      }
      const nextPaused = mediaSession.playerState === 'PAUSED' || mediaSession.playerState === 'IDLE';
      updateCastSessionState({
        hasActiveRemoteMedia: true,
        isMediaPaused: nextPaused,
      });
    });
  }
}

function initializeGoogleCastContextOnce(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as ChromeCastWindow;
  const CastContext = w.cast?.framework?.CastContext;
  const chromeCast = w.chrome?.cast;
  if (!CastContext || !chromeCast?.media) return false;

  try {
    const context = CastContext.getInstance();
    if (!castSdkInitialized) {
      context.setOptions({
        receiverApplicationId: chromeCast.media.DEFAULT_MEDIA_RECEIVER_APP_ID,
        autoJoinPolicy: chromeCast.AutoJoinPolicy?.ORIGIN_SCOPED,
      });

      const eventTypes = w.cast?.framework?.CastContextEventType;
      if (eventTypes?.CAST_STATE_CHANGED) {
        context.addEventListener(eventTypes.CAST_STATE_CHANGED, () => {
          syncFromGoogleCastContext(context);
        });
      }
      if (eventTypes?.SESSION_STATE_CHANGED) {
        context.addEventListener(eventTypes.SESSION_STATE_CHANGED, () => {
          syncFromGoogleCastContext(context);
        });
      }
      castSdkInitialized = true;
    }
    syncFromGoogleCastContext(context);
    return true;
  } catch {
    return false;
  }
}

function syncFromGoogleCastContext(context: GoogleCastContextLike): void {
  const state = context.getCastState?.();
  const session = context.getCurrentSession?.();
  if (state === 'CONNECTED' && session) {
    const deviceName = session.getCastDevice?.()?.friendlyName || 'Chromecast TV';
    const mediaSession = session.getMediaSession?.();
    const isPaused = mediaSession?.playerState === 'PAUSED';
    updateCastSessionState({
      isConnected: true,
      isConnecting: false,
      deviceName,
      protocol: 'chromecast',
      statusText: mediaSession ? `Casting to ${deviceName}` : `Connected to ${deviceName}`,
      hasActiveRemoteMedia: Boolean(mediaSession),
      isMediaPaused: Boolean(isPaused),
    });
    attachGoogleMediaSessionListener(session);
  } else if (state === 'CONNECTING') {
    updateCastSessionState({
      isConnecting: true,
      statusText: 'Connecting to Chromecast...',
    });
  } else if (castSessionState.protocol === 'chromecast') {
    lastLoadedCastMediaKey = '';
    updateCastSessionState({
      isConnected: false,
      isConnecting: false,
      deviceName: '',
      protocol: null,
      statusText: '',
      isMediaPaused: false,
      hasActiveRemoteMedia: false,
    });
  }
}

export async function ensureGoogleCastSdkLoaded(timeoutMs = 2400): Promise<boolean> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (isNativeAndroidWebView()) return false;

  const w = window as ChromeCastWindow;
  if (w.cast?.framework?.CastContext && w.chrome?.cast) {
    return initializeGoogleCastContextOnce();
  }

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const isChromium = /chrome|crios|edg/i.test(ua) && !/opr\//i.test(ua);
  if (!isChromium) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;

  if (!castSdkLoadPromise) {
    castSdkLoadPromise = new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        if (!ok) {
          // Never permanently cache a transient failure or timeout so retries always try cleanly
          castSdkLoadPromise = null;
        }
        resolve(ok);
      };

      const timer = window.setTimeout(() => done(false), timeoutMs);
      const prevCallback = w.__onGCastApiAvailable;
      w.__onGCastApiAvailable = (isAvailable: boolean) => {
        window.clearTimeout(timer);
        if (typeof prevCallback === 'function') {
          try {
            prevCallback(isAvailable);
          } catch {
            // ignore
          }
        }
        if (isAvailable) {
          done(initializeGoogleCastContextOnce());
        } else {
          done(false);
        }
      };

      const existingScript = document.querySelector<HTMLScriptElement>(
        'script[src*="gstatic.com/cv/js/sender/v1/cast_sender.js"]'
      );
      if (existingScript) {
        return;
      }

      const script = document.createElement('script');
      script.src = 'https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1';
      script.async = true;
      script.onerror = () => {
        window.clearTimeout(timer);
        done(false);
      };
      document.head.appendChild(script);
    });
  }

  return castSdkLoadPromise;
}

function guessContentType(url: string): string {
  const clean = url.toLowerCase().split(/[?#]/)[0];
  if (clean.endsWith('.m3u8')) return 'application/x-mpegurl';
  if (clean.endsWith('.webm')) return 'video/webm';
  if (clean.endsWith('.mpd')) return 'application/dash+xml';
  return 'video/mp4';
}

export interface LoadMediaResult {
  loaded: boolean;
  reason?: string;
}

export async function loadMediaIntoGoogleCastSession(
  media: CastMediaPayload
): Promise<LoadMediaResult> {
  if (typeof window === 'undefined') {
    return { loaded: false, reason: 'Cast session unavailable.' };
  }
  const w = window as ChromeCastWindow;
  const context = w.cast?.framework?.CastContext?.getInstance?.();
  const session = context?.getCurrentSession?.();
  const castMediaNs = w.chrome?.cast?.media;
  if (!session?.loadMedia || !castMediaNs?.MediaInfo || !castMediaNs?.LoadRequest) {
    return { loaded: false, reason: 'No active Chromecast session found.' };
  }

  const videoEl = getActiveVideoElement();
  const streamUrl = resolveCastableStreamUrl(media);
  if (!streamUrl) {
    return {
      loaded: false,
      reason: 'Start playing a video first to send its stream to your TV.',
    };
  }
  if (!isCastableDirectMedia(media)) {
    return {
      loaded: false,
      reason: 'This server uses an embedded web player. Switch to a Direct HD server slot to cast directly, or use Wireless Screen Cast.',
    };
  }

  try {
    const contentType = guessContentType(streamUrl);
    const mediaInfo = new castMediaNs.MediaInfo(streamUrl, contentType);
    if (castMediaNs.StreamType?.BUFFERED) {
      mediaInfo.streamType = castMediaNs.StreamType.BUFFERED;
    }
    const metadata = new castMediaNs.GenericMediaMetadata();
    metadata.title = media.title || 'AniVora Stream';
    if (media.subtitle) metadata.subtitle = media.subtitle;
    if (media.posterUrl && /^https?:\/\//i.test(media.posterUrl) && w.chrome?.cast?.Image) {
      metadata.images = [new w.chrome.cast.Image(media.posterUrl)];
    }
    mediaInfo.metadata = metadata;

    const loadRequest = new castMediaNs.LoadRequest(mediaInfo);
    loadRequest.autoplay = true;
    if (videoEl && Number.isFinite(videoEl.currentTime) && videoEl.currentTime > 1) {
      loadRequest.currentTime = videoEl.currentTime;
    }
    await session.loadMedia(loadRequest);
    if (videoEl && !videoEl.paused) {
      videoEl.pause();
    }
    const friendly = session.getCastDevice?.()?.friendlyName || castSessionState.deviceName || 'Chromecast TV';
    updateCastSessionState({
      hasActiveRemoteMedia: true,
      isMediaPaused: false,
      statusText: `Casting ${media.title || 'video'} on ${friendly}`,
    });
    attachGoogleMediaSessionListener(session);
    return { loaded: true };
  } catch {
    return {
      loaded: false,
      reason: 'TV receiver could not load this stream URL. Try another server slot or Wireless Screen Cast.',
    };
  }
}

export async function toggleCastPlayPause(): Promise<{ ok: boolean; paused?: boolean; message: string }> {
  if (typeof window === 'undefined') {
    return { ok: false, message: 'Cast control unavailable.' };
  }

  if (castSessionState.protocol === 'chromecast') {
    const w = window as ChromeCastWindow;
    const context = w.cast?.framework?.CastContext?.getInstance?.();
    const session = context?.getCurrentSession?.();
    const mediaSession = session?.getMediaSession?.();
    if (!mediaSession) {
      return { ok: false, message: 'No active video is loaded on Chromecast yet.' };
    }
    const shouldPlay = mediaSession.playerState === 'PAUSED' || mediaSession.playerState === 'IDLE';
    return new Promise((resolve) => {
      if (shouldPlay && typeof mediaSession.play === 'function') {
        mediaSession.play(
          null,
          () => {
            updateCastSessionState({ isMediaPaused: false });
            resolve({ ok: true, paused: false, message: 'Resumed playback on TV.' });
          },
          () => {
            resolve({ ok: false, message: 'Could not resume TV playback.' });
          }
        );
      } else if (!shouldPlay && typeof mediaSession.pause === 'function') {
        mediaSession.pause(
          null,
          () => {
            updateCastSessionState({ isMediaPaused: true });
            resolve({ ok: true, paused: true, message: 'Paused playback on TV.' });
          },
          () => {
            resolve({ ok: false, message: 'Could not pause TV playback.' });
          }
        );
      } else {
        resolve({ ok: false, message: 'TV playback controls unavailable for this receiver.' });
      }
    });
  }

  const videoEl = getActiveVideoElement();
  if (videoEl) {
    try {
      if (videoEl.paused) {
        await videoEl.play();
        updateCastSessionState({ isMediaPaused: false });
        return { ok: true, paused: false, message: 'Resumed playback on TV.' };
      }
      videoEl.pause();
      updateCastSessionState({ isMediaPaused: true });
      return { ok: true, paused: true, message: 'Paused playback on TV.' };
    } catch {
      return { ok: false, message: 'Use your TV remote or video player controls.' };
    }
  }

  return { ok: false, message: 'Use your TV remote or player controls.' };
}

export async function resendMediaToConnectedTv(
  mediaPayload?: CastMediaPayload | null
): Promise<{ ok: boolean; message: string }> {
  const effectiveMedia: CastMediaPayload = {
    ...(activeCastMediaState || {}),
    ...(mediaPayload || {}),
  };

  if (castSessionState.protocol === 'chromecast') {
    const res = await loadMediaIntoGoogleCastSession(effectiveMedia);
    return {
      ok: res.loaded,
      message: res.loaded
        ? `Sent "${effectiveMedia.title || 'current video'}" to ${castSessionState.deviceName || 'TV'}.`
        : res.reason || 'Could not send current stream to TV.',
    };
  }

  if (castSessionState.protocol === 'presentation' && activePresentationConnection?.send) {
    try {
      activePresentationConnection.send(
        JSON.stringify({
          type: 'ANIVORA_CAST_MEDIA',
          title: effectiveMedia.title || 'AniVora',
          streamUrl: resolveCastableStreamUrl(effectiveMedia) || effectiveMedia.url || '',
          posterUrl: effectiveMedia.posterUrl || '',
        })
      );
      return { ok: true, message: 'Synced current title with Smart TV Display.' };
    } catch {
      return { ok: false, message: 'Smart TV display did not accept sync update.' };
    }
  }

  return {
    ok: false,
    message: 'Play a video directly in AniVora and it will mirror automatically.',
  };
}

export interface DiscoverCastOptions {
  targetUrl?: string;
  minScanDurationMs?: number;
  signal?: AbortSignal;
}

/**
 * Performs multi-protocol real TV & Cast receiver discovery
 * (Google Cast SDK, HTML5 Remote Playback API, Apple AirPlay, Presentation API)
 * while maintaining the clean discovery scan window before reporting available devices or empty state.
 */
export async function discoverCastDevices(
  options: DiscoverCastOptions = {}
): Promise<DiscoveredCastDevice[]> {
  const { targetUrl, minScanDurationMs = 3400, signal } = options;
  const startedAt = Date.now();
  const discovered = new Map<string, DiscoveredCastDevice>();
  const videoEl = getActiveVideoElement();
  if (videoEl) {
    bindCastVideoElementListeners(videoEl);
  }

  if (castSessionState.isConnected && castSessionState.deviceName) {
    discovered.set(`active-${castSessionState.protocol || 'chromecast'}`, {
      id: `active-${castSessionState.protocol || 'chromecast'}`,
      name: castSessionState.deviceName,
      subtitle: 'Currently connected',
      protocol: castSessionState.protocol || 'chromecast',
      isConnected: true,
    });
  }

  // Inside the Android app the web cast APIs cannot see any TV, so offer the
  // phone's own Cast / Wireless Display picker as a tappable entry.
  if (typeof (window as ChromeCastWindow).AniVoraNative?.openCastSettings === 'function') {
    discovered.set('android-wireless', {
      id: 'android-wireless',
      name: 'Smart TV / Wireless Display',
      subtitle: 'Tap to choose your TV',
      protocol: 'android_wireless',
    });
  }

  // 1. Google Cast SDK probe
  const castProbe = ensureGoogleCastSdkLoaded(2200)
    .then((ready) => {
      if (!ready || signal?.aborted) return;
      const w = window as ChromeCastWindow;
      const ctx = w.cast?.framework?.CastContext?.getInstance?.();
      const state = ctx?.getCastState?.();
      if (state === 'NOT_CONNECTED' || state === 'CONNECTED' || state === 'CONNECTING') {
        const session = ctx?.getCurrentSession?.();
        const friendly = session?.getCastDevice?.()?.friendlyName;
        discovered.set('chromecast', {
          id: 'chromecast',
          name: friendly || 'Chromecast / Google TV',
          subtitle:
            state === 'CONNECTED'
              ? 'Connected via Google Cast'
              : 'Tap to select TV receiver',
          protocol: 'chromecast',
          isConnected: state === 'CONNECTED',
        });
      }
    })
    .catch(() => {});

  // 2. HTML5 Remote Playback availability probe
  let remoteWatchId: number | null = null;
  const remoteProbe = new Promise<void>((resolve) => {
    const remote = videoEl?.remote;
    if (!remote) {
      resolve();
      return;
    }
    if (remote.state === 'connected' || remote.state === 'connecting') {
      discovered.set('remote-playback', {
        id: 'remote-playback',
        name: 'Wireless TV Display',
        subtitle: remote.state === 'connected' ? 'Connected to TV' : 'Connecting...',
        protocol: 'remote_playback',
        isConnected: remote.state === 'connected',
      });
      resolve();
      return;
    }
    if (typeof remote.watchAvailability !== 'function') {
      resolve();
      return;
    }

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      resolve();
    };
    const timer = window.setTimeout(finish, 2200);
    remote
      .watchAvailability((available) => {
        if (available && !signal?.aborted) {
          discovered.set('remote-playback', {
            id: 'remote-playback',
            name: 'Smart TV / Chromecast',
            subtitle: 'Wireless playback ready',
            protocol: 'remote_playback',
          });
        }
        window.clearTimeout(timer);
        finish();
      })
      .then((watchId) => {
        remoteWatchId = watchId;
      })
      .catch(() => {
        window.clearTimeout(timer);
        finish();
      });
  });

  // 3. Apple AirPlay target availability probe
  const airPlayProbe = new Promise<void>((resolve) => {
    if (!videoEl || typeof videoEl.webkitShowPlaybackTargetPicker !== 'function') {
      resolve();
      return;
    }
    if (videoEl.webkitCurrentPlaybackTargetIsWireless) {
      discovered.set('airplay', {
        id: 'airplay',
        name: 'Apple TV / AirPlay',
        subtitle: 'Connected wirelessly',
        protocol: 'airplay',
        isConnected: true,
      });
      resolve();
      return;
    }
    let done = false;
    const cleanupAndResolve = () => {
      if (done) return;
      done = true;
      videoEl.removeEventListener('webkitplaybacktargetavailabilitychanged', onAvail as EventListener);
      resolve();
    };
    const onAvail = (ev: Event & { availability?: string }) => {
      if (ev.availability === 'available' && !signal?.aborted) {
        discovered.set('airplay', {
          id: 'airplay',
          name: 'AirPlay TV / Apple TV',
          subtitle: 'Tap to choose AirPlay display',
          protocol: 'airplay',
        });
      }
      cleanupAndResolve();
    };
    videoEl.addEventListener('webkitplaybacktargetavailabilitychanged', onAvail as EventListener);
    window.setTimeout(cleanupAndResolve, 1400);
  });

  // 4. W3C Presentation API probe
  const presentationProbe = new Promise<void>((resolve) => {
    const w = window as ChromeCastWindow;
    if (typeof w.PresentationRequest !== 'function') {
      resolve();
      return;
    }
    try {
      const reqUrl = targetUrl || window.location.href;
      const req = new w.PresentationRequest([reqUrl]);
      if (typeof req.getAvailability !== 'function') {
        resolve();
        return;
      }
      const timer = window.setTimeout(resolve, 1600);
      req
        .getAvailability()
        .then((availability) => {
          window.clearTimeout(timer);
          if (availability?.value && !signal?.aborted) {
            discovered.set('presentation', {
              id: 'presentation',
              name: 'Smart TV Display',
              subtitle: 'Presentation cast available',
              protocol: 'presentation',
            });
          }
          resolve();
        })
        .catch(() => {
          window.clearTimeout(timer);
          resolve();
        });
    } catch {
      resolve();
    }
  });

  await Promise.allSettled([castProbe, remoteProbe, airPlayProbe, presentationProbe]);

  if (remoteWatchId !== null && videoEl?.remote?.cancelWatchAvailability) {
    void videoEl.remote.cancelWatchAvailability(remoteWatchId).catch(() => {});
  }

  if (signal?.aborted) return [];

  const elapsed = Date.now() - startedAt;
  const targetMinDuration = discovered.size > 0 ? Math.min(1100, minScanDurationMs) : minScanDurationMs;
  const remaining = Math.max(0, targetMinDuration - elapsed);

  if (remaining > 0) {
    await new Promise<void>((resolve) => {
      const timer = window.setTimeout(resolve, remaining);
      const onAbort = () => {
        window.clearTimeout(timer);
        resolve();
      };
      if (signal) {
        if (signal.aborted) {
          onAbort();
        } else {
          signal.addEventListener('abort', onAbort, { once: true });
        }
      }
    });
  }

  if (signal?.aborted) return [];
  return Array.from(discovered.values());
}

export interface ConnectCastResult {
  connected: boolean;
  cancelled?: boolean;
  deviceName?: string;
  message: string;
}

export async function connectToCastDevice(
  device: DiscoveredCastDevice,
  mediaPayload?: CastMediaPayload | null
): Promise<ConnectCastResult> {
  const effectiveMedia: CastMediaPayload = {
    ...(activeCastMediaState || {}),
    ...(mediaPayload || {}),
  };
  const w = window as ChromeCastWindow;
  const videoEl = getActiveVideoElement();
  if (videoEl) {
    bindCastVideoElementListeners(videoEl);
  }

  if (device.protocol === 'chromecast') {
    const ready = await ensureGoogleCastSdkLoaded(2400);
    const context = w.cast?.framework?.CastContext?.getInstance?.();
    if (!ready || !context) {
      return {
        connected: false,
        message: 'Google Cast is not available in this browser.',
      };
    }

    try {
      updateCastSessionState({ isConnecting: true, statusText: 'Connecting to Chromecast...' });
      const errCode = await context.requestSession();
      if (errCode) {
        updateCastSessionState({ isConnecting: false, statusText: '' });
        const cancelled = String(errCode).toLowerCase().includes('cancel');
        return {
          connected: false,
          cancelled,
          message: cancelled
            ? 'Device selection cancelled.'
            : 'Could not connect to Chromecast receiver.',
        };
      }
      const session = context.getCurrentSession();
      const friendlyName = session?.getCastDevice?.()?.friendlyName || 'Chromecast TV';
      updateCastSessionState({
        isConnected: true,
        isConnecting: false,
        deviceName: friendlyName,
        protocol: 'chromecast',
        statusText: `Connected to ${friendlyName}`,
      });
      if (resolveCastableStreamUrl(effectiveMedia)) {
        const loadResult = await loadMediaIntoGoogleCastSession(effectiveMedia);
        if (!loadResult.loaded && loadResult.reason) {
          return {
            connected: true,
            deviceName: friendlyName,
            message: `Connected to ${friendlyName}. ${loadResult.reason}`,
          };
        }
      }
      return {
        connected: true,
        deviceName: friendlyName,
        message: `Connected to ${friendlyName}`,
      };
    } catch (err: unknown) {
      updateCastSessionState({ isConnecting: false, statusText: '' });
      const msg = err instanceof Error ? err.message : '';
      const cancelled = /cancel/i.test(msg) || /cancel/i.test(String(err));
      return {
        connected: false,
        cancelled,
        message: cancelled
          ? 'Device selection cancelled.'
          : 'Could not connect to Chromecast. Ensure both devices share the same Wi-Fi.',
      };
    }
  }

  if (device.protocol === 'remote_playback') {
    const remote = videoEl?.remote;
    if (!remote?.prompt) {
      return {
        connected: false,
        message: 'Start playing a video first to use Browser Remote Playback.',
      };
    }
    try {
      updateCastSessionState({ isConnecting: true, statusText: 'Opening TV picker...' });
      await remote.prompt();
      const isNowConnected = remote.state === 'connected' || remote.state === 'connecting';
      updateCastSessionState({
        isConnected: isNowConnected,
        isConnecting: remote.state === 'connecting',
        deviceName: 'Wireless TV Display',
        protocol: 'remote_playback',
        statusText: isNowConnected ? 'Streaming on TV Display' : 'Cast picker opened',
        hasActiveRemoteMedia: isNowConnected,
        isMediaPaused: Boolean(videoEl?.paused),
      });
      return {
        connected: isNowConnected,
        deviceName: 'Wireless TV Display',
        message: isNowConnected
          ? 'Cast target selected. Streaming on TV display.'
          : 'Select a TV device from your browser cast menu.',
      };
    } catch (err: unknown) {
      updateCastSessionState({ isConnecting: false, statusText: '' });
      const name = (err as { name?: string })?.name || '';
      if (name === 'AbortError') {
        return { connected: false, cancelled: true, message: 'Device selection cancelled.' };
      }
      if (name === 'InvalidStateError') {
        return {
          connected: false,
          message: 'Switch to a Direct HD server and start playback to cast via browser picker.',
        };
      }
      return {
        connected: false,
        message: 'No compatible wireless TV device responded.',
      };
    }
  }

  if (device.protocol === 'airplay') {
    if (!videoEl || typeof videoEl.webkitShowPlaybackTargetPicker !== 'function') {
      return { connected: false, message: 'Start playing a video to pick an AirPlay TV.' };
    }
    try {
      videoEl.webkitShowPlaybackTargetPicker();
      updateCastSessionState({
        isConnected: true,
        isConnecting: false,
        deviceName: 'AirPlay TV',
        protocol: 'airplay',
        statusText: 'AirPlay target picker opened',
        hasActiveRemoteMedia: true,
        isMediaPaused: Boolean(videoEl.paused),
      });
      return {
        connected: true,
        deviceName: 'AirPlay TV',
        message: 'AirPlay picker opened. Select your Apple TV or Smart TV.',
      };
    } catch {
      return { connected: false, message: 'Unable to open AirPlay picker.' };
    }
  }

  if (device.protocol === 'presentation') {
    if (typeof w.PresentationRequest !== 'function') {
      return { connected: false, message: 'Display casting is unavailable on this browser.' };
    }
    try {
      const targetUrl = effectiveMedia.url || window.location.href;
      const request = new w.PresentationRequest([targetUrl]);
      const connection = await request.start();
      activePresentationConnection = connection;
      try {
        connection.send?.(
          JSON.stringify({
            type: 'ANIVORA_CAST_MEDIA',
            title: effectiveMedia.title || 'AniVora',
            streamUrl: resolveCastableStreamUrl(effectiveMedia) || effectiveMedia.url || '',
            posterUrl: effectiveMedia.posterUrl || '',
          })
        );
      } catch {
        // ignore send errors if receiver handles URL directly
      }
      connection.addEventListener?.('close', () => {
        if (activePresentationConnection === connection) activePresentationConnection = null;
        updateCastSessionState({
          isConnected: false,
          isConnecting: false,
          deviceName: '',
          protocol: null,
          statusText: '',
          isMediaPaused: false,
          hasActiveRemoteMedia: false,
        });
      });
      connection.addEventListener?.('terminate', () => {
        if (activePresentationConnection === connection) activePresentationConnection = null;
        updateCastSessionState({
          isConnected: false,
          isConnecting: false,
          deviceName: '',
          protocol: null,
          statusText: '',
          isMediaPaused: false,
          hasActiveRemoteMedia: false,
        });
      });
      updateCastSessionState({
        isConnected: true,
        isConnecting: false,
        deviceName: 'Smart TV Display',
        protocol: 'presentation',
        statusText: 'Casting to Smart TV Display',
        hasActiveRemoteMedia: true,
      });
      return {
        connected: true,
        deviceName: 'Smart TV Display',
        message: 'Connected to Smart TV Display.',
      };
    } catch (err: unknown) {
      const name = (err as { name?: string })?.name || '';
      if (name === 'AbortError') {
        return { connected: false, cancelled: true, message: 'TV selection cancelled.' };
      }
      return { connected: false, message: 'No external display was selected.' };
    }
  }

  if (device.protocol === 'android_wireless') {
    const opened = w.AniVoraNative?.openCastSettings?.() ?? false;
    // The phone handles the actual connection, so do not claim "connected" here.
    return {
      connected: false,
      message: opened
        ? 'Select your TV in the phone screen that opened, then come back to AniVora.'
        : 'Unable to open Android Cast settings on this device.',
    };
  }

  return { connected: false, message: 'No supported cast receiver selected.' };
}

export async function disconnectCastSession(): Promise<void> {
  if (typeof window === 'undefined') return;
  const w = window as ChromeCastWindow;

  try {
    const ctx = w.cast?.framework?.CastContext?.getInstance?.();
    if (ctx?.getCurrentSession?.()) {
      ctx.endCurrentSession(true);
    }
  } catch {
    // ignore
  }

  try {
    activePresentationConnection?.terminate?.();
    activePresentationConnection?.close?.();
    activePresentationConnection = null;
  } catch {
    // ignore
  }

  lastLoadedCastMediaKey = '';
  updateCastSessionState({
    isConnected: false,
    isConnecting: false,
    deviceName: '',
    protocol: null,
    statusText: '',
    isMediaPaused: false,
    hasActiveRemoteMedia: false,
  });
}

export function triggerAndroidNativeCastSettings(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as ChromeCastWindow;
  try {
    return Boolean(w.AniVoraNative?.openCastSettings?.());
  } catch {
    return false;
  }
}

export function triggerAndroidExternalVideoCast(media?: CastMediaPayload | null): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as ChromeCastWindow;
  const streamUrl = resolveCastableStreamUrl(media);
  if (!streamUrl) return false;
  try {
    return Boolean(
      w.AniVoraNative?.openExternalVideoCast?.(streamUrl, media?.title || 'AniVora TV Cast')
    );
  } catch {
    return false;
  }
}

export async function shareOrCopyCastMedia(
  media?: CastMediaPayload | null
): Promise<{ ok: boolean; method: 'native' | 'share' | 'clipboard' | 'fallback'; message: string }> {
  const shareUrl = (
    resolveCastableStreamUrl(media) ||
    media?.url ||
    (typeof window !== 'undefined' ? window.location.href : '')
  ).trim();
  const title = media?.title || 'AniVora';

  if (typeof window !== 'undefined') {
    const w = window as ChromeCastWindow;
    try {
      if (w.AniVoraNative?.shareStreamLink?.(shareUrl, title)) {
        return {
          ok: true,
          method: 'native',
          message: 'Opened Android share menu to send this title to your TV app.',
        };
      }
    } catch {
      // fall through
    }
  }

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function' && shareUrl) {
    try {
      await navigator.share({
        title,
        text: `Watch ${title} on Smart TV`,
        url: shareUrl,
      });
      return {
        ok: true,
        method: 'share',
        message: 'Shared link cleanly.',
      };
    } catch (err: unknown) {
      const name = (err as { name?: string })?.name || '';
      if (name === 'AbortError') {
        return { ok: false, method: 'share', message: 'Share cancelled.' };
      }
    }
  }

  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText && shareUrl) {
    try {
      await navigator.clipboard.writeText(shareUrl);
      return {
        ok: true,
        method: 'clipboard',
        message: 'Stream link copied. Open it in your Smart TV browser or cast app.',
      };
    } catch {
      // fall through
    }
  }

  return {
    ok: false,
    method: 'fallback',
    message: `Open ${shareUrl} in your Smart TV browser.`,
  };
}
