import React, { useState, useEffect } from 'react';
import { doc, setDoc, serverTimestamp } from 'firebase/firestore';
import {
  Send,
  ExternalLink,
  CheckCircle2,
  AlertCircle,
  Link2,
  Megaphone,
  EyeOff,
  Bell,
} from 'lucide-react';
import { auth, db } from '../firebase';
import { Anime } from '../types';
import {
  showSystemNotificationBanner,
  requestNotificationPermission,
  ensureServiceWorkerReady,
  syncFcmPushSubscription,
  createCanonicalBroadcastId,
  enqueueBroadcastAlert,
  recordAdminBroadcastHiddenAt,
  BROADCAST_PUSH_TOPIC,
  OFFICIAL_TELEGRAM_URL,
  normalizeTelegramBroadcastUrl,
  openExternalTelegramLink,
  type SystemNotificationResult,
} from '../hooks/useAppNotifications';
import { authorizedAdminFetch } from '../services/adminAuthService';
import {
  saveGlobalBroadcastBanner,
  useGlobalBroadcastBanner,
} from '../services/adminMembershipService';

interface NotificationManagerProps {
  onShowToast?: (msg: string) => void;
  animeList?: Anime[];
}

const LAST_TELEGRAM_LINK_STORAGE_KEY = 'anivora_push_last_telegram_url_v1';
const MAX_BROADCAST_CHARS = 280;

function loadSavedTelegramLink(): string {
  if (typeof window === 'undefined') return OFFICIAL_TELEGRAM_URL;
  try {
    const saved = localStorage.getItem(LAST_TELEGRAM_LINK_STORAGE_KEY);
    if (saved !== null) return saved.trim();
  } catch {
    // ignore storage read errors
  }
  return OFFICIAL_TELEGRAM_URL;
}

function readPermissionState(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined') return 'unsupported';
  const hasNativeBridge = Boolean(
    (window as unknown as { AniVoraNative?: { showLocalNotification?: unknown } }).AniVoraNative
      ?.showLocalNotification
  );
  if (hasNativeBridge) return 'granted';
  if ('Notification' in window) return Notification.permission;
  return 'unsupported';
}

export default function NotificationManager({ onShowToast }: NotificationManagerProps) {
  const liveBanner = useGlobalBroadcastBanner();
  const [message, setMessage] = useState('');
  const [telegramLink, setTelegramLink] = useState<string>(() => loadSavedTelegramLink());
  const [loading, setLoading] = useState(false);
  const [enablingAlerts, setEnablingAlerts] = useState(false);
  const [clearingLiveBanner, setClearingLiveBanner] = useState(false);
  const [permissionState, setPermissionState] = useState<NotificationPermission | 'unsupported'>(() =>
    readPermissionState()
  );
  const [sentInfo, setSentInfo] = useState<{
    message: string;
    link: string;
    shadeChannel: SystemNotificationResult['channel'];
    shadeDelivered: boolean;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setPermissionState(readPermissionState());
    void ensureServiceWorkerReady(1600);
    if (readPermissionState() === 'granted') {
      void syncFcmPushSubscription();
    }
  }, []);

  const normalizedPreviewUrl = telegramLink.trim()
    ? normalizeTelegramBroadcastUrl(telegramLink.trim())
    : '';
  const previewMessage =
    message.trim() ||
    (liveBanner.enabled && liveBanner.message.trim()
      ? liveBanner.message.trim()
      : 'Join our official Telegram channel for instant updates & requests!');
  const previewUrl =
    normalizedPreviewUrl ||
    (liveBanner.enabled && liveBanner.ctaUrl ? liveBanner.ctaUrl : '');

  const handleEnableShadeAlerts = async () => {
    if (enablingAlerts) return;
    setEnablingAlerts(true);
    setErrorMsg(null);
    try {
      const perm = await requestNotificationPermission();
      setPermissionState(perm);
      if (perm === 'granted') {
        await ensureServiceWorkerReady(1800);
        await syncFcmPushSubscription();
        onShowToast?.('Top shade notifications enabled.');
      } else if (perm === 'denied') {
        setErrorMsg('Notifications are blocked in browser/device settings. Enable them to receive top shade alerts.');
      }
    } finally {
      setEnablingAlerts(false);
    }
  };

  const handleSendBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanMessage = message.trim();
    const rawLink = telegramLink.trim();

    if (!cleanMessage) {
      setErrorMsg('Please enter a broadcast message.');
      return;
    }

    const resolvedTelegramUrl = rawLink ? normalizeTelegramBroadcastUrl(rawLink) : '';
    if (rawLink && !resolvedTelegramUrl) {
      setErrorMsg('Please enter a valid link (e.g. https://t.me/mond56869).');
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    setSentInfo(null);

    try {
      // Request notification shade permission immediately inside the click gesture before async Firestore awaits
      let currentPerm = readPermissionState();
      if (currentPerm === 'default') {
        currentPerm = await requestNotificationPermission();
        setPermissionState(currentPerm);
      }
      if (currentPerm === 'granted') {
        void syncFcmPushSubscription();
      }

      const createdAtMs = Date.now();
      const broadcastId = createCanonicalBroadcastId(createdAtMs);
      const broadcastTitle = 'AniVora';
      const createdAtIso = new Date(createdAtMs).toISOString();
      const clickTarget = resolvedTelegramUrl || '/';

      const localPayload = {
        id: broadcastId,
        broadcastId,
        title: broadcastTitle,
        message: cleanMessage,
        target: 'all',
        topic: BROADCAST_PUSH_TOPIC,
        sender: 'Admin',
        createdAt: createdAtIso,
        createdAtMs,
        actionUrl: resolvedTelegramUrl || undefined,
        url: resolvedTelegramUrl || undefined,
        isAutoPilot: false,
        textOnly: true,
      };

      // Save optional Telegram link preference locally for quick reuse
      try {
        localStorage.setItem(LAST_TELEGRAM_LINK_STORAGE_KEY, resolvedTelegramUrl);
      } catch {
        // ignore storage errors
      }

      // Enqueue locally & trigger outside-the-app top notification shade alert immediately (also marks broadcastId dispatched before Firestore echo)
      enqueueBroadcastAlert({
        id: broadcastId,
        broadcastId,
        title: broadcastTitle,
        message: cleanMessage,
        tone: 'crimson',
        ctaLabel: resolvedTelegramUrl ? 'Open' : '',
        ctaUrl: resolvedTelegramUrl || '',
        createdAtMs,
        createdAt: createdAtIso,
      });

      const shadeResult = await showSystemNotificationBanner(
        localPayload.title,
        localPayload.message,
        broadcastId,
        {
          broadcastId,
          url: resolvedTelegramUrl || undefined,
          actionUrl: resolvedTelegramUrl || undefined,
          textOnly: true,
        }
      );

      // Persist canonical broadcast record + FCM topic payload metadata to Firestore (`cultivated-rigging-rcb1c`)
      try {
        if (auth.currentUser) {
          await setDoc(doc(db, 'notifications', broadcastId), {
            id: broadcastId,
            broadcastId,
            title: localPayload.title,
            message: localPayload.message,
            target: 'all',
            topic: BROADCAST_PUSH_TOPIC,
            channelId: BROADCAST_PUSH_TOPIC,
            deliveryMode: 'system_shade',
            projectId: 'cultivated-rigging-rcb1c',
            createdAt: serverTimestamp(),
            createdAtMs,
            createdAtIso,
            sender: 'Admin',
            tone: 'crimson',
            ctaLabel: resolvedTelegramUrl ? 'Open' : '',
            animeId: null,
            itemId: null,
            mediaTitle: null,
            posterUrl: null,
            image: null,
            imageUrl: null,
            icon: null,
            clickAction: clickTarget,
            actionUrl: resolvedTelegramUrl || null,
            url: resolvedTelegramUrl || null,
            isAutoPilot: false,
            textOnly: true,
            fcmPayload: {
              notification: {
                title: broadcastTitle,
                body: cleanMessage,
              },
              data: {
                broadcastId,
                topic: BROADCAST_PUSH_TOPIC,
                url: clickTarget,
                actionUrl: clickTarget,
                createdAtMs: String(createdAtMs),
                textOnly: 'true',
              },
            },
          });
        }
      } catch (err) {
        console.warn('Firestore broadcast write notice (saved locally):', err);
      }

      // Keep any legacy in-app broadcast banner config disabled so nothing renders inside the app screen
      if (liveBanner.enabled) {
        void saveGlobalBroadcastBanner({ enabled: false }).catch(() => {});
      }

      // Dispatch to backend queue + FCM push delivery (non-blocking if offline or static host)
      void authorizedAdminFetch('/api/admin/broadcasts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          broadcastId,
          title: broadcastTitle,
          message: cleanMessage,
          tone: 'crimson',
          ctaLabel: resolvedTelegramUrl ? 'Open' : '',
          ctaUrl: resolvedTelegramUrl || '',
          createdAtMs,
        }),
      }).catch(() => {});

      try {
        const existingRaw = localStorage.getItem('anivora_notifications');
        const existing = existingRaw ? JSON.parse(existingRaw) : [];
        const nextList = Array.isArray(existing)
          ? [localPayload, ...existing.filter((x: any) => x?.id !== broadcastId).slice(0, 49)]
          : [localPayload];
        localStorage.setItem('anivora_notifications', JSON.stringify(nextList));
      } catch {
        // ignore storage errors
      }

      window.dispatchEvent(new CustomEvent('anivora-local-notification', { detail: localPayload }));

      setPermissionState(readPermissionState());
      setSentInfo({
        message: cleanMessage,
        link: resolvedTelegramUrl,
        shadeChannel: shadeResult.channel,
        shadeDelivered: shadeResult.delivered,
      });
      setMessage('');
      setTelegramLink(resolvedTelegramUrl);
      onShowToast?.(
        shadeResult.delivered
          ? 'Broadcast sent to top notification shade & queued for offline users!'
          : 'Broadcast queued for online & offline users in top notification shade!'
      );
    } catch (error: any) {
      setErrorMsg(error?.message || 'Unable to send broadcast.');
    } finally {
      setLoading(false);
    }
  };

  const handleHideLiveAlert = async () => {
    if (clearingLiveBanner) return;
    setClearingLiveBanner(true);
    setErrorMsg(null);
    try {
      const hiddenAt = Date.now();
      await saveGlobalBroadcastBanner({ enabled: false });
      recordAdminBroadcastHiddenAt(hiddenAt);
      void authorizedAdminFetch('/api/admin/broadcasts/hide', { method: 'POST' }).catch(() => {});
      onShowToast?.('Live alert hidden.');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to hide live alert.');
    } finally {
      setClearingLiveBanner(false);
    }
  };

  return (
    <div className="w-full max-w-2xl mx-auto text-white">
      <div className="bg-[#141414] border border-white/[0.11] rounded-2xl overflow-hidden shadow-[0_20px_50px_rgba(0,0,0,0.72)]">
        {/* Crisp Netflix Crimson Top Accent Hairline */}
        <div className="h-[2px] w-full bg-[#E50914]" aria-hidden="true" />

        <div className="p-5 sm:p-7">
          {/* Header */}
          <div className="mb-5">
            <p className="text-[12px] font-bold tracking-[0.04em] text-[#E50914]">
              AniVora Broadcast
            </p>
            <h2 className="text-[22px] sm:text-[26px] font-extrabold tracking-tight text-white mt-1 leading-tight">
              Push Broadcasts
            </h2>
            <p className="text-[13px] text-neutral-400 mt-1.5 leading-relaxed">
              Send an outside-the-app top notification shade alert (delivered live and as soon as offline users reconnect) that opens your link when tapped.
            </p>
          </div>

          {/* Notification Shade Permission Row (clean unboxed control) */}
          {permissionState !== 'granted' && permissionState !== 'unsupported' && (
            <div className="mb-5 px-4 py-3 rounded-lg bg-[#1A1A1D] border border-white/[0.10] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <Bell className="w-4 h-4 shrink-0 text-[#E50914]" />
                <p className="text-[12.5px] text-neutral-200 leading-snug">
                  {permissionState === 'denied'
                    ? 'Top shade notifications are blocked in browser settings.'
                    : 'Allow notifications to deliver alerts to the top shade outside the app.'}
                </p>
              </div>
              {permissionState === 'default' && (
                <button
                  type="button"
                  onClick={handleEnableShadeAlerts}
                  disabled={enablingAlerts}
                  className="shrink-0 px-3 py-1.5 min-h-[34px] rounded-md bg-white/[0.10] hover:bg-white/[0.18] text-white text-[12px] font-bold cursor-pointer transition-colors whitespace-nowrap touch-manipulation"
                >
                  {enablingAlerts ? 'Allowing...' : 'Enable Alerts'}
                </button>
              )}
            </div>
          )}

          {/* Validation Error Feedback */}
          {errorMsg && (
            <div
              role="alert"
              className="mb-5 px-4 py-3 rounded-lg bg-[#240B0E] border border-[#E50914]/55 text-red-100 text-[13px] flex items-center gap-2.5"
            >
              <AlertCircle className="w-4 h-4 shrink-0 text-[#E50914]" />
              <span className="leading-snug">{errorMsg}</span>
            </div>
          )}

          {/* Sent Confirmation Feedback */}
          {sentInfo && (
            <div
              role="status"
              className="mb-5 px-4 py-3 rounded-lg bg-[#0F1F16] border border-emerald-500/40 text-emerald-100 text-[13px] flex items-center justify-between gap-3"
            >
              <span className="flex items-center gap-2.5 font-medium min-w-0">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
                <span className="leading-snug">
                  {sentInfo.shadeDelivered
                    ? 'Delivered to outside-the-app top notification shade & queued for offline users.'
                    : 'Broadcast queued in Firebase for online & offline users. Allow notifications on this device to preview.'}
                </span>
              </span>
              {sentInfo.link && (
                <button
                  type="button"
                  onClick={() => openExternalTelegramLink(sentInfo.link)}
                  className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white/[0.10] hover:bg-white/[0.16] text-white text-[12px] font-bold cursor-pointer transition-colors whitespace-nowrap touch-manipulation"
                >
                  <span>Open Link</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          {/* Composer Form */}
          <form onSubmit={handleSendBroadcast} className="space-y-5">
            <div>
              <div className="flex items-center justify-between gap-3 mb-2">
                <label
                  htmlFor="anivora-broadcast-message"
                  className="text-[13px] font-bold text-white tracking-[0.01em]"
                >
                  Broadcast Message
                </label>
                <span className="text-[12px] text-neutral-400 tabular-nums">
                  {message.length} / {MAX_BROADCAST_CHARS}
                </span>
              </div>
              <textarea
                id="anivora-broadcast-message"
                value={message}
                onChange={(e) => {
                  setMessage(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                maxLength={MAX_BROADCAST_CHARS}
                placeholder="e.g., Join our official Telegram channel for instant updates & requests!"
                rows={4}
                className="w-full rounded-lg bg-[#0B0B0C] border border-white/[0.15] focus:border-[#E50914] focus:ring-1 focus:ring-[#E50914]/45 px-4 py-3.5 text-[14.5px] leading-relaxed text-white placeholder:text-neutral-500 outline-none resize-none transition-colors"
                required
              />
            </div>

            <div>
              <div className="flex items-center justify-between gap-3 mb-2">
                <label
                  htmlFor="anivora-broadcast-telegram"
                  className="text-[13px] font-bold text-white tracking-[0.01em]"
                >
                  Telegram Link <span className="font-normal text-neutral-400">(Optional)</span>
                </label>
                {normalizedPreviewUrl && (
                  <button
                    type="button"
                    onClick={() => openExternalTelegramLink(normalizedPreviewUrl)}
                    className="inline-flex items-center gap-1 text-[12px] font-semibold text-neutral-300 hover:text-white transition-colors cursor-pointer whitespace-nowrap touch-manipulation"
                  >
                    <span>Test Link</span>
                    <ExternalLink className="w-3 h-3" />
                  </button>
                )}
              </div>
              <div className="relative">
                <Link2
                  className="w-4 h-4 text-neutral-400 pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2"
                  aria-hidden="true"
                />
                <input
                  id="anivora-broadcast-telegram"
                  type="url"
                  value={telegramLink}
                  onChange={(e) => {
                    setTelegramLink(e.target.value);
                    if (errorMsg) setErrorMsg(null);
                  }}
                  placeholder="https://t.me/mond56869"
                  className="w-full min-h-[48px] rounded-lg bg-[#0B0B0C] border border-white/[0.15] focus:border-[#E50914] focus:ring-1 focus:ring-[#E50914]/45 pl-10 pr-4 py-3 text-[14.5px] text-white placeholder:text-neutral-500 outline-none transition-colors"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full min-h-[50px] px-5 rounded-lg bg-[#E50914] hover:bg-[#F6121D] active:scale-[0.99] disabled:opacity-55 text-[15px] font-bold tracking-[0.01em] text-white flex items-center justify-center gap-2.5 cursor-pointer transition-all shadow-[0_10px_24px_rgba(229,9,20,0.32)] touch-manipulation"
            >
              <Send className="w-4 h-4 shrink-0" />
              <span className="whitespace-nowrap">
                {loading ? 'Sending Broadcast...' : 'Send Broadcast'}
              </span>
            </button>
          </form>

          {/* Live Netflix-Style Viewer Alert Preview & Active Alert Control */}
          <div className="mt-6 pt-5 border-t border-white/[0.09]">
            <div className="flex items-center justify-between gap-3 mb-3">
              <span className="text-[12px] font-bold text-neutral-300">
                Top Notification Shade Preview
              </span>
              {liveBanner.enabled && liveBanner.message.trim() && (
                <button
                  type="button"
                  onClick={handleHideLiveAlert}
                  disabled={clearingLiveBanner}
                  className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-neutral-300 hover:text-white disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap touch-manipulation"
                >
                  <EyeOff className="w-3.5 h-3.5" />
                  <span>{clearingLiveBanner ? 'Hiding...' : 'Hide Live Alert'}</span>
                </button>
              )}
            </div>

            <div
              role={previewUrl ? 'button' : undefined}
              tabIndex={previewUrl ? 0 : undefined}
              onClick={() => previewUrl && openExternalTelegramLink(previewUrl)}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && previewUrl) {
                  e.preventDefault();
                  openExternalTelegramLink(previewUrl);
                }
              }}
              aria-label="Preview viewer broadcast alert"
              className={`bg-[#0B0B0C] border border-white/[0.12] rounded-xl overflow-hidden transition-colors ${
                previewUrl ? 'hover:border-white/[0.22] cursor-pointer' : ''
              }`}
            >
              <div className="h-[2px] w-full bg-[#E50914]" aria-hidden="true" />
              <div className="px-3.5 py-3 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-[#E50914] text-white flex items-center justify-center shrink-0">
                    <Megaphone className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[11.5px] font-bold tracking-[0.02em] text-[#E50914] leading-none">
                      AniVora Alert
                    </p>
                    <p className="text-[13px] font-medium text-white/95 line-clamp-2 leading-snug mt-1">
                      {previewMessage}
                    </p>
                  </div>
                </div>
                {previewUrl && (
                  <span className="shrink-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-[#E50914] text-white text-[12px] font-bold whitespace-nowrap">
                    <span>Open</span>
                    <ExternalLink className="w-3 h-3" />
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
