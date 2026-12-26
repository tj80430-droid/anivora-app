import { useEffect, useState } from 'react';
import { doc, onSnapshot, setDoc } from 'firebase/firestore';
import { auth, db } from '../firebase';
import {
  isCurrentUserVerifiedAdmin,
  VERIFIED_OWNER_EMAIL,
} from './adminAuthService';
import type { MembershipTier } from '../types';

export type { MembershipTier };

export type BroadcastBannerTone = 'crimson' | 'emerald' | 'amber' | 'sky';

export interface GlobalBroadcastBannerConfig {
  enabled: boolean;
  broadcastId?: string;
  title: string;
  message: string;
  tone: BroadcastBannerTone;
  ctaLabel: string;
  ctaUrl: string;
  updatedAt: number;
  updatedBy: string;
}

export interface MembershipPlanTierConfig {
  id: MembershipTier;
  name: string;
  badge: string;
  audience: string;
  priceMonthly: string;
  billingNote: string;
  resolution: string;
  videoQuality: string;
  devices: string;
  audioSpec: string;
  downloadsSpec: string;
  adExperience: string;
  perks: string[];
  enabled: boolean;
  featured: boolean;
}

export interface MembershipPlansDocument {
  enabled: boolean;
  headline: string;
  subheadline: string;
  tiers: MembershipPlanTierConfig[];
  updatedAt: number;
  updatedBy: string;
}

const BROADCAST_CACHE_KEY = 'anivora_global_broadcast_banner_v1';
const PLANS_CACHE_KEY = 'anivora_membership_plans_v1';
const BROADCAST_EVENT = 'anivora-global-broadcast-updated';
const PLANS_EVENT = 'anivora-membership-plans-updated';
export const MEMBERSHIP_UPDATED_EVENT = 'anivora-user-membership-updated';

enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export const DEFAULT_GLOBAL_BROADCAST_BANNER: GlobalBroadcastBannerConfig = {
  enabled: false,
  title: 'AniVora Update',
  message: 'New 4K & Hindi Dubbed releases are now streaming smoothly across all servers.',
  tone: 'crimson',
  ctaLabel: '',
  ctaUrl: '',
  updatedAt: 0,
  updatedBy: VERIFIED_OWNER_EMAIL,
};

export const DEFAULT_MEMBERSHIP_PLANS: MembershipPlansDocument = {
  enabled: true,
  headline: 'Choose the plan that fits your cinema',
  subheadline: 'Instant streaming across Movies, Web Series, Anime & Live TV with Hindi & English audio.',
  tiers: [
    {
      id: 'free',
      name: 'Basic',
      badge: 'Free Tier',
      audience: 'For casual viewers',
      priceMonthly: '₹0',
      billingNote: 'Forever free',
      resolution: '720p HD',
      videoQuality: 'Good',
      devices: '1 Device',
      audioSpec: 'Hindi & English Auto',
      downloadsSpec: 'Standard Downloads',
      adExperience: 'Ad-supported',
      perks: [
        '720p HD movies, series & anime streaming',
        'Auto Hindi & English audio tracking',
        'Access to Live TV channels & My List',
        '1 active screen at a time',
      ],
      enabled: true,
      featured: false,
    },
    {
      id: 'plus',
      name: 'Plus',
      badge: 'Most Popular',
      audience: 'For everyday binge-watchers',
      priceMonthly: '₹149',
      billingNote: 'per month',
      resolution: '1080p Full HD',
      videoQuality: 'Great',
      devices: '2 Devices',
      audioSpec: 'Dual Audio Priority',
      downloadsSpec: 'Unlimited HD Downloads',
      adExperience: 'Zero Ad Interruptions',
      perks: [
        'Crisp 1080p Full HD across every catalog title',
        'Zero ad interruptions & 24h gate bypass',
        'Watch simultaneously on 2 devices',
        'Fast offline downloads in My Downloads',
      ],
      enabled: true,
      featured: true,
    },
    {
      id: 'pro',
      name: 'Ultra Pro',
      badge: '4K Cinema',
      audience: 'For households & enthusiasts',
      priceMonthly: '₹299',
      billingNote: 'per month',
      resolution: '4K Ultra HD + HDR',
      videoQuality: 'Best',
      devices: '4 Devices',
      audioSpec: 'Spatial & Dual Audio',
      downloadsSpec: 'Priority 4K Downloads',
      adExperience: 'Zero Ads + VIP Access',
      perks: [
        '4K Ultra HD + HDR cinema playback',
        'Watch on up to 4 devices at the same time',
        'Zero ads, zero gates & early title drops',
        'Priority support & full Multi-Audio control',
      ],
      enabled: true,
      featured: false,
    },
  ],
  updatedAt: 0,
  updatedBy: VERIFIED_OWNER_EMAIL,
};

export function normalizeMembershipTier(raw: unknown): MembershipTier {
  const clean = String(raw ?? '').trim().toLowerCase();
  if (clean === 'pro' || clean === 'ultra' || clean === 'vip' || clean === 'ultra pro') {
    return 'pro';
  }
  if (clean === 'plus' || clean === 'standard' || clean === 'premium') {
    return 'plus';
  }
  return 'free';
}

export function getMembershipTierLabel(tier: MembershipTier): string {
  if (tier === 'pro') return 'Ultra Pro';
  if (tier === 'plus') return 'Plus';
  return 'Free';
}

function sanitizeSafeUrl(raw: string): string {
  const trimmed = String(raw || '').trim().slice(0, 500);
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed) || /^tg:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return '';
}

function normalizeBroadcastConfig(raw: any): GlobalBroadcastBannerConfig {
  const toneRaw = String(raw?.tone || '').trim().toLowerCase();
  const tone: BroadcastBannerTone =
    toneRaw === 'emerald' || toneRaw === 'amber' || toneRaw === 'sky' || toneRaw === 'crimson'
      ? toneRaw
      : 'crimson';
  const broadcastId = String(raw?.broadcastId || '').trim().slice(0, 128);
  return {
    enabled: Boolean(raw?.enabled),
    ...(broadcastId ? { broadcastId } : {}),
    title: String(raw?.title ?? DEFAULT_GLOBAL_BROADCAST_BANNER.title).trim().slice(0, 80),
    message: String(raw?.message ?? DEFAULT_GLOBAL_BROADCAST_BANNER.message).trim().slice(0, 280),
    tone,
    ctaLabel: String(raw?.ctaLabel ?? '').trim().slice(0, 40),
    ctaUrl: sanitizeSafeUrl(String(raw?.ctaUrl ?? '')),
    updatedAt: Number(raw?.updatedAt || 0) || 0,
    updatedBy: String(raw?.updatedBy || VERIFIED_OWNER_EMAIL).trim().slice(0, 160),
  };
}

function normalizeTier(raw: any, fallback: MembershipPlanTierConfig): MembershipPlanTierConfig {
  const id = normalizeMembershipTier(raw?.id || fallback.id);
  const perks = Array.isArray(raw?.perks)
    ? raw.perks
        .map((p: unknown) => String(p || '').trim().slice(0, 120))
        .filter(Boolean)
        .slice(0, 6)
    : fallback.perks;
  return {
    id,
    name: String(raw?.name || fallback.name).trim().slice(0, 40) || fallback.name,
    badge: String(raw?.badge || fallback.badge).trim().slice(0, 32),
    audience: String(raw?.audience || fallback.audience).trim().slice(0, 60),
    priceMonthly: String(raw?.priceMonthly ?? fallback.priceMonthly).trim().slice(0, 24) || fallback.priceMonthly,
    billingNote: String(raw?.billingNote ?? fallback.billingNote).trim().slice(0, 32),
    resolution: String(raw?.resolution || fallback.resolution).trim().slice(0, 32) || fallback.resolution,
    videoQuality: String(raw?.videoQuality || fallback.videoQuality).trim().slice(0, 24) || fallback.videoQuality,
    devices: String(raw?.devices || fallback.devices).trim().slice(0, 32) || fallback.devices,
    audioSpec: String(raw?.audioSpec || fallback.audioSpec).trim().slice(0, 48) || fallback.audioSpec,
    downloadsSpec: String(raw?.downloadsSpec || fallback.downloadsSpec).trim().slice(0, 48) || fallback.downloadsSpec,
    adExperience: String(raw?.adExperience || fallback.adExperience).trim().slice(0, 48) || fallback.adExperience,
    perks: perks.length > 0 ? perks : fallback.perks,
    enabled: typeof raw?.enabled === 'boolean' ? raw.enabled : fallback.enabled,
    featured: typeof raw?.featured === 'boolean' ? raw.featured : fallback.featured,
  };
}

function normalizePlansConfig(raw: any): MembershipPlansDocument {
  const incomingTiers = Array.isArray(raw?.tiers) ? raw.tiers : [];
  const byId = new Map<MembershipTier, any>();
  for (const t of incomingTiers) {
    if (t && typeof t === 'object') {
      byId.set(normalizeMembershipTier(t.id), t);
    }
  }
  const tiers = DEFAULT_MEMBERSHIP_PLANS.tiers.map((defTier) =>
    normalizeTier(byId.get(defTier.id), defTier)
  );
  return {
    enabled: typeof raw?.enabled === 'boolean' ? raw.enabled : DEFAULT_MEMBERSHIP_PLANS.enabled,
    headline: String(raw?.headline || DEFAULT_MEMBERSHIP_PLANS.headline).trim().slice(0, 120),
    subheadline: String(raw?.subheadline || DEFAULT_MEMBERSHIP_PLANS.subheadline).trim().slice(0, 220),
    tiers,
    updatedAt: Number(raw?.updatedAt || 0) || 0,
    updatedBy: String(raw?.updatedBy || VERIFIED_OWNER_EMAIL).trim().slice(0, 160),
  };
}

export function readCachedGlobalBroadcastBanner(): GlobalBroadcastBannerConfig {
  if (typeof window === 'undefined') return DEFAULT_GLOBAL_BROADCAST_BANNER;
  try {
    const raw = localStorage.getItem(BROADCAST_CACHE_KEY);
    if (!raw) return DEFAULT_GLOBAL_BROADCAST_BANNER;
    return normalizeBroadcastConfig(JSON.parse(raw));
  } catch {
    return DEFAULT_GLOBAL_BROADCAST_BANNER;
  }
}

function writeCachedGlobalBroadcastBanner(cfg: GlobalBroadcastBannerConfig): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(BROADCAST_CACHE_KEY, JSON.stringify(cfg));
    window.dispatchEvent(new CustomEvent(BROADCAST_EVENT, { detail: cfg }));
  } catch {
    // ignore storage errors
  }
}

export function readCachedMembershipPlans(): MembershipPlansDocument {
  if (typeof window === 'undefined') return DEFAULT_MEMBERSHIP_PLANS;
  try {
    const raw = localStorage.getItem(PLANS_CACHE_KEY);
    if (!raw) return DEFAULT_MEMBERSHIP_PLANS;
    return normalizePlansConfig(JSON.parse(raw));
  } catch {
    return DEFAULT_MEMBERSHIP_PLANS;
  }
}

function writeCachedMembershipPlans(cfg: MembershipPlansDocument): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(PLANS_CACHE_KEY, JSON.stringify(cfg));
    window.dispatchEvent(new CustomEvent(PLANS_EVENT, { detail: cfg }));
  } catch {
    // ignore storage errors
  }
}

export async function saveGlobalBroadcastBanner(
  next: Partial<GlobalBroadcastBannerConfig>
): Promise<GlobalBroadcastBannerConfig> {
  if (!auth.currentUser || !isCurrentUserVerifiedAdmin(auth.currentUser)) {
    throw new Error(`Unauthorized: Active sign-in as ${VERIFIED_OWNER_EMAIL} is required.`);
  }
  const current = readCachedGlobalBroadcastBanner();
  const payload = normalizeBroadcastConfig({
    ...current,
    ...next,
    updatedAt: Date.now(),
    updatedBy: auth.currentUser.email || VERIFIED_OWNER_EMAIL,
  });
  const path = 'app_settings/global_broadcast';
  try {
    await setDoc(doc(db, 'app_settings', 'global_broadcast'), payload, { merge: true });
    writeCachedGlobalBroadcastBanner(payload);
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function saveMembershipPlansConfig(
  next: Partial<MembershipPlansDocument>
): Promise<MembershipPlansDocument> {
  if (!auth.currentUser || !isCurrentUserVerifiedAdmin(auth.currentUser)) {
    throw new Error(`Unauthorized: Active sign-in as ${VERIFIED_OWNER_EMAIL} is required.`);
  }
  const current = readCachedMembershipPlans();
  const payload = normalizePlansConfig({
    ...current,
    ...next,
    updatedAt: Date.now(),
    updatedBy: auth.currentUser.email || VERIFIED_OWNER_EMAIL,
  });
  const path = 'app_settings/membership_plans';
  try {
    await setDoc(doc(db, 'app_settings', 'membership_plans'), payload, { merge: true });
    writeCachedMembershipPlans(payload);
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function setAccountMembershipTier(
  targetId: string,
  tier: MembershipTier,
  isGuest: boolean = false
): Promise<MembershipTier> {
  const cleanId = String(targetId || '').trim();
  if (!cleanId) {
    throw new Error('Invalid user identifier.');
  }
  if (!auth.currentUser || !isCurrentUserVerifiedAdmin(auth.currentUser)) {
    throw new Error(`Unauthorized: Active sign-in as ${VERIFIED_OWNER_EMAIL} is required.`);
  }
  const safeTier = normalizeMembershipTier(tier);
  const now = Date.now();
  const path = `users/${cleanId}`;
  try {
    await setDoc(
      doc(db, 'users', cleanId),
      {
        uid: cleanId,
        ...(isGuest ? { isGuest: true } : {}),
        membershipTier: safeTier,
        membershipUpdatedAt: now,
        membershipUpdatedBy: auth.currentUser.email || VERIFIED_OWNER_EMAIL,
      },
      { merge: true }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }

  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(
        new CustomEvent(MEMBERSHIP_UPDATED_EVENT, {
          detail: { id: cleanId, tier: safeTier, isGuest, updatedAt: now },
        })
      );
    } catch {
      // ignore
    }
  }
  return safeTier;
}

export function useGlobalBroadcastBanner(): GlobalBroadcastBannerConfig {
  const [config, setConfig] = useState<GlobalBroadcastBannerConfig>(() =>
    readCachedGlobalBroadcastBanner()
  );

  useEffect(() => {
    let active = true;
    const onLocal = (e: Event) => {
      const detail = (e as CustomEvent<GlobalBroadcastBannerConfig>).detail;
      if (active && detail) setConfig(normalizeBroadcastConfig(detail));
    };
    window.addEventListener(BROADCAST_EVENT, onLocal);

    let unsub = () => {};
    try {
      unsub = onSnapshot(
        doc(db, 'app_settings', 'global_broadcast'),
        (snap) => {
          if (!active) return;
          if (!snap.exists()) return;
          const normalized = normalizeBroadcastConfig(snap.data());
          writeCachedGlobalBroadcastBanner(normalized);
          setConfig(normalized);
        },
        () => {
          // Graceful fallback to cached state
        }
      );
    } catch {
      // ignore offline snapshot error
    }

    return () => {
      active = false;
      window.removeEventListener(BROADCAST_EVENT, onLocal);
      unsub();
    };
  }, []);

  return config;
}

export function useMembershipPlansConfig(): MembershipPlansDocument {
  const [plans, setPlans] = useState<MembershipPlansDocument>(() =>
    readCachedMembershipPlans()
  );

  useEffect(() => {
    let active = true;
    const onLocal = (e: Event) => {
      const detail = (e as CustomEvent<MembershipPlansDocument>).detail;
      if (active && detail) setPlans(normalizePlansConfig(detail));
    };
    window.addEventListener(PLANS_EVENT, onLocal);

    let unsub = () => {};
    try {
      unsub = onSnapshot(
        doc(db, 'app_settings', 'membership_plans'),
        (snap) => {
          if (!active) return;
          if (!snap.exists()) return;
          const normalized = normalizePlansConfig(snap.data());
          writeCachedMembershipPlans(normalized);
          setPlans(normalized);
        },
        () => {
          // Graceful fallback to defaults/cache
        }
      );
    } catch {
      // ignore
    }

    return () => {
      active = false;
      window.removeEventListener(PLANS_EVENT, onLocal);
      unsub();
    };
  }, []);

  return plans;
}
