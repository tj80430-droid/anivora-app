/**
 * AniVora Android TV & Google TV Spatial Navigation Engine
 * Seamlessly supports TV Remote D-Pad (Up, Down, Left, Right), OK/Select/Enter, and Back
 * while remaining 100% invisible on mobile touch devices until a D-Pad or TV platform is detected.
 */

export function isAndroidTvDevice(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isTvUa =
    /android tv|googletv|aftb|aftt|aftm|afts|aftk|bravia|smart-tv|smarttv|crkey|webos|tizen|viera|netcast|tv/i.test(
      ua
    );
  const hasNoTouchLargeScreen =
    window.innerWidth >= 1024 &&
    window.innerHeight >= 540 &&
    !('ontouchstart' in window) &&
    navigator.maxTouchPoints === 0;
  return isTvUa || hasNoTouchLargeScreen;
}

const FOCUSABLE_SELECTOR = [
  'button:not([disabled]):not([aria-hidden="true"]):not([tabindex="-1"])',
  'a[href]:not([aria-hidden="true"]):not([tabindex="-1"])',
  'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  '[role="button"]:not([aria-disabled="true"]):not([aria-hidden="true"]):not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"]):not([aria-hidden="true"])',
].join(', ');

function isElementVisibleAndFocusable(el: HTMLElement): boolean {
  if (!el || !el.isConnected) return false;
  if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') return false;
  // Never focus anything inside hidden tabs, closed modals, or aria-hidden containers
  if (el.closest('[aria-hidden="true"], .hidden, [hidden]')) return false;

  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none') {
    return false;
  }
  if (parseFloat(style.opacity || '1') === 0) return false;

  const rect = el.getBoundingClientRect();
  if (rect.width < 6 || rect.height < 6) return false;
  if (rect.bottom < -3000 || rect.top > window.innerHeight + 3000) return false;
  return true;
}

/**
 * If a modal dialog (`[role="dialog"]` / `[aria-modal="true"]`) is currently open,
 * scope D-pad navigation strictly to the topmost active dialog so focus never escapes behind it.
 */
function getActiveNavigationRoot(): ParentNode {
  const dialogs = Array.from(
    document.querySelectorAll<HTMLElement>('[role="dialog"], [aria-modal="true"]')
  ).filter((d) => {
    if (!d.isConnected || d.closest('[aria-hidden="true"], .hidden, [hidden]')) return false;
    const style = window.getComputedStyle(d);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    const r = d.getBoundingClientRect();
    return r.width > 40 && r.height > 40;
  });
  if (dialogs.length > 0) {
    return dialogs[dialogs.length - 1];
  }
  return document;
}

function getAllFocusableCandidates(root?: ParentNode): HTMLElement[] {
  const scope = root || getActiveNavigationRoot();
  const nodes = Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return nodes.filter(isElementVisibleAndFocusable);
}

type Direction = 'up' | 'down' | 'left' | 'right';

function findNextSpatialTarget(
  current: HTMLElement,
  direction: Direction,
  candidates: HTMLElement[]
): HTMLElement | null {
  const curRect = current.getBoundingClientRect();
  const curCx = curRect.left + curRect.width / 2;
  const curCy = curRect.top + curRect.height / 2;

  let bestEl: HTMLElement | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (let i = 0; i < candidates.length; i++) {
    const el = candidates[i];
    if (el === current) continue;
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;

    const dx = cx - curCx;
    const dy = cy - curCy;

    let primaryDist = 0;
    let secondaryDist = 0;

    if (direction === 'right') {
      if (dx <= 4) continue;
      primaryDist = dx;
      secondaryDist = Math.abs(dy);
    } else if (direction === 'left') {
      if (dx >= -4) continue;
      primaryDist = -dx;
      secondaryDist = Math.abs(dy);
    } else if (direction === 'down') {
      if (dy <= 4) continue;
      primaryDist = dy;
      secondaryDist = Math.abs(dx);
    } else {
      if (dy >= -4) continue;
      primaryDist = -dy;
      secondaryDist = Math.abs(dx);
    }

    // Strongly prefer items aligned on the same row (for left/right) or same column (for up/down)
    const isHorizontal = direction === 'left' || direction === 'right';
    const overlapBonus = isHorizontal
      ? r.top < curRect.bottom && r.bottom > curRect.top
        ? 0.35
        : 2.8
      : r.left < curRect.right && r.right > curRect.left
        ? 0.45
        : 2.4;

    const score = primaryDist + secondaryDist * overlapBonus;
    if (score < bestScore) {
      bestScore = score;
      bestEl = el;
    }
  }

  return bestEl;
}

function resolveDpadDirection(e: KeyboardEvent): Direction | null {
  const key = e.key;
  const code = e.keyCode || e.which;
  if (key === 'ArrowUp' || key === 'DPadUp' || code === 19) return 'up';
  if (key === 'ArrowDown' || key === 'DPadDown' || code === 20) return 'down';
  if (key === 'ArrowLeft' || key === 'DPadLeft' || code === 21) return 'left';
  if (key === 'ArrowRight' || key === 'DPadRight' || code === 22) return 'right';
  return null;
}

function isDpadSelectEvent(e: KeyboardEvent): boolean {
  const key = e.key;
  const code = e.keyCode || e.which;
  return (
    key === 'Enter' ||
    key === 'Select' ||
    key === 'DPadCenter' ||
    key === 'NumpadEnter' ||
    code === 23 ||
    code === 66
  );
}

function isDpadBackEvent(e: KeyboardEvent): boolean {
  const key = e.key;
  const code = e.keyCode || e.which;
  return (
    key === 'Escape' ||
    key === 'GoBack' ||
    key === 'BrowserBack' ||
    key === 'Backspace' ||
    code === 4 ||
    code === 27
  );
}

export function initSpatialNavigation(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {};
  }

  let currentFocusedEl: HTMLElement | null = null;
  let tvModeActive = isAndroidTvDevice();

  const enableTvMode = () => {
    if (!tvModeActive) {
      tvModeActive = true;
    }
    if (!document.body.classList.contains('is-tv-mode')) {
      document.body.classList.add('is-tv-mode');
    }
  };

  const disableTvModeOnTouch = () => {
    if (document.body.classList.contains('is-tv-mode') && !isAndroidTvDevice()) {
      document.body.classList.remove('is-tv-mode');
    }
    if (currentFocusedEl) {
      currentFocusedEl.removeAttribute('data-tv-focused');
      currentFocusedEl = null;
    }
  };

  if (tvModeActive) {
    document.body.classList.add('is-tv-mode');
  }

  const applyFocus = (el: HTMLElement) => {
    if (currentFocusedEl && currentFocusedEl !== el) {
      currentFocusedEl.removeAttribute('data-tv-focused');
    }
    currentFocusedEl = el;
    el.setAttribute('data-tv-focused', 'true');
    try {
      el.focus({ preventScroll: true });
    } catch {
      el.focus();
    }
    try {
      el.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
        inline: 'center',
      });
    } catch {
      el.scrollIntoView(false);
    }
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    const active = document.activeElement as HTMLElement | null;
    const isTextInput =
      active &&
      (active.tagName === 'INPUT' ||
        active.tagName === 'TEXTAREA' ||
        active.isContentEditable);

    // 1. Back / Escape handling on TV Remote (never exits app unexpectedly)
    if (isDpadBackEvent(e)) {
      if (isTextInput && e.key === 'Backspace') {
        return; // Allow normal deleting inside search / login inputs
      }
      if (isTextInput && (e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack')) {
        active.blur();
        e.preventDefault();
        return;
      }
      const ds = document.documentElement.dataset;
      if (ds.anivoraCastModalOpen === 'true') {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('anivora-close-cast-modal'));
        return;
      }
      if (ds.anivoraNotifDrawerOpen === 'true') {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('anivora-close-notification-drawer'));
        return;
      }
      if (e.key === 'GoBack' || e.key === 'BrowserBack' || e.keyCode === 4) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('anivora-tv-back'));
      }
      return;
    }

    // 2. D-Pad Select / Center / OK button (Android TV keyCode 23 / 66 / Enter)
    if (isDpadSelectEvent(e)) {
      if (isTextInput) return;
      if (tvModeActive && currentFocusedEl && isElementVisibleAndFocusable(currentFocusedEl)) {
        const tag = currentFocusedEl.tagName;
        // Native buttons/links already fire click on Enter, only synthesize for DPadCenter/role="button"
        if (e.key === 'DPadCenter' || e.key === 'Select' || e.keyCode === 23 || (tag !== 'BUTTON' && tag !== 'A')) {
          e.preventDefault();
          currentFocusedEl.click();
        }
      }
      return;
    }

    // 3. D-Pad directional navigation
    const direction = resolveDpadDirection(e);
    if (!direction) return;

    // Inside text input: allow Left/Right cursor movement, let Up/Down escape the field cleanly
    if (isTextInput && (direction === 'left' || direction === 'right')) {
      return;
    }

    // Let active full-screen VideoPlayer own its own arrow seeking when player is open
    const ds = document.documentElement.dataset;
    if (
      (ds.anivoraPlayerOpen === 'true' || ds.anivoraLivePlayerOpen === 'true') &&
      ds.anivoraCastModalOpen !== 'true'
    ) {
      return;
    }

    enableTvMode();
    const root = getActiveNavigationRoot();
    const candidates = getAllFocusableCandidates(root);
    if (candidates.length === 0) return;

    const current =
      currentFocusedEl &&
      currentFocusedEl.isConnected &&
      (root === document || (root as HTMLElement).contains(currentFocusedEl)) &&
      isElementVisibleAndFocusable(currentFocusedEl)
        ? currentFocusedEl
        : active &&
            active !== document.body &&
            (root === document || (root as HTMLElement).contains(active)) &&
            isElementVisibleAndFocusable(active)
          ? active
          : null;

    if (!current) {
      e.preventDefault();
      applyFocus(candidates[0]);
      return;
    }

    const next = findNextSpatialTarget(current, direction, candidates);
    if (next) {
      e.preventDefault();
      if (isTextInput && active) {
        active.blur();
      }
      applyFocus(next);
    }
  };

  window.addEventListener('keydown', handleKeyDown, true);
  window.addEventListener('touchstart', disableTvModeOnTouch, { passive: true });

  return () => {
    window.removeEventListener('keydown', handleKeyDown, true);
    window.removeEventListener('touchstart', disableTvModeOnTouch);
    if (currentFocusedEl) {
      currentFocusedEl.removeAttribute('data-tv-focused');
      currentFocusedEl = null;
    }
  };
}

export const initSpatialTvNavigation = initSpatialNavigation;
