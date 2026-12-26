// Zero-latency iPhone ProMotion tactile press feedback & scroll-pause compositor helper.
// Uses passive capture DOM attributes (data-ios-pressed / data-scrolling) so taps react on
// Frame 1 even inside horizontal/vertical scroll containers without triggering React re-renders.

const INTERACTIVE_SELECTOR = [
  'button',
  '[role="button"]',
  '[role="tab"]',
  'a[href]',
  '.ios-spring-press',
  '.ios-glass-card',
  '.ios-button',
  '.iphone-glass-btn',
  '.iphone-glass-btn-red',
  '.iphone-glass-btn-danger',
  '.iphone-glass-btn-emerald',
  '.iphone-glass-btn-purple',
  '.iphone-glass-btn-cyan',
  '.iphone-glass-btn-amber',
  '.iphone-glass-icon',
  '.iphone-glass-category-card',
  '.iphone-glass-category-active',
  '.iphone-glass-channel-card',
  '.ott-more-row',
  '.ott-more-row-admin',
  '.ott-more-row-danger',
  '.cms-smooth-card',
  '.cms-smooth-btn',
  '.cv-card',
].join(',');

const EXCLUDED_SELECTOR = [
  ':disabled',
  '[aria-disabled="true"]',
  '.hero-3d-card-slot',
  '.anivora-art-toggle',
  '.detail-triptych-center',
  '[data-no-spring="true"]',
  '[data-tv-focused="true"]',
].join(',');

let initialized = false;

export function initTactileTouchFeedback(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined' || initialized) {
    return () => {};
  }
  initialized = true;

  // Tag low-end mobile hardware so CSS can apply lighter semi-transparent frosted glass fallbacks
  try {
    const navAny = navigator as Navigator & { deviceMemory?: number };
    const cores = typeof navAny.hardwareConcurrency === 'number' ? navAny.hardwareConcurrency : 8;
    const memGb = typeof navAny.deviceMemory === 'number' ? navAny.deviceMemory : 8;
    const isCoarseMobile =
      window.matchMedia?.('(max-width: 767px), (pointer: coarse)')?.matches ?? false;
    const prefersReducedMotion =
      window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;
    if (prefersReducedMotion || (isCoarseMobile && (cores <= 4 || memGb <= 4))) {
      document.documentElement.dataset.lowEnd = 'true';
    }
  } catch {
    // ignore hardware probe errors
  }

  let activeEl: HTMLElement | null = null;
  let activePointerId: number | null = null;
  let startX = 0;
  let startY = 0;
  let scrollIdleTimer: number | null = null;
  let isScrollingFlag = false;

  let pressTimer: number | null = null;

  const clearPressed = () => {
    if (pressTimer !== null) {
      window.clearTimeout(pressTimer);
      pressTimer = null;
    }
    if (activeEl) {
      delete activeEl.dataset.iosPressed;
      activeEl = null;
    }
    activePointerId = null;
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const rawTarget = e.target as Element | null;
    if (!rawTarget || typeof rawTarget.closest !== 'function') return;

    const candidate = rawTarget.closest(INTERACTIVE_SELECTOR) as HTMLElement | null;
    if (!candidate || candidate.matches(EXCLUDED_SELECTOR)) return;

    if (activeEl && activeEl !== candidate) {
      delete activeEl.dataset.iosPressed;
    }

    activeEl = candidate;
    activePointerId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    // Like iOS: wait a moment so cards don't shrink when the finger is only starting a scroll
    if (pressTimer !== null) window.clearTimeout(pressTimer);
    pressTimer = window.setTimeout(() => {
      pressTimer = null;
      candidate.dataset.iosPressed = 'true';
    }, 70);
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!activeEl || activePointerId !== e.pointerId) return;
    if (Math.abs(e.clientX - startX) > 9 || Math.abs(e.clientY - startY) > 9) {
      clearPressed();
    }
  };

  const onPointerRelease = (e: PointerEvent) => {
    if (activePointerId !== e.pointerId) return;
    const el = activeEl;
    if (e.type === 'pointerup' && el) {
      // Light iPhone-style tick on tabs and switches
      if (el.matches('.anivora-nav-btn, [role="tab"], [role="switch"]')) {
        navigator.vibrate?.(8);
      }
      // A very quick tap still shows the press animation
      if (pressTimer !== null) {
        el.dataset.iosPressed = 'true';
        window.setTimeout(() => {
          if (activeEl !== el) delete el.dataset.iosPressed;
        }, 90);
        window.clearTimeout(pressTimer);
        pressTimer = null;
        activeEl = null;
        activePointerId = null;
        return;
      }
    }
    clearPressed();
  };

  const onScrollCapture = () => {
    if (activeEl) {
      clearPressed();
    }
    if (!isScrollingFlag) {
      isScrollingFlag = true;
      document.documentElement.dataset.scrolling = 'true';
    }
    if (scrollIdleTimer !== null) {
      window.clearTimeout(scrollIdleTimer);
    }
    scrollIdleTimer = window.setTimeout(() => {
      scrollIdleTimer = null;
      isScrollingFlag = false;
      delete document.documentElement.dataset.scrolling;
    }, 140);
  };

  document.addEventListener('pointerdown', onPointerDown, { passive: true, capture: true });
  document.addEventListener('pointermove', onPointerMove, { passive: true, capture: true });
  document.addEventListener('pointerup', onPointerRelease, { passive: true, capture: true });
  document.addEventListener('pointercancel', onPointerRelease, { passive: true, capture: true });
  window.addEventListener('scroll', onScrollCapture, { passive: true, capture: true });
  window.addEventListener('blur', clearPressed, { passive: true });

  return () => {
    clearPressed();
    if (scrollIdleTimer !== null) {
      window.clearTimeout(scrollIdleTimer);
      scrollIdleTimer = null;
    }
    delete document.documentElement.dataset.scrolling;
    delete document.documentElement.dataset.lowEnd;
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('pointermove', onPointerMove, true);
    document.removeEventListener('pointerup', onPointerRelease, true);
    document.removeEventListener('pointercancel', onPointerRelease, true);
    window.removeEventListener('scroll', onScrollCapture, true);
    window.removeEventListener('blur', clearPressed);
    initialized = false;
  };
}
