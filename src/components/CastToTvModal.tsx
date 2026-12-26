import React, { useEffect, useState, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  Cast,
  Tv,
  Wifi,
  RefreshCw,
  Share2,
  CheckCircle2,
  X,
  Power,
  Play,
  Pause,
  Send,
  ExternalLink,
} from 'lucide-react';
import {
  connectToCastDevice,
  disconnectCastSession,
  discoverCastDevices,
  getActiveCastMedia,
  getCastEnvironmentCapabilities,
  isCastableDirectMedia,
  resendMediaToConnectedTv,
  shareOrCopyCastMedia,
  toggleCastPlayPause,
  triggerAndroidExternalVideoCast,
  triggerAndroidNativeCastSettings,
  useCastSessionState,
  type CastMediaPayload,
  type DiscoveredCastDevice,
} from '../services/castService';
import {
  isVideoServerLockedForClient,
  useVideoServerLock,
} from '../services/videoServerLockService';

export type CastRequestPayload = CastMediaPayload;

/**
 * Opens the global Cast To TV modal from anywhere in the app
 * (Home header, Details screen, Profile menu, or Video Player).
 */
export function openCastToTvModal(payload?: CastRequestPayload): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<CastRequestPayload>('anivora-open-cast-modal', { detail: payload || {} })
  );
}

type CastModalView = 'searching' | 'not_found' | 'devices_found' | 'connected';

export const CastToTvModal: React.FC = () => {
  const [isOpen, setIsOpen] = useState(false);
  const [payload, setPayload] = useState<CastRequestPayload>({});
  const [view, setView] = useState<CastModalView>('searching');
  const [devices, setDevices] = useState<DiscoveredCastDevice[]>([]);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [connectingDeviceId, setConnectingDeviceId] = useState<string | null>(null);
  const [isSyncingMedia, setIsSyncingMedia] = useState(false);
  const [isTogglingPlayback, setIsTogglingPlayback] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const castSession = useCastSessionState();
  const videoServerLock = useVideoServerLock();
  const hideRawUrls =
    isVideoServerLockedForClient(videoServerLock) && videoServerLock.hideRawStreamUrls;
  const castSessionRef = useRef(castSession);
  castSessionRef.current = castSession;

  const payloadRef = useRef(payload);
  payloadRef.current = payload;

  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;

  const scanAbortRef = useRef<AbortController | null>(null);
  const copyResetTimerRef = useRef<number | null>(null);
  const returnedFromExternalSettingsRef = useRef(false);

  const runDeviceDiscovery = useCallback(async (explicitPayload?: CastRequestPayload) => {
    if (scanAbortRef.current) {
      scanAbortRef.current.abort();
    }
    const controller = new AbortController();
    scanAbortRef.current = controller;

    setStatusMessage('');
    setConnectingDeviceId(null);

    const sessionSnap = castSessionRef.current;
    if (sessionSnap.isConnected && sessionSnap.deviceName) {
      setView('connected');
      return;
    }

    setView('searching');
    setDevices([]);

    const activeMedia = getActiveCastMedia();
    const targetUrl =
      explicitPayload?.url ||
      activeMedia?.url ||
      (typeof window !== 'undefined' ? window.location.href : undefined);

    const found = await discoverCastDevices({
      targetUrl,
      minScanDurationMs: 3500,
      signal: controller.signal,
    });

    if (controller.signal.aborted) return;

    if (found.length > 0) {
      setDevices(found);
      const alreadyConnected = found.some((d) => d.isConnected);
      setView(alreadyConnected ? 'connected' : 'devices_found');
    } else {
      setView('not_found');
    }
  }, []);

  // Automatically sync view when session disconnects or connects externally while modal is open
  useEffect(() => {
    if (!isOpen) return;
    if (castSession.isConnected && castSession.deviceName) {
      setView('connected');
    } else if (view === 'connected' && !castSession.isConnected && !castSession.isConnecting) {
      setView('not_found');
      setStatusMessage('Disconnected from TV.');
    }
  }, [isOpen, castSession.isConnected, castSession.isConnecting, castSession.deviceName, view]);

  useEffect(() => {
    const onOpen = (ev: Event) => {
      const detail = (ev as CustomEvent<CastRequestPayload>).detail || {};
      const activeMedia = getActiveCastMedia();
      const merged: CastRequestPayload = {
        ...(activeMedia || {}),
        ...detail,
      };
      returnedFromExternalSettingsRef.current = false;
      setPayload(merged);
      setIsOpen(true);
      void runDeviceDiscovery(merged);
    };
    const onClose = () => {
      if (scanAbortRef.current) {
        scanAbortRef.current.abort();
        scanAbortRef.current = null;
      }
      setIsOpen(false);
    };

    window.addEventListener('anivora-open-cast-modal', onOpen);
    window.addEventListener('anivora-close-cast-modal', onClose);
    return () => {
      window.removeEventListener('anivora-open-cast-modal', onOpen);
      window.removeEventListener('anivora-close-cast-modal', onClose);
      if (scanAbortRef.current) {
        scanAbortRef.current.abort();
        scanAbortRef.current = null;
      }
      if (copyResetTimerRef.current) {
        window.clearTimeout(copyResetTimerRef.current);
      }
    };
  }, [runDeviceDiscovery]);

  // Refresh status cleanly when returning from Android Cast / Wireless Display settings
  useEffect(() => {
    if (!isOpen) return;
    const onReturnToApp = () => {
      if (!isOpenRef.current || (typeof document !== 'undefined' && document.hidden)) return;
      if (returnedFromExternalSettingsRef.current) {
        returnedFromExternalSettingsRef.current = false;
        setStatusMessage(
          'Returned from device settings. Tap Search Again or play any video if your TV is connected.'
        );
      }
    };
    window.addEventListener('focus', onReturnToApp);
    document.addEventListener('visibilitychange', onReturnToApp);
    return () => {
      window.removeEventListener('focus', onReturnToApp);
      document.removeEventListener('visibilitychange', onReturnToApp);
    };
  }, [isOpen]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (isOpen) {
      document.documentElement.dataset.anivoraCastModalOpen = 'true';
    } else {
      delete document.documentElement.dataset.anivoraCastModalOpen;
    }
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack') {
        e.preventDefault();
        e.stopPropagation();
        if (scanAbortRef.current) {
          scanAbortRef.current.abort();
          scanAbortRef.current = null;
        }
        setIsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      delete document.documentElement.dataset.anivoraCastModalOpen;
    };
  }, [isOpen]);

  const handleClose = useCallback(() => {
    if (scanAbortRef.current) {
      scanAbortRef.current.abort();
      scanAbortRef.current = null;
    }
    setIsOpen(false);
  }, []);

  const handleSelectDevice = useCallback(async (device: DiscoveredCastDevice) => {
    setConnectingDeviceId(device.id);
    setStatusMessage('');
    const result = await connectToCastDevice(device, payloadRef.current);
    setConnectingDeviceId(null);

    if (result.connected) {
      setView('connected');
      setStatusMessage(result.message);
    } else {
      setStatusMessage(result.message);
    }
  }, []);

  const handleOpenAndroidCast = useCallback(() => {
    returnedFromExternalSettingsRef.current = true;
    const opened = triggerAndroidNativeCastSettings();
    if (opened) {
      setStatusMessage(
        'Opened system Wireless Display / Cast picker. Connect your TV and return to AniVora.'
      );
    } else {
      returnedFromExternalSettingsRef.current = false;
      setStatusMessage('Make sure Wireless Display or Cast is enabled in your device settings.');
    }
  }, []);

  const handleOpenAndroidExternalVideoCast = useCallback(() => {
    if (hideRawUrls) {
      setStatusMessage(
        'Server stream links are protected. Use Wireless Display / Cast Settings to mirror your screen.'
      );
      return;
    }
    const opened = triggerAndroidExternalVideoCast(payloadRef.current);
    if (opened) {
      setStatusMessage('Choose your Smart TV Cast app (Web Video Caster, VLC, or DLNA) to stream.');
    } else {
      setStatusMessage(
        'Play a Direct HD video stream first, or use Wireless Display / Cast Settings to mirror.'
      );
    }
  }, [hideRawUrls]);

  const handleDirectPickerAttempt = useCallback(async () => {
    const caps = getCastEnvironmentCapabilities();
    if (caps.hasGoogleCastSdk) {
      await handleSelectDevice({
        id: 'chromecast',
        name: 'Chromecast / Google TV',
        subtitle: 'Google Cast',
        protocol: 'chromecast',
      });
      return;
    }
    if (caps.hasRemotePlayback) {
      await handleSelectDevice({
        id: 'remote-playback',
        name: 'Wireless TV Display',
        subtitle: 'Remote Playback',
        protocol: 'remote_playback',
      });
      return;
    }
    if (caps.hasAirPlay) {
      await handleSelectDevice({
        id: 'airplay',
        name: 'AirPlay TV',
        subtitle: 'Apple AirPlay',
        protocol: 'airplay',
      });
      return;
    }
    if (caps.hasPresentationApi) {
      await handleSelectDevice({
        id: 'presentation',
        name: 'Smart TV Display',
        subtitle: 'Wireless Display',
        protocol: 'presentation',
      });
    }
  }, [handleSelectDevice]);

  const handleShareOrCopyForTv = useCallback(async () => {
    const safePayload: CastRequestPayload = hideRawUrls
      ? { ...payloadRef.current, streamUrl: undefined, url: undefined }
      : payloadRef.current;
    const res = await shareOrCopyCastMedia(safePayload);
    setStatusMessage(res.message);
    if (res.ok && res.method === 'clipboard') {
      setCopiedLink(true);
      if (copyResetTimerRef.current) window.clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = window.setTimeout(() => setCopiedLink(false), 2400);
    }
  }, [hideRawUrls]);

  const handleToggleTvPlayPause = useCallback(async () => {
    if (isTogglingPlayback) return;
    setIsTogglingPlayback(true);
    const res = await toggleCastPlayPause();
    setIsTogglingPlayback(false);
    setStatusMessage(res.message);
  }, [isTogglingPlayback]);

  const handleResendCurrentVideo = useCallback(async () => {
    if (isSyncingMedia) return;
    setIsSyncingMedia(true);
    const res = await resendMediaToConnectedTv(payloadRef.current);
    setIsSyncingMedia(false);
    setStatusMessage(res.message);
  }, [isSyncingMedia]);

  const handleDisconnect = useCallback(async () => {
    await disconnectCastSession();
    setStatusMessage('Disconnected from TV.');
    void runDeviceDiscovery(payloadRef.current);
  }, [runDeviceDiscovery]);

  if (!isOpen || typeof document === 'undefined') return null;

  const caps = getCastEnvironmentCapabilities();
  const canOpenDirectPicker = Boolean(
    caps.hasGoogleCastSdk || caps.hasRemotePlayback || caps.hasAirPlay || caps.hasPresentationApi
  );
  const hasDirectStream = isCastableDirectMedia(payload);
  const mediaLabel = payload.title ? payload.title : 'AniVora Stream';

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Cast To"
      onClick={handleClose}
      className="fixed inset-0 z-[100050] bg-black/82 flex items-center justify-center p-4 touch-manipulation"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="ios-modal-enter w-full max-w-[300px] iphone-glass-modal rounded-[24px] p-3.5 text-white shadow-[0_24px_64px_rgba(0,0,0,0.85)] border border-white/18 relative overflow-hidden"
      >
        {/* Subtle top glass specular highlight */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-8 top-0 h-[1px] bg-gradient-to-r from-transparent via-white/40 to-transparent"
        />

        {/* Header Row: Cast To + Close (X) */}
        <div className="flex items-center justify-between gap-3 pb-3 border-b border-white/[0.1]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-white/[0.08] border border-white/15 flex items-center justify-center shrink-0">
              <Cast className="w-[19px] h-[19px] text-white" strokeWidth={2} />
            </div>
            <div className="min-w-0">
              <h2 className="text-[17px] font-bold tracking-tight text-white leading-tight">
                Cast To
              </h2>
              <p className="text-[12px] text-white/58 truncate mt-0.5">{mediaLabel}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleClose}
            aria-label="Close Cast To"
            className="min-w-[44px] min-h-[44px] -mr-1.5 rounded-full hover:bg-white/10 active:scale-90 flex items-center justify-center text-white/75 hover:text-white cursor-pointer transition touch-manipulation"
          >
            <X className="w-5 h-5" strokeWidth={2} />
          </button>
        </div>

        {/* Stage 1: Searching for devices (00:01 - 00:05) */}
        {view === 'searching' && (
          <div className="py-5 px-2 flex flex-col items-center justify-center text-center min-h-[150px]">
            <div
              className="relative w-[76px] h-[76px] flex items-center justify-center mb-6"
              aria-hidden="true"
            >
              <div
                className="absolute inset-0 rounded-full opacity-55"
                style={{
                  background:
                    'radial-gradient(circle, rgba(56, 189, 248, 0.22) 0%, rgba(255, 255, 255, 0.04) 55%, rgba(0, 0, 0, 0) 76%)',
                }}
              />
              <svg
                viewBox="0 0 64 64"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                className="w-[68px] h-[68px] anivora-cast-arc-spin"
              >
                <defs>
                  <linearGradient id="avCastArcGrad" x1="12" y1="8" x2="54" y2="54">
                    <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0" />
                    <stop offset="45%" stopColor="#7DD3FC" stopOpacity="0.65" />
                    <stop offset="100%" stopColor="#FFFFFF" stopOpacity="1" />
                  </linearGradient>
                </defs>
                <circle
                  cx="32"
                  cy="32"
                  r="26"
                  stroke="rgba(255,255,255,0.12)"
                  strokeWidth="3.2"
                />
                <circle
                  cx="32"
                  cy="32"
                  r="26"
                  stroke="url(#avCastArcGrad)"
                  strokeWidth="3.6"
                  strokeLinecap="round"
                  strokeDasharray="106 58"
                />
              </svg>
              <Tv className="w-[22px] h-[22px] text-white/85 absolute" strokeWidth={1.85} />
            </div>

            <p className="text-[16px] font-semibold tracking-[-0.01em] text-white">
              Searching for devices
            </p>
            <p className="mt-1.5 text-[12.5px] text-white/55 max-w-[260px] leading-relaxed">
              Connect your phone and Smart TV or Chromecast to the same Wi-Fi network.
            </p>
          </div>
        )}

        {/* Stage 2: Styled TV Screen Icon with ! + No devices found (00:06) */}
        {view === 'not_found' && (
          <div className="py-4 px-1 flex flex-col items-center justify-center text-center min-h-[150px]">
            {/* Custom Styled TV Screen Icon with Exclamation Mark (!) */}
            <div className="relative mb-5 flex items-center justify-center" aria-hidden="true">
              <div
                className="absolute w-24 h-20 rounded-full opacity-55"
                style={{
                  background:
                    'radial-gradient(circle, rgba(255,255,255,0.11) 0%, rgba(255,255,255,0) 72%)',
                }}
              />
              <svg
                viewBox="0 0 88 72"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                className="relative w-[84px] h-[68px]"
              >
                <rect
                  x="7"
                  y="7"
                  width="74"
                  height="46"
                  rx="8.5"
                  fill="rgba(255,255,255,0.04)"
                  stroke="rgba(255,255,255,0.86)"
                  strokeWidth="2.8"
                />
                <rect
                  x="13"
                  y="13"
                  width="62"
                  height="34"
                  rx="4"
                  fill="rgba(255,255,255,0.03)"
                />
                <path
                  d="M44 20.5V31.5"
                  stroke="#FFFFFF"
                  strokeWidth="3.6"
                  strokeLinecap="round"
                />
                <circle cx="44" cy="38.5" r="2.1" fill="#FFFFFF" />
                <path
                  d="M44 53V61M30 61.5H58"
                  stroke="rgba(255,255,255,0.82)"
                  strokeWidth="2.8"
                  strokeLinecap="round"
                />
              </svg>
            </div>

            <p className="text-[16.5px] font-semibold tracking-[-0.015em] text-white">
              No devices found
            </p>
            <p className="mt-1.5 text-[12.5px] text-white/58 max-w-[270px] leading-relaxed">
              No Smart TV or Chromecast was detected on this Wi-Fi network.
            </p>

            {statusMessage && (
              <div className="mt-3.5 w-full rounded-xl bg-white/[0.06] border border-white/12 px-3.5 py-2.5 text-[11.5px] text-white/85 leading-snug">
                {statusMessage}
              </div>
            )}

            <div className="mt-5 w-full space-y-2.5">
              <button
                type="button"
                onClick={() => void runDeviceDiscovery(payload)}
                className="w-full min-h-[46px] px-5 rounded-2xl bg-white text-black font-semibold text-[14px] flex items-center justify-center gap-2 hover:bg-white/92 active:scale-[0.98] transition cursor-pointer touch-manipulation"
              >
                <RefreshCw className="w-4 h-4" strokeWidth={2.2} />
                <span>Search Again</span>
              </button>

              {caps.hasAndroidNativeBridge && (
                <button
                  type="button"
                  onClick={handleOpenAndroidCast}
                  className="w-full min-h-[44px] px-4 rounded-2xl iphone-glass-btn text-white font-semibold text-[13px] flex items-center justify-center gap-2 cursor-pointer touch-manipulation"
                >
                  <Tv className="w-4 h-4 text-sky-300 shrink-0" />
                  <span>Open Wireless Display / Cast Settings</span>
                </button>
              )}

              {caps.hasAndroidExternalCast && hasDirectStream && !hideRawUrls && (
                <button
                  type="button"
                  onClick={handleOpenAndroidExternalVideoCast}
                  className="w-full min-h-[44px] px-4 rounded-2xl iphone-glass-btn text-white font-semibold text-[13px] flex items-center justify-center gap-2 cursor-pointer touch-manipulation"
                >
                  <ExternalLink className="w-4 h-4 text-emerald-300 shrink-0" />
                  <span>Open in TV Cast App / Player</span>
                </button>
              )}

              {!caps.hasAndroidNativeBridge && canOpenDirectPicker && (
                <button
                  type="button"
                  onClick={() => void handleDirectPickerAttempt()}
                  className="w-full min-h-[44px] px-4 rounded-2xl iphone-glass-btn text-white font-semibold text-[13px] flex items-center justify-center gap-2 cursor-pointer touch-manipulation"
                >
                  <Cast className="w-4 h-4 text-sky-300 shrink-0" />
                  <span>Open Browser Cast Picker</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => void handleShareOrCopyForTv()}
                className="w-full min-h-[42px] px-4 rounded-2xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-white/85 font-medium text-[12.5px] flex items-center justify-center gap-2 cursor-pointer touch-manipulation transition"
              >
                <Share2 className="w-3.5 h-3.5 text-white/70 shrink-0" />
                <span>
                  {copiedLink ? 'Link Copied for Smart TV' : 'Share / Copy Link for Smart TV'}
                </span>
              </button>
            </div>
          </div>
        )}

        {/* Stage 3: Discovered Devices List */}
        {view === 'devices_found' && (
          <div className="py-4 space-y-3">
            <p className="text-[12px] font-medium text-white/60">
              Available TV &amp; Cast Receivers
            </p>

            <div className="space-y-2">
              {devices.map((device) => {
                const isBusy = connectingDeviceId === device.id;
                return (
                  <button
                    key={device.id}
                    type="button"
                    disabled={Boolean(connectingDeviceId)}
                    onClick={() => void handleSelectDevice(device)}
                    className="w-full min-h-[60px] px-4 py-3 rounded-2xl bg-white/[0.07] hover:bg-white/[0.13] border border-white/15 flex items-center justify-between gap-3 text-left transition cursor-pointer touch-manipulation disabled:opacity-60"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-xl bg-white/10 flex items-center justify-center shrink-0">
                        <Tv className="w-5 h-5 text-white" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-[14px] font-semibold text-white truncate">
                          {device.name}
                        </p>
                        <p className="text-[11.5px] text-white/55 truncate">
                          {isBusy ? 'Connecting...' : device.subtitle}
                        </p>
                      </div>
                    </div>
                    <span className="text-[12px] font-semibold text-sky-300 shrink-0">
                      {isBusy ? 'Wait' : 'Connect'}
                    </span>
                  </button>
                );
              })}
            </div>

            {statusMessage && (
              <div className="rounded-xl bg-white/[0.06] border border-white/12 px-3.5 py-2.5 text-[12px] text-white/85 leading-snug">
                {statusMessage}
              </div>
            )}

            <button
              type="button"
              onClick={() => void runDeviceDiscovery(payload)}
              className="w-full min-h-[44px] px-4 rounded-2xl iphone-glass-btn text-white/90 font-semibold text-[13px] flex items-center justify-center gap-2 cursor-pointer touch-manipulation"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Scan Again</span>
            </button>
          </div>
        )}

        {/* Stage 4: Connected TV State */}
        {view === 'connected' && (
          <div className="py-5 space-y-4">
            <div className="rounded-2xl bg-emerald-500/12 border border-emerald-400/35 p-4 flex items-center gap-3.5">
              <div className="w-11 h-11 rounded-xl bg-emerald-500/20 flex items-center justify-center shrink-0">
                <CheckCircle2 className="w-5 h-5 text-emerald-300" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-[14px] font-bold text-white truncate">
                  {castSession.deviceName || 'Connected to TV'}
                </p>
                <p className="text-[12px] text-emerald-200/80 truncate mt-0.5">
                  {castSession.statusText || 'Ready to stream on your TV'}
                </p>
              </div>
            </div>

            {statusMessage && (
              <div className="rounded-xl bg-white/[0.06] border border-white/12 px-3.5 py-2.5 text-[12px] text-white/85 leading-snug">
                {statusMessage}
              </div>
            )}

            <div className="space-y-2.5">
              {castSession.hasActiveRemoteMedia && (
                <button
                  type="button"
                  disabled={isTogglingPlayback}
                  onClick={() => void handleToggleTvPlayPause()}
                  className="w-full min-h-[46px] px-4 rounded-2xl bg-white text-black hover:bg-white/92 font-semibold text-[13.5px] flex items-center justify-center gap-2 cursor-pointer touch-manipulation transition disabled:opacity-60"
                >
                  {castSession.isMediaPaused ? (
                    <Play className="w-4 h-4 fill-current" />
                  ) : (
                    <Pause className="w-4 h-4 fill-current" />
                  )}
                  <span>{castSession.isMediaPaused ? 'Resume on TV' : 'Pause on TV'}</span>
                </button>
              )}

              {(payload.streamUrl || castSession.protocol === 'chromecast') && (
                <button
                  type="button"
                  disabled={isSyncingMedia}
                  onClick={() => void handleResendCurrentVideo()}
                  className="w-full min-h-[44px] px-4 rounded-2xl iphone-glass-btn text-white font-semibold text-[13px] flex items-center justify-center gap-2 cursor-pointer touch-manipulation disabled:opacity-60"
                >
                  <Send className="w-3.5 h-3.5 text-sky-300" />
                  <span>{isSyncingMedia ? 'Sending Video...' : 'Send Current Video to TV'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => void runDeviceDiscovery(payload)}
                className="w-full min-h-[44px] px-4 rounded-2xl iphone-glass-btn text-white font-semibold text-[13px] flex items-center justify-center gap-2 cursor-pointer touch-manipulation"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Switch / Scan Devices</span>
              </button>

              <button
                type="button"
                onClick={() => void handleDisconnect()}
                className="w-full min-h-[46px] px-4 rounded-2xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/40 text-rose-100 font-semibold text-[13.5px] flex items-center justify-center gap-2 cursor-pointer touch-manipulation transition"
              >
                <Power className="w-4 h-4" />
                <span>Stop Casting</span>
              </button>
            </div>
          </div>
        )}

        {/* Quiet Wi-Fi Reminder Footer */}
        <div className="mt-3 pt-3 border-t border-white/[0.08] flex items-center justify-center gap-2 text-[11px] text-white/50">
          <Wifi className="w-3.5 h-3.5 shrink-0 text-white/55" />
          <span>Phone &amp; TV must share the same Wi-Fi network</span>
        </div>
      </div>
    </div>,
    document.body
  );
};
