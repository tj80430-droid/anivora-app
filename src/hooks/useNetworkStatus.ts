import { useEffect, useState, useSyncExternalStore } from 'react';

export type NetworkTier = 'fast' | 'slow' | 'offline';
export type EffectiveConnectionType = 'slow-2g' | '2g' | '3g' | '4g' | 'unknown';

export interface NetworkStatusSnapshot {
  isOnline: boolean;
  tier: NetworkTier;
  effectiveType: EffectiveConnectionType;
  saveData: boolean;
  downlinkMbps: number | null;
  rttMs: number | null;
  avgLoadMs: number;
  justReconnected: boolean;
  onlineEpoch: number;
}

interface NetworkInformationLike {
  effectiveType?: string;
  downlink?: number;
  rtt?: number;
  saveData?: boolean;
  addEventListener?: (type: string, listener: EventListenerOrEventListenerObject) => void;
  removeEventListener?: (type: string, listener: EventListenerOrEventListenerObject) => void;
}

type Listener = () => void;

const listeners = new Set<Listener>();
const reconnectListeners = new Set<() => void>();

let initialized = false;
let emaLoadMs = 320;
let consecutiveSlowOrFailed = 0;
let reconnectClearTimer: number | null = null;
let wasOffline = false;

function getNavigatorConnection(): NetworkInformationLike | null {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as Navigator & {
    connection?: NetworkInformationLike;
    mozConnection?: NetworkInformationLike;
    webkitConnection?: NetworkInformationLike;
  };
  return nav.connection || nav.mozConnection || nav.webkitConnection || null;
}

function normalizeEffectiveType(raw?: string): EffectiveConnectionType {
  if (raw === 'slow-2g' || raw === '2g' || raw === '3g' || raw === '4g') {
    return raw;
  }
  return 'unknown';
}

function computeTier(
  isOnline: boolean,
  effectiveType: EffectiveConnectionType,
  saveData: boolean,
  downlinkMbps: number | null,
  rttMs: number | null,
  avgLoadMs: number,
  slowStreak: number
): NetworkTier {
  if (!isOnline) return 'offline';
  if (
    saveData ||
    effectiveType === 'slow-2g' ||
    effectiveType === '2g' ||
    effectiveType === '3g'
  ) {
    return 'slow';
  }
  if (rttMs !== null && rttMs >= 450) return 'slow';
  if (downlinkMbps !== null && downlinkMbps > 0 && downlinkMbps < 1.6) return 'slow';
  if (avgLoadMs >= 1650 || slowStreak >= 3) return 'slow';
  return 'fast';
}

function buildSnapshot(overrides?: Partial<Pick<NetworkStatusSnapshot, 'justReconnected' | 'onlineEpoch'>>): NetworkStatusSnapshot {
  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
  const conn = getNavigatorConnection();
  const effectiveType = normalizeEffectiveType(conn?.effectiveType);
  const saveData = Boolean(conn?.saveData);
  const downlinkMbps = typeof conn?.downlink === 'number' && Number.isFinite(conn.downlink) ? conn.downlink : null;
  const rttMs = typeof conn?.rtt === 'number' && Number.isFinite(conn.rtt) ? conn.rtt : null;
  const tier = computeTier(
    isOnline,
    effectiveType,
    saveData,
    downlinkMbps,
    rttMs,
    emaLoadMs,
    consecutiveSlowOrFailed
  );

  return {
    isOnline,
    tier,
    effectiveType,
    saveData,
    downlinkMbps,
    rttMs,
    avgLoadMs: Math.round(emaLoadMs),
    justReconnected: overrides?.justReconnected ?? currentSnapshot.justReconnected,
    onlineEpoch: overrides?.onlineEpoch ?? currentSnapshot.onlineEpoch,
  };
}

let currentSnapshot: NetworkStatusSnapshot = {
  isOnline: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  tier: typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'fast',
  effectiveType: 'unknown',
  saveData: false,
  downlinkMbps: null,
  rttMs: null,
  avgLoadMs: 320,
  justReconnected: false,
  onlineEpoch: 0,
};

function emitIfChanged(next: NetworkStatusSnapshot): void {
  if (
    next.isOnline === currentSnapshot.isOnline &&
    next.tier === currentSnapshot.tier &&
    next.effectiveType === currentSnapshot.effectiveType &&
    next.saveData === currentSnapshot.saveData &&
    next.justReconnected === currentSnapshot.justReconnected &&
    next.onlineEpoch === currentSnapshot.onlineEpoch
  ) {
    // Still keep avgLoadMs updated silently without forcing React re-renders
    currentSnapshot.avgLoadMs = next.avgLoadMs;
    currentSnapshot.downlinkMbps = next.downlinkMbps;
    currentSnapshot.rttMs = next.rttMs;
    return;
  }
  currentSnapshot = next;
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // isolate subscriber errors
    }
  });
}

function handleOnlineEvent(): void {
  if (typeof window === 'undefined') return;
  consecutiveSlowOrFailed = 0;
  emaLoadMs = Math.min(emaLoadMs, 600);

  const cameBackFromOffline = wasOffline || !currentSnapshot.isOnline;
  wasOffline = false;

  if (reconnectClearTimer !== null) {
    window.clearTimeout(reconnectClearTimer);
    reconnectClearTimer = null;
  }

  const nextEpoch = currentSnapshot.onlineEpoch + (cameBackFromOffline ? 1 : 0);
  emitIfChanged(
    buildSnapshot({
      justReconnected: cameBackFromOffline,
      onlineEpoch: nextEpoch,
    })
  );

  if (cameBackFromOffline) {
    reconnectListeners.forEach((cb) => {
      try {
        cb();
      } catch {
        // isolate callback errors
      }
    });
    reconnectClearTimer = window.setTimeout(() => {
      reconnectClearTimer = null;
      emitIfChanged(buildSnapshot({ justReconnected: false }));
    }, 2400);
  }
}

function handleOfflineEvent(): void {
  wasOffline = true;
  if (reconnectClearTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(reconnectClearTimer);
    reconnectClearTimer = null;
  }
  emitIfChanged(buildSnapshot({ justReconnected: false }));
}

function handleConnectionChange(): void {
  emitIfChanged(buildSnapshot());
}

function ensureInitialized(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;
  wasOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  currentSnapshot = buildSnapshot({ justReconnected: false, onlineEpoch: 0 });

  window.addEventListener('online', handleOnlineEvent, { passive: true });
  window.addEventListener('offline', handleOfflineEvent, { passive: true });

  const conn = getNavigatorConnection();
  if (conn && typeof conn.addEventListener === 'function') {
    conn.addEventListener('change', handleConnectionChange);
  }
}

export function getNetworkSnapshot(): NetworkStatusSnapshot {
  ensureInitialized();
  return currentSnapshot;
}

/**
 * Passively feeds real image/API load duration samples into the network tier detector.
 * Zero extra network requests; smoothly adapts even on browsers without navigator.connection.
 */
export function reportNetworkSample(durationMs: number, ok: boolean): void {
  ensureInitialized();
  if (!currentSnapshot.isOnline) return;
  if (!Number.isFinite(durationMs) || durationMs < 0) return;

  const clamped = Math.min(12000, Math.max(20, durationMs));
  if (ok) {
    // Exponential moving average reacts smoothly without flapping on a single outlier
    emaLoadMs = emaLoadMs * 0.72 + clamped * 0.28;
    if (clamped < 950) {
      consecutiveSlowOrFailed = 0;
    } else if (clamped >= 2200) {
      consecutiveSlowOrFailed = Math.min(5, consecutiveSlowOrFailed + 1);
    }
  } else {
    emaLoadMs = Math.min(6000, emaLoadMs * 0.7 + Math.max(clamped, 2400) * 0.3);
    consecutiveSlowOrFailed = Math.min(5, consecutiveSlowOrFailed + 1);
  }

  emitIfChanged(buildSnapshot());
}

/**
 * Safe AbortController-backed connectivity probe used strictly on explicit user Retry actions.
 */
export async function probeConnectivity(timeoutMs = 3500): Promise<boolean> {
  ensureInitialized();
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    emitIfChanged(buildSnapshot({ justReconnected: false }));
    return false;
  }
  if (typeof fetch === 'undefined') {
    return true;
  }

  const controller = new AbortController();
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${window.location.origin}/manifest.json?ping=${Date.now()}`, {
      method: 'HEAD',
      cache: 'no-store',
      signal: controller.signal,
    });
    const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt;
    reportNetworkSample(elapsed, res.ok);
    if (wasOffline || !currentSnapshot.isOnline) {
      handleOnlineEvent();
    } else {
      emitIfChanged(buildSnapshot({ onlineEpoch: currentSnapshot.onlineEpoch + 1 }));
    }
    return true;
  } catch {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      handleOfflineEvent();
      return false;
    }
    // In Capacitor/offline-first contexts, fallback to navigator.onLine
    const stillOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
    if (stillOnline) {
      reportNetworkSample(timeoutMs, false);
      emitIfChanged(buildSnapshot({ onlineEpoch: currentSnapshot.onlineEpoch + 1 }));
    } else {
      handleOfflineEvent();
    }
    return stillOnline;
  } finally {
    window.clearTimeout(timer);
  }
}

export function subscribeNetworkReconnect(callback: () => void): () => void {
  ensureInitialized();
  reconnectListeners.add(callback);
  return () => {
    reconnectListeners.delete(callback);
  };
}

function subscribeStore(listener: Listener): () => void {
  ensureInitialized();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * React hook returning live network tier ('fast' | 'slow' | 'offline') and connection flags.
 * Re-renders only when the effective tier/online state changes.
 */
export function useNetworkStatus(): NetworkStatusSnapshot {
  return useSyncExternalStore(subscribeStore, getNetworkSnapshot, getNetworkSnapshot);
}

/**
 * Network-adaptive loading visibility delay:
 * - Fast networks wait ~180ms so instant loads never flash jarring loaders.
 * - Slow networks surface frosted feedback immediately (0ms).
 */
export function useAdaptiveLoadingVisible(
  isLoading: boolean,
  tier: NetworkTier,
  fastDelayMs = 180
): boolean {
  const [visible, setVisible] = useState<boolean>(() => isLoading && tier !== 'fast');

  useEffect(() => {
    if (!isLoading) {
      setVisible(false);
      return;
    }
    if (tier !== 'fast') {
      setVisible(true);
      return;
    }
    const timer = window.setTimeout(() => {
      setVisible(true);
    }, fastDelayMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [isLoading, tier, fastDelayMs]);

  return visible;
}
