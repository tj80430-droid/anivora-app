import { resolveBackendApiUrl } from '../utils/apiBaseUrl';
import { useEffect, useState } from 'react';
import { Preferences } from '@capacitor/preferences';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  onSnapshot,
  setDoc,
} from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import {
  auth,
  db,
  isFirestoreQuotaError,
  isFirestoreUsersQuotaPaused,
  markFirestoreUsersQuotaExceeded,
  readUserDocSafe,
} from '../firebase';
import {
  authorizedAdminFetch,
  ensureVerifiedMasterAdminWriteAccess,
  hasPersistedVerifiedAdminSession,
  isCurrentUserVerifiedAdmin,
  VERIFIED_OWNER_EMAIL,
  VERIFIED_OWNER_UID,
} from './adminAuthService';
import { setMaintenanceMode } from './maintenanceModeService';

export const CMS_SITE_CONFIG_KEY = 'anivora_cms_site_config_v1';
export const OFFICIAL_TELEGRAM_LINK = 'https://t.me/mond56869';

export type AccentGlowThemeId =
  | 'aurora-prism'
  | 'apple-intelligence'
  | 'sunset-synth'
  | 'crimson-violet'
  | 'emerald-cyber'
  | 'royal-violet'
  | 'solar-gold'
  | 'ice-cyan';

export type ArtGlowIntensity = 'subtle' | 'vivid' | 'radiant';

export interface AccentGlowPreset {
  id: AccentGlowThemeId;
  label: string;
  tagline?: string;
  primaryHex: string;
  secondaryHex: string;
  tertiaryHex: string;
  quaternaryHex: string;
  gradientClass: string;
  glowShadow: string;
  badgeClass: string;
}

export const ACCENT_GLOW_THEMES: Record<AccentGlowThemeId, AccentGlowPreset> = {
  'aurora-prism': {
    id: 'aurora-prism',
    label: 'Aurora Prism',
    tagline: 'Magenta · Cyan · Gold · Violet',
    primaryHex: '#FF2A85',
    secondaryHex: '#00E5FF',
    tertiaryHex: '#FFB800',
    quaternaryHex: '#7C3AED',
    gradientClass: 'from-[#ff2a85] via-[#00e5ff] to-[#ffb800]',
    glowShadow: '0 8px 28px rgba(255,42,133,0.48), 0 0 42px rgba(0,229,255,0.34)',
    badgeClass: 'from-[#FF2A85] via-[#7C3AED] to-[#00E5FF]',
  },
  'apple-intelligence': {
    id: 'apple-intelligence',
    label: 'iPhone Spectrum',
    tagline: 'Coral · Orchid · Sky · Mint',
    primaryHex: '#FF6B4A',
    secondaryHex: '#D946EF',
    tertiaryHex: '#38BDF8',
    quaternaryHex: '#34D399',
    gradientClass: 'from-[#ff6b4a] via-[#d946ef] to-[#38bdf8]',
    glowShadow: '0 8px 28px rgba(217,70,239,0.48), 0 0 42px rgba(56,189,248,0.34)',
    badgeClass: 'from-[#FF6B4A] via-[#D946EF] to-[#38BDF8]',
  },
  'sunset-synth': {
    id: 'sunset-synth',
    label: 'Sunset Chromatic',
    tagline: 'Crimson · Amber · Iris · Teal',
    primaryHex: '#FF3B30',
    secondaryHex: '#FF9500',
    tertiaryHex: '#AF52DE',
    quaternaryHex: '#00C7BE',
    gradientClass: 'from-[#ff3b30] via-[#ff9500] to-[#af52de]',
    glowShadow: '0 8px 28px rgba(255,59,48,0.48), 0 0 42px rgba(175,82,222,0.34)',
    badgeClass: 'from-[#FF3B30] via-[#FF9500] to-[#AF52DE]',
  },
  'crimson-violet': {
    id: 'crimson-violet',
    label: 'Crimson Neon (Default)',
    tagline: 'Crimson · Violet · Cyan',
    primaryHex: '#FF1E42',
    secondaryHex: '#9333EA',
    tertiaryHex: '#06B6D4',
    quaternaryHex: '#F43F5E',
    gradientClass: 'from-[#ff1e42] via-[#9333ea] to-[#06b6d4]',
    glowShadow: '0 8px 28px rgba(229,9,20,0.5), 0 0 42px rgba(147,51,234,0.35)',
    badgeClass: 'from-[#FF3B30] via-[#FF453A] to-[#E50914]',
  },
  'emerald-cyber': {
    id: 'emerald-cyber',
    label: 'Emerald Cyber Matrix',
    tagline: 'Emerald · Cyan · Cobalt',
    primaryHex: '#10B981',
    secondaryHex: '#06B6D4',
    tertiaryHex: '#3B82F6',
    quaternaryHex: '#A3E635',
    gradientClass: 'from-[#10b981] via-[#06b6d4] to-[#3b82f6]',
    glowShadow: '0 8px 28px rgba(16,185,129,0.5), 0 0 42px rgba(6,182,212,0.35)',
    badgeClass: 'from-[#34D399] via-[#10B981] to-[#06B6D4]',
  },
  'royal-violet': {
    id: 'royal-violet',
    label: 'Royal Violet Pulse',
    tagline: 'Violet · Rose · Cyan',
    primaryHex: '#A855F7',
    secondaryHex: '#EC4899',
    tertiaryHex: '#06B6D4',
    quaternaryHex: '#6366F1',
    gradientClass: 'from-[#a855f7] via-[#ec4899] to-[#06b6d4]',
    glowShadow: '0 8px 28px rgba(168,85,247,0.55), 0 0 42px rgba(236,72,153,0.35)',
    badgeClass: 'from-[#C084FC] via-[#A855F7] to-[#EC4899]',
  },
  'solar-gold': {
    id: 'solar-gold',
    label: 'Solar Gold & Crimson',
    tagline: 'Gold · Scarlet · Magenta',
    primaryHex: '#F59E0B',
    secondaryHex: '#EF4444',
    tertiaryHex: '#EC4899',
    quaternaryHex: '#FACC15',
    gradientClass: 'from-[#f59e0b] via-[#ef4444] to-[#ec4899]',
    glowShadow: '0 8px 28px rgba(245,158,11,0.5), 0 0 42px rgba(239,68,68,0.35)',
    badgeClass: 'from-[#FBBF24] via-[#F59E0B] to-[#EF4444]',
  },
  'ice-cyan': {
    id: 'ice-cyan',
    label: 'Hyper Ice Cyan',
    tagline: 'Cyan · Azure · Indigo',
    primaryHex: '#06B6D4',
    secondaryHex: '#3B82F6',
    tertiaryHex: '#8B5CF6',
    quaternaryHex: '#2DD4BF',
    gradientClass: 'from-[#06b6d4] via-[#3b82f6] to-[#8b5cf6]',
    glowShadow: '0 8px 28px rgba(6,182,212,0.5), 0 0 42px rgba(59,130,246,0.35)',
    badgeClass: 'from-[#22D3EE] via-[#06B6D4] to-[#3B82F6]',
  },
};

export interface CmsBrandingConfig {
  appTitle: string;
  logoUrl: string;
  accentTheme: AccentGlowThemeId;
  customGlowHex: string;
  artModeEnabled: boolean;
  artGlowIntensity: ArtGlowIntensity;
}

export interface CmsPromoTickerConfig {
  enabled: boolean;
  badgeText: string;
  message: string;
  linkUrl: string;
  ctaLabel: string;
}

export const TIMED_AD_GATE_UNLOCK_KEY = 'anivora_verification_pass_v3';
export const MONETIZATION_RULES_KEY = 'anivora_monetization_rules_v1';
export const AD_TRIGGER_LOGS_KEY = 'anivora_ad_trigger_logs_v1';
const LEGACY_UNLOCK_KEYS = [
  'anivora_24h_ad_gate_unlock_until_v1',
  'anivora_verification_pass_until_v2',
];
export const LEGACY_MONETAG_DIRECT_URL = 'https://uplcm.com/4/12272654';
export const DEFAULT_MONETAG_DIRECT_URL = 'https://uplcm.com/4/12294110';

export type InterstitialFrequencyCap =
  | 'once_session'
  | 'every_click'
  | 'every_n_clicks'
  | 'every_2nd';

export interface CmsMonetizationConfig {
  enabled: boolean;
  /** Monotonic epoch ms timestamp of the last Master Monetization ON/OFF switch mutation. */
  monetizationUpdatedAt?: number;
  /** Single canonical source of truth for the 24-Hour Verification Pass Gate (ON/OFF). */
  gateEnabled: boolean;
  /** Monotonic epoch ms timestamp of the last Verification Gate state mutation. */
  gateUpdatedAt: number;
  /** Legacy compatibility aliases — always strictly mirrored to `gateEnabled`. */
  timedAdGate24hEnabled: boolean;
  mandatoryVerificationEnabled: boolean;
  outerPassGateCompulsoryEnabled: boolean;
  passRevokedAt: number;
  timedAdGateCountdownSeconds: number;
  timedAdGateSponsorUrl: string;
  interstitialOnMovieClick: boolean;
  interstitialOnEpisodePlay: boolean;
  interstitialOnLiveTvPlay: boolean;
  interstitialFrequencyCap: InterstitialFrequencyCap;
  interstitialClickMultiplier: number;
  interstitialEveryNClicks: number;
  interstitialCountdownSeconds: number;
  homeBannerEnabled: boolean;
  homeSponsorLabel: string;
  homeBannerTitle: string;
  homeBannerDescription: string;
  homeBannerImageUrl: string;
  homeBannerLinkUrl: string;
  homeAdScriptHtml: string;
  hubBannerEnabled: boolean;
  hubBannerTitle: string;
  hubBannerImageUrl: string;
  hubBannerLinkUrl: string;
  hubAdScriptHtml: string;
}

export interface CmsMaintenanceConfig {
  enabled: boolean;
  title: string;
  message: string;
  telegramUrl: string;
}

export interface CmsAccountSettingsConfig {
  // Join Telegram Row
  telegramEnabled: boolean;
  telegramUrl: string;
  telegramTitle: string;
  telegramSubtitle: string;

  // Developers Row & Details
  developersEnabled: boolean;
  developersTitle: string;
  developersSubtitle: string;
  developerName: string;
  developerEmail: string;
  developerInstagram: string;
  developerRole: string;
  developerBio: string;
  developerTelegramUrl: string;
  developerGithubUrl: string;
  developerWebsiteUrl: string;

  // Top QR / Share Modal
  shareQrEnabled: boolean;
  shareTitle: string;
  shareSubtitle: string;
  shareUrl: string;
  shareDescription: string;
}

export interface CmsSiteConfig {
  branding: CmsBrandingConfig;
  promoTicker: CmsPromoTickerConfig;
  monetization: CmsMonetizationConfig;
  maintenance: CmsMaintenanceConfig;
  accountSettings: CmsAccountSettingsConfig;
  updatedAt?: string;
}

export const DEFAULT_CMS_SITE_CONFIG: CmsSiteConfig = {
  branding: {
    appTitle: 'AniVora',
    logoUrl: '',
    accentTheme: 'crimson-violet',
    customGlowHex: '#FF1E42',
    artModeEnabled: false,
    artGlowIntensity: 'vivid',
  },
  promoTicker: {
    enabled: false,
    badgeText: 'OFFICIAL TELEGRAM',
    message: '',
    linkUrl: '',
    ctaLabel: 'Join Channel',
  },
  monetization: {
    enabled: true,
    monetizationUpdatedAt: 0,
    gateEnabled: false,
    gateUpdatedAt: 0,
    timedAdGate24hEnabled: false,
    mandatoryVerificationEnabled: false,
    outerPassGateCompulsoryEnabled: false,
    passRevokedAt: 0,
    timedAdGateCountdownSeconds: 15,
    timedAdGateSponsorUrl: DEFAULT_MONETAG_DIRECT_URL,
    interstitialOnMovieClick: true,
    interstitialOnEpisodePlay: true,
    interstitialOnLiveTvPlay: true,
    interstitialFrequencyCap: 'once_session',
    interstitialClickMultiplier: 1,
    interstitialEveryNClicks: 2,
    interstitialCountdownSeconds: 5,
    homeBannerEnabled: false,
    homeSponsorLabel: 'SPONSORED',
    homeBannerTitle: '',
    homeBannerDescription: '',
    homeBannerImageUrl: '',
    homeBannerLinkUrl: '',
    homeAdScriptHtml: '',
    hubBannerEnabled: false,
    hubBannerTitle: '',
    hubBannerImageUrl: '',
    hubBannerLinkUrl: '',
    hubAdScriptHtml: '',
  },
  maintenance: {
    enabled: false,
    title: 'Scheduled Cyber-Cinema Upgrade',
    message:
      'AniVora servers are undergoing a fast upgrade for smoother 4K & Hindi Dubbed streaming. We will be back online in a few minutes!',
    telegramUrl: OFFICIAL_TELEGRAM_LINK,
  },
  accountSettings: {
    telegramEnabled: true,
    telegramUrl: OFFICIAL_TELEGRAM_LINK,
    telegramTitle: 'Join Telegram',
    telegramSubtitle: 'Official AniVora updates, movie requests & releases',

    developersEnabled: true,
    developersTitle: 'Developers',
    developersSubtitle: 'AniVora engineering team & developer contact',
    developerName: 'AniVora',
    developerEmail: 'AniVora@gmail.com',
    developerInstagram: 'manirul_90',
    developerRole: 'Lead Architecture & Full-Stack Engineering',
    developerBio: 'Smooth HD movies, anime & live TV streaming experience crafted with precision.',
    developerTelegramUrl: OFFICIAL_TELEGRAM_LINK,
    developerGithubUrl: 'https://github.com',
    developerWebsiteUrl: 'https://anivora.stream',

    shareQrEnabled: true,
    shareTitle: 'Share AniVora',
    shareSubtitle: 'Stream HD Movies & Live TV',
    shareUrl: 'https://anivora.stream',
    shareDescription: 'Scan the QR code or share the link with friends to enjoy free HD streaming on AniVora.',
  },
};

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
const LEGACY_DEVICE_GUEST_UID_KEY = 'anivora_device_guest_uid_v1';
export const ANIVORA_GUEST_ID_KEY = 'anivora_guest_id';
export const ANIVORA_GUEST_ID_BACKUP_KEY = 'anivora_guest_id_backup';
export const GUEST_SESSION_ID_STORAGE_KEY = 'anivora_guest_session_id_v1';
export const UNIQUE_GUEST_DEVICE_TOKEN_STORAGE_KEY = 'anivora_unique_guest_device_token_v1';
export const UNIQUE_GUEST_EMAIL_STORAGE_KEY = 'anivora_unique_guest_email_v1';
export const DEVICE_ID_STORAGE_KEY = 'anivora_device_id_v1';
export const DEVICE_PROFILE_STORAGE_KEY = 'anivora_device_profile_v1';
export const DEVICE_PASS_STORAGE_KEY = 'anivora_device_pass_v1';
export const SCOPED_PASS_STORAGE_PREFIX = 'anivora_device_pass_v2';
export const GUEST_DEVICE_CLAIM_PREFIX = 'anivora_guest_device_claim_v1';
export const GUEST_FP_CLAIM_PREFIX = 'anivora_guest_fp_claim_v1';
export const GUEST_HW_CLAIM_PREFIX = 'anivora_guest_hw_claim_v1';
export const ACCOUNT_PASS_USAGE_PREFIX = 'anivora_acct_usage_v1';
export const EMAIL_PASS_REGISTRY_KEY = 'anivora_email_pass_registry_v1';
const DEVICE_COOKIE_NAME = 'anivora_did_v1';
const DEVICE_VAULT_DB_NAME = 'anivora_device_vault_v1';
const DEVICE_VAULT_STORE_NAME = 'kv';

const VALID_DEVICE_ID_RE = /^dev_[a-zA-Z0-9_-]{8,60}$/;
const VALID_GUEST_ID_RE = /^guest_[a-zA-Z0-9_-]{6,58}$/;
const VALID_GUEST_DEVICE_TOKEN_RE = /^[a-z0-9]{10,40}$/;

function readDeviceCookie(): string | null {
  if (typeof document === 'undefined') return null;
  try {
    const parts = document.cookie ? document.cookie.split(';') : [];
    for (const part of parts) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const k = part.slice(0, idx).trim();
      if (k === DEVICE_COOKIE_NAME) {
        const val = decodeURIComponent(part.slice(idx + 1).trim());
        if (VALID_DEVICE_ID_RE.test(val)) return val;
      }
    }
  } catch {
    // ignore cookie errors
  }
  return null;
}

function writeDeviceCookie(deviceId: string): void {
  if (typeof document === 'undefined' || !VALID_DEVICE_ID_RE.test(deviceId)) return;
  try {
    const maxAgeSec = 60 * 60 * 24 * 365;
    document.cookie = `${DEVICE_COOKIE_NAME}=${encodeURIComponent(deviceId)}; path=/; max-age=${maxAgeSec}; SameSite=Lax`;
  } catch {
    // ignore cookie write errors
  }
}

function openDeviceVaultDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DEVICE_VAULT_DB_NAME, 1);
      req.onupgradeneeded = () => {
        try {
          const idb = req.result;
          if (!idb.objectStoreNames.contains(DEVICE_VAULT_STORE_NAME)) {
            idb.createObjectStore(DEVICE_VAULT_STORE_NAME);
          }
        } catch {
          // ignore upgrade errors
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readDeviceVaultItem(key: string): Promise<string | null> {
  const idb = await openDeviceVaultDb();
  if (!idb) return null;
  return new Promise((resolve) => {
    try {
      const tx = idb.transaction(DEVICE_VAULT_STORE_NAME, 'readonly');
      const store = tx.objectStore(DEVICE_VAULT_STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const val = typeof req.result === 'string' ? req.result : null;
        idb.close();
        resolve(val);
      };
      req.onerror = () => {
        idb.close();
        resolve(null);
      };
    } catch {
      try {
        idb.close();
      } catch {
        // ignore
      }
      resolve(null);
    }
  });
}

async function writeDeviceVaultItem(key: string, value: string): Promise<void> {
  const idb = await openDeviceVaultDb();
  if (!idb) return;
  return new Promise((resolve) => {
    try {
      const tx = idb.transaction(DEVICE_VAULT_STORE_NAME, 'readwrite');
      const store = tx.objectStore(DEVICE_VAULT_STORE_NAME);
      store.put(value, key);
      tx.oncomplete = () => {
        idb.close();
        resolve();
      };
      tx.onerror = () => {
        idb.close();
        resolve();
      };
    } catch {
      try {
        idb.close();
      } catch {
        // ignore
      }
      resolve();
    }
  });
}

async function removeDeviceVaultItem(key: string): Promise<void> {
  const idb = await openDeviceVaultDb();
  if (!idb) return;
  return new Promise((resolve) => {
    try {
      const tx = idb.transaction(DEVICE_VAULT_STORE_NAME, 'readwrite');
      const store = tx.objectStore(DEVICE_VAULT_STORE_NAME);
      store.delete(key);
      tx.oncomplete = () => {
        idb.close();
        resolve();
      };
      tx.onerror = () => {
        idb.close();
        resolve();
      };
    } catch {
      try {
        idb.close();
      } catch {
        // ignore
      }
      resolve();
    }
  });
}

function withPassTimeout<T>(promise: Promise<T>, ms: number, fallbackValue: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallbackValue), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(fallbackValue);
      });
  });
}

export function isGuestEmail(email?: string | null): boolean {
  const clean = (email || '').trim().toLowerCase();
  if (!clean) return false;
  return (
    clean === 'guest@anivora.stream' ||
    clean.endsWith('@anivora.local') ||
    clean.endsWith('@guest.anivora.local') ||
    clean.endsWith('@anivora.guest') ||
    /^guest_[a-z0-9_-]+@/i.test(clean)
  );
}

export interface DeviceProfileRecord {
  deviceId: string;
  platform: 'android' | 'ios' | 'web';
  isNative: boolean;
  modelHint: string;
  osHint: string;
  screenSignature: string;
  locale: string;
  timezone: string;
  installedAt: number;
  fingerprint: string;
  updatedAt: string;
}

interface StoredDevicePass {
  deviceId: string;
  baseDeviceId?: string;
  deviceFingerprint?: string;
  identityKey?: string;
  passToken: string;
  verifiedAt: number;
  expiresAt: number;
  grantedAfterRevokedAt?: number;
  source?: string;
}

// Monotonic epoch incremented on every local 24h pass grant so in-flight background
// Firestore hydrations started before the unlock can NEVER wipe or revert the newly unlocked pass.
let localPassGrantEpoch = 0;
const inMemoryActivePasses = new Map<string, StoredDevicePass>();

export interface GuestDeviceClaimRecord {
  deviceId: string;
  deviceFingerprint?: string;
  claimDocId: string;
  guestPassUsedOnDevice: true;
  claimedGuestSessionId: string;
  verifiedAt: number;
  expiresAt: number;
  updatedAt: string;
}

export interface AccountPassUsageRecord {
  deviceId: string;
  deviceFingerprint?: string;
  passDocId: string;
  identityKey: string;
  email?: string;
  uid?: string;
  lastVerifiedAt: number;
  lastExpiresAt: number;
  unlockCount: number;
  updatedAt: string;
}

let cachedPersistentDeviceId: string | null = null;
let cachedDeviceProfile: DeviceProfileRecord | null = null;
let deviceIdHydrationPromise: Promise<string> | null = null;

function generateSecureRandomToken(length: number = 14): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(Math.ceil(length));
      crypto.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(36).padStart(2, '0'))
        .join('')
        .replace(/[^a-z0-9]/gi, '')
        .slice(0, length);
    }
  } catch {
    // fallback to Math.random below
  }
  return `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`.slice(
    0,
    length
  );
}

function generateUniqueDeviceGuestToken(): string {
  let uuidClean = '';
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      uuidClean = crypto.randomUUID().replace(/[^a-z0-9]/gi, '').toLowerCase();
    }
  } catch {
    // fallback below
  }
  const randomPart = (uuidClean || generateSecureRandomToken(20)).toLowerCase();
  const tsPart = Date.now().toString(36).toLowerCase();
  return `${tsPart}${randomPart}`.replace(/[^a-z0-9]/g, '').slice(0, 24);
}

function extractCleanGuestTokenFromRaw(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const stripped = trimmed
    .replace(/^guest:/i, '')
    .replace(/^guest_/i, '')
    .replace(/@(?:guest\.)?anivora\.local$/i, '')
    .replace(/@anivora\.guest$/i, '')
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase()
    .slice(0, 32);
  return stripped && VALID_GUEST_DEVICE_TOKEN_RE.test(stripped) ? stripped : '';
}

function deriveDeviceBoundGuestToken(): string {
  try {
    const baseDeviceId = getOrCreateDeviceId();
    const cleaned = baseDeviceId
      .replace(/^dev_/i, '')
      .replace(/[^a-z0-9]/gi, '')
      .toLowerCase()
      .slice(0, 24);
    if (cleaned && VALID_GUEST_DEVICE_TOKEN_RE.test(cleaned)) {
      return cleaned;
    }
  } catch {
    // fallback below
  }
  return generateUniqueDeviceGuestToken();
}

function mirrorPersistentGuestIdentity(deviceToken: string): {
  guestUid: string;
  guestEmail: string;
  deviceToken: string;
} {
  const cleanToken = extractCleanGuestTokenFromRaw(deviceToken) || deriveDeviceBoundGuestToken();
  const guestUid = `guest_${cleanToken}`;
  const guestEmail = `guest_${cleanToken}@anivora.local`;

  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(ANIVORA_GUEST_ID_KEY, guestUid);
      localStorage.setItem(ANIVORA_GUEST_ID_BACKUP_KEY, guestUid);
      localStorage.setItem(UNIQUE_GUEST_DEVICE_TOKEN_STORAGE_KEY, cleanToken);
      localStorage.setItem(GUEST_SESSION_ID_STORAGE_KEY, guestUid);
      localStorage.setItem(UNIQUE_GUEST_EMAIL_STORAGE_KEY, guestEmail);
      localStorage.removeItem(LEGACY_DEVICE_GUEST_UID_KEY);
    } catch {
      // ignore storage quota errors
    }

    void Preferences.set({ key: ANIVORA_GUEST_ID_KEY, value: guestUid }).catch(() => {});
    void Preferences.set({ key: UNIQUE_GUEST_DEVICE_TOKEN_STORAGE_KEY, value: cleanToken }).catch(
      () => {}
    );
    void Preferences.set({ key: UNIQUE_GUEST_EMAIL_STORAGE_KEY, value: guestEmail }).catch(() => {});
    void writeDeviceVaultItem(ANIVORA_GUEST_ID_KEY, guestUid).catch(() => {});
    void writeDeviceVaultItem(UNIQUE_GUEST_DEVICE_TOKEN_STORAGE_KEY, cleanToken).catch(() => {});
  }

  return {
    guestUid,
    guestEmail,
    deviceToken: cleanToken,
  };
}

export function getOrCreateDeviceGuestIdentity(): {
  guestUid: string;
  guestEmail: string;
  deviceToken: string;
} {
  if (typeof window === 'undefined') {
    const ssrToken = 'ssrdevice0001';
    return {
      guestUid: `guest_${ssrToken}`,
      guestEmail: `guest_${ssrToken}@anivora.local`,
      deviceToken: ssrToken,
    };
  }

  let deviceToken = '';
  try {
    const candidates = [
      localStorage.getItem(ANIVORA_GUEST_ID_KEY),
      localStorage.getItem(ANIVORA_GUEST_ID_BACKUP_KEY),
      localStorage.getItem(UNIQUE_GUEST_DEVICE_TOKEN_STORAGE_KEY),
      localStorage.getItem(GUEST_SESSION_ID_STORAGE_KEY),
      localStorage.getItem(UNIQUE_GUEST_EMAIL_STORAGE_KEY),
    ];
    for (const candidate of candidates) {
      const extracted = extractCleanGuestTokenFromRaw(candidate);
      if (extracted) {
        deviceToken = extracted;
        break;
      }
    }
  } catch {
    // ignore storage read errors
  }

  if (!deviceToken) {
    deviceToken = deriveDeviceBoundGuestToken();
  }

  return mirrorPersistentGuestIdentity(deviceToken);
}

/**
 * Restores the persistent Guest ID (or applies a user/admin-provided guest ID)
 * across `anivora_guest_id`, backup keys, Preferences, and IndexedDB WITHOUT
 * wiping any existing 24-hour guest pass status.
 */
export function restorePersistentGuestIdentity(customGuestId?: string | null): {
  guestUid: string;
  guestEmail: string;
  deviceToken: string;
  restored: boolean;
} {
  if (typeof window === 'undefined') {
    const fallback = getOrCreateDeviceGuestIdentity();
    return { ...fallback, restored: false };
  }

  const requestedToken = extractCleanGuestTokenFromRaw(customGuestId);
  const current = getOrCreateDeviceGuestIdentity();
  const identity = requestedToken
    ? mirrorPersistentGuestIdentity(requestedToken)
    : mirrorPersistentGuestIdentity(current.deviceToken);

  try {
    window.dispatchEvent(
      new CustomEvent('anivora-24h-ad-gate-updated', {
        detail: {
          guestId: identity.guestUid,
          restored: true,
        },
      })
    );
  } catch {
    // ignore
  }

  return {
    ...identity,
    restored: true,
  };
}

export function getOrCreateDeviceGuestEmail(): string {
  return getOrCreateDeviceGuestIdentity().guestEmail;
}

function hashIdentityString(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + ((i + 1) * 31);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(36).padStart(7, '0');
  const part2 = (h2 >>> 0).toString(36).padStart(7, '0');
  return `${part1}${part2}`;
}

export function getActiveGuestSessionId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const candidates = [
      localStorage.getItem(ANIVORA_GUEST_ID_KEY),
      localStorage.getItem(ANIVORA_GUEST_ID_BACKUP_KEY),
      localStorage.getItem(GUEST_SESSION_ID_STORAGE_KEY),
      localStorage.getItem(UNIQUE_GUEST_DEVICE_TOKEN_STORAGE_KEY),
    ];
    for (const raw of candidates) {
      const token = extractCleanGuestTokenFromRaw(raw);
      if (token) {
        const canonical = `guest_${token}`;
        if (localStorage.getItem(ANIVORA_GUEST_ID_KEY) !== canonical) {
          localStorage.setItem(ANIVORA_GUEST_ID_KEY, canonical);
        }
        if (localStorage.getItem(ANIVORA_GUEST_ID_BACKUP_KEY) !== canonical) {
          localStorage.setItem(ANIVORA_GUEST_ID_BACKUP_KEY, canonical);
        }
        if (localStorage.getItem(GUEST_SESSION_ID_STORAGE_KEY) !== canonical) {
          localStorage.setItem(GUEST_SESSION_ID_STORAGE_KEY, canonical);
        }
        return canonical;
      }
    }
    const rawUser = localStorage.getItem('anivora_user');
    if (rawUser) {
      const parsed = JSON.parse(rawUser) as { uid?: string; email?: string };
      const savedToken = extractCleanGuestTokenFromRaw(parsed?.uid);
      if (savedToken) {
        return mirrorPersistentGuestIdentity(savedToken).guestUid;
      }
      if (isGuestEmail(parsed?.email)) {
        return getOrCreateDeviceGuestIdentity().guestUid;
      }
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function createFreshGuestSessionId(): string {
  return getOrCreateDeviceGuestIdentity().guestUid;
}

export function clearActiveGuestSessionId(): void {
  if (typeof window === 'undefined') return;
  try {
    // Keep persistent anivora_guest_id, backup, and guest session keys intact across logout & admin testing;
    // only clear transient in-progress verification timer state.
    const prevGuestId = getActiveGuestSessionId();
    localStorage.removeItem(LEGACY_DEVICE_GUEST_UID_KEY);
    if (prevGuestId) {
      sessionStorage.removeItem(`anivora_verification_started_at_v2:guest:${prevGuestId}`);
      sessionStorage.removeItem(`anivora_verification_started_at_v2:${prevGuestId}`);
    }
  } catch {
    // ignore storage errors
  }
}

export function revokeGuestSessionPass(): void {
  if (typeof window === 'undefined') return;
  try {
    // Preserve the persistent Guest ID and any active 24-hour guest pass when switching accounts
    // (such as testing Admin Panel as taniyaop29@gmail.com or logging out).
    clearActiveGuestSessionId();
  } catch {
    // ignore storage errors
  }
}

export function getOrCreateStableGuestUid(): string {
  return getActiveGuestSessionId() || getOrCreateDeviceGuestIdentity().guestUid;
}

function readKnownSignedInUserContext(): { uid: string; email: string } {
  const fbUid = (auth.currentUser?.uid || '').trim();
  const fbEmail = (auth.currentUser?.email || '').trim().toLowerCase();
  if (fbUid && !fbUid.startsWith('guest_')) {
    return {
      uid: fbUid,
      email: fbEmail && !isGuestEmail(fbEmail) ? fbEmail : '',
    };
  }
  if (typeof window !== 'undefined') {
    try {
      const rawUser = localStorage.getItem('anivora_user');
      if (rawUser) {
        const parsed = JSON.parse(rawUser) as { email?: string; uid?: string };
        const savedUid = String(parsed?.uid || '').trim();
        const savedEmail = String(parsed?.email || '').trim().toLowerCase();
        if (savedUid && !savedUid.startsWith('guest_') && !isGuestEmail(savedEmail)) {
          return {
            uid: savedUid,
            email: savedEmail && savedEmail.includes('@') ? savedEmail : '',
          };
        }
      }
    } catch {
      // ignore storage errors
    }
  }
  return { uid: '', email: fbEmail && !isGuestEmail(fbEmail) ? fbEmail : '' };
}

function formatSignedInAccountKey(email?: string | null, uid?: string | null): string | null {
  const cleanEmail = (email || '').trim().toLowerCase();
  const cleanUid = (uid || '').trim();
  const validEmail = cleanEmail && cleanEmail.includes('@') && !isGuestEmail(cleanEmail) ? cleanEmail : '';
  const validUid = cleanUid && !cleanUid.startsWith('guest_') ? cleanUid : '';
  if (validEmail && validUid) {
    return `acct:${validEmail}__${validUid}`;
  }
  if (validUid) {
    return `uid:${validUid}`;
  }
  if (validEmail) {
    return `email:${validEmail}`;
  }
  return null;
}

function resolveGuestIdentityFromEmailOrSession(emailOrRaw: string): string | null {
  const clean = (emailOrRaw || '').trim().toLowerCase();
  const localPart = clean.split('@')[0] || '';
  if (localPart && VALID_GUEST_ID_RE.test(localPart)) {
    return `guest:${localPart}`;
  }
  const activeGuest = getActiveGuestSessionId();
  return activeGuest ? `guest:${activeGuest}` : null;
}

/**
 * Strictly resolves the active identity key (`acct:<email>__<uid>` / `uid:<uid>` for signed-in accounts
 * or `guest:<guestSessionId>` for guests). Returns null if no specific identity
 * is active, or if only a generic guest email / bare deviceId was supplied.
 */
export function resolveVerificationIdentityKey(userIdentity?: string | null): string | null {
  const knownCtx = readKnownSignedInUserContext();

  if (typeof userIdentity === 'string' && userIdentity.trim()) {
    const raw = userIdentity.trim();
    const lower = raw.toLowerCase();

    if (lower === 'anonymous' || VALID_DEVICE_ID_RE.test(raw)) {
      return null;
    }

    if (lower.startsWith('acct:')) {
      const body = raw.slice(5).trim();
      const [emailSegment, uidSegment] = body.split('__');
      const cleanUid = (uidSegment || '').trim();
      const cleanEmail = (emailSegment || '').trim().toLowerCase();
      if (cleanUid && VALID_GUEST_ID_RE.test(cleanUid)) {
        return `guest:${cleanUid}`;
      }
      if (isGuestEmail(cleanEmail)) {
        return resolveGuestIdentityFromEmailOrSession(cleanEmail);
      }
      return formatSignedInAccountKey(emailSegment, uidSegment);
    }

    if (lower.startsWith('uid:')) {
      const uidPart = raw.slice(4).trim();
      if (!uidPart || uidPart.startsWith('guest_')) return null;
      const matchedEmail = knownCtx.uid === uidPart ? knownCtx.email : '';
      return formatSignedInAccountKey(matchedEmail, uidPart);
    }

    if (lower.startsWith('guest:')) {
      const guestPart = raw.slice(6).trim();
      return VALID_GUEST_ID_RE.test(guestPart) ? `guest:${guestPart}` : null;
    }

    if (lower.startsWith('email:')) {
      const emailPart = raw.slice(6).trim().toLowerCase();
      if (!emailPart || isGuestEmail(emailPart)) {
        return emailPart ? resolveGuestIdentityFromEmailOrSession(emailPart) : null;
      }
      const matchedUid = knownCtx.email === emailPart ? knownCtx.uid : '';
      return formatSignedInAccountKey(emailPart, matchedUid);
    }

    if (VALID_GUEST_ID_RE.test(raw)) {
      return `guest:${raw}`;
    }

    if (isGuestEmail(lower)) {
      return resolveGuestIdentityFromEmailOrSession(lower);
    }

    if (raw.includes('__')) {
      const [emailSegment, uidSegment] = raw.split('__');
      const cleanUid = (uidSegment || '').trim();
      const cleanEmail = (emailSegment || '').trim().toLowerCase();
      if (cleanUid && VALID_GUEST_ID_RE.test(cleanUid)) {
        return `guest:${cleanUid}`;
      }
      if (isGuestEmail(cleanEmail)) {
        return resolveGuestIdentityFromEmailOrSession(cleanEmail);
      }
      return formatSignedInAccountKey(cleanEmail, cleanUid);
    }

    if (raw.includes('@')) {
      const matchedUid = knownCtx.email === lower ? knownCtx.uid : '';
      return formatSignedInAccountKey(lower, matchedUid);
    }

    const matchedEmail = knownCtx.uid === raw ? knownCtx.email : '';
    return formatSignedInAccountKey(matchedEmail, raw);
  }

  if (typeof window !== 'undefined') {
    try {
      const currentUser = auth.currentUser;
      const fbUid = (currentUser?.uid || '').trim();
      const fbEmail = (currentUser?.email || '').trim().toLowerCase();
      if (fbUid) {
        if (VALID_GUEST_ID_RE.test(fbUid)) return `guest:${fbUid}`;
        if (isGuestEmail(fbEmail)) {
          return resolveGuestIdentityFromEmailOrSession(fbEmail);
        }
        return formatSignedInAccountKey(fbEmail, fbUid);
      }
      if (fbEmail && !isGuestEmail(fbEmail)) {
        return formatSignedInAccountKey(fbEmail, null);
      }

      const rawUser = localStorage.getItem('anivora_user');
      if (rawUser) {
        const parsed = JSON.parse(rawUser) as { email?: string; uid?: string };
        const savedUid = String(parsed?.uid || '').trim();
        const savedEmail = String(parsed?.email || '').trim().toLowerCase();
        if (savedUid) {
          if (VALID_GUEST_ID_RE.test(savedUid)) return `guest:${savedUid}`;
          if (isGuestEmail(savedEmail)) {
            return resolveGuestIdentityFromEmailOrSession(savedEmail);
          }
          return formatSignedInAccountKey(savedEmail, savedUid);
        }
        if (savedEmail && !isGuestEmail(savedEmail)) {
          return formatSignedInAccountKey(savedEmail, null);
        }
      }
    } catch {
      // ignore storage errors
    }
  }

  return null;
}

export function getVerificationStorageScopeKey(userIdentity?: string | null): string {
  const identityKey = resolveVerificationIdentityKey(userIdentity);
  return identityKey || 'anonymous';
}

/**
 * Derives a deterministic, per-(deviceId + active identity) Firestore document ID inside
 * `device_passes/{docId}` strictly matching `^dev_[a-zA-Z0-9_-]{8,60}$`.
 * Returns null if no active account (`uid`) or unique `guestSessionId` is present.
 */
export function getScopedPassDocId(userIdentity?: string | null): string | null {
  const identityKey = resolveVerificationIdentityKey(userIdentity);
  if (!identityKey) {
    return null;
  }
  const profile = getOrCreateDeviceProfile();
  const baseDeviceId = profile.deviceId;
  const devShort =
    baseDeviceId.replace(/^dev_/, '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'device01';
  const isGuest = identityKey.startsWith('guest:');
  const hash = hashIdentityString(`${baseDeviceId}::${profile.fingerprint}::${identityKey}`);
  return `dev_${isGuest ? 'g' : 'u'}_${hash}_${devShort}`.slice(0, 56);
}

function getScopedPassStorageKey(passDocId: string): string {
  return `${SCOPED_PASS_STORAGE_PREFIX}:${passDocId}`;
}

function getGlobalPassRevokedAtMs(): number {
  if (sharedCmsConfig && Number.isFinite(Number(sharedCmsConfig.monetization?.passRevokedAt))) {
    return Math.max(0, Number(sharedCmsConfig.monetization.passRevokedAt));
  }
  if (typeof window === 'undefined') return 0;
  try {
    const raw = localStorage.getItem(CMS_SITE_CONFIG_KEY);
    if (!raw) return 0;
    const parsed = JSON.parse(raw);
    const ts = Number(parsed?.monetization?.passRevokedAt || 0);
    return Number.isFinite(ts) && ts > 0 ? ts : 0;
  } catch {
    return 0;
  }
}

function detectDeviceHardwareSignals(): {
  platform: 'android' | 'ios' | 'web';
  isNative: boolean;
  modelHint: string;
  osHint: string;
  screenSignature: string;
  locale: string;
  timezone: string;
} {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      platform: 'web',
      isNative: false,
      modelHint: 'ssr',
      osHint: 'ssr',
      screenSignature: '0x0@1',
      locale: 'en-US',
      timezone: 'UTC',
    };
  }
  const ua = String(navigator.userAgent || '');
  const winCap = (window as any).Capacitor;
  let capPlatform = '';
  let isNative = false;
  try {
    capPlatform = String(winCap?.getPlatform?.() || '').toLowerCase();
    isNative = Boolean(winCap?.isNativePlatform?.());
  } catch {
    // ignore Capacitor lookup issues
  }
  const platform: 'android' | 'ios' | 'web' =
    capPlatform === 'android' || /android/i.test(ua)
      ? 'android'
      : capPlatform === 'ios' || /iphone|ipad|ipod/i.test(ua)
        ? 'ios'
        : 'web';

  let modelHint = 'web-browser';
  const androidModelMatch = ua.match(/Android[^;]*;\s*([^;)]+?)(?:\s+Build\/|[;)])/i);
  if (androidModelMatch?.[1]) {
    modelHint = androidModelMatch[1].trim().slice(0, 48);
  } else if (/iphone|ipad|ipod/i.test(ua)) {
    const iosModelMatch = ua.match(/(iPhone|iPad|iPod)/i);
    modelHint = iosModelMatch?.[1] || 'AppleDevice';
  } else if (navigator.platform) {
    modelHint = String(navigator.platform).trim().slice(0, 32);
  }

  let osHint: string = platform;
  const androidVer = ua.match(/Android\s+([0-9.]+)/i);
  const iosVer = ua.match(/OS\s+([0-9_]+)/i);
  if (androidVer?.[1]) {
    osHint = `Android ${androidVer[1]}`;
  } else if (iosVer?.[1]) {
    osHint = `iOS ${iosVer[1].replace(/_/g, '.')}`;
  }

  const sw = Number(window.screen?.width || 0);
  const sh = Number(window.screen?.height || 0);
  const minDim = Math.min(sw, sh);
  const maxDim = Math.max(sw, sh);
  const dpr = Math.round((Number(window.devicePixelRatio || 1) || 1) * 100) / 100;
  const cores = Number((navigator as any).hardwareConcurrency || 0);
  const touchPts = Number(navigator.maxTouchPoints || 0);
  const screenSignature = `${minDim}x${maxDim}@${dpr}|c${cores}|t${touchPts}`;

  const locale = String(navigator.language || 'en-US').trim().slice(0, 24);
  let timezone = 'UTC';
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || String(new Date().getTimezoneOffset());
  } catch {
    timezone = String(new Date().getTimezoneOffset());
  }

  return {
    platform,
    isNative,
    modelHint,
    osHint,
    screenSignature,
    locale,
    timezone,
  };
}

function buildDeviceProfileFingerprint(
  baseDeviceId: string,
  signals: ReturnType<typeof detectDeviceHardwareSignals>,
  installedAt: number
): string {
  const payload = [
    baseDeviceId,
    signals.platform,
    signals.isNative ? 'native' : 'web',
    signals.modelHint,
    signals.screenSignature,
    String(installedAt),
  ].join('::');
  return `fp_${hashIdentityString(payload)}`;
}

function isValidDeviceProfileRecord(raw: unknown): raw is DeviceProfileRecord {
  if (!raw || typeof raw !== 'object') return false;
  const rec = raw as Partial<DeviceProfileRecord>;
  return Boolean(
    typeof rec.deviceId === 'string' &&
      VALID_DEVICE_ID_RE.test(rec.deviceId) &&
      typeof rec.fingerprint === 'string' &&
      rec.fingerprint.startsWith('fp_') &&
      rec.fingerprint.length >= 10 &&
      Number.isFinite(Number(rec.installedAt)) &&
      Number(rec.installedAt) > 0
  );
}

function writeDeviceProfileRecord(profile: DeviceProfileRecord): void {
  cachedDeviceProfile = profile;
  if (typeof window === 'undefined') return;
  const serialized = JSON.stringify(profile);
  try {
    localStorage.setItem(DEVICE_PROFILE_STORAGE_KEY, serialized);
  } catch {
    // ignore storage errors
  }
  void Preferences.set({ key: DEVICE_PROFILE_STORAGE_KEY, value: serialized }).catch(() => {});
}

export function getOrCreateDeviceProfile(): DeviceProfileRecord {
  const baseDeviceId = getOrCreateDeviceId();
  if (cachedDeviceProfile && cachedDeviceProfile.deviceId === baseDeviceId) {
    return cachedDeviceProfile;
  }

  if (typeof window !== 'undefined') {
    try {
      const raw = localStorage.getItem(DEVICE_PROFILE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (isValidDeviceProfileRecord(parsed) && parsed.deviceId === baseDeviceId) {
          cachedDeviceProfile = parsed;
          return parsed;
        }
      }
    } catch {
      // ignore parse errors
    }
  }

  const now = Date.now();
  const signals = detectDeviceHardwareSignals();
  const created: DeviceProfileRecord = {
    deviceId: baseDeviceId,
    platform: signals.platform,
    isNative: signals.isNative,
    modelHint: signals.modelHint,
    osHint: signals.osHint,
    screenSignature: signals.screenSignature,
    locale: signals.locale,
    timezone: signals.timezone,
    installedAt: now,
    fingerprint: buildDeviceProfileFingerprint(baseDeviceId, signals, now),
    updatedAt: new Date(now).toISOString(),
  };
  writeDeviceProfileRecord(created);
  return created;
}

export function initPersistentDeviceIdentity(): Promise<string> {
  if (typeof window === 'undefined') return Promise.resolve('dev_ssr_fallback_id');
  if (deviceIdHydrationPromise) return deviceIdHydrationPromise;

  deviceIdHydrationPromise = (async () => {
    const currentLocal = getOrCreateDeviceId();
    let resolvedDeviceId = currentLocal;
    try {
      const [idPrefRes, profPrefRes, vaultDeviceId, vaultProfileRaw] = await withPassTimeout(
        Promise.all([
          Preferences.get({ key: DEVICE_ID_STORAGE_KEY }).catch(() => ({ value: null })),
          Preferences.get({ key: DEVICE_PROFILE_STORAGE_KEY }).catch(() => ({ value: null })),
          readDeviceVaultItem(DEVICE_ID_STORAGE_KEY),
          readDeviceVaultItem(DEVICE_PROFILE_STORAGE_KEY),
        ]),
        2500,
        [{ value: null }, { value: null }, null, null]
      );
      const cookieDeviceId = readDeviceCookie();
      const prefVal = (idPrefRes?.value || '').trim();
      const vaultVal = (vaultDeviceId || '').trim();
      const chosenDeviceId =
        (prefVal && VALID_DEVICE_ID_RE.test(prefVal) && prefVal) ||
        (vaultVal && VALID_DEVICE_ID_RE.test(vaultVal) && vaultVal) ||
        (cookieDeviceId && VALID_DEVICE_ID_RE.test(cookieDeviceId) && cookieDeviceId) ||
        currentLocal;

      if (chosenDeviceId && VALID_DEVICE_ID_RE.test(chosenDeviceId)) {
        resolvedDeviceId = chosenDeviceId;
        cachedPersistentDeviceId = chosenDeviceId;
        try {
          localStorage.setItem(DEVICE_ID_STORAGE_KEY, chosenDeviceId);
        } catch {
          // ignore storage errors
        }
        writeDeviceCookie(chosenDeviceId);
        void Preferences.set({ key: DEVICE_ID_STORAGE_KEY, value: chosenDeviceId }).catch(() => {});
        void writeDeviceVaultItem(DEVICE_ID_STORAGE_KEY, chosenDeviceId).catch(() => {});
      }

      const rawProfCandidate = profPrefRes?.value || vaultProfileRaw;
      if (rawProfCandidate) {
        try {
          const parsedProfile = JSON.parse(rawProfCandidate);
          if (
            isValidDeviceProfileRecord(parsedProfile) &&
            parsedProfile.deviceId === resolvedDeviceId
          ) {
            cachedDeviceProfile = parsedProfile;
            try {
              localStorage.setItem(DEVICE_PROFILE_STORAGE_KEY, JSON.stringify(parsedProfile));
            } catch {
              // ignore storage errors
            }
          }
        } catch {
          // ignore corrupt profile
        }
      }

      const activeProfile = getOrCreateDeviceProfile();
      if (activeProfile.deviceId !== resolvedDeviceId) {
        const now = Date.now();
        const signals = detectDeviceHardwareSignals();
        const repaired: DeviceProfileRecord = {
          ...activeProfile,
          deviceId: resolvedDeviceId,
          platform: signals.platform,
          isNative: signals.isNative,
          modelHint: signals.modelHint,
          osHint: signals.osHint,
          screenSignature: signals.screenSignature,
          fingerprint: buildDeviceProfileFingerprint(
            resolvedDeviceId,
            signals,
            activeProfile.installedAt || now
          ),
          updatedAt: new Date(now).toISOString(),
        };
        writeDeviceProfileRecord(repaired);
        void writeDeviceVaultItem(DEVICE_PROFILE_STORAGE_KEY, JSON.stringify(repaired)).catch(() => {});
      } else {
        const serializedProfile = JSON.stringify(activeProfile);
        void Preferences.set({
          key: DEVICE_PROFILE_STORAGE_KEY,
          value: serializedProfile,
        }).catch(() => {});
        void writeDeviceVaultItem(DEVICE_PROFILE_STORAGE_KEY, serializedProfile).catch(() => {});
      }

      // Hydrate persistent unique per-device guest ID (`anivora_guest_id` + backup + Preferences + IndexedDB vault)
      try {
        const [guestIdPrefRes, guestPrefRes, vaultGuestId, vaultGuestToken] = await Promise.all([
          Preferences.get({ key: ANIVORA_GUEST_ID_KEY }).catch(() => ({ value: null })),
          Preferences.get({ key: UNIQUE_GUEST_DEVICE_TOKEN_STORAGE_KEY }).catch(() => ({ value: null })),
          readDeviceVaultItem(ANIVORA_GUEST_ID_KEY),
          readDeviceVaultItem(UNIQUE_GUEST_DEVICE_TOKEN_STORAGE_KEY),
        ]);
        const candidates = [
          localStorage.getItem(ANIVORA_GUEST_ID_KEY),
          localStorage.getItem(ANIVORA_GUEST_ID_BACKUP_KEY),
          guestIdPrefRes?.value,
          vaultGuestId,
          guestPrefRes?.value,
          vaultGuestToken,
          localStorage.getItem(UNIQUE_GUEST_DEVICE_TOKEN_STORAGE_KEY),
          localStorage.getItem(GUEST_SESSION_ID_STORAGE_KEY),
        ];
        let chosenGuestToken = '';
        for (const candidate of candidates) {
          const clean = extractCleanGuestTokenFromRaw(candidate);
          if (clean) {
            chosenGuestToken = clean;
            break;
          }
        }

        if (chosenGuestToken) {
          mirrorPersistentGuestIdentity(chosenGuestToken);
        }
      } catch {
        // ignore guest vault hydration errors
      }

      if (resolvedDeviceId !== currentLocal) {
        const activeIdentity = resolveVerificationIdentityKey();
        if (activeIdentity) {
          const oldHash = hashIdentityString(
            `${currentLocal}::${activeProfile.fingerprint}::${activeIdentity}`
          );
          const oldShort =
            currentLocal.replace(/^dev_/, '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'device01';
          const oldPassDocId = `dev_${activeIdentity.startsWith('guest:') ? 'g' : 'u'}_${oldHash}_${oldShort}`.slice(
            0,
            56
          );
          const oldRaw = localStorage.getItem(getScopedPassStorageKey(oldPassDocId));
          const newPassDocId = getScopedPassDocId(activeIdentity);
          if (oldRaw && newPassDocId) {
            try {
              const oldParsed = JSON.parse(oldRaw) as Partial<StoredDevicePass>;
              if (Number(oldParsed?.expiresAt || 0) > Date.now() && oldParsed?.passToken) {
                const updatedProfile = getOrCreateDeviceProfile();
                writeLocalDevicePass({
                  deviceId: newPassDocId,
                  baseDeviceId: resolvedDeviceId,
                  deviceFingerprint: updatedProfile.fingerprint,
                  identityKey: activeIdentity,
                  passToken: oldParsed.passToken,
                  verifiedAt: Number(oldParsed.verifiedAt || Date.now()),
                  expiresAt: Number(oldParsed.expiresAt),
                  source: oldParsed.source || 'migrated-device-id',
                });
              }
            } catch {
              // ignore corrupt old pass
            }
          }
        }
        window.dispatchEvent(
          new CustomEvent('anivora-device-id-hydrated', { detail: { deviceId: resolvedDeviceId } })
        );
      }
      return resolvedDeviceId;
    } catch {
      getOrCreateDeviceProfile();
      return resolvedDeviceId;
    }
  })();

  return deviceIdHydrationPromise;
}

export function getOrCreateDeviceId(): string {
  if (typeof window === 'undefined') return 'dev_ssr_fallback_id';
  if (cachedPersistentDeviceId && VALID_DEVICE_ID_RE.test(cachedPersistentDeviceId)) {
    return cachedPersistentDeviceId;
  }
  try {
    const existing = (localStorage.getItem(DEVICE_ID_STORAGE_KEY) || '').trim();
    if (existing && VALID_DEVICE_ID_RE.test(existing)) {
      cachedPersistentDeviceId = existing;
      writeDeviceCookie(existing);
      if (!deviceIdHydrationPromise) {
        void initPersistentDeviceIdentity();
      }
      return existing;
    }
    const cookieExisting = readDeviceCookie();
    if (cookieExisting && VALID_DEVICE_ID_RE.test(cookieExisting)) {
      cachedPersistentDeviceId = cookieExisting;
      localStorage.setItem(DEVICE_ID_STORAGE_KEY, cookieExisting);
      void Preferences.set({ key: DEVICE_ID_STORAGE_KEY, value: cookieExisting }).catch(() => {});
      void writeDeviceVaultItem(DEVICE_ID_STORAGE_KEY, cookieExisting).catch(() => {});
      if (!deviceIdHydrationPromise) {
        void initPersistentDeviceIdentity();
      }
      return cookieExisting;
    }
    const tsPart = Date.now().toString(36);
    const rand = generateSecureRandomToken(14);
    const generated = `dev_${tsPart}_${rand}`.slice(0, 48);
    cachedPersistentDeviceId = generated;
    localStorage.setItem(DEVICE_ID_STORAGE_KEY, generated);
    writeDeviceCookie(generated);
    void Preferences.set({ key: DEVICE_ID_STORAGE_KEY, value: generated }).catch(() => {});
    void writeDeviceVaultItem(DEVICE_ID_STORAGE_KEY, generated).catch(() => {});
    if (!deviceIdHydrationPromise) {
      void initPersistentDeviceIdentity();
    }
    return generated;
  } catch {
    const fallback = `dev_${Date.now().toString(36)}_${generateSecureRandomToken(10)}`;
    cachedPersistentDeviceId = fallback;
    return fallback;
  }
}

function generateDevicePassToken(
  passDocId: string,
  baseDeviceId: string,
  deviceFingerprint: string,
  identityKey: string,
  verifiedAtMs: number
): string {
  const bindingDigest = hashIdentityString(
    `${baseDeviceId}::${deviceFingerprint}::${identityKey}::${verifiedAtMs}`
  );
  const rand = generateSecureRandomToken(10);
  const suffix = passDocId.slice(-6).replace(/[^a-zA-Z0-9]/g, '');
  return `pass_${verifiedAtMs.toString(36)}_${bindingDigest}_${rand}_${suffix}`.slice(0, 96);
}

function validateStoredPassObject(
  parsed: Partial<StoredDevicePass> | null | undefined,
  passDocId: string,
  expectedBaseDeviceId: string,
  expectedDeviceFingerprint: string,
  expectedIdentityKey: string
): StoredDevicePass | null {
  if (!parsed || typeof parsed !== 'object') return null;
  const expiresAt = Number(parsed.expiresAt || 0);
  const verifiedAt = Number(parsed.verifiedAt || 0);
  const revokedAt = getGlobalPassRevokedAtMs();
  const resolvedVerifiedAt =
    Number.isFinite(verifiedAt) && verifiedAt > 0
      ? verifiedAt
      : Math.max(1, expiresAt - TWENTY_FOUR_HOURS_MS);
  const now = Date.now();

  const isGuestTarget = expectedIdentityKey.startsWith('guest:');
  const isEmailPassDoc = passDocId.startsWith('dev_em_');

  if (!isEmailPassDoc) {
    if (isGuestTarget) {
      if (parsed.baseDeviceId && parsed.baseDeviceId !== expectedBaseDeviceId) {
        return null;
      }
      if (parsed.deviceFingerprint && parsed.deviceFingerprint !== expectedDeviceFingerprint) {
        return null;
      }
    } else if (parsed.baseDeviceId && parsed.baseDeviceId !== expectedBaseDeviceId && parsed.identityKey !== expectedIdentityKey) {
      return null;
    }
  }
  if (parsed.identityKey && parsed.identityKey !== expectedIdentityKey) {
    const parsedAcct = extractEmailAndUidFromIdentityKey(parsed.identityKey);
    const expectedAcct = extractEmailAndUidFromIdentityKey(expectedIdentityKey);
    const emailMismatch = Boolean(
      expectedAcct.email && parsedAcct.email && parsedAcct.email !== expectedAcct.email
    );
    const uidMismatch = Boolean(
      expectedAcct.uid && parsedAcct.uid && parsedAcct.uid !== expectedAcct.uid
    );
    const sameSignedInAccount =
      !isGuestTarget &&
      !emailMismatch &&
      !uidMismatch &&
      ((Boolean(expectedAcct.email) && parsedAcct.email === expectedAcct.email) ||
        (Boolean(expectedAcct.uid) && parsedAcct.uid === expectedAcct.uid));
    if (!sameSignedInAccount) {
      return null;
    }
  }

  const grantedAfterRevokedAt = Number(parsed.grantedAfterRevokedAt || 0);
  const passesRevocationCheck =
    revokedAt <= 0 ||
    resolvedVerifiedAt >= revokedAt ||
    (Number.isFinite(grantedAfterRevokedAt) && grantedAfterRevokedAt >= revokedAt);

  if (
    parsed.deviceId === passDocId &&
    typeof parsed.passToken === 'string' &&
    parsed.passToken.length >= 12 &&
    Number.isFinite(expiresAt) &&
    expiresAt > now &&
    expiresAt <= resolvedVerifiedAt + TWENTY_FOUR_HOURS_MS + 60_000 &&
    passesRevocationCheck
  ) {
    return {
      deviceId: parsed.deviceId,
      baseDeviceId: expectedBaseDeviceId,
      deviceFingerprint: expectedDeviceFingerprint,
      identityKey: expectedIdentityKey,
      passToken: parsed.passToken,
      verifiedAt: resolvedVerifiedAt,
      expiresAt,
      ...(Number.isFinite(grantedAfterRevokedAt) && grantedAfterRevokedAt > 0
        ? { grantedAfterRevokedAt }
        : {}),
      source: parsed.source,
    };
  }
  return null;
}

function readLocalDevicePass(
  passDocId: string,
  expectedBaseDeviceId: string,
  expectedDeviceFingerprint: string,
  expectedIdentityKey: string
): StoredDevicePass | null {
  if (typeof window === 'undefined') return null;

  // Check in-memory cache first so a freshly granted 24h pass is instantaneously visible
  // even if WebView localStorage is busy or flushed asynchronously.
  const memPass = inMemoryActivePasses.get(passDocId);
  if (memPass) {
    const validMem = validateStoredPassObject(
      memPass,
      passDocId,
      expectedBaseDeviceId,
      expectedDeviceFingerprint,
      expectedIdentityKey
    );
    if (validMem) {
      return validMem;
    }
    inMemoryActivePasses.delete(passDocId);
  }

  const storageKey = getScopedPassStorageKey(passDocId);
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredDevicePass>;
    const valid = validateStoredPassObject(
      parsed,
      passDocId,
      expectedBaseDeviceId,
      expectedDeviceFingerprint,
      expectedIdentityKey
    );
    if (valid) {
      inMemoryActivePasses.set(passDocId, valid);
      return valid;
    }
    const exp = Number(parsed?.expiresAt || 0);
    const ver = Number(parsed?.verifiedAt || 0);
    const grantedAfterRevoked = Number(parsed?.grantedAfterRevokedAt || 0);
    const revokedAt = getGlobalPassRevokedAtMs();
    const isRevoked =
      revokedAt > 0 &&
      ver > 0 &&
      ver < revokedAt &&
      !(Number.isFinite(grantedAfterRevoked) && grantedAfterRevoked >= revokedAt);
    if (exp <= Date.now() || isRevoked) {
      localStorage.removeItem(storageKey);
      inMemoryActivePasses.delete(passDocId);
      void Preferences.remove({ key: storageKey }).catch(() => {});
    }
  } catch {
    try {
      localStorage.removeItem(storageKey);
      inMemoryActivePasses.delete(passDocId);
      void Preferences.remove({ key: storageKey }).catch(() => {});
    } catch {
      // ignore
    }
  }
  return null;
}

async function readPreferencesDevicePass(
  passDocId: string,
  expectedBaseDeviceId: string,
  expectedDeviceFingerprint: string,
  expectedIdentityKey: string
): Promise<StoredDevicePass | null> {
  if (typeof window === 'undefined') return null;
  const storageKey = getScopedPassStorageKey(passDocId);
  try {
    const res = await Preferences.get({ key: storageKey });
    if (!res?.value) return null;
    const parsed = JSON.parse(res.value) as Partial<StoredDevicePass>;
    const valid = validateStoredPassObject(
      parsed,
      passDocId,
      expectedBaseDeviceId,
      expectedDeviceFingerprint,
      expectedIdentityKey
    );
    if (valid) {
      inMemoryActivePasses.set(passDocId, valid);
      return valid;
    }
    await Preferences.remove({ key: storageKey });
  } catch {
    // ignore preference read errors
  }
  return null;
}

function writeLocalDevicePass(pass: StoredDevicePass): void {
  if (typeof window === 'undefined') return;
  inMemoryActivePasses.set(pass.deviceId, pass);
  const storageKey = getScopedPassStorageKey(pass.deviceId);
  const serialized = JSON.stringify(pass);
  try {
    localStorage.setItem(storageKey, serialized);
  } catch {
    // ignore storage quota errors
  }
  void Preferences.set({ key: storageKey, value: serialized }).catch(() => {});
}

function removeLocalDevicePass(passDocId: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (passDocId) {
      inMemoryActivePasses.delete(passDocId);
      const storageKey = getScopedPassStorageKey(passDocId);
      localStorage.removeItem(storageKey);
      void Preferences.remove({ key: storageKey }).catch(() => {});
    } else {
      inMemoryActivePasses.clear();
    }
    localStorage.removeItem(DEVICE_PASS_STORAGE_KEY);
    void Preferences.remove({ key: DEVICE_PASS_STORAGE_KEY }).catch(() => {});
  } catch {
    // ignore
  }
}

export async function syncDevicePassToFirestore(
  passDocId: string,
  passToken: string,
  verifiedAtMs: number,
  expiresAtMs: number
): Promise<boolean> {
  if (!VALID_DEVICE_ID_RE.test(passDocId)) return false;
  if (!passToken || passToken.length < 12) return false;
  if (!Number.isFinite(verifiedAtMs) || !Number.isFinite(expiresAtMs) || expiresAtMs <= verifiedAtMs) {
    return false;
  }
  const cappedExpiresAt = Math.min(expiresAtMs, verifiedAtMs + TWENTY_FOUR_HOURS_MS);
  try {
    await setDoc(
      doc(db, 'device_passes', passDocId),
      {
        deviceId: passDocId,
        passToken,
        verifiedAt: verifiedAtMs,
        expiresAt: cappedExpiresAt,
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );
    return true;
  } catch {
    return false;
  }
}

export function getStableHardwareSignature(): string {
  const signals = detectDeviceHardwareSignals();
  const payload = [
    signals.platform,
    signals.isNative ? 'native' : 'web',
    signals.modelHint,
    signals.screenSignature,
    signals.locale,
    signals.timezone,
  ].join('::');
  return `hw_${hashIdentityString(payload)}`;
}

export function getGuestHardwareClaimDocId(): string {
  const hwSig = getStableHardwareSignature();
  const hash = hashIdentityString(`${hwSig}::guest_hw_claim_v1`);
  return `dev_hw_${hash}`.slice(0, 56);
}

export function getGuestDeviceClaimDocId(baseDeviceId?: string): string {
  const profile = getOrCreateDeviceProfile();
  const resolvedBase =
    baseDeviceId && VALID_DEVICE_ID_RE.test(baseDeviceId) ? baseDeviceId : profile.deviceId;
  const devShort =
    resolvedBase.replace(/^dev_/, '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'device01';
  const hash = hashIdentityString(
    `${resolvedBase}::${profile.fingerprint}::guest_device_claim_v1`
  );
  return `dev_gc_${hash}_${devShort}`.slice(0, 56);
}

function getGuestDeviceClaimStorageKey(baseDeviceId: string): string {
  return `${GUEST_DEVICE_CLAIM_PREFIX}:${baseDeviceId}`;
}

function getGuestFingerprintClaimStorageKey(deviceFingerprint: string): string {
  return `${GUEST_FP_CLAIM_PREFIX}:${deviceFingerprint}`;
}

function getGuestHardwareClaimStorageKey(): string {
  return `${GUEST_HW_CLAIM_PREFIX}:${getStableHardwareSignature()}`;
}

function validateGuestDeviceClaimRecord(
  parsed: Partial<GuestDeviceClaimRecord> | null | undefined,
  expectedBaseDeviceId: string,
  expectedDeviceFingerprint: string,
  allowHardwareCrossMatch: boolean = false
): GuestDeviceClaimRecord | null {
  if (!parsed || typeof parsed !== 'object') return null;
  const revokedAt = getGlobalPassRevokedAtMs();
  const verifiedAt = Number(parsed.verifiedAt || 0);
  const expiresAt = Number(parsed.expiresAt || 0);
  const claimedGuestSessionId = String(parsed.claimedGuestSessionId || '').trim();
  const expectedClaimDocId = getGuestDeviceClaimDocId(expectedBaseDeviceId);

  if (!allowHardwareCrossMatch) {
    if (parsed.deviceFingerprint && parsed.deviceFingerprint !== expectedDeviceFingerprint) {
      return null;
    }
    if (parsed.deviceId !== expectedBaseDeviceId) {
      return null;
    }
  }

  if (
    parsed.guestPassUsedOnDevice === true &&
    Number.isFinite(verifiedAt) &&
    verifiedAt > 0 &&
    Number.isFinite(expiresAt) &&
    expiresAt > verifiedAt &&
    (revokedAt <= 0 || verifiedAt >= revokedAt)
  ) {
    return {
      deviceId: expectedBaseDeviceId,
      deviceFingerprint: expectedDeviceFingerprint,
      claimDocId: parsed.claimDocId || expectedClaimDocId,
      guestPassUsedOnDevice: true,
      claimedGuestSessionId: claimedGuestSessionId || 'guest_claimed',
      verifiedAt,
      expiresAt,
      updatedAt: parsed.updatedAt || new Date(verifiedAt).toISOString(),
    };
  }
  return null;
}

export function readGuestDeviceClaimRecord(baseDeviceId?: string): GuestDeviceClaimRecord | null {
  if (typeof window === 'undefined') return null;
  const profile = getOrCreateDeviceProfile();
  const resolvedBase =
    baseDeviceId && VALID_DEVICE_ID_RE.test(baseDeviceId) ? baseDeviceId : profile.deviceId;
  const storageKey = getGuestDeviceClaimStorageKey(resolvedBase);
  const fpKey = getGuestFingerprintClaimStorageKey(profile.fingerprint);
  const hwKey = getGuestHardwareClaimStorageKey();
  const keys: Array<{ key: string; allowHw: boolean }> = [
    { key: storageKey, allowHw: false },
    { key: fpKey, allowHw: false },
    { key: hwKey, allowHw: true },
  ];
  for (const entry of keys) {
    try {
      const raw = localStorage.getItem(entry.key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Partial<GuestDeviceClaimRecord>;
      const valid = validateGuestDeviceClaimRecord(
        parsed,
        resolvedBase,
        profile.fingerprint,
        entry.allowHw
      );
      if (valid) return valid;
      localStorage.removeItem(entry.key);
      void Preferences.remove({ key: entry.key }).catch(() => {});
      void removeDeviceVaultItem(entry.key).catch(() => {});
    } catch {
      // ignore parse errors
    }
  }
  return null;
}

function writeGuestDeviceClaimRecord(record: GuestDeviceClaimRecord): void {
  if (typeof window === 'undefined') return;
  const profile = getOrCreateDeviceProfile();
  const enriched: GuestDeviceClaimRecord = {
    ...record,
    deviceFingerprint: record.deviceFingerprint || profile.fingerprint,
  };
  const storageKey = getGuestDeviceClaimStorageKey(enriched.deviceId);
  const fpKey = getGuestFingerprintClaimStorageKey(enriched.deviceFingerprint || profile.fingerprint);
  const hwKey = getGuestHardwareClaimStorageKey();
  const serialized = JSON.stringify(enriched);
  try {
    localStorage.setItem(storageKey, serialized);
    localStorage.setItem(fpKey, serialized);
    localStorage.setItem(hwKey, serialized);
  } catch {
    // ignore storage errors
  }
  void Preferences.set({ key: storageKey, value: serialized }).catch(() => {});
  void Preferences.set({ key: fpKey, value: serialized }).catch(() => {});
  void Preferences.set({ key: hwKey, value: serialized }).catch(() => {});
  void writeDeviceVaultItem(storageKey, serialized).catch(() => {});
  void writeDeviceVaultItem(hwKey, serialized).catch(() => {});
}

export function hasGuestPassBeenUsedOnDevice(baseDeviceId?: string): boolean {
  return Boolean(readGuestDeviceClaimRecord(baseDeviceId));
}

export interface GuestDevicePassState {
  status: 'active' | 'used_expired' | 'unused';
  guestUid: string;
  guestEmail: string;
  verifiedAt: number;
  expiresAt: number;
  remainingMs: number;
  remainingText: string;
}

/**
 * Evaluates the persistent device-bound guest email identity (`guest_<deviceId>@anivora.local`)
 * and returns whether its one-time 24-hour guest pass is currently active, already used & expired,
 * or unused.
 */
export function getGuestDevicePassState(userIdentity?: string | null): GuestDevicePassState {
  const identity = getOrCreateDeviceGuestIdentity();
  if (typeof window === 'undefined') {
    return {
      status: 'unused',
      guestUid: identity.guestUid,
      guestEmail: identity.guestEmail,
      verifiedAt: 0,
      expiresAt: 0,
      remainingMs: 0,
      remainingText: 'Locked',
    };
  }

  const now = Date.now();
  const revokedAt = getGlobalPassRevokedAtMs();
  const profile = getOrCreateDeviceProfile();
  const baseDeviceId = profile.deviceId;
  const resolvedKey =
    resolveVerificationIdentityKey(userIdentity) || `guest:${identity.guestUid}`;
  const passDocId = getScopedPassDocId(resolvedKey);

  // 1. Check active local device pass first
  if (passDocId) {
    const activePass = readLocalDevicePass(passDocId, baseDeviceId, profile.fingerprint, resolvedKey);
    if (
      activePass &&
      activePass.expiresAt > now &&
      (revokedAt <= 0 ||
        activePass.verifiedAt >= revokedAt ||
        Number(activePass.grantedAfterRevokedAt || 0) >= revokedAt)
    ) {
      const remMs = activePass.expiresAt - now;
      return {
        status: 'active',
        guestUid: identity.guestUid,
        guestEmail: identity.guestEmail,
        verifiedAt: activePass.verifiedAt,
        expiresAt: activePass.expiresAt,
        remainingMs: remMs,
        remainingText: formatRemainingUnlockText(remMs),
      };
    }
  }

  // 2. Check persistent one-time device guest claim record (both unexpired and already-used expired)
  const claim = readGuestDeviceClaimRecord(baseDeviceId);
  if (claim && (revokedAt <= 0 || claim.verifiedAt >= revokedAt)) {
    if (claim.expiresAt > now) {
      const remMs = claim.expiresAt - now;
      return {
        status: 'active',
        guestUid: identity.guestUid,
        guestEmail: identity.guestEmail,
        verifiedAt: claim.verifiedAt,
        expiresAt: claim.expiresAt,
        remainingMs: remMs,
        remainingText: formatRemainingUnlockText(remMs),
      };
    }
    return {
      status: 'used_expired',
      guestUid: identity.guestUid,
      guestEmail: identity.guestEmail,
      verifiedAt: claim.verifiedAt,
      expiresAt: claim.expiresAt,
      remainingMs: 0,
      remainingText: 'Used',
    };
  }

  return {
    status: 'unused',
    guestUid: identity.guestUid,
    guestEmail: identity.guestEmail,
    verifiedAt: 0,
    expiresAt: 0,
    remainingMs: 0,
    remainingText: 'Locked',
  };
}

export function isGuestBlockedByDeviceClaim(userIdentity?: string | null): boolean {
  return getGuestDevicePassState(userIdentity).status === 'used_expired';
}

export function markGuestPassUsedOnDevice(
  baseDeviceId: string,
  guestSessionId: string,
  verifiedAtMs: number,
  expiresAtMs: number
): GuestDeviceClaimRecord {
  const profile = getOrCreateDeviceProfile();
  const resolvedBase =
    baseDeviceId && VALID_DEVICE_ID_RE.test(baseDeviceId) ? baseDeviceId : profile.deviceId;
  const claimDocId = getGuestDeviceClaimDocId(resolvedBase);
  const hwClaimDocId = getGuestHardwareClaimDocId();
  const record: GuestDeviceClaimRecord = {
    deviceId: resolvedBase,
    deviceFingerprint: profile.fingerprint,
    claimDocId,
    guestPassUsedOnDevice: true,
    claimedGuestSessionId: guestSessionId.trim() || 'guest_claimed',
    verifiedAt: verifiedAtMs,
    expiresAt: Math.max(verifiedAtMs + 1000, Math.min(expiresAtMs, verifiedAtMs + TWENTY_FOUR_HOURS_MS)),
    updatedAt: new Date(verifiedAtMs).toISOString(),
  };
  writeGuestDeviceClaimRecord(record);

  const claimToken = `gclaim_${verifiedAtMs.toString(36)}_${hashIdentityString(
    `${resolvedBase}::${profile.fingerprint}::${record.claimedGuestSessionId}::${verifiedAtMs}`
  )}_${generateSecureRandomToken(8)}`.slice(0, 96);
  void syncDevicePassToFirestore(claimDocId, claimToken, record.verifiedAt, record.expiresAt);
  void syncDevicePassToFirestore(hwClaimDocId, claimToken, record.verifiedAt, record.expiresAt);

  if (typeof window !== 'undefined') {
    try {
      void fetch(resolveBackendApiUrl('/api/telemetry/device-binding'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'claim-guest',
          deviceId: resolvedBase,
          hardwareSignature: getStableHardwareSignature(),
          fingerprint: profile.fingerprint,
          guestId: record.claimedGuestSessionId,
          verifiedAt: record.verifiedAt,
          expiresAt: record.expiresAt,
        }),
      }).catch(() => {});
    } catch {
      // ignore network errors
    }
    window.dispatchEvent(
      new CustomEvent('anivora-guest-claim-updated', {
        detail: { ...record },
      })
    );
  }
  return record;
}

export function clearGuestDeviceClaimForDevice(baseDeviceId?: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (baseDeviceId && VALID_DEVICE_ID_RE.test(baseDeviceId)) {
      const storageKey = getGuestDeviceClaimStorageKey(baseDeviceId);
      localStorage.removeItem(storageKey);
      void Preferences.remove({ key: storageKey }).catch(() => {});
      void removeDeviceVaultItem(storageKey).catch(() => {});
    }
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const k = localStorage.key(i);
      if (
        k &&
        (k.startsWith(`${GUEST_DEVICE_CLAIM_PREFIX}:`) ||
          k.startsWith(`${GUEST_FP_CLAIM_PREFIX}:`) ||
          k.startsWith(`${GUEST_HW_CLAIM_PREFIX}:`))
      ) {
        localStorage.removeItem(k);
        void Preferences.remove({ key: k }).catch(() => {});
        void removeDeviceVaultItem(k).catch(() => {});
      }
    }
    const profile = getOrCreateDeviceProfile();
    const fpKey = getGuestFingerprintClaimStorageKey(profile.fingerprint);
    const hwKey = getGuestHardwareClaimStorageKey();
    localStorage.removeItem(fpKey);
    localStorage.removeItem(hwKey);
    void Preferences.remove({ key: fpKey }).catch(() => {});
    void Preferences.remove({ key: hwKey }).catch(() => {});
    void removeDeviceVaultItem(hwKey).catch(() => {});
    window.dispatchEvent(
      new CustomEvent('anivora-guest-claim-updated', { detail: { cleared: true } })
    );
  } catch {
    // ignore storage errors
  }
}

export async function hydrateGuestDeviceClaim(userIdentity?: string | null): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  const startGrantEpoch = localPassGrantEpoch;
  const baseDeviceId = await initPersistentDeviceIdentity();
  const profile = getOrCreateDeviceProfile();
  const storageKey = getGuestDeviceClaimStorageKey(baseDeviceId);
  const fpKey = getGuestFingerprintClaimStorageKey(profile.fingerprint);
  const hwKey = getGuestHardwareClaimStorageKey();
  const claimDocId = getGuestDeviceClaimDocId(baseDeviceId);
  const hwClaimDocId = getGuestHardwareClaimDocId();
  const revokedAt = getGlobalPassRevokedAtMs();

  let claim = readGuestDeviceClaimRecord(baseDeviceId);

  if (!claim) {
    const candidates: Array<{ key: string; allowHw: boolean }> = [
      { key: storageKey, allowHw: false },
      { key: fpKey, allowHw: false },
      { key: hwKey, allowHw: true },
    ];
    for (const candidate of candidates) {
      try {
        const prefRes = await withPassTimeout(
          Preferences.get({ key: candidate.key }),
          1500,
          { value: null }
        );
        const rawCandidate = prefRes?.value || (await withPassTimeout(readDeviceVaultItem(candidate.key), 1500, null));
        if (rawCandidate) {
          const parsed = JSON.parse(rawCandidate) as Partial<GuestDeviceClaimRecord>;
          const valid = validateGuestDeviceClaimRecord(
            parsed,
            baseDeviceId,
            profile.fingerprint,
            candidate.allowHw
          );
          // Preserve BOTH unexpired and expired one-time guest claims so device-bound one-time detection stays accurate
          if (valid) {
            const latestLocalClaim = readGuestDeviceClaimRecord(baseDeviceId);
            if (!latestLocalClaim || valid.expiresAt > latestLocalClaim.expiresAt) {
              writeGuestDeviceClaimRecord(valid);
              claim = valid;
            } else {
              claim = latestLocalClaim;
            }
            break;
          } else {
            void Preferences.remove({ key: candidate.key }).catch(() => {});
            void removeDeviceVaultItem(candidate.key).catch(() => {});
          }
        }
      } catch {
        // ignore preferences errors
      }
    }
  }

  const readRemoteClaimDoc = async (targetDocId: string) => {
    try {
      const ref = doc(db, 'device_passes', targetDocId);
      try {
        return await getDocFromServer(ref);
      } catch {
        return await getDoc(ref);
      }
    } catch {
      return null;
    }
  };

  const readRemoteGuestUserDoc = async (guestUid: string) => {
    if (!guestUid || !VALID_GUEST_ID_RE.test(guestUid)) return null;
    try {
      const ref = doc(db, 'guest_users', guestUid);
      try {
        return await getDocFromServer(ref);
      } catch {
        return await getDoc(ref);
      }
    } catch {
      return null;
    }
  };

  try {
    const activeGuestUid = resolveVerificationIdentityKey(userIdentity)?.startsWith('guest:')
      ? resolveVerificationIdentityKey(userIdentity)!.slice(6)
      : getOrCreateDeviceGuestIdentity().guestUid;

    const [deviceSnap, hwSnap, guestUserSnap] = await withPassTimeout(
      Promise.all([
        readRemoteClaimDoc(claimDocId),
        readRemoteClaimDoc(hwClaimDocId),
        readRemoteGuestUserDoc(activeGuestUid),
      ]),
      3500,
      [null, null, null]
    );

    // Re-read local claim AFTER async Firestore read so a freshly granted guest pass is never overwritten by stale remote data
    const latestLocalClaim = readGuestDeviceClaimRecord(baseDeviceId);
    if (latestLocalClaim && (!claim || latestLocalClaim.expiresAt >= claim.expiresAt)) {
      claim = latestLocalClaim;
    }
    if (localPassGrantEpoch !== startGrantEpoch) {
      return Boolean(claim);
    }

    const matchedSnap =
      deviceSnap && deviceSnap.exists()
        ? { snap: deviceSnap, docId: claimDocId }
        : hwSnap && hwSnap.exists()
          ? { snap: hwSnap, docId: hwClaimDocId }
          : null;

    if (matchedSnap) {
      const data = matchedSnap.snap.data() as Partial<StoredDevicePass>;
      const verifiedAt = Number(data?.verifiedAt || 0);
      const expiresAt = Number(data?.expiresAt || 0);
      const passToken = String(data?.passToken || '');
      const hasNewerLocal = Boolean(claim && claim.expiresAt >= expiresAt);
      if (
        !hasNewerLocal &&
        data?.deviceId === matchedSnap.docId &&
        passToken.length >= 12 &&
        Number.isFinite(verifiedAt) &&
        verifiedAt > 0 &&
        Number.isFinite(expiresAt) &&
        expiresAt > verifiedAt &&
        (revokedAt <= 0 || verifiedAt >= revokedAt)
      ) {
        const hydratedRecord: GuestDeviceClaimRecord = {
          deviceId: baseDeviceId,
          deviceFingerprint: profile.fingerprint,
          claimDocId,
          guestPassUsedOnDevice: true,
          claimedGuestSessionId:
            claim?.claimedGuestSessionId || activeGuestUid || 'guest_claimed_remote',
          verifiedAt,
          expiresAt,
          updatedAt: new Date(verifiedAt).toISOString(),
        };
        writeGuestDeviceClaimRecord(hydratedRecord);
        claim = hydratedRecord;
      } else if (
        !hasNewerLocal &&
        revokedAt > 0 &&
        verifiedAt > 0 &&
        verifiedAt < revokedAt &&
        (!claim || claim.verifiedAt < revokedAt)
      ) {
        clearGuestDeviceClaimForDevice(baseDeviceId);
        claim = null;
      }
    } else if (claim && claim.expiresAt > Date.now() && Date.now() - claim.verifiedAt < 15000) {
      const claimToken = `gclaim_${claim.verifiedAt.toString(36)}_${hashIdentityString(
        `${baseDeviceId}::${profile.fingerprint}::${claim.claimedGuestSessionId}::${claim.verifiedAt}`
      )}_${generateSecureRandomToken(8)}`.slice(0, 96);
      void syncDevicePassToFirestore(claimDocId, claimToken, claim.verifiedAt, claim.expiresAt);
      void syncDevicePassToFirestore(hwClaimDocId, claimToken, claim.verifiedAt, claim.expiresAt);
    }

    // Fallback check against `guest_users/{guestUid}` for one-time guest pass auto-detection
    if (guestUserSnap && guestUserSnap.exists()) {
      const gData = guestUserSnap.data() as { passUnlockedUntil?: number };
      const gExpiresAt = Number(gData?.passUnlockedUntil || 0);
      const gVerifiedAt = gExpiresAt > 0 ? Math.max(1, gExpiresAt - TWENTY_FOUR_HOURS_MS) : 0;
      if (
        Number.isFinite(gExpiresAt) &&
        gExpiresAt > 0 &&
        (revokedAt <= 0 || gVerifiedAt >= revokedAt) &&
        (!claim || gExpiresAt > claim.expiresAt)
      ) {
        const guestDocClaim: GuestDeviceClaimRecord = {
          deviceId: baseDeviceId,
          deviceFingerprint: profile.fingerprint,
          claimDocId,
          guestPassUsedOnDevice: true,
          claimedGuestSessionId: activeGuestUid || 'guest_claimed_remote',
          verifiedAt: gVerifiedAt,
          expiresAt: gExpiresAt,
          updatedAt: new Date(gVerifiedAt).toISOString(),
        };
        writeGuestDeviceClaimRecord(guestDocClaim);
        claim = guestDocClaim;
      }
    }
  } catch {
    // ignore offline/network errors
  }

  if (!claim && localPassGrantEpoch === startGrantEpoch) {
    try {
      const localGuestId = resolveVerificationIdentityKey(userIdentity)?.startsWith('guest:')
        ? resolveVerificationIdentityKey(userIdentity)!.slice(6)
        : getActiveGuestSessionId();
      const params = new URLSearchParams({
        deviceId: baseDeviceId,
        hw: getStableHardwareSignature(),
        ...(localGuestId ? { guestId: localGuestId } : {}),
      });
      const resp = await withPassTimeout(
        fetch(resolveBackendApiUrl(`/api/telemetry/device-binding?${params.toString()}`)),
        2500,
        null
      );
      if (resp && resp.ok && localPassGrantEpoch === startGrantEpoch) {
        const remote = (await resp.json()) as {
          guestUsed?: boolean;
          guestClaimId?: string;
          guestVerifiedAt?: number;
          guestExpiresAt?: number;
        };
        const verifiedAt = Number(remote?.guestVerifiedAt || 0);
        const expiresAt = Number(remote?.guestExpiresAt || 0);
        const latestLocal = readGuestDeviceClaimRecord(baseDeviceId);
        if (
          remote?.guestUsed &&
          Number.isFinite(verifiedAt) &&
          verifiedAt > 0 &&
          Number.isFinite(expiresAt) &&
          expiresAt > verifiedAt &&
          (!latestLocal || expiresAt > latestLocal.expiresAt) &&
          (revokedAt <= 0 || verifiedAt >= revokedAt)
        ) {
          const backendRecord: GuestDeviceClaimRecord = {
            deviceId: baseDeviceId,
            deviceFingerprint: profile.fingerprint,
            claimDocId,
            guestPassUsedOnDevice: true,
            claimedGuestSessionId: remote.guestClaimId || 'guest_claimed_remote',
            verifiedAt,
            expiresAt,
            updatedAt: new Date(verifiedAt).toISOString(),
          };
          writeGuestDeviceClaimRecord(backendRecord);
          claim = backendRecord;
        }
      }
    } catch {
      // ignore offline backend check
    }
  }

  if (claim) {
    if (claim.expiresAt > Date.now()) {
      const identityKey = resolveVerificationIdentityKey(userIdentity);
      if (identityKey?.startsWith('guest:')) {
        const currentGuestPassDoc = getScopedPassDocId(identityKey);
        if (currentGuestPassDoc) {
          const existingPass = readLocalDevicePass(
            currentGuestPassDoc,
            baseDeviceId,
            profile.fingerprint,
            identityKey
          );
          if (!existingPass || existingPass.expiresAt < claim.expiresAt) {
            writeLocalDevicePass({
              deviceId: currentGuestPassDoc,
              baseDeviceId,
              deviceFingerprint: profile.fingerprint,
              identityKey,
              passToken: generateDevicePassToken(
                currentGuestPassDoc,
                baseDeviceId,
                profile.fingerprint,
                identityKey,
                claim.verifiedAt
              ),
              verifiedAt: claim.verifiedAt,
              expiresAt: claim.expiresAt,
              source: 'guest-claim-restored',
            });
          }
        }
      }
    }
    window.dispatchEvent(
      new CustomEvent('anivora-guest-claim-updated', { detail: { ...claim } })
    );
    return true;
  }

  return false;
}

// =========================================================================
// ONE-EMAIL-PER-DEVICE BINDING ENGINE (Multi-Layer Enforcement)
// =========================================================================
const DEVICE_EMAIL_BINDING_PREFIX = 'anivora_device_email_binding_v1';
const DEVICE_EMAIL_HW_BINDING_PREFIX = 'anivora_device_email_hw_v1';

export interface DeviceEmailBindingRecord {
  deviceId: string;
  hardwareSignature: string;
  emailHash: string;
  maskedEmail: string;
  boundAt: number;
  uid?: string;
}

export interface AdminDeviceBindingEntry {
  deviceId: string;
  hardwareSignature: string;
  fingerprint: string;
  boundEmail: string;
  boundEmailHash: string;
  boundEmailMasked: string;
  boundUid: string;
  boundAt: number;
  guestClaimUsed: boolean;
  guestClaimId: string;
  guestVerifiedAt: number;
  guestExpiresAt: number;
  updatedAt: number;
}

export function maskEmailAddress(email: string): string {
  const clean = String(email || '').trim().toLowerCase();
  const at = clean.indexOf('@');
  if (at <= 0) return '***';
  const local = clean.slice(0, at);
  const domain = clean.slice(at + 1);
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

export function computeEmailBindingHash(email: string): string {
  const clean = String(email || '').trim().toLowerCase();
  return `em_${hashIdentityString(`anivora_ebind_v1::${clean}`)}`;
}

function getDeviceEmailBindingDocId(baseDeviceId?: string): string {
  const profile = getOrCreateDeviceProfile();
  const resolvedBase =
    baseDeviceId && VALID_DEVICE_ID_RE.test(baseDeviceId) ? baseDeviceId : profile.deviceId;
  const hash = hashIdentityString(`${resolvedBase}::email_bind_v1`);
  return `dev_ebind_${hash}`.slice(0, 56);
}

function getDeviceHwEmailBindingDocId(): string {
  const hwSig = getStableHardwareSignature();
  const hash = hashIdentityString(`${hwSig}::email_hw_bind_v1`);
  return `dev_ehw_${hash}`.slice(0, 56);
}

function encodeEmailBindingToken(email: string): string {
  const emailHash = computeEmailBindingHash(email);
  const masked = maskEmailAddress(email).replace(/[^a-zA-Z0-9@._*-]/g, '');
  return `ebind1__${emailHash}__${masked}`.slice(0, 124);
}

function decodeEmailBindingToken(
  token: string
): { emailHash: string; maskedEmail: string } | null {
  const raw = String(token || '').trim();
  if (!raw.startsWith('ebind1__')) return null;
  const parts = raw.split('__');
  if (parts.length < 3) return null;
  const emailHash = parts[1]?.trim() || '';
  const maskedEmail = parts.slice(2).join('__').trim() || '***';
  if (!emailHash.startsWith('em_') || emailHash.length < 6) return null;
  return { emailHash, maskedEmail };
}

function getDeviceEmailBindingStorageKey(baseDeviceId: string): string {
  return `${DEVICE_EMAIL_BINDING_PREFIX}:${baseDeviceId}`;
}

function getDeviceHwEmailBindingStorageKey(): string {
  return `${DEVICE_EMAIL_HW_BINDING_PREFIX}:${getStableHardwareSignature()}`;
}

function writeLocalDeviceEmailBinding(record: DeviceEmailBindingRecord): void {
  if (typeof window === 'undefined') return;
  const devKey = getDeviceEmailBindingStorageKey(record.deviceId);
  const hwKey = getDeviceHwEmailBindingStorageKey();
  const serialized = JSON.stringify(record);
  try {
    localStorage.setItem(devKey, serialized);
    localStorage.setItem(hwKey, serialized);
  } catch {
    // ignore quota errors
  }
  void Preferences.set({ key: devKey, value: serialized }).catch(() => {});
  void Preferences.set({ key: hwKey, value: serialized }).catch(() => {});
  void writeDeviceVaultItem(devKey, serialized).catch(() => {});
  void writeDeviceVaultItem(hwKey, serialized).catch(() => {});
}

export function getDeviceEmailBinding(baseDeviceId?: string): DeviceEmailBindingRecord | null {
  if (typeof window === 'undefined') return null;
  const profile = getOrCreateDeviceProfile();
  const resolvedBase =
    baseDeviceId && VALID_DEVICE_ID_RE.test(baseDeviceId) ? baseDeviceId : profile.deviceId;
  const keys = [
    getDeviceEmailBindingStorageKey(resolvedBase),
    getDeviceHwEmailBindingStorageKey(),
  ];
  for (const key of keys) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Partial<DeviceEmailBindingRecord>;
      if (
        parsed &&
        typeof parsed.emailHash === 'string' &&
        parsed.emailHash.startsWith('em_') &&
        typeof parsed.maskedEmail === 'string' &&
        parsed.maskedEmail.length >= 3
      ) {
        return {
          deviceId: resolvedBase,
          hardwareSignature: parsed.hardwareSignature || getStableHardwareSignature(),
          emailHash: parsed.emailHash,
          maskedEmail: parsed.maskedEmail,
          boundAt: Number(parsed.boundAt || Date.now()),
          uid: parsed.uid,
        };
      }
    } catch {
      // ignore parse errors
    }
  }
  return null;
}

export function checkDeviceEmailBinding(email?: string | null): {
  allowed: boolean;
  isOwnerBypass?: boolean;
  boundMaskedEmail?: string;
  reason?: string;
} {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized || isGuestEmail(normalized)) {
    return { allowed: true };
  }
  if (normalized === VERIFIED_OWNER_EMAIL) {
    return { allowed: true, isOwnerBypass: true };
  }
  const existing = getDeviceEmailBinding();
  if (!existing) {
    return { allowed: true };
  }
  return { allowed: true, boundMaskedEmail: existing.maskedEmail };
}

export async function bindEmailToDevice(
  email?: string | null,
  uid?: string | null
): Promise<{
  allowed: boolean;
  conflict?: boolean;
  boundMaskedEmail?: string;
  reason?: string;
}> {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized || isGuestEmail(normalized)) {
    return { allowed: true };
  }
  // Master Admin never gets locked or locks out a device
  if (normalized === VERIFIED_OWNER_EMAIL || uid === VERIFIED_OWNER_UID) {
    return { allowed: true };
  }

  const baseDeviceId = await initPersistentDeviceIdentity();
  const profile = getOrCreateDeviceProfile();
  const hwSig = getStableHardwareSignature();

  // Sync one-email-per-device binding in the background with backend registry
  try {
    await withPassTimeout(
      fetch(resolveBackendApiUrl('/api/telemetry/device-binding'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'bind-email',
          deviceId: baseDeviceId,
          hardwareSignature: hwSig,
          fingerprint: profile.fingerprint,
          email: normalized,
          uid: (uid || '').trim(),
        }),
      }),
      2800,
      null
    );
  } catch {
    // Non-blocking when offline; local + Firestore still record binding
  }

  const now = Date.now();
  const record: DeviceEmailBindingRecord = {
    deviceId: baseDeviceId,
    hardwareSignature: hwSig,
    emailHash: computeEmailBindingHash(normalized),
    maskedEmail: maskEmailAddress(normalized),
    boundAt: now,
    uid: (uid || '').trim() || undefined,
  };
  writeLocalDeviceEmailBinding(record);

  const token = encodeEmailBindingToken(normalized);
  const devDocId = getDeviceEmailBindingDocId(baseDeviceId);
  const hwDocId = getDeviceHwEmailBindingDocId();
  void syncDevicePassToFirestore(devDocId, token, now, now + TWENTY_FOUR_HOURS_MS);
  void syncDevicePassToFirestore(hwDocId, token, now, now + TWENTY_FOUR_HOURS_MS);

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('anivora-device-binding-updated', { detail: { ...record } })
    );
  }

  return { allowed: true, boundMaskedEmail: record.maskedEmail };
}

export async function hydrateDeviceEmailBinding(): Promise<DeviceEmailBindingRecord | null> {
  if (typeof window === 'undefined') return null;
  const baseDeviceId = await initPersistentDeviceIdentity();
  const hwSig = getStableHardwareSignature();

  let binding = getDeviceEmailBinding(baseDeviceId);
  if (!binding) {
    const keys = [
      getDeviceEmailBindingStorageKey(baseDeviceId),
      getDeviceHwEmailBindingStorageKey(),
    ];
    for (const key of keys) {
      try {
        const pref = await withPassTimeout(Preferences.get({ key }), 1200, { value: null });
        const raw = pref?.value || (await withPassTimeout(readDeviceVaultItem(key), 1200, null));
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<DeviceEmailBindingRecord>;
          if (parsed?.emailHash && parsed?.maskedEmail) {
            binding = {
              deviceId: baseDeviceId,
              hardwareSignature: hwSig,
              emailHash: parsed.emailHash,
              maskedEmail: parsed.maskedEmail,
              boundAt: Number(parsed.boundAt || Date.now()),
              uid: parsed.uid,
            };
            writeLocalDeviceEmailBinding(binding);
            break;
          }
        }
      } catch {
        // ignore
      }
    }
  }

  if (!binding) {
    const devDocId = getDeviceEmailBindingDocId(baseDeviceId);
    const hwDocId = getDeviceHwEmailBindingDocId();
    const readBindingDoc = async (id: string) => {
      try {
        const ref = doc(db, 'device_passes', id);
        try {
          return await getDocFromServer(ref);
        } catch {
          return await getDoc(ref);
        }
      } catch {
        return null;
      }
    };
    const [dSnap, hSnap] = await withPassTimeout(
      Promise.all([readBindingDoc(devDocId), readBindingDoc(hwDocId)]),
      2800,
      [null, null]
    );
    const snap = dSnap?.exists() ? dSnap : hSnap?.exists() ? hSnap : null;
    if (snap) {
      const data = snap.data() as Partial<StoredDevicePass>;
      const decoded = decodeEmailBindingToken(String(data?.passToken || ''));
      if (decoded) {
        binding = {
          deviceId: baseDeviceId,
          hardwareSignature: hwSig,
          emailHash: decoded.emailHash,
          maskedEmail: decoded.maskedEmail,
          boundAt: Number(data?.verifiedAt || Date.now()),
        };
        writeLocalDeviceEmailBinding(binding);
      }
    }
  }

  // Also check backend registry so even cleared-cache devices hydrate both email binding & guest claim
  try {
    const params = new URLSearchParams({
      deviceId: baseDeviceId,
      hw: hwSig,
    });
    const resp = await withPassTimeout(
      fetch(resolveBackendApiUrl(`/api/telemetry/device-binding?${params.toString()}`)),
      2500,
      null
    );
    if (resp && resp.ok) {
      const remote = (await resp.json()) as {
        bound?: boolean;
        emailHash?: string;
        maskedEmail?: string;
        boundAt?: number;
        guestUsed?: boolean;
        guestClaimId?: string;
        guestVerifiedAt?: number;
        guestExpiresAt?: number;
      };
      if (!binding && remote.bound && remote.emailHash && remote.maskedEmail) {
        binding = {
          deviceId: baseDeviceId,
          hardwareSignature: hwSig,
          emailHash: remote.emailHash,
          maskedEmail: remote.maskedEmail,
          boundAt: Number(remote.boundAt || Date.now()),
        };
        writeLocalDeviceEmailBinding(binding);
      }
      if (remote.guestUsed && remote.guestVerifiedAt && remote.guestExpiresAt) {
        const existingGuest = readGuestDeviceClaimRecord(baseDeviceId);
        if (!existingGuest) {
          const profile = getOrCreateDeviceProfile();
          writeGuestDeviceClaimRecord({
            deviceId: baseDeviceId,
            deviceFingerprint: profile.fingerprint,
            claimDocId: getGuestDeviceClaimDocId(baseDeviceId),
            guestPassUsedOnDevice: true,
            claimedGuestSessionId: remote.guestClaimId || 'guest_claimed_remote',
            verifiedAt: Number(remote.guestVerifiedAt),
            expiresAt: Number(remote.guestExpiresAt),
            updatedAt: new Date(Number(remote.guestVerifiedAt)).toISOString(),
          });
        }
      }
    }
  } catch {
    // ignore offline errors
  }

  if (binding && typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('anivora-device-binding-updated', { detail: { ...binding } })
    );
  }
  return binding;
}

export function clearDeviceEmailBinding(baseDeviceId?: string): void {
  if (typeof window === 'undefined') return;
  try {
    const profile = getOrCreateDeviceProfile();
    const resolvedBase =
      baseDeviceId && VALID_DEVICE_ID_RE.test(baseDeviceId) ? baseDeviceId : profile.deviceId;
    const keys = [
      getDeviceEmailBindingStorageKey(resolvedBase),
      getDeviceHwEmailBindingStorageKey(),
    ];
    for (const k of keys) {
      localStorage.removeItem(k);
      void Preferences.remove({ key: k }).catch(() => {});
      void removeDeviceVaultItem(k).catch(() => {});
    }
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const k = localStorage.key(i);
      if (
        k &&
        (k.startsWith(`${DEVICE_EMAIL_BINDING_PREFIX}:`) ||
          k.startsWith(`${DEVICE_EMAIL_HW_BINDING_PREFIX}:`))
      ) {
        localStorage.removeItem(k);
        void Preferences.remove({ key: k }).catch(() => {});
        void removeDeviceVaultItem(k).catch(() => {});
      }
    }
    window.dispatchEvent(
      new CustomEvent('anivora-device-binding-updated', { detail: { cleared: true } })
    );
  } catch {
    // ignore
  }
}

export interface AdminDeviceBindingsResult {
  bindings: AdminDeviceBindingEntry[];
  ok: boolean;
  error?: string;
}

export async function fetchAdminDeviceBindingsDetailed(): Promise<AdminDeviceBindingsResult> {
  try {
    const resp = await authorizedAdminFetch('/api/admin/device-bindings', {
      cache: 'no-store',
    });
    const data = (await resp.json().catch(() => ({}))) as {
      bindings?: AdminDeviceBindingEntry[];
      error?: string;
    };
    if (!resp.ok) {
      return {
        bindings: [],
        ok: false,
        error:
          data?.error ||
          `Unable to load device bindings (HTTP ${resp.status}). Sign in with your Master Admin Google/Email account to inspect device bindings.`,
      };
    }
    return {
      bindings: Array.isArray(data.bindings) ? data.bindings : [],
      ok: true,
    };
  } catch (err) {
    return {
      bindings: [],
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach device bindings service.',
    };
  }
}

export async function fetchAdminDeviceBindings(): Promise<AdminDeviceBindingEntry[]> {
  const result = await fetchAdminDeviceBindingsDetailed();
  return result.bindings;
}

export async function adminClearDeviceBinding(deviceId: string): Promise<boolean> {
  try {
    const resp = await authorizedAdminFetch(
      `/api/admin/device-bindings/${encodeURIComponent(deviceId)}`,
      { method: 'DELETE' }
    );
    if (resp.ok) {
      if (deviceId === 'ALL' || deviceId === getOrCreateDeviceId()) {
        clearDeviceEmailBinding(deviceId === 'ALL' ? undefined : deviceId);
      }
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function extractEmailAndUidFromIdentityKey(identityKey: string): { email?: string; uid?: string } {
  if (identityKey.startsWith('acct:')) {
    const [emailPart, uidPart] = identityKey.slice(5).split('__');
    return {
      email: emailPart || undefined,
      uid: uidPart || undefined,
    };
  }
  if (identityKey.startsWith('email:')) {
    return { email: identityKey.slice(6) || undefined };
  }
  if (identityKey.startsWith('uid:')) {
    return { uid: identityKey.slice(4) || undefined };
  }
  return {};
}

export function getScopedEmailPassDocId(email?: string | null): string | null {
  const cleanEmail = (email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@') || isGuestEmail(cleanEmail)) {
    return null;
  }
  const hash = hashIdentityString(`email_pass_v1::${cleanEmail}`);
  return `dev_em_${hash}`.slice(0, 56);
}

interface EmailPassRegistryEntry {
  email: string;
  uid?: string;
  identityKey: string;
  lastVerifiedAt: number;
  lastExpiresAt: number;
  unlockCount: number;
  lastSeenAt: number;
}

export function recordEmailAccountSeenOnDevice(
  email?: string | null,
  uid?: string | null
): void {
  if (typeof window === 'undefined') return;
  const cleanEmail = (email || '').trim().toLowerCase();
  const cleanUid = (uid || '').trim();
  if (!cleanEmail || !cleanEmail.includes('@') || isGuestEmail(cleanEmail)) return;
  const identityKey = formatSignedInAccountKey(cleanEmail, cleanUid) || `email:${cleanEmail}`;
  try {
    const raw = localStorage.getItem(EMAIL_PASS_REGISTRY_KEY);
    const registry: Record<string, EmailPassRegistryEntry> = raw ? JSON.parse(raw) : {};
    const existing = registry[cleanEmail];
    registry[cleanEmail] = {
      email: cleanEmail,
      uid: cleanUid || existing?.uid,
      identityKey,
      lastVerifiedAt: existing?.lastVerifiedAt || 0,
      lastExpiresAt: existing?.lastExpiresAt || 0,
      unlockCount: existing?.unlockCount || 0,
      lastSeenAt: Date.now(),
    };
    const serializedReg = JSON.stringify(registry);
    localStorage.setItem(EMAIL_PASS_REGISTRY_KEY, serializedReg);
    void Preferences.set({ key: EMAIL_PASS_REGISTRY_KEY, value: serializedReg }).catch(() => {});
  } catch {
    // ignore storage errors
  }
}

function recordAccountPassUsage(
  passDocId: string,
  baseDeviceId: string,
  deviceFingerprint: string,
  identityKey: string,
  verifiedAtMs: number,
  expiresAtMs: number
): AccountPassUsageRecord | null {
  if (typeof window === 'undefined' || !identityKey || identityKey.startsWith('guest:')) {
    return null;
  }
  const storageKey = `${ACCOUNT_PASS_USAGE_PREFIX}:${passDocId}`;
  let prevCount = 0;
  try {
    const existingRaw = localStorage.getItem(storageKey);
    if (existingRaw) {
      const prev = JSON.parse(existingRaw) as Partial<AccountPassUsageRecord>;
      prevCount = Math.max(0, Number(prev?.unlockCount || 0));
    }
  } catch {
    // ignore
  }
  const { email, uid } = extractEmailAndUidFromIdentityKey(identityKey);
  const record: AccountPassUsageRecord = {
    deviceId: baseDeviceId,
    deviceFingerprint,
    passDocId,
    identityKey,
    ...(email ? { email } : {}),
    ...(uid ? { uid } : {}),
    lastVerifiedAt: verifiedAtMs,
    lastExpiresAt: expiresAtMs,
    unlockCount: prevCount + 1,
    updatedAt: new Date(verifiedAtMs).toISOString(),
  };
  const serialized = JSON.stringify(record);
  try {
    localStorage.setItem(storageKey, serialized);
    if (email) {
      const regRaw = localStorage.getItem(EMAIL_PASS_REGISTRY_KEY);
      const registry: Record<string, EmailPassRegistryEntry> = regRaw ? JSON.parse(regRaw) : {};
      registry[email] = {
        email,
        uid: uid || registry[email]?.uid,
        identityKey,
        lastVerifiedAt: verifiedAtMs,
        lastExpiresAt: expiresAtMs,
        unlockCount: record.unlockCount,
        lastSeenAt: Date.now(),
      };
      const serializedReg = JSON.stringify(registry);
      localStorage.setItem(EMAIL_PASS_REGISTRY_KEY, serializedReg);
      void Preferences.set({ key: EMAIL_PASS_REGISTRY_KEY, value: serializedReg }).catch(() => {});
    }
  } catch {
    // ignore
  }
  void Preferences.set({ key: storageKey, value: serialized }).catch(() => {});
  return record;
}

export function getAccountPassUsageRecord(
  userIdentity?: string | null
): AccountPassUsageRecord | null {
  if (typeof window === 'undefined') return null;
  const passDocId = getScopedPassDocId(userIdentity);
  if (!passDocId) return null;
  try {
    const raw = localStorage.getItem(`${ACCOUNT_PASS_USAGE_PREFIX}:${passDocId}`);
    if (!raw) return null;
    return JSON.parse(raw) as AccountPassUsageRecord;
  } catch {
    return null;
  }
}

export async function hydrateDevicePassFromFirestore(userIdentity?: string | null): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  const startGrantEpoch = localPassGrantEpoch;
  const baseDeviceId = await initPersistentDeviceIdentity();
  const profile = getOrCreateDeviceProfile();
  const identityKey = resolveVerificationIdentityKey(userIdentity);
  const passDocId = getScopedPassDocId(userIdentity);

  if (identityKey?.startsWith('guest:')) {
    await hydrateGuestDeviceClaim(userIdentity);
  } else {
    void hydrateGuestDeviceClaim(userIdentity);
  }

  if (!identityKey || !passDocId || !VALID_DEVICE_ID_RE.test(passDocId)) {
    return false;
  }

  // If a fresh local unlock happened while awaiting identity/claim setup, abort stale hydration immediately
  if (localPassGrantEpoch !== startGrantEpoch) {
    return getTimedAdGateUnlockStatus(identityKey).isUnlocked;
  }

  const { email: acctEmail, uid: acctUid } = extractEmailAndUidFromIdentityKey(identityKey);
  if (acctEmail) {
    recordEmailAccountSeenOnDevice(acctEmail, acctUid);
  }
  const emailPassDocId = !identityKey.startsWith('guest:')
    ? getScopedEmailPassDocId(acctEmail)
    : null;

  let existingLocal = readLocalDevicePass(passDocId, baseDeviceId, profile.fingerprint, identityKey);
  if (!existingLocal) {
    const [prefPass, prefEmailPass, prefRegRes] = await withPassTimeout(
      Promise.all([
        readPreferencesDevicePass(passDocId, baseDeviceId, profile.fingerprint, identityKey),
        emailPassDocId
          ? readPreferencesDevicePass(emailPassDocId, baseDeviceId, profile.fingerprint, identityKey)
          : Promise.resolve(null),
        acctEmail
          ? Preferences.get({ key: EMAIL_PASS_REGISTRY_KEY }).catch(() => ({ value: null }))
          : Promise.resolve({ value: null }),
      ]),
      1500,
      [null, null, { value: null }]
    );
    if (acctEmail && prefRegRes?.value) {
      try {
        const prefReg = JSON.parse(prefRegRes.value) as Record<string, EmailPassRegistryEntry>;
        const localRegRaw = localStorage.getItem(EMAIL_PASS_REGISTRY_KEY);
        const localReg: Record<string, EmailPassRegistryEntry> = localRegRaw ? JSON.parse(localRegRaw) : {};
        const prefEntry = prefReg?.[acctEmail];
        const localEntry = localReg?.[acctEmail];
        if (prefEntry && (!localEntry || prefEntry.lastExpiresAt > localEntry.lastExpiresAt)) {
          localReg[acctEmail] = prefEntry;
          localStorage.setItem(EMAIL_PASS_REGISTRY_KEY, JSON.stringify(localReg));
        }
      } catch {
        // ignore parse errors
      }
    }
    const chosenPref =
      prefPass && prefEmailPass
        ? prefPass.expiresAt >= prefEmailPass.expiresAt
          ? prefPass
          : prefEmailPass
        : prefPass || prefEmailPass;
    if (chosenPref) {
      const normalizedPref: StoredDevicePass = {
        ...chosenPref,
        deviceId: passDocId,
        baseDeviceId,
        deviceFingerprint: profile.fingerprint,
        identityKey,
      };
      writeLocalDevicePass(normalizedPref);
      existingLocal = normalizedPref;
    }
  }
  if (!existingLocal && !identityKey.startsWith('guest:')) {
    const localFallback = getTimedAdGateUnlockStatus(identityKey);
    if (localFallback.isUnlocked) {
      existingLocal = readLocalDevicePass(passDocId, baseDeviceId, profile.fingerprint, identityKey);
    }
  }

  const readServerOrCache = async (ref: ReturnType<typeof doc>) => {
    if (ref.path.startsWith('users/') && isFirestoreUsersQuotaPaused()) {
      return null;
    }
    try {
      return await getDocFromServer(ref);
    } catch (serverErr) {
      if (isFirestoreQuotaError(serverErr)) {
        markFirestoreUsersQuotaExceeded('Firestore quota exceeded reading pass/user doc');
        return null;
      }
      try {
        return await getDoc(ref);
      } catch (cacheErr) {
        if (isFirestoreQuotaError(cacheErr)) {
          markFirestoreUsersQuotaExceeded('Firestore quota exceeded reading pass/user doc');
        }
        return null;
      }
    }
  };

  try {
    const canReadUserDoc = Boolean(
      !identityKey.startsWith('guest:') &&
        acctUid &&
        auth.currentUser &&
        auth.currentUser.uid === acctUid &&
        !isFirestoreUsersQuotaPaused()
    );

    const [devicePassSnap, emailPassSnap, userDocSafeRead] = await withPassTimeout(
      Promise.all([
        readServerOrCache(doc(db, 'device_passes', passDocId)),
        emailPassDocId ? readServerOrCache(doc(db, 'device_passes', emailPassDocId)) : Promise.resolve(null),
        canReadUserDoc && acctUid
          ? readUserDocSafe(acctUid, { timeoutMs: 3500 }).catch(() => null)
          : Promise.resolve(null),
      ]),
      4200,
      [null, null, null]
    );
    const userDocSnap =
      userDocSafeRead && userDocSafeRead.ok && userDocSafeRead.exists && userDocSafeRead.data
        ? { exists: () => true, data: () => userDocSafeRead.data }
        : null;

    // CRITICAL ANTI-REVERT GUARD:
    // Re-read the freshest local pass AFTER all async Firestore awaits finish.
    // If the user unlocked their 24h pass while this background hydration was in flight,
    // NEVER wipe or overwrite the newly unlocked pass with older/empty remote snapshots!
    const now = Date.now();
    const revokedAt = getGlobalPassRevokedAtMs();
    const latestLocal =
      readLocalDevicePass(passDocId, baseDeviceId, profile.fingerprint, identityKey) || existingLocal;
    const latestLocalValid = Boolean(
      latestLocal &&
        latestLocal.expiresAt > now &&
        (revokedAt <= 0 ||
          latestLocal.verifiedAt >= revokedAt ||
          Number(latestLocal.grantedAfterRevokedAt || 0) >= revokedAt)
    );

    if (localPassGrantEpoch !== startGrantEpoch) {
      return latestLocalValid || getTimedAdGateUnlockStatus(identityKey).isUnlocked;
    }

    let bestVerifiedAt = 0;
    let bestExpiresAt = 0;
    let bestToken = '';
    let bestSource = '';

    const considerPassCandidate = (
      candidateVerifiedAt: number,
      candidateExpiresAt: number,
      candidateToken: string,
      source: string
    ) => {
      const resolvedVerifiedAt =
        candidateVerifiedAt > 0
          ? candidateVerifiedAt
          : Math.max(1, candidateExpiresAt - TWENTY_FOUR_HOURS_MS);
      if (
        Number.isFinite(candidateExpiresAt) &&
        candidateExpiresAt > now &&
        candidateExpiresAt <= resolvedVerifiedAt + TWENTY_FOUR_HOURS_MS + 60_000 &&
        (revokedAt <= 0 || resolvedVerifiedAt >= revokedAt) &&
        candidateExpiresAt > bestExpiresAt
      ) {
        bestVerifiedAt = resolvedVerifiedAt;
        bestExpiresAt = candidateExpiresAt;
        bestToken =
          candidateToken && candidateToken.length >= 12
            ? candidateToken
            : generateDevicePassToken(
                passDocId,
                baseDeviceId,
                profile.fingerprint,
                identityKey,
                resolvedVerifiedAt
              );
        bestSource = source;
      }
    };

    if (devicePassSnap && devicePassSnap.exists()) {
      const data = devicePassSnap.data() as Partial<StoredDevicePass>;
      if (data?.deviceId === passDocId) {
        considerPassCandidate(
          Number(data.verifiedAt || 0),
          Number(data.expiresAt || 0),
          String(data.passToken || ''),
          'firestore-device'
        );
      }
    }

    if (emailPassSnap && emailPassSnap.exists() && emailPassDocId) {
      const data = emailPassSnap.data() as Partial<StoredDevicePass>;
      if (data?.deviceId === emailPassDocId) {
        considerPassCandidate(
          Number(data.verifiedAt || 0),
          Number(data.expiresAt || 0),
          String(data.passToken || ''),
          'firestore-email'
        );
      }
    }

    if (userDocSnap && userDocSnap.exists()) {
      const uData = userDocSnap.data() as {
        passVerifiedAt?: number;
        passExpiresAt?: number;
        passUnlockedUntil?: number;
      };
      const computed = computePassExpiryFromProfile(
        uData?.passExpiresAt || uData?.passUnlockedUntil,
        uData?.passVerifiedAt
      );
      if (computed.expiresAt > 0) {
        considerPassCandidate(computed.verifiedAt, computed.expiresAt, '', 'firestore-user');
      }
    }

    // If a valid unexpired local pass exists and is at least as fresh as remote, preserve it & sync it up
    if (latestLocalValid && latestLocal && latestLocal.expiresAt >= bestExpiresAt) {
      writeLocalDevicePass(latestLocal);
      updateLocalUserProfilePassTimestamps(latestLocal.verifiedAt, latestLocal.expiresAt, identityKey);
      void syncDevicePassToFirestore(
        passDocId,
        latestLocal.passToken,
        latestLocal.verifiedAt,
        latestLocal.expiresAt
      );
      if (!identityKey.startsWith('guest:')) {
        if (emailPassDocId) {
          void syncDevicePassToFirestore(
            emailPassDocId,
            latestLocal.passToken,
            latestLocal.verifiedAt,
            latestLocal.expiresAt
          );
        }
        if (acctUid && auth.currentUser?.uid === acctUid) {
          void syncTimedAdGateUnlockToFirestore(
            acctUid,
            latestLocal.verifiedAt,
            latestLocal.expiresAt
          );
        }
      }
      return true;
    }

    if (bestExpiresAt > now) {
      writeLocalDevicePass({
        deviceId: passDocId,
        baseDeviceId,
        deviceFingerprint: profile.fingerprint,
        identityKey,
        passToken: bestToken,
        verifiedAt: bestVerifiedAt,
        expiresAt: bestExpiresAt,
        grantedAfterRevokedAt: revokedAt,
        source: bestSource || 'firestore',
      });
      if (!identityKey.startsWith('guest:')) {
        if (emailPassDocId) {
          writeLocalDevicePass({
            deviceId: emailPassDocId,
            baseDeviceId,
            deviceFingerprint: profile.fingerprint,
            identityKey,
            passToken: bestToken,
            verifiedAt: bestVerifiedAt,
            expiresAt: bestExpiresAt,
            grantedAfterRevokedAt: revokedAt,
            source: bestSource || 'firestore-email',
          });
        }
        recordAccountPassUsage(
          passDocId,
          baseDeviceId,
          profile.fingerprint,
          identityKey,
          bestVerifiedAt,
          bestExpiresAt
        );
      }
      updateLocalUserProfilePassTimestamps(bestVerifiedAt, bestExpiresAt, identityKey);
      window.dispatchEvent(
        new CustomEvent('anivora-24h-ad-gate-updated', {
          detail: {
            unlockUntilMs: bestExpiresAt,
            verifiedAtMs: bestVerifiedAt,
            identity: identityKey,
            deviceId: passDocId,
            source: bestSource || 'firestore',
          },
        })
      );
      return true;
    }

    // Only clear a stale local pass if no valid local pass exists (already expired or explicitly revoked)
    if (latestLocal && !latestLocalValid) {
      removeLocalDevicePass(passDocId);
      updateLocalUserProfilePassTimestamps(null, null, identityKey);
      window.dispatchEvent(
        new CustomEvent('anivora-24h-ad-gate-updated', {
          detail: {
            unlockUntilMs: 0,
            identity: identityKey,
            deviceId: passDocId,
            source: 'firestore-expired',
          },
        })
      );
    }
    return false;
  } catch {
    return getTimedAdGateUnlockStatus(identityKey).isUnlocked;
  }
}

function doesLocalUserMatchIdentityKey(
  parsed: Record<string, any>,
  identityKey?: string | null
): boolean {
  if (!identityKey) return true;
  const savedUid = String(parsed?.uid || '').trim();
  const savedEmail = String(parsed?.email || '').trim().toLowerCase();
  if (identityKey.startsWith('guest:')) {
    const expectedGuestId = identityKey.slice(6).trim();
    return Boolean(
      (savedUid && savedUid === expectedGuestId) ||
        isGuestEmail(savedEmail) ||
        savedUid.startsWith('guest_')
    );
  }
  const { email, uid } = extractEmailAndUidFromIdentityKey(identityKey);
  if (isGuestEmail(savedEmail) || savedUid.startsWith('guest_')) {
    return false;
  }
  if (email && savedEmail && savedEmail !== email) return false;
  if (uid && savedUid && savedUid !== uid) return false;
  return Boolean((email && savedEmail === email) || (uid && savedUid === uid));
}

function updateLocalUserProfilePassTimestamps(
  verifiedAtMs: number | null,
  expiresAtMs: number | null,
  identityKey?: string | null
): void {
  if (typeof window === 'undefined') return;
  try {
    const rawUser = localStorage.getItem('anivora_user');
    if (!rawUser) return;
    const parsed = JSON.parse(rawUser) as Record<string, any>;
    if (!parsed || typeof parsed !== 'object') return;
    if (!doesLocalUserMatchIdentityKey(parsed, identityKey)) return;
    if (verifiedAtMs && expiresAtMs) {
      parsed.passVerifiedAt = verifiedAtMs;
      parsed.passExpiresAt = expiresAtMs;
    } else {
      delete parsed.passVerifiedAt;
      delete parsed.passExpiresAt;
    }
    localStorage.setItem('anivora_user', JSON.stringify(parsed));
  } catch {
    // ignore storage errors
  }
}

function computePassExpiryFromProfile(
  passExpiresAt?: number | null,
  passVerifiedAt?: number | null
): { verifiedAt: number; expiresAt: number } {
  const verified = Number(passVerifiedAt || 0);
  const explicitExpiry = Number(passExpiresAt || 0);
  if (Number.isFinite(explicitExpiry) && explicitExpiry > 0) {
    return {
      verifiedAt:
        Number.isFinite(verified) && verified > 0
          ? verified
          : Math.max(0, explicitExpiry - TWENTY_FOUR_HOURS_MS),
      expiresAt: explicitExpiry,
    };
  }
  if (Number.isFinite(verified) && verified > 0) {
    return {
      verifiedAt: verified,
      expiresAt: verified + TWENTY_FOUR_HOURS_MS,
    };
  }
  return { verifiedAt: 0, expiresAt: 0 };
}

function purgeLegacyUnscopedVerificationCaches(): void {
  if (typeof window === 'undefined') return;
  try {
    LEGACY_UNLOCK_KEYS.forEach((key) => localStorage.removeItem(key));
    localStorage.removeItem(DEVICE_PASS_STORAGE_KEY);
    localStorage.removeItem(LEGACY_DEVICE_GUEST_UID_KEY);
    sessionStorage.removeItem('anivora_verification_started_at_v1');
  } catch {
    // ignore storage errors
  }
}

function formatRemainingUnlockText(remainingMs: number): string {
  const totalMins = Math.max(1, Math.ceil(remainingMs / 60000));
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return `${hrs}h ${mins}m`;
}

export function getTimedAdGateUnlockStatus(userIdentity?: string | null): {
  isUnlocked: boolean;
  unlockUntilMs: number;
  remainingMs: number;
  remainingText: string;
} {
  if (typeof window === 'undefined') {
    return { isUnlocked: false, unlockUntilMs: 0, remainingMs: 0, remainingText: '0h 0m' };
  }
  purgeLegacyUnscopedVerificationCaches();
  const now = Date.now();
  const revokedAt = getGlobalPassRevokedAtMs();

  const identityKey = resolveVerificationIdentityKey(userIdentity);
  const passDocId = getScopedPassDocId(userIdentity);
  if (!identityKey || !passDocId) {
    return { isUnlocked: false, unlockUntilMs: 0, remainingMs: 0, remainingText: 'Locked' };
  }

  const profile = getOrCreateDeviceProfile();
  const baseDeviceId = profile.deviceId;
  if (identityKey.startsWith('guest:')) {
    // Check the active scoped guest device pass FIRST so an older/expired claim
    // can NEVER override or hide a freshly unlocked 24-hour guest pass.
    const devicePass = readLocalDevicePass(passDocId, baseDeviceId, profile.fingerprint, identityKey);
    if (devicePass && devicePass.expiresAt > now) {
      const remMs = devicePass.expiresAt - now;
      return {
        isUnlocked: true,
        unlockUntilMs: devicePass.expiresAt,
        remainingMs: remMs,
        remainingText: formatRemainingUnlockText(remMs),
      };
    }
    const currentGuestId = identityKey.slice(6);
    const claim = readGuestDeviceClaimRecord(baseDeviceId);
    const claimMatchesGuest =
      claim &&
      (claim.claimedGuestSessionId === currentGuestId ||
        claim.claimedGuestSessionId === 'guest_claimed_remote');
    if (claim && claimMatchesGuest && claim.expiresAt > now && (revokedAt <= 0 || claim.verifiedAt >= revokedAt)) {
      const remMs = claim.expiresAt - now;
      writeLocalDevicePass({
        deviceId: passDocId,
        baseDeviceId,
        deviceFingerprint: profile.fingerprint,
        identityKey,
        passToken: generateDevicePassToken(passDocId, baseDeviceId, profile.fingerprint, identityKey, claim.verifiedAt),
        verifiedAt: claim.verifiedAt,
        expiresAt: claim.expiresAt,
        grantedAfterRevokedAt: revokedAt,
        source: 'guest-claim-restored',
      });
      return {
        isUnlocked: true,
        unlockUntilMs: claim.expiresAt,
        remainingMs: remMs,
        remainingText: formatRemainingUnlockText(remMs),
      };
    }
    return { isUnlocked: false, unlockUntilMs: 0, remainingMs: 0, remainingText: 'Locked' };
  }

  const devicePass = readLocalDevicePass(passDocId, baseDeviceId, profile.fingerprint, identityKey);
  if (devicePass && devicePass.expiresAt > now) {
    const remMs = devicePass.expiresAt - now;
    return {
      isUnlocked: true,
      unlockUntilMs: devicePass.expiresAt,
      remainingMs: remMs,
      remainingText: formatRemainingUnlockText(remMs),
    };
  }

  // Fallback recovery for signed-in accounts: check emailPassDocId, alternate identity forms, email registry, and anivora_user
  const { email: acctEmail, uid: acctUid } = extractEmailAndUidFromIdentityKey(identityKey);
  const candidatePassIds = [
    getScopedEmailPassDocId(acctEmail),
    acctEmail ? getScopedPassDocId(`email:${acctEmail}`) : null,
    acctUid ? getScopedPassDocId(`uid:${acctUid}`) : null,
  ].filter((v): v is string => Boolean(v && v !== passDocId));

  for (const candId of candidatePassIds) {
    const candPass = readLocalDevicePass(candId, baseDeviceId, profile.fingerprint, identityKey);
    if (candPass && candPass.expiresAt > now) {
      writeLocalDevicePass({
        ...candPass,
        deviceId: passDocId,
        baseDeviceId,
        deviceFingerprint: profile.fingerprint,
        identityKey,
      });
      const remMs = candPass.expiresAt - now;
      return {
        isUnlocked: true,
        unlockUntilMs: candPass.expiresAt,
        remainingMs: remMs,
        remainingText: formatRemainingUnlockText(remMs),
      };
    }
  }

  const restoreAccountWindow = (verifiedAtMs: number, expiresAtMs: number, source: string) => {
    const resolvedVerifiedAt =
      verifiedAtMs > 0 ? verifiedAtMs : Math.max(1, expiresAtMs - TWENTY_FOUR_HOURS_MS);
    if (
      Number.isFinite(expiresAtMs) &&
      expiresAtMs > now &&
      expiresAtMs <= resolvedVerifiedAt + TWENTY_FOUR_HOURS_MS + 60_000 &&
      (revokedAt <= 0 || resolvedVerifiedAt >= revokedAt)
    ) {
      const token = generateDevicePassToken(
        passDocId,
        baseDeviceId,
        profile.fingerprint,
        identityKey,
        resolvedVerifiedAt
      );
      writeLocalDevicePass({
        deviceId: passDocId,
        baseDeviceId,
        deviceFingerprint: profile.fingerprint,
        identityKey,
        passToken: token,
        verifiedAt: resolvedVerifiedAt,
        expiresAt: expiresAtMs,
        source,
      });
      const emailDoc = getScopedEmailPassDocId(acctEmail);
      if (emailDoc) {
        writeLocalDevicePass({
          deviceId: emailDoc,
          baseDeviceId,
          deviceFingerprint: profile.fingerprint,
          identityKey,
          passToken: token,
          verifiedAt: resolvedVerifiedAt,
          expiresAt: expiresAtMs,
          source,
        });
      }
      const remMs = expiresAtMs - now;
      return {
        isUnlocked: true,
        unlockUntilMs: expiresAtMs,
        remainingMs: remMs,
        remainingText: formatRemainingUnlockText(remMs),
      };
    }
    return null;
  };

  if (acctEmail) {
    try {
      const regRaw = localStorage.getItem(EMAIL_PASS_REGISTRY_KEY);
      if (regRaw) {
        const reg = JSON.parse(regRaw) as Record<string, EmailPassRegistryEntry>;
        const entry = reg[acctEmail];
        if (entry && entry.lastExpiresAt > now) {
          const restored = restoreAccountWindow(
            Number(entry.lastVerifiedAt || 0),
            Number(entry.lastExpiresAt || 0),
            'email-registry'
          );
          if (restored) return restored;
        }
      }
    } catch {
      // ignore parse errors
    }
  }

  try {
    const rawUser = localStorage.getItem('anivora_user');
    if (rawUser) {
      const parsedUser = JSON.parse(rawUser) as {
        uid?: string;
        email?: string;
        passVerifiedAt?: number;
        passExpiresAt?: number;
      };
      const uUid = String(parsedUser?.uid || '').trim();
      const uEmail = String(parsedUser?.email || '').trim().toLowerCase();
      const sameAccount =
        !uUid.startsWith('guest_') &&
        !isGuestEmail(uEmail) &&
        ((acctUid && uUid === acctUid) || (acctEmail && uEmail === acctEmail));
      if (sameAccount && parsedUser?.passExpiresAt) {
        const restored = restoreAccountWindow(
          Number(parsedUser.passVerifiedAt || 0),
          Number(parsedUser.passExpiresAt || 0),
          'profile-cache'
        );
        if (restored) return restored;
      }
    }
  } catch {
    // ignore parse errors
  }

  return { isUnlocked: false, unlockUntilMs: 0, remainingMs: 0, remainingText: 'Locked' };
}

export async function syncTimedAdGateUnlockToFirestore(
  uid: string | null | undefined,
  verifiedAtMs: number,
  expiresAtMs: number
): Promise<boolean> {
  const cleanUid = (uid || '').trim();
  if (
    !cleanUid ||
    cleanUid.startsWith('guest_') ||
    !auth.currentUser ||
    auth.currentUser.uid !== cleanUid ||
    isFirestoreUsersQuotaPaused()
  ) {
    return false;
  }
  try {
    await setDoc(
      doc(db, 'users', cleanUid),
      {
        passVerifiedAt: verifiedAtMs,
        passExpiresAt: expiresAtMs,
        passUnlockedUntil: expiresAtMs,
      },
      { merge: true }
    );
    return true;
  } catch (err) {
    if (isFirestoreQuotaError(err)) {
      markFirestoreUsersQuotaExceeded('Firestore quota exceeded syncing 24h pass to users/{uid}');
    }
    return false;
  }
}

export function hydrateTimedAdGateFromFirestore(
  passExpiresAt?: number | null,
  passVerifiedAt?: number | null,
  userIdentity?: string | null
): boolean {
  if (typeof window === 'undefined') return false;
  purgeLegacyUnscopedVerificationCaches();
  const identityKey = resolveVerificationIdentityKey(userIdentity);
  const passDocId = getScopedPassDocId(userIdentity);
  if (!identityKey || !passDocId) return false;

  const { verifiedAt, expiresAt } = computePassExpiryFromProfile(passExpiresAt, passVerifiedAt);
  const now = Date.now();
  const profile = getOrCreateDeviceProfile();
  const baseDeviceId = profile.deviceId;

  // Allow valid unexpired guest and account passes hydrated from Firestore to restore cleanly

  if (expiresAt > now && expiresAt <= (verifiedAt || now) + TWENTY_FOUR_HOURS_MS + 60_000) {
    writeLocalDevicePass({
      deviceId: passDocId,
      baseDeviceId,
      deviceFingerprint: profile.fingerprint,
      identityKey,
      passToken: generateDevicePassToken(
        passDocId,
        baseDeviceId,
        profile.fingerprint,
        identityKey,
        verifiedAt || now
      ),
      verifiedAt: verifiedAt || now,
      expiresAt,
      source: 'firestore-user',
    });
    if (!identityKey.startsWith('guest:')) {
      recordAccountPassUsage(
        passDocId,
        baseDeviceId,
        profile.fingerprint,
        identityKey,
        verifiedAt || now,
        expiresAt
      );
    }
    try {
      updateLocalUserProfilePassTimestamps(verifiedAt || now, expiresAt, identityKey);
      window.dispatchEvent(
        new CustomEvent('anivora-24h-ad-gate-updated', {
          detail: { unlockUntilMs: expiresAt, identity: identityKey, deviceId: passDocId, source: 'firestore' },
        })
      );
    } catch {
      // ignore storage errors
    }
    return true;
  }

  return false;
}

export function grantTimedAdGate24hUnlock(
  hours: number = 24,
  userIdentity?: string | null,
  firestoreUid?: string | null
): number {
  const now = Date.now();
  const clampedHours = Math.max(1, Math.min(24, hours));
  const revokedAtNow = getGlobalPassRevokedAtMs();
  // Guard against minor device-vs-admin clock skew so a freshly unlocked pass is NEVER immediately rejected by an older passRevokedAt
  const effectiveVerifiedAt =
    revokedAtNow > now && revokedAtNow - now <= 15 * 60 * 1000 ? revokedAtNow : now;
  const effectiveUntil = effectiveVerifiedAt + clampedHours * 60 * 60 * 1000;
  const profile = getOrCreateDeviceProfile();
  const baseDeviceId = profile.deviceId;
  const identityKey = resolveVerificationIdentityKey(userIdentity);
  const passDocId = getScopedPassDocId(userIdentity);

  // Advance monotonic epoch so any in-flight Firestore hydration started before this grant cannot overwrite it
  localPassGrantEpoch += 1;

  if (typeof window !== 'undefined' && identityKey && passDocId) {
    // Always grant a fresh 24h pass for guests and keep active guest claim & Firestore record in sync
    if (identityKey.startsWith('guest:')) {
      const guestSessionId = identityKey.slice(6);
      markGuestPassUsedOnDevice(baseDeviceId, guestSessionId, effectiveVerifiedAt, effectiveUntil);
      const guestBadge: 'Android' | 'iOS' | 'PC' =
        profile.platform === 'android' ? 'Android' : profile.platform === 'ios' ? 'iOS' : 'PC';
      const guestDeviceInfo = `${profile.osHint || profile.platform} • ${profile.modelHint || 'Device'}`.slice(0, 160);
      // Sync 24h pass directly to `guest_users/{guestId}` using schema-valid fields so Firestore rules accept create or update
      void setDoc(
        doc(db, 'guest_users', guestSessionId),
        {
          guestId: guestSessionId,
          deviceId: baseDeviceId,
          deviceInfo: guestDeviceInfo,
          deviceBadge: guestBadge,
          firstSeenAt: Math.min(profile.installedAt || now, now),
          lastActiveAt: now,
          lastHeartbeat: now,
          isOnline: true,
          passUnlockedUntil: effectiveUntil,
          currentScreen: '24h Pass Unlocked • Guest',
        },
        { merge: true }
      ).catch(() => {});
    }

    purgeLegacyUnscopedVerificationCaches();
    const passToken = generateDevicePassToken(
      passDocId,
      baseDeviceId,
      profile.fingerprint,
      identityKey,
      effectiveVerifiedAt
    );
    writeLocalDevicePass({
      deviceId: passDocId,
      baseDeviceId,
      deviceFingerprint: profile.fingerprint,
      identityKey,
      passToken,
      verifiedAt: effectiveVerifiedAt,
      expiresAt: effectiveUntil,
      grantedAfterRevokedAt: revokedAtNow,
      source: 'local-grant',
    });
    if (!identityKey.startsWith('guest:')) {
      recordAccountPassUsage(
        passDocId,
        baseDeviceId,
        profile.fingerprint,
        identityKey,
        effectiveVerifiedAt,
        effectiveUntil
      );
      const { email: acctEmail } = extractEmailAndUidFromIdentityKey(identityKey);
      const emailPassDocId = getScopedEmailPassDocId(acctEmail);
      if (emailPassDocId) {
        writeLocalDevicePass({
          deviceId: emailPassDocId,
          baseDeviceId,
          deviceFingerprint: profile.fingerprint,
          identityKey,
          passToken,
          verifiedAt: effectiveVerifiedAt,
          expiresAt: effectiveUntil,
          grantedAfterRevokedAt: revokedAtNow,
          source: 'local-grant-email',
        });
        void syncDevicePassToFirestore(emailPassDocId, passToken, effectiveVerifiedAt, effectiveUntil);
      }
    }
    void syncDevicePassToFirestore(passDocId, passToken, effectiveVerifiedAt, effectiveUntil);

    try {
      updateLocalUserProfilePassTimestamps(effectiveVerifiedAt, effectiveUntil, identityKey);
      window.dispatchEvent(
        new CustomEvent('anivora-24h-ad-gate-updated', {
          detail: {
            unlockUntilMs: effectiveUntil,
            verifiedAtMs: effectiveVerifiedAt,
            identity: identityKey,
            deviceId: passDocId,
            source: 'local-grant',
          },
        })
      );
    } catch {
      // ignore
    }

    const resolvedIdentityUid = extractEmailAndUidFromIdentityKey(identityKey).uid || '';
    const targetUid = (firestoreUid || auth.currentUser?.uid || resolvedIdentityUid).trim();
    if (targetUid && !targetUid.startsWith('guest_') && identityKey && !identityKey.startsWith('guest:')) {
      void syncTimedAdGateUnlockToFirestore(targetUid, effectiveVerifiedAt, effectiveUntil);
    }
    return effectiveUntil;
  }
  const fallbackIdentityUid = identityKey ? extractEmailAndUidFromIdentityKey(identityKey).uid || '' : '';
  const targetUid = (firestoreUid || auth.currentUser?.uid || fallbackIdentityUid).trim();
  if (targetUid && !targetUid.startsWith('guest_') && identityKey && !identityKey.startsWith('guest:')) {
    void syncTimedAdGateUnlockToFirestore(targetUid, effectiveVerifiedAt, effectiveUntil);
  }
  return effectiveUntil;
}

export function clearTimedAdGate24hUnlock(
  userIdentity?: string | null,
  clearFirestore: boolean = false
): void {
  if (typeof window !== 'undefined') {
    purgeLegacyUnscopedVerificationCaches();
    const identityKey = resolveVerificationIdentityKey(userIdentity);
    const passDocId = getScopedPassDocId(userIdentity);
    const clearAll = !userIdentity;
    if (clearAll) {
      inMemoryActivePasses.clear();
    } else if (passDocId) {
      inMemoryActivePasses.delete(passDocId);
    }
    try {
      removeLocalDevicePass(passDocId);
      if (clearAll) {
        clearGuestDeviceClaimForDevice();
        localStorage.removeItem(EMAIL_PASS_REGISTRY_KEY);
      }
      // Only wipe ALL scoped passes when clearAll is true; otherwise remove only the targeted identity's pass
      for (let i = localStorage.length - 1; i >= 0; i -= 1) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (clearAll) {
          if (
            k.startsWith(`${SCOPED_PASS_STORAGE_PREFIX}:`) ||
            k.startsWith(`${TIMED_AD_GATE_UNLOCK_KEY}:`) ||
            k.startsWith(`${ACCOUNT_PASS_USAGE_PREFIX}:`)
          ) {
            localStorage.removeItem(k);
            void Preferences.remove({ key: k }).catch(() => {});
          }
        } else if (passDocId && k === getScopedPassStorageKey(passDocId)) {
          localStorage.removeItem(k);
          void Preferences.remove({ key: k }).catch(() => {});
        }
      }
      for (let i = sessionStorage.length - 1; i >= 0; i -= 1) {
        const k = sessionStorage.key(i);
        if (!k) continue;
        if (clearAll && k.startsWith('anivora_verification_started_at_')) {
          sessionStorage.removeItem(k);
        } else if (identityKey && k === `anivora_verification_started_at_v2:${identityKey}`) {
          sessionStorage.removeItem(k);
        }
      }
      updateLocalUserProfilePassTimestamps(null, null);
      window.dispatchEvent(
        new CustomEvent('anivora-24h-ad-gate-updated', {
          detail: { unlockUntilMs: 0, identity: identityKey || 'anonymous', deviceId: passDocId || '' },
        })
      );
    } catch {
      // ignore
    }
  }
  if (clearFirestore && auth.currentUser?.uid && !auth.currentUser.uid.startsWith('guest_')) {
    void syncTimedAdGateUnlockToFirestore(auth.currentUser.uid, 0, 0);
  }
}

/**
 * Admin Panel "Reset / Revoke Pass" action:
 * 1. Clears all local 24h passes & verification sessions on this device.
 * 2. Deletes all `device_passes/*` records in Firestore (as Master Admin).
 * 3. Broadcasts a fresh `passRevokedAt` timestamp in `app_settings/cms_site_config`
 *    so every logged-in email/device immediately re-locks for testing.
 */
export async function resetAll24hPassesForTesting(): Promise<{
  deletedRemoteCount: number;
  syncedRevokeTimestamp: boolean;
}> {
  clearTimedAdGate24hUnlock(null, true);
  clearGuestDeviceClaimForDevice();
  let deletedRemoteCount = 0;
  let syncedRevokeTimestamp = false;

  if (isCurrentUserVerifiedAdmin(auth.currentUser)) {
    try {
      const snap = await getDocs(collection(db, 'device_passes'));
      const deletions = snap.docs.map(async (d) => {
        try {
          await deleteDoc(d.ref);
          deletedRemoteCount += 1;
        } catch {
          // ignore per-doc failures
        }
      });
      await Promise.allSettled(deletions);
    } catch {
      // Non-blocking if collection is empty or offline
    }

    try {
      const current = sharedCmsConfig || loadRawLocalCmsSiteConfig();
      const gateCurrentlyEnabled = getVerificationGateEnabled(current);
      const { syncedRemote } = await saveCmsSiteConfig({
        monetization: {
          ...current.monetization,
          gateEnabled: gateCurrentlyEnabled,
          outerPassGateCompulsoryEnabled: gateCurrentlyEnabled,
          mandatoryVerificationEnabled: gateCurrentlyEnabled,
          timedAdGate24hEnabled: gateCurrentlyEnabled,
          passRevokedAt: Date.now(),
        },
      });
      syncedRevokeTimestamp = syncedRemote;
    } catch {
      // ignore
    }
  }

  return { deletedRemoteCount, syncedRevokeTimestamp };
}

/**
 * Single source of truth reader for the Verification Gate state (`ON` vs `OFF`).
 * Every toggle, badge, banner, modal, and enforcement guard must read from this helper.
 */
export function getVerificationGateEnabled(config?: CmsSiteConfig | null): boolean {
  if (!config?.monetization) return false;
  if (typeof config.monetization.gateEnabled === 'boolean') {
    return config.monetization.gateEnabled;
  }
  return Boolean(
    config.monetization.outerPassGateCompulsoryEnabled ||
      config.monetization.mandatoryVerificationEnabled ||
      config.monetization.timedAdGate24hEnabled
  );
}

function mergeCmsConfig(raw: any): CmsSiteConfig {
  const b = raw?.branding || {};
  const p = raw?.promoTicker || {};
  const m = raw?.monetization || {};
  const mt = raw?.maintenance || {};
  const ac = raw?.accountSettings || {};
  const rawTheme = String(b.accentTheme || DEFAULT_CMS_SITE_CONFIG.branding.accentTheme) as AccentGlowThemeId;
  const accentTheme: AccentGlowThemeId = ACCENT_GLOW_THEMES[rawTheme]
    ? rawTheme
    : 'crimson-violet';

  const parsedCountdown = Number(m.timedAdGateCountdownSeconds);
  const parsedInterstitialSeconds = Number(m.interstitialCountdownSeconds);
  const parsedMultiplier = Number(m.interstitialClickMultiplier);
  const parsedEveryN = Number(m.interstitialEveryNClicks);
  const rawCap = String(m.interstitialFrequencyCap || '');
  const validCap: InterstitialFrequencyCap =
    rawCap === 'every_click' ||
    rawCap === 'every_n_clicks' ||
    rawCap === 'every_2nd' ||
    rawCap === 'once_session'
      ? rawCap
      : 'once_session';

  const rawSponsorUrl = String(
    m.timedAdGateSponsorUrl ?? DEFAULT_CMS_SITE_CONFIG.monetization.timedAdGateSponsorUrl
  ).trim();
  const normalizedSponsorUrl =
    !rawSponsorUrl || rawSponsorUrl === LEGACY_MONETAG_DIRECT_URL
      ? DEFAULT_MONETAG_DIRECT_URL
      : rawSponsorUrl;

  let legacyRules: Partial<{
    triggerOnMoviePlay: boolean;
    triggerOnSeriesPlay: boolean;
    triggerOnLiveTvPlay: boolean;
    frequencyCap: InterstitialFrequencyCap;
  }> = {};
  if (typeof window !== 'undefined') {
    try {
      const rawRules = localStorage.getItem(MONETIZATION_RULES_KEY);
      if (rawRules) {
        legacyRules = JSON.parse(rawRules);
      }
    } catch {
      // ignore
    }
  }

  const rawIntensity = String(b.artGlowIntensity || '');
  const artGlowIntensity: ArtGlowIntensity =
    rawIntensity === 'subtle' || rawIntensity === 'vivid' || rawIntensity === 'radiant'
      ? rawIntensity
      : DEFAULT_CMS_SITE_CONFIG.branding.artGlowIntensity;

  return {
    branding: {
      appTitle: String(b.appTitle ?? DEFAULT_CMS_SITE_CONFIG.branding.appTitle).trim() || 'AniVora',
      logoUrl: String(b.logoUrl ?? '').trim(),
      accentTheme,
      customGlowHex: String(b.customGlowHex || ACCENT_GLOW_THEMES[accentTheme].primaryHex).trim(),
      artModeEnabled: typeof b.artModeEnabled === 'boolean' ? b.artModeEnabled : false,
      artGlowIntensity,
    },
    promoTicker: {
      enabled: typeof p.enabled === 'boolean' ? p.enabled : DEFAULT_CMS_SITE_CONFIG.promoTicker.enabled,
      badgeText: String(p.badgeText ?? DEFAULT_CMS_SITE_CONFIG.promoTicker.badgeText).trim(),
      message: String(p.message ?? DEFAULT_CMS_SITE_CONFIG.promoTicker.message).trim(),
      linkUrl: String(p.linkUrl ?? DEFAULT_CMS_SITE_CONFIG.promoTicker.linkUrl).trim() || OFFICIAL_TELEGRAM_LINK,
      ctaLabel: String(p.ctaLabel ?? DEFAULT_CMS_SITE_CONFIG.promoTicker.ctaLabel).trim() || 'Join Channel',
    },
    monetization: (() => {
      const canonicalGateEnabled =
        typeof m.gateEnabled === 'boolean'
          ? m.gateEnabled
          : typeof raw?.gateEnabled === 'boolean'
            ? raw.gateEnabled
            : Boolean(
                m.outerPassGateCompulsoryEnabled ||
                  m.timedAdGate24hEnabled ||
                  m.mandatoryVerificationEnabled
              );
      const parsedGateUpdatedAt = Math.max(
        0,
        Number(m.gateUpdatedAt ?? raw?.gateUpdatedAt ?? 0) || 0
      );
      const parsedMonetizationUpdatedAt = Math.max(
        0,
        Number(m.monetizationUpdatedAt ?? raw?.monetizationUpdatedAt ?? 0) || 0
      );
      return {
      enabled:
        typeof m.enabled === 'boolean'
          ? m.enabled
          : typeof raw?.monetizationEnabled === 'boolean'
            ? raw.monetizationEnabled
            : DEFAULT_CMS_SITE_CONFIG.monetization.enabled,
      monetizationUpdatedAt: parsedMonetizationUpdatedAt,
      gateEnabled: canonicalGateEnabled,
      gateUpdatedAt: parsedGateUpdatedAt,
      timedAdGate24hEnabled: canonicalGateEnabled,
      mandatoryVerificationEnabled: canonicalGateEnabled,
      outerPassGateCompulsoryEnabled: canonicalGateEnabled,
      passRevokedAt:
        Number.isFinite(Number(m.passRevokedAt)) && Number(m.passRevokedAt) > 0
          ? Number(m.passRevokedAt)
          : 0,
      timedAdGateCountdownSeconds:
        Number.isFinite(parsedCountdown) && parsedCountdown >= 3 && parsedCountdown <= 300
          ? Math.round(parsedCountdown)
          : 15,
      timedAdGateSponsorUrl: normalizedSponsorUrl,
      interstitialOnMovieClick:
        typeof m.interstitialOnMovieClick === 'boolean'
          ? m.interstitialOnMovieClick
          : typeof legacyRules.triggerOnMoviePlay === 'boolean'
            ? legacyRules.triggerOnMoviePlay
            : true,
      interstitialOnEpisodePlay:
        typeof m.interstitialOnEpisodePlay === 'boolean'
          ? m.interstitialOnEpisodePlay
          : typeof legacyRules.triggerOnSeriesPlay === 'boolean'
            ? legacyRules.triggerOnSeriesPlay
            : true,
      interstitialOnLiveTvPlay:
        typeof m.interstitialOnLiveTvPlay === 'boolean'
          ? m.interstitialOnLiveTvPlay
          : typeof legacyRules.triggerOnLiveTvPlay === 'boolean'
            ? legacyRules.triggerOnLiveTvPlay
            : true,
      interstitialFrequencyCap: m.interstitialFrequencyCap
        ? validCap
        : legacyRules.frequencyCap === 'every_click' ||
            legacyRules.frequencyCap === 'every_n_clicks' ||
            legacyRules.frequencyCap === 'every_2nd' ||
            legacyRules.frequencyCap === 'once_session'
          ? legacyRules.frequencyCap
          : 'once_session',
      interstitialClickMultiplier:
        Number.isFinite(parsedMultiplier) && parsedMultiplier >= 1 && parsedMultiplier <= 20
          ? Math.round(parsedMultiplier)
          : 1,
      interstitialEveryNClicks:
        Number.isFinite(parsedEveryN) && parsedEveryN >= 1 && parsedEveryN <= 20
          ? Math.round(parsedEveryN)
          : 2,
      interstitialCountdownSeconds:
        Number.isFinite(parsedInterstitialSeconds) && parsedInterstitialSeconds >= 3 && parsedInterstitialSeconds <= 30
          ? Math.round(parsedInterstitialSeconds)
          : 5,
      homeBannerEnabled:
        typeof m.homeBannerEnabled === 'boolean'
          ? m.homeBannerEnabled
          : DEFAULT_CMS_SITE_CONFIG.monetization.homeBannerEnabled,
      homeSponsorLabel: String(
        m.homeSponsorLabel ?? DEFAULT_CMS_SITE_CONFIG.monetization.homeSponsorLabel
      ).trim(),
      homeBannerTitle: String(
        m.homeBannerTitle ?? DEFAULT_CMS_SITE_CONFIG.monetization.homeBannerTitle
      ).trim(),
      homeBannerDescription: String(
        m.homeBannerDescription ?? DEFAULT_CMS_SITE_CONFIG.monetization.homeBannerDescription
      ).trim(),
      homeBannerImageUrl: String(m.homeBannerImageUrl ?? '').trim(),
      homeBannerLinkUrl: String(
        m.homeBannerLinkUrl ?? DEFAULT_CMS_SITE_CONFIG.monetization.homeBannerLinkUrl
      ).trim(),
      homeAdScriptHtml: String(m.homeAdScriptHtml ?? ''),
      hubBannerEnabled:
        typeof m.hubBannerEnabled === 'boolean'
          ? m.hubBannerEnabled
          : DEFAULT_CMS_SITE_CONFIG.monetization.hubBannerEnabled,
      hubBannerTitle: String(
        m.hubBannerTitle ?? DEFAULT_CMS_SITE_CONFIG.monetization.hubBannerTitle
      ).trim(),
      hubBannerImageUrl: String(m.hubBannerImageUrl ?? '').trim(),
      hubBannerLinkUrl: String(
        m.hubBannerLinkUrl ?? DEFAULT_CMS_SITE_CONFIG.monetization.hubBannerLinkUrl
      ).trim(),
      hubAdScriptHtml: String(m.hubAdScriptHtml ?? ''),
      };
    })(),
    maintenance: {
      enabled:
        typeof mt.enabled === 'boolean' ? mt.enabled : DEFAULT_CMS_SITE_CONFIG.maintenance.enabled,
      title: String(mt.title ?? DEFAULT_CMS_SITE_CONFIG.maintenance.title).trim(),
      message: String(mt.message ?? DEFAULT_CMS_SITE_CONFIG.maintenance.message).trim(),
      telegramUrl:
        String(mt.telegramUrl ?? DEFAULT_CMS_SITE_CONFIG.maintenance.telegramUrl).trim() ||
        OFFICIAL_TELEGRAM_LINK,
    },
    accountSettings: {
      telegramEnabled:
        typeof ac.telegramEnabled === 'boolean'
          ? ac.telegramEnabled
          : DEFAULT_CMS_SITE_CONFIG.accountSettings.telegramEnabled,
      telegramUrl:
        String(ac.telegramUrl || DEFAULT_CMS_SITE_CONFIG.accountSettings.telegramUrl).trim() ||
        OFFICIAL_TELEGRAM_LINK,
      telegramTitle:
        String(ac.telegramTitle || DEFAULT_CMS_SITE_CONFIG.accountSettings.telegramTitle).trim() ||
        'Join Telegram',
      telegramSubtitle:
        String(ac.telegramSubtitle || DEFAULT_CMS_SITE_CONFIG.accountSettings.telegramSubtitle).trim() ||
        DEFAULT_CMS_SITE_CONFIG.accountSettings.telegramSubtitle,

      developersEnabled:
        typeof ac.developersEnabled === 'boolean'
          ? ac.developersEnabled
          : DEFAULT_CMS_SITE_CONFIG.accountSettings.developersEnabled,
      developersTitle:
        String(ac.developersTitle || DEFAULT_CMS_SITE_CONFIG.accountSettings.developersTitle).trim() ||
        'Developers',
      developersSubtitle:
        String(ac.developersSubtitle || DEFAULT_CMS_SITE_CONFIG.accountSettings.developersSubtitle).trim() ||
        DEFAULT_CMS_SITE_CONFIG.accountSettings.developersSubtitle,
      developerName:
        String(ac.developerName || DEFAULT_CMS_SITE_CONFIG.accountSettings.developerName).trim() ||
        'AniVora',
      developerEmail:
        String(ac.developerEmail || DEFAULT_CMS_SITE_CONFIG.accountSettings.developerEmail).trim() ||
        'AniVora@gmail.com',
      developerInstagram:
        typeof ac.developerInstagram === 'string'
          ? ac.developerInstagram.trim()
          : (DEFAULT_CMS_SITE_CONFIG.accountSettings.developerInstagram || ''),
      developerRole:
        String(ac.developerRole || DEFAULT_CMS_SITE_CONFIG.accountSettings.developerRole).trim() ||
        DEFAULT_CMS_SITE_CONFIG.accountSettings.developerRole,
      developerBio:
        String(ac.developerBio || DEFAULT_CMS_SITE_CONFIG.accountSettings.developerBio).trim() ||
        DEFAULT_CMS_SITE_CONFIG.accountSettings.developerBio,
      developerTelegramUrl:
        String(ac.developerTelegramUrl || DEFAULT_CMS_SITE_CONFIG.accountSettings.developerTelegramUrl).trim() ||
        OFFICIAL_TELEGRAM_LINK,
      developerGithubUrl:
        String(ac.developerGithubUrl || DEFAULT_CMS_SITE_CONFIG.accountSettings.developerGithubUrl).trim(),
      developerWebsiteUrl:
        String(ac.developerWebsiteUrl || DEFAULT_CMS_SITE_CONFIG.accountSettings.developerWebsiteUrl).trim(),

      shareQrEnabled:
        typeof ac.shareQrEnabled === 'boolean'
          ? ac.shareQrEnabled
          : DEFAULT_CMS_SITE_CONFIG.accountSettings.shareQrEnabled,
      shareTitle:
        String(ac.shareTitle || DEFAULT_CMS_SITE_CONFIG.accountSettings.shareTitle).trim() ||
        'Share AniVora',
      shareSubtitle:
        String(ac.shareSubtitle || DEFAULT_CMS_SITE_CONFIG.accountSettings.shareSubtitle).trim() ||
        'Stream HD Movies & Live TV',
      shareUrl:
        String(ac.shareUrl || DEFAULT_CMS_SITE_CONFIG.accountSettings.shareUrl).trim() ||
        DEFAULT_CMS_SITE_CONFIG.accountSettings.shareUrl,
      shareDescription:
        String(ac.shareDescription || DEFAULT_CMS_SITE_CONFIG.accountSettings.shareDescription).trim() ||
        DEFAULT_CMS_SITE_CONFIG.accountSettings.shareDescription,
    },
    updatedAt: raw?.updatedAt || undefined,
  };
}

function loadRawLocalCmsSiteConfig(): CmsSiteConfig {
  if (typeof window === 'undefined') return DEFAULT_CMS_SITE_CONFIG;
  try {
    const raw = localStorage.getItem(CMS_SITE_CONFIG_KEY);
    if (!raw) return DEFAULT_CMS_SITE_CONFIG;
    return mergeCmsConfig(JSON.parse(raw));
  } catch {
    return DEFAULT_CMS_SITE_CONFIG;
  }
}

export function loadCmsSiteConfig(): CmsSiteConfig {
  if (typeof window === 'undefined') return DEFAULT_CMS_SITE_CONFIG;
  try {
    const merged = loadRawLocalCmsSiteConfig();
    // Never allow stale localStorage flags to trigger Quick Verification Pass or Maintenance Mode
    // before Firestore confirms the live value, unless an explicit local admin toggle just occurred.
    if (!sharedCmsRemoteLoaded && !pendingLocalGateMutation) {
      return {
        ...merged,
        monetization: {
          ...merged.monetization,
          gateEnabled: false,
          timedAdGate24hEnabled: false,
          mandatoryVerificationEnabled: false,
          outerPassGateCompulsoryEnabled: false,
        },
        maintenance: {
          ...merged.maintenance,
          enabled: false,
        },
      };
    }
    return merged;
  } catch {
    return DEFAULT_CMS_SITE_CONFIG;
  }
}

export function hexToRgbTriplet(hex: string, fallback = '255, 30, 66'): string {
  const clean = String(hex || '').trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    return `${r}, ${g}, ${b}`;
  }
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `${r}, ${g}, ${b}`;
  }
  return fallback;
}

export function applyCmsBrandingToDocument(config: CmsSiteConfig): void {
  if (typeof document === 'undefined') return;
  const theme = ACCENT_GLOW_THEMES[config.branding.accentTheme] || ACCENT_GLOW_THEMES['crimson-violet'];
  const glowHex = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test((config.branding.customGlowHex || '').trim())
    ? config.branding.customGlowHex.trim()
    : theme.primaryHex;
  const root = document.documentElement;
  const intensity = config.branding.artGlowIntensity || 'vivid';
  const artOpacity = intensity === 'subtle' ? '0.68' : intensity === 'radiant' ? '1.22' : '1';

  root.style.setProperty('--anivora-accent-hex', glowHex);
  root.style.setProperty('--anivora-secondary-hex', theme.secondaryHex);
  root.style.setProperty('--anivora-tertiary-hex', theme.tertiaryHex);
  root.style.setProperty('--anivora-quaternary-hex', theme.quaternaryHex);
  root.style.setProperty('--anivora-accent-rgb', hexToRgbTriplet(glowHex, '255, 30, 66'));
  root.style.setProperty('--anivora-secondary-rgb', hexToRgbTriplet(theme.secondaryHex, '147, 51, 234'));
  root.style.setProperty('--anivora-tertiary-rgb', hexToRgbTriplet(theme.tertiaryHex, '6, 182, 212'));
  root.style.setProperty('--anivora-quaternary-rgb', hexToRgbTriplet(theme.quaternaryHex, '255, 184, 0'));
  root.style.setProperty('--anivora-art-opacity', artOpacity);

  root.dataset.anivoraArtMode = config.branding.artModeEnabled ? 'true' : 'false';
  root.dataset.anivoraArtIntensity = intensity;

  if (config.branding.appTitle) {
    document.title = `${config.branding.appTitle} — Stream Anime & Cinema HD`;
  }
}

interface PendingGateMutation {
  gateEnabled: boolean;
  gateUpdatedAt: number;
  inFlight: boolean;
  syncedRemote: boolean;
}

interface PendingMonetizationMutation {
  enabled: boolean;
  updatedAt: number;
  inFlight: boolean;
  syncedRemote: boolean;
}

let pendingLocalGateMutation: PendingGateMutation | null = null;
let pendingLocalMonetizationMutation: PendingMonetizationMutation | null = null;
let gateWriteQueue: Promise<unknown> = Promise.resolve();

function applyCanonicalGateState(
  config: CmsSiteConfig,
  gateEnabled: boolean,
  gateUpdatedAt: number
): CmsSiteConfig {
  return {
    ...config,
    monetization: {
      ...config.monetization,
      gateEnabled,
      gateUpdatedAt,
      timedAdGate24hEnabled: gateEnabled,
      mandatoryVerificationEnabled: gateEnabled,
      outerPassGateCompulsoryEnabled: gateEnabled,
    },
  };
}

function applyCanonicalMonetizationState(
  config: CmsSiteConfig,
  enabled: boolean,
  monetizationUpdatedAt: number
): CmsSiteConfig {
  return {
    ...config,
    monetization: {
      ...config.monetization,
      enabled,
      monetizationUpdatedAt,
    },
  };
}

function reconcileRemoteSnapshotWithLocalGate(
  remoteMerged: CmsSiteConfig,
  meta?: { fromCache?: boolean; hasPendingWrites?: boolean }
): CmsSiteConfig {
  let result = remoteMerged;

  if (pendingLocalGateMutation) {
    const remoteGate = getVerificationGateEnabled(result);
    const remoteTs = Number(result.monetization.gateUpdatedAt || 0);
    const local = pendingLocalGateMutation;

    if (local.inFlight) {
      result = applyCanonicalGateState(result, local.gateEnabled, local.gateUpdatedAt);
    } else if (!meta?.fromCache && !meta?.hasPendingWrites && remoteTs >= local.gateUpdatedAt) {
      if (remoteTs > local.gateUpdatedAt || remoteGate === local.gateEnabled) {
        pendingLocalGateMutation = null;
      } else {
        result = applyCanonicalGateState(result, local.gateEnabled, local.gateUpdatedAt);
      }
    } else {
      result = applyCanonicalGateState(result, local.gateEnabled, local.gateUpdatedAt);
    }
  }

  if (pendingLocalMonetizationMutation) {
    const remoteMonEnabled = Boolean(result.monetization.enabled);
    const remoteMonTs = Number(result.monetization.monetizationUpdatedAt || 0);
    const localMon = pendingLocalMonetizationMutation;

    if (localMon.inFlight) {
      result = applyCanonicalMonetizationState(result, localMon.enabled, localMon.updatedAt);
    } else if (!meta?.fromCache && !meta?.hasPendingWrites && remoteMonTs >= localMon.updatedAt) {
      if (remoteMonTs > localMon.updatedAt || remoteMonEnabled === localMon.enabled) {
        pendingLocalMonetizationMutation = null;
      } else {
        result = applyCanonicalMonetizationState(result, localMon.enabled, localMon.updatedAt);
      }
    } else {
      result = applyCanonicalMonetizationState(result, localMon.enabled, localMon.updatedAt);
    }
  }

  return result;
}

async function writeCmsConfigToFirestore(merged: CmsSiteConfig): Promise<boolean> {
  const authCheck = await ensureVerifiedMasterAdminWriteAccess({ emitReauthEvent: false });
  if (!authCheck.ok || !authCheck.user) {
    return false;
  }
  const gateEnabled = getVerificationGateEnabled(merged);
  const gateUpdatedAt = Number(merged.monetization.gateUpdatedAt || 0);
  const monetizationEnabled = Boolean(merged.monetization.enabled);
  const monetizationUpdatedAt = Number(merged.monetization.monetizationUpdatedAt || 0);

  const performWrite = async () => {
    await setDoc(
      doc(db, 'app_settings', 'cms_site_config'),
      {
        key: 'cms_site_config',
        gateEnabled,
        gateUpdatedAt,
        monetizationEnabled,
        monetizationUpdatedAt,
        value: merged,
        sponsorWaitTimerSeconds: merged.monetization.timedAdGateCountdownSeconds,
        updatedAt: merged.updatedAt,
      },
      { merge: true }
    );
  };

  try {
    await performWrite();
  } catch {
    // Retry once after forcing a fresh ID token (handles Android WebView / APK token expiry)
    try {
      await auth.currentUser?.getIdToken(true);
      await performWrite();
    } catch {
      return false;
    }
  }

  await setDoc(
    doc(db, 'app_settings', 'global_config'),
    {
      key: 'global_config',
      sponsorWaitTimerSeconds: merged.monetization.timedAdGateCountdownSeconds,
      timedAdGateCountdownSeconds: merged.monetization.timedAdGateCountdownSeconds,
      updatedAt: merged.updatedAt,
    },
    { merge: true }
  ).catch(() => {});
  return true;
}

/**
 * Atomic, race-proof setter for the Master Monetization ON/OFF switch (`monetization.enabled`).
 * Immediately updates in-memory state, localStorage, and all subscribers, then persists to Firestore
 * with monotonic timestamp protection so stale snapshots can never flip it back.
 */
export async function setMasterMonetizationEnabled(
  nextEnabled: boolean
): Promise<{ enabled: boolean; config: CmsSiteConfig; syncedRemote: boolean }> {
  const targetEnabled = Boolean(nextEnabled);

  const runMutation = async () => {
    const current = sharedCmsConfig || loadRawLocalCmsSiteConfig();
    const monetizationUpdatedAt = Math.max(
      Date.now(),
      (current.monetization.monetizationUpdatedAt || 0) + 1,
      (pendingLocalMonetizationMutation?.updatedAt || 0) + 1
    );

    pendingLocalMonetizationMutation = {
      enabled: targetEnabled,
      updatedAt: monetizationUpdatedAt,
      inFlight: true,
      syncedRemote: false,
    };

    const currentGateEnabled = pendingLocalGateMutation
      ? pendingLocalGateMutation.gateEnabled
      : getVerificationGateEnabled(current);
    const currentGateUpdatedAt = Math.max(
      current.monetization.gateUpdatedAt || 0,
      pendingLocalGateMutation?.gateUpdatedAt || 0
    );

    const merged = mergeCmsConfig({
      ...current,
      monetization: {
        ...current.monetization,
        enabled: targetEnabled,
        monetizationUpdatedAt,
        gateEnabled: currentGateEnabled,
        gateUpdatedAt: currentGateUpdatedAt,
        timedAdGate24hEnabled: currentGateEnabled,
        mandatoryVerificationEnabled: currentGateEnabled,
        outerPassGateCompulsoryEnabled: currentGateEnabled,
      },
      updatedAt: new Date().toISOString(),
    });

    markCmsRemoteConfigLoaded();
    broadcastSharedCmsConfig(merged, true);

    if (typeof window !== 'undefined') {
      try {
        window.dispatchEvent(new CustomEvent('anivora-cms-config-updated', { detail: merged }));
      } catch {
        // ignore dispatch errors
      }
    }

    let syncedRemote = false;
    try {
      syncedRemote = await writeCmsConfigToFirestore(merged);
    } catch {
      syncedRemote = false;
    }

    if (
      pendingLocalMonetizationMutation &&
      pendingLocalMonetizationMutation.updatedAt === monetizationUpdatedAt
    ) {
      pendingLocalMonetizationMutation = {
        ...pendingLocalMonetizationMutation,
        inFlight: false,
        syncedRemote,
      };
    }

    return {
      enabled: targetEnabled,
      config: sharedCmsConfig || merged,
      syncedRemote,
    };
  };

  const task = gateWriteQueue.then(runMutation, runMutation);
  gateWriteQueue = task.catch(() => {});
  return task;
}

/**
 * Atomic, race-proof setter for the single canonical Verification Gate boolean (`gateEnabled`).
 * Immediately updates in-memory state, localStorage, and all subscribers, then persists to Firestore
 * with monotonic timestamp protection so stale snapshots or re-renders can never flip it back.
 */
export async function setVerificationGateEnabled(
  nextEnabled: boolean
): Promise<{ gateEnabled: boolean; config: CmsSiteConfig; syncedRemote: boolean }> {
  const targetEnabled = Boolean(nextEnabled);

  const runMutation = async () => {
    const current = sharedCmsConfig || loadRawLocalCmsSiteConfig();
    const gateUpdatedAt = Math.max(
      Date.now(),
      (current.monetization.gateUpdatedAt || 0) + 1,
      (pendingLocalGateMutation?.gateUpdatedAt || 0) + 1
    );

    pendingLocalGateMutation = {
      gateEnabled: targetEnabled,
      gateUpdatedAt,
      inFlight: true,
      syncedRemote: false,
    };

    const currentMonEnabled = pendingLocalMonetizationMutation
      ? pendingLocalMonetizationMutation.enabled
      : Boolean(current.monetization.enabled);
    const currentMonUpdatedAt = Math.max(
      current.monetization.monetizationUpdatedAt || 0,
      pendingLocalMonetizationMutation?.updatedAt || 0
    );

    const merged = mergeCmsConfig({
      ...current,
      monetization: {
        ...current.monetization,
        enabled: currentMonEnabled,
        monetizationUpdatedAt: currentMonUpdatedAt,
        gateEnabled: targetEnabled,
        gateUpdatedAt,
        timedAdGate24hEnabled: targetEnabled,
        mandatoryVerificationEnabled: targetEnabled,
        outerPassGateCompulsoryEnabled: targetEnabled,
      },
      updatedAt: new Date().toISOString(),
    });

    markCmsRemoteConfigLoaded();
    broadcastSharedCmsConfig(merged, true);

    if (typeof window !== 'undefined') {
      try {
        window.dispatchEvent(new CustomEvent('anivora-cms-config-updated', { detail: merged }));
      } catch {
        // ignore dispatch errors
      }
    }

    let syncedRemote = false;
    try {
      syncedRemote = await writeCmsConfigToFirestore(merged);
    } catch {
      syncedRemote = false;
    }

    if (
      pendingLocalGateMutation &&
      pendingLocalGateMutation.gateUpdatedAt === gateUpdatedAt
    ) {
      pendingLocalGateMutation = {
        ...pendingLocalGateMutation,
        inFlight: false,
        syncedRemote,
      };
    }

    return {
      gateEnabled: targetEnabled,
      config: sharedCmsConfig || merged,
      syncedRemote,
    };
  };

  const task = gateWriteQueue.then(runMutation, runMutation);
  gateWriteQueue = task.catch(() => {});
  return task;
}

export async function saveCmsSiteConfig(
  next: Partial<CmsSiteConfig> | CmsSiteConfig
): Promise<{ config: CmsSiteConfig; syncedRemote: boolean }> {
  const runMutation = async () => {
    const current = sharedCmsConfig || loadRawLocalCmsSiteConfig();
    const currentGateEnabled = pendingLocalGateMutation
      ? pendingLocalGateMutation.gateEnabled
      : getVerificationGateEnabled(current);
    const currentGateUpdatedAt = Math.max(
      current.monetization.gateUpdatedAt || 0,
      pendingLocalGateMutation?.gateUpdatedAt || 0
    );
    const currentMonEnabled = pendingLocalMonetizationMutation
      ? pendingLocalMonetizationMutation.enabled
      : Boolean(current.monetization.enabled);
    const currentMonUpdatedAt = Math.max(
      current.monetization.monetizationUpdatedAt || 0,
      pendingLocalMonetizationMutation?.updatedAt || 0
    );

    // Determine whether caller explicitly requested a Verification Gate or Master Monetization change.
    const nextMon = next.monetization as Partial<CmsMonetizationConfig> | undefined;
    let resolvedGateEnabled = currentGateEnabled;
    let gateExplicitlyChanged = false;
    let resolvedMonEnabled = currentMonEnabled;
    let monExplicitlyChanged = false;
    if (nextMon) {
      if (typeof nextMon.enabled === 'boolean') {
        resolvedMonEnabled = nextMon.enabled;
        monExplicitlyChanged = resolvedMonEnabled !== currentMonEnabled;
      }
      if (typeof nextMon.gateEnabled === 'boolean') {
        resolvedGateEnabled = nextMon.gateEnabled;
        gateExplicitlyChanged = resolvedGateEnabled !== currentGateEnabled;
      } else if (
        typeof nextMon.outerPassGateCompulsoryEnabled === 'boolean' &&
        typeof nextMon.mandatoryVerificationEnabled === 'boolean' &&
        typeof nextMon.timedAdGate24hEnabled === 'boolean' &&
        nextMon.outerPassGateCompulsoryEnabled === nextMon.mandatoryVerificationEnabled &&
        nextMon.mandatoryVerificationEnabled === nextMon.timedAdGate24hEnabled
      ) {
        resolvedGateEnabled = nextMon.outerPassGateCompulsoryEnabled;
        gateExplicitlyChanged = resolvedGateEnabled !== currentGateEnabled;
      }
    }

    const resolvedGateUpdatedAt = gateExplicitlyChanged
      ? Math.max(Date.now(), currentGateUpdatedAt + 1)
      : currentGateUpdatedAt;
    const resolvedMonUpdatedAt = monExplicitlyChanged
      ? Math.max(Date.now(), currentMonUpdatedAt + 1)
      : currentMonUpdatedAt;

    if (gateExplicitlyChanged) {
      pendingLocalGateMutation = {
        gateEnabled: resolvedGateEnabled,
        gateUpdatedAt: resolvedGateUpdatedAt,
        inFlight: true,
        syncedRemote: false,
      };
    }
    if (monExplicitlyChanged) {
      pendingLocalMonetizationMutation = {
        enabled: resolvedMonEnabled,
        updatedAt: resolvedMonUpdatedAt,
        inFlight: true,
        syncedRemote: false,
      };
    }

    const merged = mergeCmsConfig({
      branding: { ...current.branding, ...(next.branding || {}) },
      promoTicker: { ...current.promoTicker, ...(next.promoTicker || {}) },
      monetization: {
        ...current.monetization,
        ...(next.monetization || {}),
        enabled: resolvedMonEnabled,
        monetizationUpdatedAt: resolvedMonUpdatedAt,
        gateEnabled: resolvedGateEnabled,
        gateUpdatedAt: resolvedGateUpdatedAt,
        timedAdGate24hEnabled: resolvedGateEnabled,
        mandatoryVerificationEnabled: resolvedGateEnabled,
        outerPassGateCompulsoryEnabled: resolvedGateEnabled,
      },
      maintenance: { ...current.maintenance, ...(next.maintenance || {}) },
      accountSettings: { ...current.accountSettings, ...(next.accountSettings || {}) },
      updatedAt: new Date().toISOString(),
    });

    markCmsRemoteConfigLoaded();
    broadcastSharedCmsConfig(merged, true);

    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(
          MONETIZATION_RULES_KEY,
          JSON.stringify({
            triggerOnMoviePlay: merged.monetization.interstitialOnMovieClick,
            triggerOnSeriesPlay: merged.monetization.interstitialOnEpisodePlay,
            triggerOnLiveTvPlay: merged.monetization.interstitialOnLiveTvPlay,
            frequencyCap: merged.monetization.interstitialFrequencyCap,
            clickMultiplier: merged.monetization.interstitialClickMultiplier,
            everyNClicks: merged.monetization.interstitialEveryNClicks,
          })
        );
        window.dispatchEvent(new CustomEvent('anivora-cms-config-updated', { detail: merged }));
      } catch {
        // ignore storage quota errors
      }
    }

    let syncedRemote = false;
    try {
      syncedRemote = await writeCmsConfigToFirestore(merged);
      if (syncedRemote && next.maintenance) {
        await setMaintenanceMode(Boolean(merged.maintenance.enabled), {
          title: merged.maintenance.title || 'Updating AniVora',
          message: merged.maintenance.message || '',
          telegramUrl: merged.maintenance.telegramUrl || OFFICIAL_TELEGRAM_LINK,
        }).catch(() => {});
      }
    } catch {
      // Non-blocking remote sync
    }

    if (
      gateExplicitlyChanged &&
      pendingLocalGateMutation &&
      pendingLocalGateMutation.gateUpdatedAt === resolvedGateUpdatedAt
    ) {
      pendingLocalGateMutation = {
        ...pendingLocalGateMutation,
        inFlight: false,
        syncedRemote,
      };
    }
    if (
      monExplicitlyChanged &&
      pendingLocalMonetizationMutation &&
      pendingLocalMonetizationMutation.updatedAt === resolvedMonUpdatedAt
    ) {
      pendingLocalMonetizationMutation = {
        ...pendingLocalMonetizationMutation,
        inFlight: false,
        syncedRemote,
      };
    }

    return { config: merged, syncedRemote };
  };

  const task = gateWriteQueue.then(runMutation, runMutation);
  gateWriteQueue = task.catch(() => {});
  return task;
}

export async function setClickAdPlayEnabled(
  nextEnabled: boolean
): Promise<{ enabled: boolean; config: CmsSiteConfig; syncedRemote: boolean }> {
  const targetEnabled = Boolean(nextEnabled);
  const current = sharedCmsConfig || loadRawLocalCmsSiteConfig();
  const res = await saveCmsSiteConfig({
    monetization: {
      ...current.monetization,
      interstitialOnMovieClick: targetEnabled,
    },
  });
  return {
    enabled: Boolean(res.config.monetization.interstitialOnMovieClick),
    config: res.config,
    syncedRemote: res.syncedRemote,
  };
}

export function getEffectiveNotificationLogoUrl(): string {
  const cfg = sharedCmsConfig || loadCmsSiteConfig();
  if (cfg.branding.logoUrl && /^https?:\/\//i.test(cfg.branding.logoUrl)) {
    return cfg.branding.logoUrl;
  }
  return '/logo192.png';
}

let sharedCmsConfig: CmsSiteConfig | null = null;
let sharedCmsRemoteLoaded = false;
const cmsListeners = new Set<(cfg: CmsSiteConfig) => void>();
const cmsRemoteLoadedListeners = new Set<(loaded: boolean) => void>();
let cmsStoreTeardown: (() => void) | null = null;
let lastCmsSerializedSnapshot = '';

function markCmsRemoteConfigLoaded(): void {
  if (sharedCmsRemoteLoaded) return;
  sharedCmsRemoteLoaded = true;
  cmsRemoteLoadedListeners.forEach((listener) => {
    try {
      listener(true);
    } catch {
      // ignore listener errors
    }
  });
}

function broadcastSharedCmsConfig(nextConfig: CmsSiteConfig, persistLocal = false): void {
  const serialized = JSON.stringify(nextConfig);
  if (sharedCmsConfig && serialized === lastCmsSerializedSnapshot) {
    return;
  }
  lastCmsSerializedSnapshot = serialized;
  sharedCmsConfig = nextConfig;
  applyCmsBrandingToDocument(nextConfig);

  if (persistLocal && typeof window !== 'undefined') {
    try {
      localStorage.setItem(CMS_SITE_CONFIG_KEY, serialized);
    } catch {
      // ignore
    }
  }

  cmsListeners.forEach((listener) => listener(nextConfig));
}

function parseCmsSnapshotData(data: Record<string, any> | undefined): CmsSiteConfig | null {
  if (!data) return null;
  const val = data?.value ?? data;
  if (!val || typeof val !== 'object') return null;

  const merged = mergeCmsConfig(val);
  const topTimer = Number(data?.sponsorWaitTimerSeconds);
  if (Number.isFinite(topTimer) && topTimer >= 3 && topTimer <= 300) {
    merged.monetization.timedAdGateCountdownSeconds = Math.round(topTimer);
  }
  let resolved = merged;
  const topGateUpdatedAt = Math.max(0, Number(data?.gateUpdatedAt || 0) || 0);
  if (
    typeof data?.gateEnabled === 'boolean' &&
    topGateUpdatedAt >= (resolved.monetization.gateUpdatedAt || 0)
  ) {
    resolved = applyCanonicalGateState(
      resolved,
      data.gateEnabled,
      Math.max(topGateUpdatedAt, resolved.monetization.gateUpdatedAt || 0)
    );
  }
  const topMonUpdatedAt = Math.max(0, Number(data?.monetizationUpdatedAt || 0) || 0);
  if (
    typeof data?.monetizationEnabled === 'boolean' &&
    topMonUpdatedAt >= (resolved.monetization.monetizationUpdatedAt || 0)
  ) {
    resolved = applyCanonicalMonetizationState(
      resolved,
      data.monetizationEnabled,
      Math.max(topMonUpdatedAt, resolved.monetization.monetizationUpdatedAt || 0)
    );
  }
  return resolved;
}

function ensureCmsStoreStarted(): void {
  if (sharedCmsConfig === null) {
    sharedCmsConfig = loadCmsSiteConfig();
    lastCmsSerializedSnapshot = JSON.stringify(sharedCmsConfig);
    applyCmsBrandingToDocument(sharedCmsConfig);
  }
  if (cmsStoreTeardown || typeof window === 'undefined') return;

  let active = true;
  let lastCachedFallbackConfig: CmsSiteConfig | null = null;

  // Failsafe so slow/offline networks can NEVER leave cmsConfigLoaded hanging forever
  const remoteLoadFailsafeTimer = window.setTimeout(() => {
    if (active && !sharedCmsRemoteLoaded) {
      markCmsRemoteConfigLoaded();
      if (lastCachedFallbackConfig) {
        const reconciled = reconcileRemoteSnapshotWithLocalGate(lastCachedFallbackConfig, {
          fromCache: true,
        });
        broadcastSharedCmsConfig(reconciled, true);
      }
    }
  }, 2800);

  const applyRemoteSnapshot = (
    data: Record<string, any> | undefined,
    meta: { fromCache?: boolean; hasPendingWrites?: boolean }
  ) => {
    const parsed = parseCmsSnapshotData(data);
    if (!parsed) {
      window.clearTimeout(remoteLoadFailsafeTimer);
      markCmsRemoteConfigLoaded();
      return;
    }

    // Wait briefly for server confirmation if IndexedDB cache has gateEnabled=true before first live read
    if (
      meta.fromCache &&
      !meta.hasPendingWrites &&
      getVerificationGateEnabled(parsed) &&
      !sharedCmsRemoteLoaded &&
      !pendingLocalGateMutation
    ) {
      lastCachedFallbackConfig = parsed;
      return;
    }

    lastCachedFallbackConfig = null;
    const reconciled = reconcileRemoteSnapshotWithLocalGate(parsed, meta);
    window.clearTimeout(remoteLoadFailsafeTimer);
    markCmsRemoteConfigLoaded();
    broadcastSharedCmsConfig(reconciled, true);
  };

  // Prefer fresh server fetch on boot so persisted ON/OFF state is confirmed immediately
  void getDocFromServer(doc(db, 'app_settings', 'cms_site_config'))
    .catch(() => getDoc(doc(db, 'app_settings', 'cms_site_config')))
    .then((snap) => {
      if (!active) return;
      if (!snap.exists()) {
        window.clearTimeout(remoteLoadFailsafeTimer);
        markCmsRemoteConfigLoaded();
        return;
      }
      applyRemoteSnapshot(snap.data() as Record<string, any>, {
        fromCache: snap.metadata.fromCache,
        hasPendingWrites: snap.metadata.hasPendingWrites,
      });
    })
    .catch(() => {
      if (active) {
        window.clearTimeout(remoteLoadFailsafeTimer);
        markCmsRemoteConfigLoaded();
      }
    });

  // Single real-time Firestore listener shared across all components
  const unsubFirestore = onSnapshot(
    doc(db, 'app_settings', 'cms_site_config'),
    (snap) => {
      if (!active) return;
      if (!snap.exists()) {
        markCmsRemoteConfigLoaded();
        return;
      }
      applyRemoteSnapshot(snap.data() as Record<string, any>, {
        fromCache: snap.metadata.fromCache,
        hasPendingWrites: snap.metadata.hasPendingWrites,
      });
    },
    () => {
      if (active) {
        markCmsRemoteConfigLoaded();
      }
    }
  );

  // Auto-flush any unsynced local admin gate / monetization toggle as soon as Firebase Auth restores the verified owner
  const unsubAuthFlush = onAuthStateChanged(auth, (user) => {
    if (!active || !user || !isCurrentUserVerifiedAdmin(user) || !sharedCmsConfig) return;
    if (
      pendingLocalGateMutation &&
      !pendingLocalGateMutation.inFlight &&
      !pendingLocalGateMutation.syncedRemote
    ) {
      const targetTs = pendingLocalGateMutation.gateUpdatedAt;
      const toFlush = applyCanonicalGateState(
        sharedCmsConfig,
        pendingLocalGateMutation.gateEnabled,
        targetTs
      );
      pendingLocalGateMutation = { ...pendingLocalGateMutation, inFlight: true };
      void writeCmsConfigToFirestore(toFlush)
        .then((ok) => {
          if (pendingLocalGateMutation && pendingLocalGateMutation.gateUpdatedAt === targetTs) {
            pendingLocalGateMutation = {
              ...pendingLocalGateMutation,
              inFlight: false,
              syncedRemote: ok,
            };
          }
        })
        .catch(() => {
          if (pendingLocalGateMutation && pendingLocalGateMutation.gateUpdatedAt === targetTs) {
            pendingLocalGateMutation = {
              ...pendingLocalGateMutation,
              inFlight: false,
              syncedRemote: false,
            };
          }
        });
    }

    if (
      pendingLocalMonetizationMutation &&
      !pendingLocalMonetizationMutation.inFlight &&
      !pendingLocalMonetizationMutation.syncedRemote
    ) {
      const monTs = pendingLocalMonetizationMutation.updatedAt;
      const toFlushMon = applyCanonicalMonetizationState(
        sharedCmsConfig,
        pendingLocalMonetizationMutation.enabled,
        monTs
      );
      pendingLocalMonetizationMutation = { ...pendingLocalMonetizationMutation, inFlight: true };
      void writeCmsConfigToFirestore(toFlushMon)
        .then((ok) => {
          if (
            pendingLocalMonetizationMutation &&
            pendingLocalMonetizationMutation.updatedAt === monTs
          ) {
            pendingLocalMonetizationMutation = {
              ...pendingLocalMonetizationMutation,
              inFlight: false,
              syncedRemote: ok,
            };
          }
        })
        .catch(() => {
          if (
            pendingLocalMonetizationMutation &&
            pendingLocalMonetizationMutation.updatedAt === monTs
          ) {
            pendingLocalMonetizationMutation = {
              ...pendingLocalMonetizationMutation,
              inFlight: false,
              syncedRemote: false,
            };
          }
        });
    }
  });

  // Also listen to app_settings/global_config for dynamic sponsorWaitTimerSeconds updates
  const unsubGlobalConfig = onSnapshot(
    doc(db, 'app_settings', 'global_config'),
    (snap) => {
      if (!active || !snap.exists()) return;
      const data = snap.data();
      const val = data?.value ?? data;
      const rawTimer = Number(
        data?.sponsorWaitTimerSeconds ??
          data?.timedAdGateCountdownSeconds ??
          val?.sponsorWaitTimerSeconds ??
          val?.timedAdGateCountdownSeconds
      );
      if (Number.isFinite(rawTimer) && rawTimer >= 3 && rawTimer <= 300) {
        const current = sharedCmsConfig || loadRawLocalCmsSiteConfig();
        const nextSeconds = Math.round(rawTimer);
        if (current.monetization.timedAdGateCountdownSeconds !== nextSeconds) {
          const updated = mergeCmsConfig({
            ...current,
            monetization: {
              ...current.monetization,
              timedAdGateCountdownSeconds: nextSeconds,
            },
          });
          broadcastSharedCmsConfig(updated, true);
        }
      }
    },
    () => {
      // Silent fallback
    }
  );

  const onLocalUpdate = (e: Event) => {
    if (!active) return;
    const detail = (e as CustomEvent<CmsSiteConfig>).detail;
    markCmsRemoteConfigLoaded();
    const nextCfg = detail ? mergeCmsConfig(detail) : loadRawLocalCmsSiteConfig();
    broadcastSharedCmsConfig(reconcileRemoteSnapshotWithLocalGate(nextCfg, { hasPendingWrites: true }), false);
  };

  const onStorage = (e: StorageEvent) => {
    if (e.key === CMS_SITE_CONFIG_KEY && active && sharedCmsRemoteLoaded) {
      broadcastSharedCmsConfig(
        reconcileRemoteSnapshotWithLocalGate(loadRawLocalCmsSiteConfig(), { fromCache: true }),
        false
      );
    }
  };

  window.addEventListener('anivora-cms-config-updated', onLocalUpdate);
  window.addEventListener('storage', onStorage);

  cmsStoreTeardown = () => {
    active = false;
    window.clearTimeout(remoteLoadFailsafeTimer);
    unsubFirestore();
    unsubAuthFlush();
    unsubGlobalConfig();
    window.removeEventListener('anivora-cms-config-updated', onLocalUpdate);
    window.removeEventListener('storage', onStorage);
    cmsStoreTeardown = null;
  };
}

export function getCmsRemoteConfigLoaded(): boolean {
  return sharedCmsRemoteLoaded;
}

export function useCmsRemoteConfigLoaded(): boolean {
  const [loaded, setLoaded] = useState<boolean>(() => sharedCmsRemoteLoaded);

  useEffect(() => {
    ensureCmsStoreStarted();
    if (sharedCmsRemoteLoaded && !loaded) {
      setLoaded(true);
    }
    const listener = (nextLoaded: boolean) => {
      setLoaded(nextLoaded);
    };
    cmsRemoteLoadedListeners.add(listener);
    return () => {
      cmsRemoteLoadedListeners.delete(listener);
    };
  }, []);

  return loaded;
}

export function useCmsSiteConfig(): CmsSiteConfig {
  const [config, setConfig] = useState<CmsSiteConfig>(() => {
    if (sharedCmsConfig === null) {
      sharedCmsConfig = loadCmsSiteConfig();
      lastCmsSerializedSnapshot = JSON.stringify(sharedCmsConfig);
    }
    return sharedCmsConfig;
  });

  useEffect(() => {
    ensureCmsStoreStarted();
    if (sharedCmsConfig && sharedCmsConfig !== config) {
      setConfig(sharedCmsConfig);
    }

    const listener = (next: CmsSiteConfig) => {
      setConfig(next);
    };
    cmsListeners.add(listener);

    return () => {
      cmsListeners.delete(listener);
      if (cmsListeners.size === 0 && cmsStoreTeardown) {
        cmsStoreTeardown();
      }
    };
  }, []);

  return config;
}

export type AdPlacementKind = 'MOVIE_PLAY' | 'SERIES_EPISODE' | 'LIVE_TV' | 'HOME_BANNER';

export interface AdTriggerLogRecord {
  id: string;
  placement: AdPlacementKind;
  targetUrl: string;
  status: 'TRIGGERED' | 'SIMULATED' | 'BLOCKED_OFF';
  timestamp: string;
  label?: string;
}

export function loadAdTriggerLogs(): AdTriggerLogRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(AD_TRIGGER_LOGS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function logAdTriggerActivity(entry: Omit<AdTriggerLogRecord, 'id' | 'timestamp'>): AdTriggerLogRecord {
  const record: AdTriggerLogRecord = {
    id: `ad-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toLocaleTimeString(),
    ...entry,
  };
  if (typeof window !== 'undefined') {
    try {
      const existing = loadAdTriggerLogs();
      const next = [record, ...existing].slice(0, 25);
      localStorage.setItem(AD_TRIGGER_LOGS_KEY, JSON.stringify(next));
      window.dispatchEvent(new CustomEvent('anivora-ad-log-updated', { detail: next }));
    } catch {
      // ignore
    }
  }
  return record;
}

const INTERSTITIAL_CLICK_COUNT_SESSION_KEY = 'anivora_interstitial_click_count_v2';
const INTERSTITIAL_SESSION_TRIGGERS_KEY = 'anivora_interstitial_session_triggers_v2';
const INTERSTITIAL_ONCE_SESSION_KEY = 'anivora_interstitial_once_shown_v1';
const SCOPED_INTERSTITIAL_STATE_PREFIX = 'anivora_interstitial_state_v3:';
let lastInterstitialTimestamp = 0;

interface ScopedInterstitialState {
  identity: string;
  triggersCount: number;
  clickCount: number;
  windowStartMs: number;
  updatedAt: number;
}

function resolveInterstitialStorageScope(userIdentity?: string | null): {
  storageKey: string;
  normalizedIdentity: string;
} {
  const resolved = resolveVerificationIdentityKey(userIdentity);
  let normalizedIdentity = resolved || '';
  if (!normalizedIdentity && typeof window !== 'undefined') {
    const guestId = getActiveGuestSessionId();
    if (guestId) {
      normalizedIdentity = `guest:${guestId}`;
    }
  }
  if (!normalizedIdentity) {
    normalizedIdentity = 'anonymous';
  }
  const canonicalForHash = normalizedIdentity.startsWith('acct:')
    ? `email:${extractEmailAndUidFromIdentityKey(normalizedIdentity).email || normalizedIdentity}`
    : normalizedIdentity;
  return {
    storageKey: `${SCOPED_INTERSTITIAL_STATE_PREFIX}${hashIdentityString(canonicalForHash)}`,
    normalizedIdentity,
  };
}

function readScopedInterstitialState(userIdentity?: string | null): ScopedInterstitialState {
  const { storageKey, normalizedIdentity } = resolveInterstitialStorageScope(userIdentity);
  const now = Date.now();
  const empty: ScopedInterstitialState = {
    identity: normalizedIdentity,
    triggersCount: 0,
    clickCount: 0,
    windowStartMs: now,
    updatedAt: 0,
  };
  if (typeof window === 'undefined') return empty;
  try {
    const raw =
      localStorage.getItem(storageKey) || sessionStorage.getItem(storageKey);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<ScopedInterstitialState>;
    const windowStart = Number(parsed?.windowStartMs || 0);
    // Expire persistent 24-hour one-time ad counter cleanly after 24 hours (just like 24h unlock)
    if (windowStart > 0 && now - windowStart >= TWENTY_FOUR_HOURS_MS) {
      localStorage.removeItem(storageKey);
      sessionStorage.removeItem(storageKey);
      return empty;
    }
    return {
      identity: normalizedIdentity,
      triggersCount: Math.max(0, Number(parsed?.triggersCount || 0)),
      clickCount: Math.max(0, Number(parsed?.clickCount || 0)),
      windowStartMs: windowStart > 0 ? windowStart : now,
      updatedAt: Number(parsed?.updatedAt || 0),
    };
  } catch {
    return empty;
  }
}

function writeScopedInterstitialState(
  state: ScopedInterstitialState,
  userIdentity?: string | null
): void {
  if (typeof window === 'undefined') return;
  const { storageKey } = resolveInterstitialStorageScope(userIdentity);
  try {
    const serialized = JSON.stringify(state);
    localStorage.setItem(storageKey, serialized);
    sessionStorage.setItem(storageKey, serialized);
  } catch {
    // ignore storage errors
  }
}

export function resetInterstitialSessionCounters(options?: {
  userIdentity?: string | null;
  resetPersistent?: boolean;
}): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(INTERSTITIAL_CLICK_COUNT_SESSION_KEY);
    sessionStorage.removeItem(INTERSTITIAL_SESSION_TRIGGERS_KEY);
    sessionStorage.removeItem(INTERSTITIAL_ONCE_SESSION_KEY);
    sessionStorage.removeItem('anivora_interstitial_click_count_v1');
    lastInterstitialTimestamp = 0;

    if (options?.resetPersistent) {
      if (options.userIdentity) {
        const { storageKey } = resolveInterstitialStorageScope(options.userIdentity);
        localStorage.removeItem(storageKey);
        sessionStorage.removeItem(storageKey);
      } else {
        for (let i = localStorage.length - 1; i >= 0; i -= 1) {
          const k = localStorage.key(i);
          if (k && k.startsWith(SCOPED_INTERSTITIAL_STATE_PREFIX)) {
            localStorage.removeItem(k);
          }
        }
        for (let i = sessionStorage.length - 1; i >= 0; i -= 1) {
          const k = sessionStorage.key(i);
          if (k && k.startsWith(SCOPED_INTERSTITIAL_STATE_PREFIX)) {
            sessionStorage.removeItem(k);
          }
        }
      }
    }
  } catch {
    // ignore storage errors
  }
}

export function getInterstitialSessionTriggersCount(userIdentity?: string | null): number {
  if (typeof window === 'undefined') return 0;
  try {
    return readScopedInterstitialState(userIdentity).triggersCount;
  } catch {
    return 0;
  }
}

export function openExternalAdTab(adUrl: string): boolean {
  if (typeof window === 'undefined' || !adUrl) return false;
  const safeUrl = String(adUrl || '').trim() || DEFAULT_MONETAG_DIRECT_URL;
  if (!/^https?:\/\//i.test(safeUrl)) return false;
  try {
    const winAny = window as unknown as {
      AniVoraNative?: { openExternalUrl?: (url: string) => boolean | void };
      Android?: { openExternalUrl?: (url: string) => void; openUrl?: (url: string) => void };
      AndroidBridge?: { openExternalUrl?: (url: string) => void };
      Capacitor?: {
        Plugins?: {
          Browser?: { open?: (opts: { url: string; windowName?: string }) => Promise<void> };
        };
      };
    };
    if (typeof winAny.AniVoraNative?.openExternalUrl === 'function') {
      const opened = winAny.AniVoraNative.openExternalUrl(safeUrl);
      if (opened !== false) return true;
    }
    if (typeof winAny.Capacitor?.Plugins?.Browser?.open === 'function') {
      void winAny.Capacitor.Plugins.Browser.open({ url: safeUrl }).catch(() => {});
      return true;
    }
    if (typeof winAny.Android?.openExternalUrl === 'function') {
      winAny.Android.openExternalUrl(safeUrl);
      return true;
    }
    if (typeof winAny.Android?.openUrl === 'function') {
      winAny.Android.openUrl(safeUrl);
      return true;
    }
    if (typeof winAny.AndroidBridge?.openExternalUrl === 'function') {
      winAny.AndroidBridge.openExternalUrl(safeUrl);
      return true;
    }
    const win = window.open(safeUrl, '_blank', 'noopener,noreferrer');
    if (win) return true;
  } catch {
    // Fall through to anchor fallback
  }
  try {
    const a = document.createElement('a');
    a.href = safeUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    return true;
  } catch {
    return false;
  }
}

export function evaluateInterstitialAdTrigger(
  kind: 'movie' | 'episode' | 'livetv',
  monetization: CmsMonetizationConfig,
  label?: string,
  isAdminBypass: boolean = false,
  userIdentity?: string | null
): {
  shouldTrigger: boolean;
  reason: 'ACTIVE' | 'MASTER_SWITCH_OFF' | 'PLACEMENT_OFF' | 'FREQUENCY_CAP' | 'DEBOUNCE';
  sponsorUrl: string;
} {
  const sponsorUrl =
    (monetization.timedAdGateSponsorUrl || '').trim() || DEFAULT_MONETAG_DIRECT_URL;
  const placement: AdPlacementKind =
    kind === 'movie' ? 'MOVIE_PLAY' : kind === 'episode' ? 'SERIES_EPISODE' : 'LIVE_TV';

  // Verified Master Admin (taniyaop29@gmail.com) is NEVER blocked by click ads
  if (
    isAdminBypass ||
    isCurrentUserVerifiedAdmin(auth.currentUser) ||
    hasPersistedVerifiedAdminSession()
  ) {
    return { shouldTrigger: false, reason: 'FREQUENCY_CAP', sponsorUrl };
  }

  if (!monetization.enabled) {
    return { shouldTrigger: false, reason: 'MASTER_SWITCH_OFF', sponsorUrl };
  }

  const placementEnabled =
    kind === 'movie'
      ? monetization.interstitialOnMovieClick !== false
      : kind === 'episode'
        ? monetization.interstitialOnEpisodePlay !== false
        : monetization.interstitialOnLiveTvPlay !== false;

  if (!placementEnabled) {
    return { shouldTrigger: false, reason: 'PLACEMENT_OFF', sponsorUrl };
  }

  // Guard against accidental 650ms double-taps triggering duplicate overlays
  const now = Date.now();
  if (now - lastInterstitialTimestamp < 650) {
    return { shouldTrigger: false, reason: 'DEBOUNCE', sponsorUrl };
  }

  const cap = monetization.interstitialFrequencyCap || 'once_session';
  const multiplierLimit = Math.max(
    1,
    Math.min(20, Number(monetization.interstitialClickMultiplier) || 1)
  );
  const everyNInterval = Math.max(
    1,
    Math.min(20, Number(monetization.interstitialEveryNClicks) || 2)
  );

  if (typeof window !== 'undefined') {
    try {
      const scoped = readScopedInterstitialState(userIdentity);
      if (cap === 'once_session') {
        if (scoped.triggersCount >= multiplierLimit) {
          return { shouldTrigger: false, reason: 'FREQUENCY_CAP', sponsorUrl };
        }
        writeScopedInterstitialState(
          {
            ...scoped,
            triggersCount: scoped.triggersCount + 1,
            windowStartMs: scoped.windowStartMs || now,
            updatedAt: now,
          },
          userIdentity
        );
      } else if (cap === 'every_n_clicks' || cap === 'every_2nd') {
        const interval = cap === 'every_2nd' ? 2 : everyNInterval;
        const nextClickCount = scoped.clickCount + 1;
        const willTrigger = (nextClickCount - 1) % interval === 0;
        writeScopedInterstitialState(
          {
            ...scoped,
            clickCount: nextClickCount,
            triggersCount: willTrigger ? scoped.triggersCount + 1 : scoped.triggersCount,
            windowStartMs: scoped.windowStartMs || now,
            updatedAt: now,
          },
          userIdentity
        );
        if (!willTrigger) {
          return { shouldTrigger: false, reason: 'FREQUENCY_CAP', sponsorUrl };
        }
      } else {
        // every_click
        writeScopedInterstitialState(
          {
            ...scoped,
            clickCount: scoped.clickCount + 1,
            triggersCount: scoped.triggersCount + 1,
            windowStartMs: scoped.windowStartMs || now,
            updatedAt: now,
          },
          userIdentity
        );
      }
    } catch {
      // ignore storage errors
    }
  }

  lastInterstitialTimestamp = now;
  logAdTriggerActivity({
    placement,
    targetUrl: sponsorUrl,
    status: 'TRIGGERED',
    label,
  });

  return { shouldTrigger: true, reason: 'ACTIVE', sponsorUrl };
}
