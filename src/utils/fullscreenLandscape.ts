/**
 * Android APK / WebView / TWA Fullscreen & Landscape Orientation Helper
 * Enters element fullscreen and locks device screen orientation to landscape when supported,
 * then unlocks orientation cleanly when exiting fullscreen.
 */

type AniVoraNativeFullscreenBridge = {
  setFullscreen?: (enabled: boolean) => void;
  isNativeFullscreen?: () => boolean;
};

function getNativeFullscreenBridge(): AniVoraNativeFullscreenBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { AniVoraNative?: AniVoraNativeFullscreenBridge }).AniVoraNative;
}

export function isFullscreenActive(): boolean {
  if (typeof document === 'undefined') return false;
  const nativeBridge = getNativeFullscreenBridge();
  try {
    if (nativeBridge && typeof nativeBridge.isNativeFullscreen === 'function' && nativeBridge.isNativeFullscreen()) {
      return true;
    }
  } catch {
    // ignore native bridge read error
  }
  const doc = document as Document & {
    webkitFullscreenElement?: Element | null;
    mozFullScreenElement?: Element | null;
    msFullscreenElement?: Element | null;
  };
  return Boolean(
    doc.fullscreenElement ||
      doc.webkitFullscreenElement ||
      doc.mozFullScreenElement ||
      doc.msFullscreenElement
  );
}

export async function lockLandscapeOrientation(): Promise<void> {
  if (typeof window === 'undefined' || typeof screen === 'undefined') return;
  try {
    const orientation = screen.orientation as
      | (ScreenOrientation & { lock?: (orientation: string) => Promise<void> })
      | undefined;
    if (orientation && typeof orientation.lock === 'function') {
      await orientation.lock('landscape');
      return;
    }
  } catch {
    // Orientation lock is only allowed in fullscreen or installed TWA/WebView on mobile devices
  }

  try {
    const legacyScreen = screen as Screen & {
      lockOrientation?: (orientation: string) => boolean;
      webkitLockOrientation?: (orientation: string) => boolean;
      mozLockOrientation?: (orientation: string) => boolean;
    };
    if (typeof legacyScreen.lockOrientation === 'function') {
      legacyScreen.lockOrientation('landscape');
    } else if (typeof legacyScreen.webkitLockOrientation === 'function') {
      legacyScreen.webkitLockOrientation('landscape');
    } else if (typeof legacyScreen.mozLockOrientation === 'function') {
      legacyScreen.mozLockOrientation('landscape');
    }
  } catch {
    // Ignore unsupported orientation lock errors on desktop browsers
  }
}

export function unlockOrientation(): void {
  if (typeof window === 'undefined' || typeof screen === 'undefined') return;
  try {
    const orientation = screen.orientation as
      | (ScreenOrientation & { unlock?: () => void })
      | undefined;
    if (orientation && typeof orientation.unlock === 'function') {
      orientation.unlock();
      return;
    }
  } catch {
    // Ignore unlock errors
  }

  try {
    const legacyScreen = screen as Screen & {
      unlockOrientation?: () => boolean;
      webkitUnlockOrientation?: () => boolean;
      mozUnlockOrientation?: () => boolean;
    };
    if (typeof legacyScreen.unlockOrientation === 'function') {
      legacyScreen.unlockOrientation();
    } else if (typeof legacyScreen.webkitUnlockOrientation === 'function') {
      legacyScreen.webkitUnlockOrientation();
    } else if (typeof legacyScreen.mozUnlockOrientation === 'function') {
      legacyScreen.mozUnlockOrientation();
    }
  } catch {
    // Ignore
  }
}

export async function enterFullscreenWithLandscape(target?: HTMLElement | null): Promise<void> {
  if (typeof document === 'undefined') return;

  // Trigger Android APK immersive sticky fullscreen + sensor landscape immediately when inside APK
  try {
    getNativeFullscreenBridge()?.setFullscreen?.(true);
  } catch {
    // Non-fatal on web browsers
  }

  const el = (target || document.documentElement) as HTMLElement & {
    webkitRequestFullscreen?: () => Promise<void> | void;
    mozRequestFullScreen?: () => Promise<void> | void;
    msRequestFullscreen?: () => Promise<void> | void;
  };

  try {
    if (typeof el.requestFullscreen === 'function') {
      await el.requestFullscreen();
    } else if (typeof el.webkitRequestFullscreen === 'function') {
      await el.webkitRequestFullscreen();
    } else if (typeof el.mozRequestFullScreen === 'function') {
      await el.mozRequestFullScreen();
    } else if (typeof el.msRequestFullscreen === 'function') {
      await el.msRequestFullscreen();
    }
  } catch {
    // Fallback gracefully in environments blocking programmatic fullscreen
  }

  await lockLandscapeOrientation();
}

export async function exitFullscreenAndUnlock(): Promise<void> {
  if (typeof document === 'undefined') return;

  // Always restore Android APK system bars + natural orientation so app never locks
  try {
    getNativeFullscreenBridge()?.setFullscreen?.(false);
  } catch {
    // Non-fatal on web browsers
  }

  const doc = document as Document & {
    webkitFullscreenElement?: Element | null;
    mozFullScreenElement?: Element | null;
    msFullscreenElement?: Element | null;
    webkitExitFullscreen?: () => Promise<void> | void;
    mozCancelFullScreen?: () => Promise<void> | void;
    msExitFullscreen?: () => Promise<void> | void;
  };

  try {
    if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
      await document.exitFullscreen();
    } else if (doc.webkitFullscreenElement && typeof doc.webkitExitFullscreen === 'function') {
      await doc.webkitExitFullscreen();
    } else if (doc.mozFullScreenElement && typeof doc.mozCancelFullScreen === 'function') {
      await doc.mozCancelFullScreen();
    } else if (doc.msFullscreenElement && typeof doc.msExitFullscreen === 'function') {
      await doc.msExitFullscreen();
    }
  } catch {
    // Ignore exit errors
  }

  unlockOrientation();
}

export async function toggleFullscreenWithLandscape(target?: HTMLElement | null): Promise<boolean> {
  if (isFullscreenActive()) {
    await exitFullscreenAndUnlock();
    return false;
  }
  await enterFullscreenWithLandscape(target);
  return true;
}
