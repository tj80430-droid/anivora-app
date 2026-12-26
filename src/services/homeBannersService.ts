import { useEffect, useMemo, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  setDoc,
} from 'firebase/firestore';
import { auth, db } from '../firebase';
import {
  DEFAULT_CMS_SITE_CONFIG,
  OFFICIAL_TELEGRAM_LINK,
  saveCmsSiteConfig,
  useCmsSiteConfig,
} from './cmsConfigService';

export interface SponsoredBannerConfig {
  enabled: boolean;
  label: string;
  title: string;
  description: string;
  imageUrl: string;
  linkUrl: string;
  htmlCode: string;
  updatedAt: number;
}

export interface ManagedAdRecord {
  id: string;
  enabled: boolean;
  slot: 'home' | 'hub';
  label: string;
  title: string;
  description: string;
  imageUrl: string;
  linkUrl: string;
  htmlCode?: string;
  order?: number;
  updatedAt: number;
}

export interface TelegramBannerConfig {
  enabled: boolean;
  badgeText: string;
  message: string;
  linkUrl: string;
  ctaLabel: string;
  updatedAt: number;
}

export const DEFAULT_TELEGRAM_BANNER_BADGE = 'OFFICIAL TELEGRAM';
export const DEFAULT_TELEGRAM_BANNER_CTA = 'Join Channel';
export const DEFAULT_TELEGRAM_BANNER_MESSAGE =
  'Join AniVora Telegram for movie requests & daily Hindi dubbed drops!';
const TELEGRAM_BANNER_STORAGE_KEY = 'anivora_telegram_banner_v1';
const SPONSORED_BANNER_STORAGE_KEY = 'anivora_sponsored_banner_v1';

export const EMPTY_SPONSORED_BANNER: SponsoredBannerConfig = {
  enabled: false,
  label: 'SPONSORED',
  title: '',
  description: '',
  imageUrl: '',
  linkUrl: '',
  htmlCode: '',
  updatedAt: 0,
};

export const EMPTY_TELEGRAM_BANNER: TelegramBannerConfig = {
  enabled: false,
  badgeText: DEFAULT_TELEGRAM_BANNER_BADGE,
  message: '',
  linkUrl: '',
  ctaLabel: DEFAULT_TELEGRAM_BANNER_CTA,
  updatedAt: 0,
};

export function normalizeTelegramUrl(raw: unknown, fallback = ''): string {
  const clean = String(raw || '').trim();
  if (!clean) return fallback;
  if (clean.startsWith('@')) {
    return `https://t.me/${clean.replace(/^@+/, '')}`;
  }
  if (/^(https?:|tg:)/i.test(clean)) {
    return clean.slice(0, 2000);
  }
  return `https://${clean}`.slice(0, 2000);
}

function clampString(value: unknown, maxLen: number): string {
  return String(value || '').trim().slice(0, maxLen);
}

function readCachedTelegramBanner(): TelegramBannerConfig | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(TELEGRAM_BANNER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<TelegramBannerConfig>;
    if (!parsed || typeof parsed !== 'object') return null;
    const enabled = parsed.enabled === true;
    return {
      enabled,
      badgeText: clampString(parsed.badgeText, 60) || DEFAULT_TELEGRAM_BANNER_BADGE,
      message:
        clampString(parsed.message, 320) || (enabled ? DEFAULT_TELEGRAM_BANNER_MESSAGE : ''),
      linkUrl: normalizeTelegramUrl(parsed.linkUrl, enabled ? OFFICIAL_TELEGRAM_LINK : ''),
      ctaLabel: clampString(parsed.ctaLabel, 60) || DEFAULT_TELEGRAM_BANNER_CTA,
      updatedAt: Number(parsed.updatedAt) || 0,
    };
  } catch {
    return null;
  }
}

function persistCachedTelegramBanner(banner: TelegramBannerConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(TELEGRAM_BANNER_STORAGE_KEY, JSON.stringify(banner));
  } catch {
    // ignore storage quota errors
  }
}

function readCachedSponsoredBanner(): SponsoredBannerConfig | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(SPONSORED_BANNER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SponsoredBannerConfig>;
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      enabled: parsed.enabled === true,
      label: clampString(parsed.label, 40) || 'SPONSORED',
      title: sanitizeSponsoredTitle(parsed.title),
      description: sanitizeSponsoredDescription(parsed.description),
      imageUrl: clampString(parsed.imageUrl, 2000),
      linkUrl: clampString(parsed.linkUrl, 2000),
      htmlCode: clampString(parsed.htmlCode, 8000),
      updatedAt: Number(parsed.updatedAt) || 0,
    };
  } catch {
    return null;
  }
}

function persistCachedSponsoredBanner(banner: SponsoredBannerConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SPONSORED_BANNER_STORAGE_KEY, JSON.stringify(banner));
  } catch {
    // ignore storage quota errors
  }
}

const HARDCODED_LEGACY_SPONSOR_TITLES = new Set([
  'upgrade your cinema experience on anivora',
]);

function sanitizeSponsoredTitle(title: unknown): string {
  const clean = String(title || '').trim();
  if (!clean) return '';
  if (HARDCODED_LEGACY_SPONSOR_TITLES.has(clean.toLowerCase())) return '';
  return clean;
}

function sanitizeSponsoredDescription(desc: unknown): string {
  const clean = String(desc || '').trim();
  if (!clean) return '';
  if (clean.toLowerCase().includes('zero-buffer 4k/1080p streaming & instant telegram drops')) {
    return '';
  }
  return clean;
}

interface SponsoredSnapshotState {
  banner: SponsoredBannerConfig;
  ads: ManagedAdRecord[];
  bannerReady: boolean;
  adsReady: boolean;
}

const initialCachedSponsored = readCachedSponsoredBanner();
let sponsoredState: SponsoredSnapshotState = {
  banner: initialCachedSponsored || EMPTY_SPONSORED_BANNER,
  ads: [],
  bannerReady: initialCachedSponsored !== null,
  adsReady: false,
};
let pendingLocalSponsoredMutationAt = 0;
const sponsoredSubscribers = new Set<(state: SponsoredSnapshotState) => void>();
let sponsoredUnsubBanner: (() => void) | null = null;
let sponsoredUnsubAds: (() => void) | null = null;
let sponsoredTeardownTimer: ReturnType<typeof setTimeout> | null = null;

function notifySponsoredSubscribers(): void {
  const snapshot = sponsoredState;
  sponsoredSubscribers.forEach((cb) => cb(snapshot));
}

function ensureSponsoredListeners(): void {
  if (sponsoredTeardownTimer) {
    clearTimeout(sponsoredTeardownTimer);
    sponsoredTeardownTimer = null;
  }
  if (!sponsoredUnsubBanner) {
    try {
      sponsoredUnsubBanner = onSnapshot(
        doc(db, 'app_config', 'sponsored_banner'),
        (snap) => {
          const recentlyMutated = Date.now() - pendingLocalSponsoredMutationAt < 12_000;
          if (!snap.exists()) {
            if (recentlyMutated && sponsoredState.banner.updatedAt > 0) {
              sponsoredState = { ...sponsoredState, bannerReady: true };
            } else {
              sponsoredState = { ...sponsoredState, banner: EMPTY_SPONSORED_BANNER, bannerReady: true };
            }
          } else {
            const data = snap.data() as Partial<SponsoredBannerConfig>;
            const remoteUpdatedAt = Number(data.updatedAt) || 0;
            if (remoteUpdatedAt < sponsoredState.banner.updatedAt) {
              sponsoredState = { ...sponsoredState, bannerReady: true };
            } else {
              const nextBanner: SponsoredBannerConfig = {
                enabled: data.enabled === true,
                label: String(data.label || 'SPONSORED').trim() || 'SPONSORED',
                title: sanitizeSponsoredTitle(data.title),
                description: sanitizeSponsoredDescription(data.description),
                imageUrl: String(data.imageUrl || '').trim(),
                linkUrl: String(data.linkUrl || '').trim(),
                htmlCode: String(data.htmlCode || '').trim(),
                updatedAt: remoteUpdatedAt,
              };
              persistCachedSponsoredBanner(nextBanner);
              sponsoredState = {
                ...sponsoredState,
                banner: nextBanner,
                bannerReady: true,
              };
            }
          }
          notifySponsoredSubscribers();
        },
        () => {
          sponsoredState = { ...sponsoredState, bannerReady: true };
          notifySponsoredSubscribers();
        }
      );
    } catch {
      sponsoredState = { ...sponsoredState, bannerReady: true };
      notifySponsoredSubscribers();
    }
  }
  if (!sponsoredUnsubAds) {
    try {
      sponsoredUnsubAds = onSnapshot(
        collection(db, 'ads'),
        (snap) => {
          const list: ManagedAdRecord[] = snap.docs
            .map((d) => {
              const data = d.data() as Partial<ManagedAdRecord>;
              return {
                id: d.id,
                enabled: data.enabled === true,
                slot: (data.slot === 'hub' ? 'hub' : 'home') as 'home' | 'hub',
                label: String(data.label || 'SPONSORED').trim() || 'SPONSORED',
                title: sanitizeSponsoredTitle(data.title),
                description: sanitizeSponsoredDescription(data.description),
                imageUrl: String(data.imageUrl || '').trim(),
                linkUrl: String(data.linkUrl || '').trim(),
                htmlCode: String(data.htmlCode || '').trim(),
                order: Number(data.order) || 0,
                updatedAt: Number(data.updatedAt) || 0,
              };
            })
            .sort((a, b) => (a.order || 0) - (b.order || 0) || b.updatedAt - a.updatedAt);
          sponsoredState = { ...sponsoredState, ads: list, adsReady: true };
          notifySponsoredSubscribers();
        },
        () => {
          sponsoredState = { ...sponsoredState, ads: [], adsReady: true };
          notifySponsoredSubscribers();
        }
      );
    } catch {
      sponsoredState = { ...sponsoredState, ads: [], adsReady: true };
      notifySponsoredSubscribers();
    }
  }
}

function scheduleSponsoredTeardown(): void {
  if (sponsoredSubscribers.size > 0) return;
  if (sponsoredTeardownTimer) clearTimeout(sponsoredTeardownTimer);
  sponsoredTeardownTimer = setTimeout(() => {
    if (sponsoredSubscribers.size > 0) return;
    sponsoredUnsubBanner?.();
    sponsoredUnsubAds?.();
    sponsoredUnsubBanner = null;
    sponsoredUnsubAds = null;
    sponsoredTeardownTimer = null;
  }, 1500);
}

export function useSponsoredBannerState(): {
  banner: SponsoredBannerConfig;
  ads: ManagedAdRecord[];
  isLoading: boolean;
} {
  const [state, setState] = useState<SponsoredSnapshotState>(sponsoredState);

  useEffect(() => {
    const listener = (next: SponsoredSnapshotState) => setState(next);
    sponsoredSubscribers.add(listener);
    setState(sponsoredState);
    ensureSponsoredListeners();

    return () => {
      sponsoredSubscribers.delete(listener);
      scheduleSponsoredTeardown();
    };
  }, []);

  return {
    banner: state.banner,
    ads: state.ads,
    isLoading: !state.bannerReady && !state.adsReady,
  };
}

interface TelegramSnapshotState {
  docExists: boolean | null;
  remoteBanner: TelegramBannerConfig;
  isLoading: boolean;
}

const initialCachedTelegram = readCachedTelegramBanner();
let telegramState: TelegramSnapshotState = {
  docExists: initialCachedTelegram ? true : null,
  remoteBanner: initialCachedTelegram || EMPTY_TELEGRAM_BANNER,
  isLoading: initialCachedTelegram === null,
};
let pendingLocalTelegramMutationAt = 0;
const telegramSubscribers = new Set<(state: TelegramSnapshotState) => void>();
let telegramUnsub: (() => void) | null = null;
let telegramTeardownTimer: ReturnType<typeof setTimeout> | null = null;

function notifyTelegramSubscribers(): void {
  const snapshot = telegramState;
  telegramSubscribers.forEach((cb) => cb(snapshot));
}

function ensureTelegramListener(): void {
  if (telegramTeardownTimer) {
    clearTimeout(telegramTeardownTimer);
    telegramTeardownTimer = null;
  }
  if (telegramUnsub) return;
  try {
    telegramUnsub = onSnapshot(
      doc(db, 'app_config', 'telegram_banner'),
      (snap) => {
        const recentlyMutated = Date.now() - pendingLocalTelegramMutationAt < 12_000;
        if (!snap.exists()) {
          if (recentlyMutated && telegramState.remoteBanner.updatedAt > 0) {
            telegramState = { ...telegramState, isLoading: false };
          } else if (snap.metadata.fromCache) {
            const cached = readCachedTelegramBanner();
            if (cached && cached.updatedAt > 0) {
              telegramState = {
                docExists: true,
                remoteBanner: cached,
                isLoading: false,
              };
            } else {
              telegramState = {
                docExists: false,
                remoteBanner: EMPTY_TELEGRAM_BANNER,
                isLoading: false,
              };
            }
          } else {
            if (typeof window !== 'undefined') {
              try {
                window.localStorage.removeItem(TELEGRAM_BANNER_STORAGE_KEY);
              } catch {
                // ignore storage errors
              }
            }
            telegramState = {
              docExists: false,
              remoteBanner: EMPTY_TELEGRAM_BANNER,
              isLoading: false,
            };
          }
        } else {
          const data = snap.data() as Partial<TelegramBannerConfig> & {
            targetUrl?: string;
            url?: string;
          };
          const remoteUpdatedAt = Number(data.updatedAt) || 0;
          if (remoteUpdatedAt < telegramState.remoteBanner.updatedAt) {
            telegramState = { ...telegramState, isLoading: false };
          } else {
            const enabled = data.enabled === true;
            const rawLinkUrl = data.linkUrl || data.targetUrl || data.url || '';
            const nextBanner: TelegramBannerConfig = {
              enabled,
              badgeText:
                clampString(data.badgeText, 60) || DEFAULT_TELEGRAM_BANNER_BADGE,
              message:
                clampString(data.message, 320) ||
                (enabled ? DEFAULT_TELEGRAM_BANNER_MESSAGE : ''),
              linkUrl: normalizeTelegramUrl(
                rawLinkUrl,
                enabled ? OFFICIAL_TELEGRAM_LINK : ''
              ),
              ctaLabel:
                clampString(data.ctaLabel, 60) || DEFAULT_TELEGRAM_BANNER_CTA,
              updatedAt: remoteUpdatedAt,
            };
            persistCachedTelegramBanner(nextBanner);
            telegramState = {
              docExists: true,
              remoteBanner: nextBanner,
              isLoading: false,
            };
          }
        }
        notifyTelegramSubscribers();
      },
      () => {
        const cached = readCachedTelegramBanner();
        telegramState = {
          docExists: cached ? true : false,
          remoteBanner: cached || telegramState.remoteBanner || EMPTY_TELEGRAM_BANNER,
          isLoading: false,
        };
        notifyTelegramSubscribers();
      }
    );
  } catch {
    const cached = readCachedTelegramBanner();
    telegramState = {
      docExists: cached ? true : false,
      remoteBanner: cached || telegramState.remoteBanner || EMPTY_TELEGRAM_BANNER,
      isLoading: false,
    };
    notifyTelegramSubscribers();
  }
}

function scheduleTelegramTeardown(): void {
  if (telegramSubscribers.size > 0) return;
  if (telegramTeardownTimer) clearTimeout(telegramTeardownTimer);
  telegramTeardownTimer = setTimeout(() => {
    if (telegramSubscribers.size > 0) return;
    telegramUnsub?.();
    telegramUnsub = null;
    telegramTeardownTimer = null;
  }, 1500);
}

export function useTelegramBannerState(): {
  banner: TelegramBannerConfig;
  isLoading: boolean;
} {
  const cmsConfig = useCmsSiteConfig();
  const [state, setState] = useState<TelegramSnapshotState>(telegramState);

  useEffect(() => {
    const listener = (next: TelegramSnapshotState) => setState(next);
    telegramSubscribers.add(listener);
    setState(telegramState);
    ensureTelegramListener();

    return () => {
      telegramSubscribers.delete(listener);
      scheduleTelegramTeardown();
    };
  }, []);

  const banner = useMemo<TelegramBannerConfig>(() => {
    if (state.docExists === true) {
      return state.remoteBanner;
    }

    if (state.docExists === false && cmsConfig.promoTicker.enabled === true) {
      return {
        enabled: true,
        badgeText:
          clampString(cmsConfig.promoTicker.badgeText, 60) || DEFAULT_TELEGRAM_BANNER_BADGE,
        message:
          clampString(cmsConfig.promoTicker.message, 320) || DEFAULT_TELEGRAM_BANNER_MESSAGE,
        linkUrl: normalizeTelegramUrl(cmsConfig.promoTicker.linkUrl, OFFICIAL_TELEGRAM_LINK),
        ctaLabel:
          clampString(cmsConfig.promoTicker.ctaLabel, 60) || DEFAULT_TELEGRAM_BANNER_CTA,
        updatedAt: 0,
      };
    }

    return EMPTY_TELEGRAM_BANNER;
  }, [
    state.docExists,
    state.remoteBanner,
    cmsConfig.promoTicker.enabled,
    cmsConfig.promoTicker.badgeText,
    cmsConfig.promoTicker.message,
    cmsConfig.promoTicker.linkUrl,
    cmsConfig.promoTicker.ctaLabel,
  ]);

  return { banner, isLoading: state.isLoading };
}

export async function saveSponsoredBanner(
  next: Omit<SponsoredBannerConfig, 'updatedAt'>
): Promise<{ banner: SponsoredBannerConfig; syncedRemote: boolean }> {
  const payload: SponsoredBannerConfig = {
    enabled: next.enabled === true,
    label: clampString(next.label, 40) || 'SPONSORED',
    title: clampString(next.title, 200),
    description: clampString(next.description, 400),
    imageUrl: clampString(next.imageUrl, 2000),
    linkUrl: clampString(next.linkUrl, 2000),
    htmlCode: clampString(next.htmlCode, 8000),
    updatedAt: Math.max(Date.now(), sponsoredState.banner.updatedAt + 1),
  };

  pendingLocalSponsoredMutationAt = Date.now();
  persistCachedSponsoredBanner(payload);
  sponsoredState = {
    ...sponsoredState,
    banner: payload,
    bannerReady: true,
  };
  notifySponsoredSubscribers();

  let syncedRemote = false;
  try {
    await setDoc(doc(db, 'app_config', 'sponsored_banner'), payload);
    syncedRemote = true;
  } catch (err) {
    try {
      if (auth.currentUser) {
        await auth.currentUser.getIdToken(true);
        await setDoc(doc(db, 'app_config', 'sponsored_banner'), payload);
        syncedRemote = true;
      }
    } catch {
      console.warn('saveSponsoredBanner remote sync fallback to local cache:', err);
    }
  }
  return { banner: payload, syncedRemote };
}

export async function deleteSponsoredBanner(): Promise<{ syncedRemote: boolean }> {
  const payload: SponsoredBannerConfig = {
    ...EMPTY_SPONSORED_BANNER,
    updatedAt: Math.max(Date.now(), sponsoredState.banner.updatedAt + 1),
  };

  pendingLocalSponsoredMutationAt = Date.now();
  persistCachedSponsoredBanner(payload);
  sponsoredState = {
    ...sponsoredState,
    banner: payload,
    bannerReady: true,
  };
  notifySponsoredSubscribers();

  let syncedRemote = false;
  try {
    await setDoc(doc(db, 'app_config', 'sponsored_banner'), payload);
    syncedRemote = true;
  } catch (err) {
    try {
      if (auth.currentUser) {
        await auth.currentUser.getIdToken(true);
        await setDoc(doc(db, 'app_config', 'sponsored_banner'), payload);
        syncedRemote = true;
      }
    } catch {
      console.warn('deleteSponsoredBanner remote sync fallback:', err);
    }
  }
  return { syncedRemote };
}

export async function saveManagedAd(
  ad: Omit<ManagedAdRecord, 'updatedAt'>
): Promise<{ ad: ManagedAdRecord; syncedRemote: boolean }> {
  const cleanId = ad.id.trim() || `ad_${Date.now()}`;
  const payload: ManagedAdRecord = {
    id: cleanId,
    enabled: ad.enabled === true,
    slot: ad.slot === 'hub' ? 'hub' : 'home',
    label: clampString(ad.label, 40) || 'SPONSORED',
    title: clampString(ad.title, 200),
    description: clampString(ad.description, 400),
    imageUrl: clampString(ad.imageUrl, 2000),
    linkUrl: clampString(ad.linkUrl, 2000),
    htmlCode: clampString(ad.htmlCode || '', 8000),
    order: Number(ad.order) || 0,
    updatedAt: Date.now(),
  };

  const existingIdx = sponsoredState.ads.findIndex((item) => item.id === cleanId);
  const nextAds =
    existingIdx >= 0
      ? sponsoredState.ads.map((item) => (item.id === cleanId ? payload : item))
      : [...sponsoredState.ads, payload];
  sponsoredState = {
    ...sponsoredState,
    ads: nextAds.sort((a, b) => (a.order || 0) - (b.order || 0) || b.updatedAt - a.updatedAt),
    adsReady: true,
  };
  notifySponsoredSubscribers();

  let syncedRemote = false;
  try {
    await setDoc(doc(db, 'ads', cleanId), payload, { merge: true });
    syncedRemote = true;
  } catch (err) {
    try {
      if (auth.currentUser) {
        await auth.currentUser.getIdToken(true);
        await setDoc(doc(db, 'ads', cleanId), payload, { merge: true });
        syncedRemote = true;
      }
    } catch {
      console.warn('saveManagedAd remote sync fallback:', err);
    }
  }
  return { ad: payload, syncedRemote };
}

export async function deleteManagedAd(adId: string): Promise<{ syncedRemote: boolean }> {
  const cleanId = adId.trim();
  if (!cleanId) return { syncedRemote: false };

  sponsoredState = {
    ...sponsoredState,
    ads: sponsoredState.ads.filter((item) => item.id !== cleanId),
    adsReady: true,
  };
  notifySponsoredSubscribers();

  let syncedRemote = false;
  try {
    await deleteDoc(doc(db, 'ads', cleanId));
    syncedRemote = true;
  } catch (err) {
    try {
      if (auth.currentUser) {
        await auth.currentUser.getIdToken(true);
        await deleteDoc(doc(db, 'ads', cleanId));
        syncedRemote = true;
      }
    } catch {
      console.warn('deleteManagedAd remote sync fallback:', err);
    }
  }
  return { syncedRemote };
}

export async function saveTelegramBanner(
  next: Omit<TelegramBannerConfig, 'updatedAt'>,
  currentCmsConfig = DEFAULT_CMS_SITE_CONFIG
): Promise<{ banner: TelegramBannerConfig; syncedRemote: boolean }> {
  const enabled = next.enabled === true;
  const cleanMessage = clampString(next.message, 320);
  const cleanLink = normalizeTelegramUrl(
    next.linkUrl,
    enabled ? OFFICIAL_TELEGRAM_LINK : ''
  );
  const payload: TelegramBannerConfig = {
    enabled,
    badgeText: clampString(next.badgeText, 60) || DEFAULT_TELEGRAM_BANNER_BADGE,
    message: cleanMessage || (enabled ? DEFAULT_TELEGRAM_BANNER_MESSAGE : ''),
    linkUrl: cleanLink,
    ctaLabel: clampString(next.ctaLabel, 60) || DEFAULT_TELEGRAM_BANNER_CTA,
    updatedAt: Math.max(Date.now(), telegramState.remoteBanner.updatedAt + 1),
  };

  pendingLocalTelegramMutationAt = Date.now();
  persistCachedTelegramBanner(payload);
  telegramState = {
    docExists: true,
    remoteBanner: payload,
    isLoading: false,
  };
  notifyTelegramSubscribers();

  let syncedRemote = false;
  try {
    await setDoc(doc(db, 'app_config', 'telegram_banner'), payload);
    syncedRemote = true;
  } catch (err) {
    try {
      if (auth.currentUser) {
        await auth.currentUser.getIdToken(true);
        await setDoc(doc(db, 'app_config', 'telegram_banner'), payload);
        syncedRemote = true;
      }
    } catch {
      console.warn('saveTelegramBanner Firestore sync fallback to local cache:', err);
    }
  }

  void saveCmsSiteConfig({
    ...currentCmsConfig,
    promoTicker: {
      enabled: payload.enabled,
      badgeText: payload.badgeText,
      message: payload.message,
      linkUrl: payload.linkUrl,
      ctaLabel: payload.ctaLabel,
    },
  }).catch(() => {});

  return { banner: payload, syncedRemote };
}

export async function deleteTelegramBanner(
  currentCmsConfig = DEFAULT_CMS_SITE_CONFIG
): Promise<{ syncedRemote: boolean }> {
  const payload: TelegramBannerConfig = {
    ...EMPTY_TELEGRAM_BANNER,
    updatedAt: Math.max(Date.now(), telegramState.remoteBanner.updatedAt + 1),
  };

  pendingLocalTelegramMutationAt = Date.now();
  persistCachedTelegramBanner(payload);
  telegramState = {
    docExists: true,
    remoteBanner: payload,
    isLoading: false,
  };
  notifyTelegramSubscribers();

  let syncedRemote = false;
  try {
    await setDoc(doc(db, 'app_config', 'telegram_banner'), payload);
    syncedRemote = true;
  } catch (err) {
    try {
      if (auth.currentUser) {
        await auth.currentUser.getIdToken(true);
        await setDoc(doc(db, 'app_config', 'telegram_banner'), payload);
        syncedRemote = true;
      }
    } catch {
      console.warn('deleteTelegramBanner Firestore sync fallback:', err);
    }
  }

  void saveCmsSiteConfig({
    ...currentCmsConfig,
    promoTicker: {
      enabled: false,
      badgeText: DEFAULT_TELEGRAM_BANNER_BADGE,
      message: '',
      linkUrl: '',
      ctaLabel: DEFAULT_TELEGRAM_BANNER_CTA,
    },
  }).catch(() => {});

  return { syncedRemote };
}
