import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n/I18nContext';
import type { UserProfile } from '../types';
import {
  getCharacterAvatarUrl,
  inferCharacterAvatarId,
  isDefaultAnivoraAvatarUrl,
  isHighResAnimePortraitUrl,
  resolveEffectiveAccountAvatar,
  useCharacterAvatars,
} from '../utils/avatar';

export type TabType = 'home' | 'search' | 'hub' | 'watchlist' | 'profile';

interface BottomNavProps {
  currentTab: TabType;
  onTabChange: (tab: TabType) => void;
  userProfile?: UserProfile | null;
  userId?: string | null;
}

interface NavIconProps {
  className?: string;
  active?: boolean;
}

/**
 * Native iOS SF Symbol: house / house.fill
 * Optically balanced 24x24 grid with evenodd doorway cutout when filled.
 */
const SfHomeIcon: React.FC<NavIconProps> = ({
  className = 'w-[21px] h-[21px]',
  active = false,
}) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    shapeRendering="geometricPrecision"
    aria-hidden="true"
  >
    {active ? (
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M11.18 3.68C11.65 3.28 12.35 3.28 12.82 3.68L20.42 10.14C20.89 10.54 20.95 11.24 20.55 11.71C20.22 12.1 19.67 12.19 19.24 11.96V18.4C19.24 19.73 18.17 20.8 16.84 20.8H7.16C5.83 20.8 4.76 19.73 4.76 18.4V11.96C4.33 12.19 3.78 12.1 3.45 11.71C3.05 11.24 3.11 10.54 3.58 10.14L11.18 3.68ZM9.9 19.25H14.1V14.7C14.1 13.87 13.43 13.2 12.6 13.2H11.4C10.57 13.2 9.9 13.87 9.9 14.7V19.25Z"
        fill="currentColor"
      />
    ) : (
      <>
        <path
          d="M3.5 10.65L11.2 4.1C11.66 3.7 12.34 3.7 12.8 4.1L20.5 10.65"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M5.65 9.15V18.2C5.65 19.36 6.59 20.3 7.75 20.3H16.25C17.41 20.3 18.35 19.36 18.35 18.2V9.15"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M9.95 20.3V14.75C9.95 13.98 10.58 13.35 11.35 13.35H12.65C13.42 13.35 14.05 13.98 14.05 14.75V20.3"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </>
    )}
  </svg>
);

/**
 * Native iOS SF Symbol: magnifyingglass (medium outline -> semibold active lens)
 */
const SfSearchIcon: React.FC<NavIconProps> = ({
  className = 'w-[21px] h-[21px]',
  active = false,
}) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    shapeRendering="geometricPrecision"
    aria-hidden="true"
  >
    <circle
      cx="10.7"
      cy="10.7"
      r="6.55"
      stroke="currentColor"
      strokeWidth={active ? 2.3 : 1.8}
      fill={active ? 'rgba(255, 255, 255, 0.22)' : 'none'}
    />
    <path
      d="M15.6 15.6L20.1 20.1"
      stroke="currentColor"
      strokeWidth={active ? 2.45 : 1.9}
      strokeLinecap="round"
    />
  </svg>
);

/**
 * Native iOS SF Symbol: play.tv / play.tv.fill
 * Crisp widescreen display with centered play triangle and minimal stand.
 */
const SfLiveTvIcon: React.FC<NavIconProps> = ({
  className = 'w-[21px] h-[21px]',
  active = false,
}) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    shapeRendering="geometricPrecision"
    aria-hidden="true"
  >
    {active ? (
      <>
        <path
          fillRule="evenodd"
          clipRule="evenodd"
          d="M5.9 4.55H18.1C19.81 4.55 21.2 5.94 21.2 7.65V14.35C21.2 16.06 19.81 17.45 18.1 17.45H5.9C4.19 17.45 2.8 16.06 2.8 14.35V7.65C2.8 5.94 4.19 4.55 5.9 4.55ZM10.1 8.65V13.35C10.1 13.72 10.5 13.95 10.82 13.76L14.88 11.41C15.2 11.22 15.2 10.78 14.88 10.59L10.82 8.24C10.5 8.05 10.1 8.28 10.1 8.65Z"
          fill="currentColor"
        />
        <path
          d="M8.35 20.1H15.65"
          stroke="currentColor"
          strokeWidth={2.05}
          strokeLinecap="round"
        />
      </>
    ) : (
      <>
        <rect
          x="3.1"
          y="4.85"
          width="17.8"
          height="12.2"
          rx="3"
          stroke="currentColor"
          strokeWidth={1.8}
        />
        <path
          d="M10.35 8.65L14.8 10.95L10.35 13.25V8.65Z"
          fill="currentColor"
          stroke="currentColor"
          strokeWidth={0.95}
          strokeLinejoin="round"
        />
        <path
          d="M8.5 19.95H15.5"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinecap="round"
        />
      </>
    )}
  </svg>
);

/**
 * Native iOS SF Symbol: clock / clock.fill
 * Crisp circular dial with balanced 12-to-4 hands (cut out cleanly via mask/evenodd when filled).
 */
const SfHistoryIcon: React.FC<NavIconProps> = ({
  className = 'w-[21px] h-[21px]',
  active = false,
}) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    shapeRendering="geometricPrecision"
    aria-hidden="true"
  >
    {active ? (
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12 3.25C7.17 3.25 3.25 7.17 3.25 12C3.25 16.83 7.17 20.75 12 20.75C16.83 20.75 20.75 16.83 20.75 12C20.75 7.17 16.83 3.25 12 3.25ZM12.9 7.65C12.9 7.15 12.5 6.75 12 6.75C11.5 6.75 11.1 7.15 11.1 7.65V12.2C11.1 12.53 11.28 12.83 11.56 12.99L14.96 14.89C15.39 15.13 15.94 14.98 16.18 14.54C16.42 14.11 16.27 13.56 15.84 13.32L12.9 11.67V7.65Z"
        fill="currentColor"
      />
    ) : (
      <>
        <circle
          cx="12"
          cy="12"
          r="8.2"
          stroke="currentColor"
          strokeWidth={1.8}
        />
        <path
          d="M12 7.6V12.15L15.15 13.95"
          stroke="currentColor"
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </>
    )}
  </svg>
);

/**
 * Native iOS SF Symbol: square.grid.2x2 / square.grid.2x2.fill
 * Four optically balanced rounded squircles matching the 21px optical box of all sibling icons.
 */
const SfMoreIcon: React.FC<NavIconProps> = ({
  className = 'w-[21px] h-[21px]',
  active = false,
}) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    shapeRendering="geometricPrecision"
    aria-hidden="true"
  >
    {active ? (
      <>
        <rect x="3.85" y="3.85" width="7.25" height="7.25" rx="2.2" fill="currentColor" />
        <rect x="12.9" y="3.85" width="7.25" height="7.25" rx="2.2" fill="currentColor" />
        <rect x="3.85" y="12.9" width="7.25" height="7.25" rx="2.2" fill="currentColor" />
        <rect x="12.9" y="12.9" width="7.25" height="7.25" rx="2.2" fill="currentColor" />
      </>
    ) : (
      <>
        <rect
          x="4.15"
          y="4.15"
          width="6.75"
          height="6.75"
          rx="2.05"
          stroke="currentColor"
          strokeWidth={1.8}
        />
        <rect
          x="13.1"
          y="4.15"
          width="6.75"
          height="6.75"
          rx="2.05"
          stroke="currentColor"
          strokeWidth={1.8}
        />
        <rect
          x="4.15"
          y="13.1"
          width="6.75"
          height="6.75"
          rx="2.05"
          stroke="currentColor"
          strokeWidth={1.8}
        />
        <rect
          x="13.1"
          y="13.1"
          width="6.75"
          height="6.75"
          rx="2.05"
          stroke="currentColor"
          strokeWidth={1.8}
        />
      </>
    )}
  </svg>
);

export const BottomNav: React.FC<BottomNavProps> = React.memo(({
  currentTab,
  onTabChange,
  userProfile = null,
  userId = null,
}) => {
  const { t, language } = useI18n();
  // Synchronous optimistic active tab state so the sliding glass pill responds in 0ms on pointer contact
  const [instantTab, setInstantTab] = useState<TabType>(currentTab);
  const lastPointerTriggerRef = useRef<{ tab: TabType; at: number } | null>(null);
  const [avatarTick, setAvatarTick] = useState(0);
  const [avatarLoadFailed, setAvatarLoadFailed] = useState(false);
  const hydratedAvatarUrls = useCharacterAvatars(true);

  useEffect(() => {
    setInstantTab(currentTab);
  }, [currentTab]);

  useEffect(() => {
    const onAvatarUpdated = () => setAvatarTick((prev) => prev + 1);
    window.addEventListener('anivora-profile-avatar-updated', onAvatarUpdated);
    return () => window.removeEventListener('anivora-profile-avatar-updated', onAvatarUpdated);
  }, []);

  void avatarTick;

  const moreAvatarUrl = useMemo(() => {
    const effectiveUid = userId || userProfile?.uid || null;
    const effectiveEmail = userProfile?.email || null;
    const resolved = resolveEffectiveAccountAvatar({
      uid: effectiveUid,
      email: effectiveEmail,
      localAvatar: userProfile?.avatar,
      localAvatarUrl: userProfile?.avatarUrl,
      localAvatarId: userProfile?.avatarId,
    });
    const charId = inferCharacterAvatarId(resolved.avatarId, resolved.avatarUrl);
    if (charId === 'default') return '';
    const canonical = charId ? getCharacterAvatarUrl(charId, hydratedAvatarUrls) : '';
    const candidate =
      canonical && isHighResAnimePortraitUrl(canonical)
        ? canonical
        : resolved.avatarUrl;
    if (!candidate || isDefaultAnivoraAvatarUrl(candidate)) {
      return '';
    }
    return candidate.replace(/^http:\/\//i, 'https://');
  }, [
    userId,
    userProfile?.uid,
    userProfile?.email,
    userProfile?.avatar,
    userProfile?.avatarUrl,
    userProfile?.avatarId,
    hydratedAvatarUrls,
    avatarTick,
  ]);

  useEffect(() => {
    setAvatarLoadFailed(false);
  }, [moreAvatarUrl]);

  const navItems: {
    id: TabType;
    label: string;
    icon: React.ComponentType<NavIconProps>;
    badge?: string;
  }[] = useMemo(
    () => [
      { id: 'home', label: t('nav.home'), icon: SfHomeIcon },
      { id: 'search', label: t('nav.search'), icon: SfSearchIcon },
      {
        id: 'hub',
        label: t('nav.liveTv'),
        icon: SfLiveTvIcon,
        badge: t('nav.liveBadge'),
      },
      { id: 'watchlist', label: t('nav.history'), icon: SfHistoryIcon },
      { id: 'profile', label: t('nav.more'), icon: SfMoreIcon },
    ],
    [t, language]
  );

  const activeIndex = useMemo(() => {
    const idx = navItems.findIndex((item) => item.id === instantTab);
    return idx >= 0 ? idx : 0;
  }, [navItems, instantTab]);

  const triggerInstantTab = useCallback(
    (tabId: TabType) => {
      setInstantTab((prev) => (prev === tabId ? prev : tabId));
      onTabChange(tabId);
    },
    [onTabChange]
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>, tabId: TabType) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (tabId === currentTab) return;
      lastPointerTriggerRef.current = { tab: tabId, at: performance.now() };
      triggerInstantTab(tabId);
    },
    [currentTab, triggerInstantTab]
  );

  const handleClick = useCallback(
    (tabId: TabType) => {
      const last = lastPointerTriggerRef.current;
      if (last && last.tab === tabId && performance.now() - last.at < 400) {
        return;
      }
      triggerInstantTab(tabId);
    },
    [triggerInstantTab]
  );

  return (
    <div
      translate="no"
      className="notranslate fixed bottom-[calc(8px+env(safe-area-inset-bottom,0px))] left-0 right-0 z-40 w-full max-w-[100vw] flex items-center justify-center pointer-events-none pl-[max(0.625rem,env(safe-area-inset-left,0px))] pr-[max(0.625rem,env(safe-area-inset-right,0px))] sm:px-3 gpu-layer"
    >
      <nav
        aria-label="Primary Navigation"
        className="pointer-events-auto w-full max-w-[680px] md:max-w-[760px] mx-auto rounded-[28px] p-[4px] grid grid-cols-5 items-center relative overflow-hidden iphone-glass-nav"
      >
        {/* Subtle top specular crystal glass highlight */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-5 top-0 h-[1px] bg-gradient-to-r from-transparent via-white/60 to-transparent"
        />
        {/* Delicate upper frosted glass sheen */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[46%] bg-gradient-to-b from-white/[0.10] to-transparent"
        />

        {/* Zero-reflow 120fps GPU sliding rounded frosted notification glass active tab pill (r_inner = 28 - 4 = 24px) */}
        <span
          aria-hidden="true"
          className="anivora-dock-indicator pointer-events-none absolute top-[4px] bottom-[4px] left-[4px] w-[calc((100%-8px)/5)] rounded-[24px]"
          style={{
            transform: `translate3d(${activeIndex * 100}%, 0, 0)`,
          }}
        />

        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = instantTab === item.id;
          const showMoreAvatar = item.id === 'profile' && Boolean(moreAvatarUrl) && !avatarLoadFailed;

          return (
            <button
              key={item.id}
              type="button"
              onPointerDown={(e) => handlePointerDown(e, item.id)}
              onClick={() => handleClick(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`anivora-nav-btn group relative z-10 h-[46px] min-w-0 flex flex-col items-center justify-center gap-[3px] rounded-[24px] px-1 cursor-pointer touch-manipulation select-none whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 ${
                isActive ? 'text-white' : 'text-white/82 hover:text-white'
              }`}
            >
              <span
                className={`anivora-dock-icon relative flex items-center justify-center ${
                  showMoreAvatar ? 'w-[21px] h-[21px] -my-[1px]' : 'w-[21px] h-[19px]'
                } shrink-0 drop-shadow-[0_1px_3px_rgba(0,0,0,0.62)] ${
                  isActive ? 'anivora-dock-icon-active' : ''
                }`}
              >
                {showMoreAvatar ? (
                  <span
                    className={`w-[21px] h-[21px] rounded-full overflow-hidden block transition-all duration-150 bg-[#12131a] ${
                      isActive
                        ? 'ring-[1.75px] ring-[#F47521] ring-offset-[1.5px] ring-offset-[#121318] shadow-[0_0_8px_rgba(244,117,33,0.45)]'
                        : 'ring-[1.35px] ring-white/55 group-hover:ring-[#F47521]/85'
                    }`}
                  >
                    <img
                      src={moreAvatarUrl}
                      alt={userProfile?.username || item.label}
                      loading="eager"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      onError={() => setAvatarLoadFailed(true)}
                      className="w-full h-full block object-cover object-[50%_18%]"
                    />
                  </span>
                ) : (
                  <Icon
                    className="w-[19px] h-[19px]"
                    active={isActive}
                  />
                )}
                {item.badge && (
                  <span
                    aria-label={item.badge}
                    className="absolute -top-[1px] -right-[2px] w-[6px] h-[6px] rounded-full bg-[#FF3B30] ring-[1.5px] ring-black/60"
                  />
                )}
              </span>
              <span
                className={`text-[10px] leading-none tracking-[-0.01em] whitespace-nowrap truncate max-w-full drop-shadow-[0_1px_2px_rgba(0,0,0,0.65)] transition-colors duration-150 ${
                  isActive ? 'text-white font-semibold' : 'text-white/82 font-medium group-hover:text-white'
                }`}
              >
                {item.label}
              </span>
            </button>
          );
        })}
      </nav>
    </div>
  );
});
BottomNav.displayName = 'BottomNav';
