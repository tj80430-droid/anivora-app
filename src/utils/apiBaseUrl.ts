import { Capacitor } from '@capacitor/core';

/**
 * Optional deployed AniVora backend origin configured explicitly via VITE_API_BASE_URL
 * (used when running inside the standalone Android Capacitor APK if set).
 */
const DEFAULT_DEPLOYED_API_ORIGIN = '';

export function isNativeCapacitorApk(): boolean {
  try {
    if (Capacitor.isNativePlatform()) return true;
  } catch {
    // ignore
  }
  if (typeof window === 'undefined') return false;
  const proto = String(window.location?.protocol || '').toLowerCase();
  const host = String(window.location?.hostname || '').toLowerCase();
  if (proto === 'capacitor:' || proto === 'ionic:') return true;
  if (
    host === 'localhost' &&
    typeof navigator !== 'undefined' &&
    /android/i.test(navigator.userAgent || '') &&
    !window.location?.port
  ) {
    return true;
  }
  return false;
}

export function getBackendApiOrigin(): string {
  const configured = String(
    (import.meta as any)?.env?.VITE_API_BASE_URL || ''
  )
    .trim()
    .replace(/\/+$/, '');

  if (isNativeCapacitorApk()) {
    return configured || DEFAULT_DEPLOYED_API_ORIGIN;
  }

  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin.replace(/\/+$/, '');
  }
  return configured || DEFAULT_DEPLOYED_API_ORIGIN;
}

/**
 * Resolves a relative `/api/...` route (or a stale `https://localhost/api/...` URL)
 * to the right backend origin when configured via VITE_API_BASE_URL.
 */
export function resolveBackendApiUrl(pathOrUrl: string): string {
  const trimmed = String(pathOrUrl || '').trim();
  if (!trimmed) return '';

  // Relative /api/... path
  if (trimmed.startsWith('/api/')) {
    if (isNativeCapacitorApk()) {
      const origin = getBackendApiOrigin();
      return origin ? `${origin}${trimmed}` : trimmed;
    }
    return trimmed;
  }

  // Absolute URL pointing to localhost/capacitor /api/... -> rewrite on native APK if configured
  if (/^(?:https?|capacitor):\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\/api\//i.test(trimmed)) {
    const idx = trimmed.indexOf('/api/');
    const pathAndQuery = trimmed.slice(idx);
    if (isNativeCapacitorApk()) {
      const origin = getBackendApiOrigin();
      return origin ? `${origin}${pathAndQuery}` : pathAndQuery;
    }
    return pathAndQuery;
  }

  return trimmed;
}

/**
 * Returns true if the URL points back to the app's own local/Capacitor origin
 * (e.g. `https://localhost/...`, `capacitor://localhost/...`, relative `/...`).
 * Used as a hard safety guard so `<iframe src>` in VideoPlayer can NEVER load
 * AniVora's own SPA (`index.html` -> Splash -> Home) inside the video stage.
 */
export function isSameOriginAppUrl(rawUrl?: string | null): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();

  // Relative paths always resolve against the app's own origin
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return true;
  }

  if (
    lower.startsWith('capacitor://') ||
    lower.startsWith('ionic://') ||
    lower.startsWith('file://')
  ) {
    return true;
  }

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0') {
      return true;
    }
    // Block AniVora's own deployed cloud app origins from ever loading inside an iframe
    if (/^ais-(?:pre|dev)-[a-z0-9-]+\..*\.run\.app$/i.test(host) || /^ais-(?:pre|dev)-[a-z0-9-]+\.run\.app$/i.test(host)) {
      return true;
    }
    try {
      const configuredOrigin = getBackendApiOrigin();
      if (configuredOrigin) {
        const configuredHost = new URL(configuredOrigin).hostname.toLowerCase();
        if (host === configuredHost) return true;
      }
    } catch {
      // ignore
    }
    if (typeof window !== 'undefined' && window.location?.origin) {
      const appOrigin = window.location.origin.toLowerCase();
      if (parsed.origin.toLowerCase() === appOrigin) {
        return true;
      }
    }
  } catch {
    // Non-URL strings are unsafe for iframe src
    return true;
  }

  return false;
}

/**
 * Verifies a fetch Response is genuinely JSON (not Capacitor's HTTP 200 HTML SPA fallback).
 */
export function isValidJsonResponse(res: Response | null | undefined): boolean {
  if (!res || !res.ok) return false;
  const ct = String(res.headers?.get('content-type') || '').toLowerCase();
  return ct.includes('application/json') || ct.includes('+json');
}
