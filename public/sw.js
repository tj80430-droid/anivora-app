// AniVora Service Worker for PWA & Real Android/Browser Lock-Screen Push Notifications
const CACHE_NAME = 'anivora-pwa-v123';
const IMAGE_CACHE_NAME = 'anivora-img-cache-v1';
const IMAGE_CACHE_MAX_ENTRIES = 240;
const TRUSTED_IMAGE_HOSTS = new Set([
  'image.tmdb.org',
  'media.themoviedb.org',
  'cdn.myanimelist.net',
  'lh3.googleusercontent.com',
]);
const OFFICIAL_TELEGRAM_URL = 'https://t.me/mond56869';
const ANIVORA_LOGO_URL = '/logo192.png';

const DEFAULT_SW_VAULT_ITEMS = [
  {
    id: 'seed-1',
    title: 'Spirited Away (Hindi Dubbed)',
    type: 'Movie',
    category: 'Anime Movies',
    posterUrl: 'https://image.tmdb.org/t/p/w500/39wmItIWsg5sZMyRUHLkWBcuVCM.jpg',
  },
  {
    id: 'seed-2',
    title: 'Spider-Man: Across the Spider-Verse',
    type: 'Movie',
    category: 'Hollywood Movies',
    posterUrl: 'https://image.tmdb.org/t/p/w500/8Vt6mWEReuy4Of61Lnj5Xj704m8.jpg',
  },
  {
    id: 'seed-3',
    title: 'Demon Slayer: Kimetsu no Yaiba',
    type: 'TV Series',
    category: 'Anime Series',
    posterUrl: 'https://image.tmdb.org/t/p/w500/xUfRZu2mi8jH6SzQEJGP6tjBuYj.jpg',
  },
  {
    id: 'seed-4',
    title: 'Jujutsu Kaisen (Hindi Dub)',
    type: 'TV Series',
    category: 'Anime Series',
    posterUrl: 'https://image.tmdb.org/t/p/w500/fHpKWq9ayzSk8nSwqRuaAUemRKh.jpg',
  },
  {
    id: 'seed-5',
    title: 'Your Name (Kimi no Na wa)',
    type: 'Movie',
    category: 'Anime Movies',
    posterUrl: 'https://image.tmdb.org/t/p/w500/q719jXXEzOoYaps6babgKnONONX.jpg',
  },
  {
    id: 'seed-6',
    title: 'Dune: Part Two (Hindi Dubbed)',
    type: 'Movie',
    category: 'Hollywood Movies',
    posterUrl: 'https://image.tmdb.org/t/p/w500/1pdfLvkbY9ohJlCjQH2CZjjYVvJ.jpg',
  },
];

const swAutoPilotState = {
  autoPilotEnabled: true,
  intervalMs: 300000, // 5 minutes (300,000 ms)
  lastSentTimestamp: Date.now(),
  broadcastCount: 0,
  includeTelegramAlerts: true,
  vaultItems: DEFAULT_SW_VAULT_ITEMS,
};

const PRECACHE_ASSETS = [
  '/manifest.json',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/pwa-maskable-512x512.png',
  '/apple-touch-icon.png',
  '/icon.svg',
];

async function trimImageCache(cache) {
  try {
    const keys = await cache.keys();
    if (keys.length > IMAGE_CACHE_MAX_ENTRIES) {
      const overflow = keys.length - IMAGE_CACHE_MAX_ENTRIES;
      for (let i = 0; i < overflow; i++) {
        await cache.delete(keys[i]);
      }
    }
  } catch {
    // ignore trim error
  }
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_ASSETS))
      .catch(() => {})
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const keys = await caches.keys();
        await Promise.all(
          keys
            .filter((k) => k !== CACHE_NAME && k !== IMAGE_CACHE_NAME)
            .map((k) => caches.delete(k))
        );
      } catch {
        // ignore cache cleanup error
      }
      await self.clients.claim();
    })()
  );
});

// Network-First fetch listener so code/UI updates always appear immediately
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Stale-while-revalidate bounded cache for trusted poster & avatar hosts
  if (url.origin !== self.location.origin) {
    if (req.destination === 'image' && TRUSTED_IMAGE_HOSTS.has(url.hostname)) {
      event.respondWith(
        (async () => {
          const cache = await caches.open(IMAGE_CACHE_NAME);
          const cached = await cache.match(req);
          const networkPromise = fetch(req)
            .then(async (res) => {
              if (res && (res.status === 200 || res.type === 'opaque')) {
                await cache.put(req, res.clone());
                void trimImageCache(cache);
              }
              return res;
            })
            .catch(() => null);
          if (cached) {
            event.waitUntil(networkPromise);
            return cached;
          }
          const networkRes = await networkPromise;
          return networkRes || Response.error();
        })()
      );
    }
    return;
  }

  // Never intercept or cache API calls, Vite dev modules, or source files
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/src/') ||
    url.pathname.startsWith('/@') ||
    url.pathname.startsWith('/node_modules/') ||
    url.pathname === '/sw.js'
  ) {
    return;
  }

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(async () => {
        const cache = await caches.open(CACHE_NAME);
        return (await cache.match('/index.html')) || (await cache.match('/')) || Response.error();
      })
    );
    return;
  }

  // Only cache immutable static images/icons; use Network-First for everything else
  const isStaticIcon = /\.(?:png|jpg|jpeg|webp|svg|ico)$/i.test(url.pathname);
  if (isStaticIcon) {
    event.respondWith(
      caches.match(req).then((cached) => {
        const networkFetch = fetch(req)
          .then((res) => {
            if (res && res.status === 200 && res.type === 'basic') {
              const copy = res.clone();
              caches
                .open(CACHE_NAME)
                .then((cache) => cache.put(req, copy))
                .catch(() => {});
            }
            return res;
          })
          .catch(() => cached || Response.error());
        return cached || networkFetch;
      })
    );
    return;
  }

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          caches
            .open(CACHE_NAME)
            .then((cache) => cache.put(req, copy))
            .catch(() => {});
        }
        return res;
      })
      .catch(async () => (await caches.match(req)) || Response.error())
  );
});

function pickSwVaultItem() {
  const pool =
    Array.isArray(swAutoPilotState.vaultItems) && swAutoPilotState.vaultItems.length > 0
      ? swAutoPilotState.vaultItems
      : DEFAULT_SW_VAULT_ITEMS;
  const idx = (swAutoPilotState.broadcastCount || 0) % pool.length;
  return pool[idx] || pool[0];
}

async function safeShowSwNotification(title, options) {
  try {
    if (typeof Notification !== 'undefined' && Notification.permission !== 'granted') {
      return false;
    }
    if (!self.registration || typeof self.registration.showNotification !== 'function') {
      return false;
    }
    await self.registration.showNotification(title, options);
    return true;
  } catch {
    return false;
  }
}

async function checkAndFireSwAutoPilot() {
  if (!swAutoPilotState.autoPilotEnabled) return;
  const intervalMs = Math.max(60000, Number(swAutoPilotState.intervalMs) || 300000);
  const now = Date.now();
  const lastTs = Number(swAutoPilotState.lastSentTimestamp) || 0;

  if (lastTs === 0) {
    swAutoPilotState.lastSentTimestamp = now;
    return;
  }

  if (now - lastTs < intervalMs) {
    return;
  }

  const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });

  const pick = pickSwVaultItem();
  if (!pick) return;

  swAutoPilotState.lastSentTimestamp = now;
  swAutoPilotState.broadcastCount = (swAutoPilotState.broadcastCount || 0) + 1;

  const isAnime =
    pick.type === 'TV Series' ||
    pick.type === 'OVA' ||
    String(pick.category || '').toLowerCase().includes('anime');

  const notifTitle = isAnime
    ? `⚡ New Anime Episode Alert: ${pick.title}`
    : `🎬 Blockbuster Full Movie: ${pick.title}`;
  const notifBody = isAnime
    ? `Watch full 18+ min episodes of ${pick.title} in HD on AniVora! Tap to launch now.`
    : `Stream the complete full-length movie "${pick.title}" in HD now on AniVora!`;
  const targetUrl = `/?openMedia=${encodeURIComponent(pick.id)}&autoPlay=1`;
  const posterUrl = pick.posterUrl || pick.bannerUrl || '/logo192.png';

  const notifData = {
    url: targetUrl,
    itemId: pick.id,
    actionUrl: targetUrl,
    animeId: pick.id,
    mediaTitle: pick.title,
    posterUrl,
    autoPlay: true,
  };

  await safeShowSwNotification(notifTitle, {
    body: notifBody,
    icon: ANIVORA_LOGO_URL,
    badge: ANIVORA_LOGO_URL,
    image: posterUrl,
    tag: pick.id ? `anivora-media-${pick.id}` : `anivora-alert-${now}`,
    renotify: true,
    requireInteraction: false,
    silent: false,
    vibrate: [250, 100, 250],
    data: notifData,
  });

  const syncedPayload = {
    id: `autopilot-sw-${now}`,
    title: notifTitle,
    message: notifBody,
    target: 'all',
    sender: 'Auto-Pilot Engine',
    createdAt: new Date(now).toISOString(),
    url: targetUrl,
    actionUrl: targetUrl,
    itemId: pick.id,
    animeId: pick.id,
    mediaTitle: pick.title,
    posterUrl,
    image: posterUrl,
    isAutoPilot: true,
  };

  for (const client of clientList) {
    try {
      client.postMessage({
        type: 'ANIVORA_AUTOPILOT_FIRED_BY_SW',
        lastSentTimestamp: now,
        payload: syncedPayload,
      });
    } catch {
      // ignore closed client
    }
  }
}

// Background timestamp-drift ticker inside Service Worker for backgrounded tabs
setInterval(() => {
  checkAndFireSwAutoPilot().catch(() => {});
}, 15000);

// Listen for messages from the client app to trigger native lock-screen / system-tray notifications
self.addEventListener('message', (event) => {
  if (!event.data) return;

  if (event.data.type === 'ANIVORA_SYNC_AUTOPILOT') {
    const p = event.data.payload || {};
    if (typeof p.autoPilotEnabled === 'boolean') {
      swAutoPilotState.autoPilotEnabled = p.autoPilotEnabled;
    }
    if (typeof p.intervalMs === 'number' && p.intervalMs >= 60000) {
      swAutoPilotState.intervalMs = p.intervalMs;
    }
    if (typeof p.lastSentTimestamp === 'number' && p.lastSentTimestamp > 0) {
      swAutoPilotState.lastSentTimestamp = p.lastSentTimestamp;
    }
    if (typeof p.broadcastCount === 'number') {
      swAutoPilotState.broadcastCount = p.broadcastCount;
    }
    if (typeof p.includeTelegramAlerts === 'boolean') {
      swAutoPilotState.includeTelegramAlerts = p.includeTelegramAlerts;
    }
    if (Array.isArray(p.vaultItems) && p.vaultItems.length > 0) {
      swAutoPilotState.vaultItems = p.vaultItems;
    }
    return;
  }

  if (event.data.type === 'ANIVORA_CHECK_AUTOPILOT') {
    event.waitUntil(checkAndFireSwAutoPilot().catch(() => {}));
    return;
  }

  if (event.data.type === 'ANIVORA_SHOW_NOTIFICATION') {
    const payload = event.data.payload || {};
    const { title, body, icon, badge, image, imageUrl, posterUrl, tag, data, textOnly } = payload;
    const notificationTitle = title || 'AniVora Alert';
    const hasExplicitImage = Boolean(
      image ||
        imageUrl ||
        posterUrl ||
        (data && (data.image || data.posterUrl || data.imageUrl))
    );
    const hasMediaTarget = Boolean(data && (data.itemId || data.animeId));
    const isTextOnly = Boolean(
      textOnly ||
        (data && data.textOnly) ||
        (!hasExplicitImage && !hasMediaTarget)
    );

    if (isTextOnly) {
      const resolvedUrl = (data && (data.url || data.actionUrl)) || '/';
      const hasExternalUrl =
        /^(?:https?:|tg:)\/\//i.test(resolvedUrl) && !resolvedUrl.includes(self.location.origin);
      const canonicalBroadcastId = String((data && data.broadcastId) || '').trim();
      const notifTag =
        tag || (canonicalBroadcastId ? `anivora-broadcast-${canonicalBroadcastId}` : `anivora-broadcast-${Date.now()}`);
      const options = {
        body: body || 'New update available on AniVora!',
        icon: icon || ANIVORA_LOGO_URL,
        badge: badge || ANIVORA_LOGO_URL,
        tag: notifTag,
        renotify: true,
        requireInteraction: false,
        silent: false,
        vibrate: [200, 100, 200],
        ...(hasExternalUrl ? { actions: [{ action: 'open-link', title: 'Open Link' }] } : {}),
        data: {
          broadcastId: canonicalBroadcastId || undefined,
          url: resolvedUrl,
          actionUrl: resolvedUrl,
          textOnly: true,
          autoPlay: false,
        },
      };
      event.waitUntil(safeShowSwNotification(notificationTitle, options));
      return;
    }

    const pick = pickSwVaultItem();
    const resolvedImage =
      image ||
      imageUrl ||
      posterUrl ||
      (data && (data.image || data.posterUrl || data.imageUrl)) ||
      (pick && pick.posterUrl) ||
      '/logo192.png';
    const resolvedItemId = (data && (data.itemId || data.animeId)) || (pick && pick.id) || '';
    const resolvedUrl =
      (data && (data.url || data.actionUrl)) ||
      (resolvedItemId ? `/?openMedia=${encodeURIComponent(resolvedItemId)}&autoPlay=1` : '/');

    const options = {
      body: body || 'New update available on AniVora!',
      icon: icon || ANIVORA_LOGO_URL,
      badge: badge || ANIVORA_LOGO_URL,
      image: resolvedImage,
      tag: resolvedItemId ? `anivora-media-${resolvedItemId}` : (tag || `anivora-alert-${Date.now()}`),
      renotify: true,
      requireInteraction: false,
      silent: false,
      vibrate: [250, 100, 250],
      data: {
        url: resolvedUrl,
        itemId: resolvedItemId,
        actionUrl: resolvedUrl,
        animeId: resolvedItemId,
        mediaTitle: (data && data.mediaTitle) || (pick && pick.title) || '',
        posterUrl: resolvedImage,
        autoPlay: true,
      },
    };

    event.waitUntil(safeShowSwNotification(notificationTitle, options));
  }
});

// Listen for Web Push & Firebase Cloud Messaging (FCM) push events
self.addEventListener('push', (event) => {
  let payload = {
    title: 'AniVora',
    body: 'New update available on AniVora!',
    icon: ANIVORA_LOGO_URL,
    image: undefined,
    imageUrl: undefined,
    textOnly: false,
    tag: undefined,
    data: { url: '/', actionUrl: '/' },
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      const fcmNotif = parsed && typeof parsed.notification === 'object' ? parsed.notification : null;
      const fcmData = parsed && typeof parsed.data === 'object' ? parsed.data : {};
      const fcmLink = (parsed && parsed.fcmOptions && parsed.fcmOptions.link) || '';
      const mergedData = {
        ...(payload.data || {}),
        ...fcmData,
      };
      if (fcmLink && !mergedData.url) {
        mergedData.url = fcmLink;
        mergedData.actionUrl = fcmLink;
      }
      payload = {
        ...payload,
        ...parsed,
        title: (fcmNotif && fcmNotif.title) || parsed.title || fcmData.title || payload.title,
        body: (fcmNotif && fcmNotif.body) || parsed.body || fcmData.body || fcmData.message || payload.body,
        icon: (fcmNotif && fcmNotif.icon) || parsed.icon || payload.icon,
        image: (fcmNotif && fcmNotif.image) || parsed.image || fcmData.image || fcmData.posterUrl || undefined,
        textOnly: Boolean(
          parsed.textOnly ||
            fcmData.textOnly === true ||
            fcmData.textOnly === 'true' ||
            (!((fcmNotif && fcmNotif.image) || parsed.image || fcmData.image || fcmData.posterUrl) &&
              !(fcmData.itemId || fcmData.animeId))
        ),
        data: mergedData,
      };
    } catch {
      payload.body = event.data.text();
      payload.textOnly = true;
    }
  }

  const isTextOnly = Boolean(payload.textOnly || (payload.data && payload.data.textOnly));
  if (isTextOnly) {
    const targetUrl =
      (payload.data && (payload.data.url || payload.data.actionUrl || payload.data.clickAction)) || '/';
    const hasExternalUrl =
      /^(?:https?:|tg:)\/\//i.test(targetUrl) && !targetUrl.includes(self.location.origin);
    const canonicalBroadcastId = String((payload.data && payload.data.broadcastId) || '').trim();
    const pushTag =
      payload.tag ||
      (canonicalBroadcastId ? `anivora-broadcast-${canonicalBroadcastId}` : `anivora-broadcast-${Date.now()}`);
    event.waitUntil(
      safeShowSwNotification(payload.title || 'AniVora', {
        body: payload.body,
        icon: payload.icon || ANIVORA_LOGO_URL,
        badge: ANIVORA_LOGO_URL,
        tag: pushTag,
        renotify: true,
        requireInteraction: false,
        silent: false,
        vibrate: [200, 100, 200],
        ...(hasExternalUrl ? { actions: [{ action: 'open-link', title: 'Open Link' }] } : {}),
        data: {
          broadcastId: canonicalBroadcastId || undefined,
          url: targetUrl,
          actionUrl: targetUrl,
          textOnly: true,
          autoPlay: false,
        },
      })
    );
    return;
  }

  const pick = pickSwVaultItem();
  const posterImage =
    payload.image ||
    payload.imageUrl ||
    payload.posterUrl ||
    (payload.data && (payload.data.image || payload.data.posterUrl || payload.data.imageUrl)) ||
    (pick && pick.posterUrl) ||
    '/logo192.png';
  const itemId = (payload.data && (payload.data.itemId || payload.data.animeId)) || (pick && pick.id) || '';
  const targetUrl =
    (payload.data && (payload.data.url || payload.data.actionUrl)) ||
    (itemId ? `/?openMedia=${encodeURIComponent(itemId)}&autoPlay=1` : '/');

  event.waitUntil(
    safeShowSwNotification(payload.title, {
      body: payload.body,
      icon: payload.icon || ANIVORA_LOGO_URL,
      badge: ANIVORA_LOGO_URL,
      image: posterImage,
      tag: itemId ? `anivora-media-${itemId}` : `anivora-alert-${Date.now()}`,
      renotify: true,
      requireInteraction: false,
      silent: false,
      vibrate: [250, 100, 250],
      data: {
        url: targetUrl,
        itemId,
        actionUrl: targetUrl,
        animeId: itemId,
        mediaTitle: (payload.data && payload.data.mediaTitle) || (pick && pick.title) || '',
        posterUrl: posterImage,
        autoPlay: true,
      },
    })
  );
});

// Handle lock-screen or top notification shade click
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const notifData = event.notification.data || {};
  const itemId = String(notifData.itemId || notifData.animeId || '').trim();
  const rawActionUrl = String(notifData.url || notifData.actionUrl || notifData.clickAction || '/').trim();
  const mediaTitle = String(notifData.mediaTitle || '').trim();

  const isExternalLink =
    !itemId &&
    /^(?:https?:|tg:)\/\//i.test(rawActionUrl) &&
    !rawActionUrl.includes(self.location.origin);

  const relativeTarget = itemId
    ? `/?openMedia=${encodeURIComponent(itemId)}&autoPlay=1`
    : rawActionUrl.startsWith('/')
    ? rawActionUrl
    : '/';

  const fullTargetUrl = isExternalLink
    ? rawActionUrl
    : new URL(relativeTarget, self.location.origin).href;

  event.waitUntil(
    (async () => {
      try {
        const clientList = await self.clients.matchAll({
          type: 'window',
          includeUncontrolled: true,
        });

        if (isExternalLink) {
          let openedExternal = false;
          if (self.clients.openWindow) {
            try {
              const openedWin = await self.clients.openWindow(fullTargetUrl || OFFICIAL_TELEGRAM_URL);
              openedExternal = Boolean(openedWin);
            } catch {
              openedExternal = false;
            }
          }

          if (!openedExternal) {
            let focusedClient = null;
            for (const client of clientList) {
              if (client && 'focus' in client) {
                try {
                  await client.focus();
                  focusedClient = client;
                  break;
                } catch {
                  // ignore focus restrictions on some mobile browsers
                }
              }
            }

            if (focusedClient) {
              focusedClient.postMessage({
                type: 'ANIVORA_NOTIFICATION_CLICK',
                data: {
                  url: fullTargetUrl,
                  actionUrl: fullTargetUrl,
                  autoPlay: false,
                },
              });
            } else if (self.clients.openWindow) {
              const appDeepLink = new URL(
                `/?openLink=${encodeURIComponent(fullTargetUrl)}`,
                self.location.origin
              ).href;
              await self.clients.openWindow(appDeepLink);
            }
          }
          return;
        }

        for (const client of clientList) {
          if (client && 'focus' in client) {
            try {
              await client.focus();
            } catch {
              // ignore focus restrictions on some mobile webviews
            }
            client.postMessage({
              type: 'ANIVORA_NOTIFICATION_CLICK',
              data: {
                url: relativeTarget,
                itemId,
                actionUrl: relativeTarget,
                animeId: itemId,
                mediaTitle,
                autoPlay: Boolean(itemId),
              },
            });
            return;
          }
        }

        if (self.clients.openWindow) {
          await self.clients.openWindow(fullTargetUrl);
        }
      } catch {
        // ignore navigation restrictions
      }
    })()
  );
});
