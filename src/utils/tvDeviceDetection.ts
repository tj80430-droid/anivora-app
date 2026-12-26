/**
 * Android TV, Google TV & Spatial TV Remote Detection Utility
 */

export function isAndroidTvEnvironment(): boolean {
  if (typeof window === 'undefined') return false;

  // 1. Native Android Bridge indicator
  try {
    const native = (window as unknown as { AniVoraNative?: { isAndroidTv?: () => boolean } }).AniVoraNative;
    if (typeof native?.isAndroidTv === 'function' && native.isAndroidTv()) {
      return true;
    }
  } catch {
    // ignore
  }

  // 2. Query param override for testing/debug (e.g. ?tv=1)
  try {
    if (typeof window.location !== 'undefined' && /[?&]tv=1\b/i.test(window.location.search)) {
      return true;
    }
  } catch {
    // ignore
  }

  // 3. User Agent TV signatures (Android TV, Google TV, Fire TV, Mi Box, etc.)
  try {
    const ua = navigator.userAgent || '';
    if (
      /Android TV|GoogleTV|Google TV|AFTT|AFTM|AFTB|AFT|SmartTV|HbbTV|BRAVIA|NetCast|Web0S|AppleTV|Roku|Viera|POV_TV|MiTV|BOX/i.test(
        ua
      )
    ) {
      return true;
    }
  } catch {
    // ignore
  }

  return false;
}

export function isWidescreenTvLayout(): boolean {
  if (typeof window === 'undefined') return false;
  if (isAndroidTvEnvironment()) return true;
  return window.innerWidth >= 1024;
}
