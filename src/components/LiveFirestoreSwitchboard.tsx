import React, { useState } from 'react';
import {
  ArrowUpRight,
  Lock,
  Megaphone,
  Send,
  ShieldAlert,
  Smartphone,
  Sparkles,
  Tv,
  Upload,
  Wand2,
  Zap,
} from 'lucide-react';
import {
  getVerificationGateEnabled,
  setMasterMonetizationEnabled,
  setVerificationGateEnabled,
  useCmsSiteConfig,
} from '../services/cmsConfigService';
import {
  setMaintenanceMode,
  useMaintenanceMode,
} from '../services/maintenanceModeService';
import {
  saveAppConfigStatus,
  useAppConfigStatus,
} from '../services/appConfigStatusService';
import {
  saveSponsoredBanner,
  saveTelegramBanner,
  useSponsoredBannerState,
  useTelegramBannerState,
} from '../services/homeBannersService';
import {
  isStrictOwnerSessionActive,
  saveAppLockConfig,
  useAppLockConfig,
} from '../services/appLockService';
import {
  saveVideoServerLockConfig,
  useVideoServerLock,
} from '../services/videoServerLockService';

interface LiveFirestoreSwitchboardProps {
  liveChannelsCount?: number;
  openTicketsCount?: number;
  onOpenMediaInjector?: () => void;
  onOpenBulkCsv?: () => void;
  onOpenAdsStudio?: () => void;
  onShowToast?: (msg: string) => void;
  onNavigateTab?: (tab: any) => void;
}

export const LiveFirestoreSwitchboard: React.FC<LiveFirestoreSwitchboardProps> = ({
  liveChannelsCount = 0,
  openTicketsCount = 0,
  onOpenMediaInjector,
  onOpenBulkCsv,
  onOpenAdsStudio,
  onShowToast,
  onNavigateTab,
}) => {
  const cmsConfig = useCmsSiteConfig();
  const liveMaintenance = useMaintenanceMode();
  const liveAppLock = useAppLockConfig();
  const liveVideoServerLock = useVideoServerLock();
  const canControlFullAppLock = isStrictOwnerSessionActive();
  const { status: appControlStatus } = useAppConfigStatus();
  const { banner: sponsoredBanner } = useSponsoredBannerState();
  const { banner: telegramBanner } = useTelegramBannerState();

  const [busyKey, setBusyKey] = useState<string | null>(null);

  const isVerificationGateOn = getVerificationGateEnabled(cmsConfig);

  const handleToggleVideoServerLock = async () => {
    if (busyKey) return;
    const next = !liveVideoServerLock.locked;
    setBusyKey('video-server-lock');
    try {
      await saveVideoServerLockConfig({
        locked: next,
        hideRawStreamUrls: next,
        lockServerSwitcher: next,
        lockCustomServers: next,
      });
      onShowToast?.(
        next
          ? 'Video Server Lock ENABLED live (app_config/video_server_lock) — raw stream URLs & switcher locked.'
          : 'Video Server Lock UNLOCKED live (app_config/video_server_lock).'
      );
    } catch (err: unknown) {
      onShowToast?.(
        err instanceof Error ? err.message : 'Failed to toggle Video Server Lock.'
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleFullAppLock = async () => {
    if (busyKey) return;
    const next = !liveAppLock.enabled;
    setBusyKey('full-app-lock');
    try {
      await saveAppLockConfig({
        enabled: next,
        telegramUrl: liveAppLock.telegramUrl,
      });
      onShowToast?.(
        next
          ? 'Full App Lock ENABLED live (config/appLock) — users now see the Telegram Update screen.'
          : 'Full App Lock DISABLED live (config/appLock) — app unlocked for all users.'
      );
    } catch (err: unknown) {
      onShowToast?.(
        err instanceof Error ? err.message : 'Failed to toggle Full App Lock.'
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleMaintenance = async () => {
    if (busyKey) return;
    const next = !liveMaintenance.enabled;
    setBusyKey('maintenance');
    try {
      await setMaintenanceMode(next, {
        message: liveMaintenance.message,
      });
      onShowToast?.(
        next
          ? 'Maintenance Mode enabled live in Firestore.'
          : 'Maintenance Mode disabled — public streaming restored.'
      );
    } catch (err: unknown) {
      onShowToast?.(
        err instanceof Error ? err.message : 'Failed to update Maintenance Mode.'
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleVerificationGate = async () => {
    if (busyKey) return;
    const next = !isVerificationGateOn;
    setBusyKey('verification-gate');
    try {
      const { gateEnabled: confirmedEnabled, syncedRemote } = await setVerificationGateEnabled(next);
      onShowToast?.(
        confirmedEnabled
          ? syncedRemote
            ? '24-Hour Verification Gate enabled (Synced to Firebase).'
            : '24-Hour Verification Gate enabled.'
          : syncedRemote
            ? '24-Hour Verification Gate disabled (Synced to Firebase).'
            : '24-Hour Verification Gate disabled.'
      );
    } catch (err: unknown) {
      onShowToast?.(
        err instanceof Error ? err.message : 'Failed to toggle Verification Gate.'
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleMasterAds = async () => {
    if (busyKey) return;
    const next = !cmsConfig.monetization.enabled;
    setBusyKey('master-ads');
    try {
      const { enabled: confirmedEnabled, syncedRemote } = await setMasterMonetizationEnabled(next);
      onShowToast?.(
        confirmedEnabled
          ? syncedRemote
            ? 'Click Ads Engine turned ON & synced to Firestore.'
            : 'Click Ads Engine turned ON.'
          : syncedRemote
            ? 'Click Ads Engine turned OFF — movies play directly without ads.'
            : 'Click Ads Engine turned OFF.'
      );
    } catch (err: unknown) {
      onShowToast?.(
        err instanceof Error ? err.message : 'Failed to toggle Click Ads Engine.'
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleSponsoredBanner = async () => {
    if (busyKey) return;
    const next = !sponsoredBanner.enabled;
    setBusyKey('sponsored-banner');
    try {
      const { syncedRemote } = await saveSponsoredBanner({ ...sponsoredBanner, enabled: next });
      onShowToast?.(
        next
          ? syncedRemote
            ? 'Home Sponsored Ad Banner turned ON live.'
            : 'Home Sponsored Ad Banner turned ON.'
          : syncedRemote
            ? 'Home Sponsored Ad Banner turned OFF.'
            : 'Home Sponsored Ad Banner turned OFF.'
      );
    } catch (err: unknown) {
      onShowToast?.(
        err instanceof Error ? err.message : 'Failed to update Sponsored Banner.'
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleTelegramBanner = async () => {
    if (busyKey) return;
    const next = !telegramBanner.enabled;
    setBusyKey('telegram-banner');
    try {
      const { syncedRemote } = await saveTelegramBanner(
        { ...telegramBanner, enabled: next },
        cmsConfig
      );
      onShowToast?.(
        next
          ? syncedRemote
            ? 'Official Telegram Banner turned ON & live on Home (Synced to Firestore)!'
            : 'Official Telegram Banner turned ON & live on Home!'
          : 'Official Telegram Banner turned OFF (hidden on Home).'
      );
    } catch (err: unknown) {
      onShowToast?.(
        err instanceof Error ? err.message : 'Failed to update Telegram Banner.'
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleForceUpdate = async () => {
    if (busyKey) return;
    const next = !appControlStatus.forceUpdate;
    setBusyKey('force-update');
    try {
      await saveAppConfigStatus({
        maintenanceMode: liveMaintenance.enabled,
        maintenanceMessage: liveMaintenance.message,
        minVersionCode: appControlStatus.minVersionCode,
        latestVersion: appControlStatus.latestVersion,
        updateUrl: appControlStatus.updateUrl,
        forceUpdate: next,
      });
      onShowToast?.(
        next
          ? `Force Update Gate enabled (min build ${appControlStatus.minVersionCode}).`
          : 'Force Update Gate disabled live in Firestore.'
      );
    } catch (err: unknown) {
      onShowToast?.(
        err instanceof Error ? err.message : 'Failed to update Force Update Gate.'
      );
    } finally {
      setBusyKey(null);
    }
  };

  const liveSwitches = [
    ...(canControlFullAppLock
      ? [
          {
            id: 'video-server-lock',
            label: 'Video Server Lock',
            detail: liveVideoServerLock.locked
              ? 'Raw URLs & switcher locked'
              : 'Diagnostics & switcher open',
            enabled: liveVideoServerLock.locked,
            icon: Lock,
            activeTone: 'bg-emerald-500/90 border-emerald-300/60',
            activeRing: 'border-emerald-400/45',
            iconTone: liveVideoServerLock.locked ? 'text-emerald-300' : 'text-amber-300',
            statusText: liveVideoServerLock.locked ? 'LOCKED (ON)' : 'UNLOCKED',
            onToggle: handleToggleVideoServerLock,
            targetTab: 'app-control',
          },
          {
            id: 'full-app-lock',
            label: 'Full App Lock',
            detail: liveAppLock.enabled
              ? 'Locked to Telegram Update'
              : 'All devices unlocked',
            enabled: liveAppLock.enabled,
            icon: Lock,
            activeTone: 'bg-rose-500/90 border-rose-300/60',
            activeRing: 'border-rose-400/45',
            iconTone: liveAppLock.enabled ? 'text-rose-300' : 'text-sky-300',
            statusText: liveAppLock.enabled ? 'LOCKED' : 'OPEN',
            onToggle: handleToggleFullAppLock,
            targetTab: 'app-control',
          },
        ]
      : []),
    {
      id: 'maintenance',
      label: 'Maintenance Lock',
      detail: liveMaintenance.enabled ? 'Admin-only access' : 'Public streaming live',
      enabled: liveMaintenance.enabled,
      icon: ShieldAlert,
      activeTone: 'bg-rose-500/90 border-rose-300/60',
      activeRing: 'border-rose-400/35',
      iconTone: liveMaintenance.enabled ? 'text-rose-300' : 'text-neutral-300',
      statusText: liveMaintenance.enabled ? 'LOCKED' : 'LIVE',
      onToggle: handleToggleMaintenance,
      targetTab: 'app-control',
    },
    {
      id: 'verification-gate',
      label: '24h Pass Gate',
      detail: isVerificationGateOn
        ? `${cmsConfig.monetization.timedAdGateCountdownSeconds || 15}s countdown`
        : 'Direct watch open',
      enabled: isVerificationGateOn,
      icon: Lock,
      activeTone: 'bg-emerald-500/90 border-emerald-300/60',
      activeRing: 'border-emerald-400/35',
      iconTone: isVerificationGateOn ? 'text-emerald-300' : 'text-neutral-300',
      statusText: isVerificationGateOn ? 'ACTIVE' : 'OFF',
      onToggle: handleToggleVerificationGate,
      targetTab: 'verification-gate',
    },
    {
      id: 'master-ads',
      label: 'Click Ads Engine',
      detail: cmsConfig.monetization.enabled
        ? 'Click Ad → Play Movie ON'
        : 'Direct play (Ads OFF)',
      enabled: Boolean(cmsConfig.monetization.enabled),
      icon: Sparkles,
      activeTone: 'bg-amber-500/90 border-amber-300/60',
      activeRing: 'border-amber-400/40',
      iconTone: cmsConfig.monetization.enabled ? 'text-amber-300' : 'text-neutral-300',
      statusText: cmsConfig.monetization.enabled ? 'ON' : 'OFF',
      onToggle: handleToggleMasterAds,
      targetTab: 'ads-monetization',
    },
    {
      id: 'sponsored-banner',
      label: 'Home Ad Banner',
      detail: sponsoredBanner.enabled ? 'Visible on Home' : 'Hidden cleanly',
      enabled: sponsoredBanner.enabled,
      icon: Megaphone,
      activeTone: 'bg-amber-500/90 border-amber-300/60',
      activeRing: 'border-amber-400/35',
      iconTone: sponsoredBanner.enabled ? 'text-amber-300' : 'text-neutral-300',
      statusText: sponsoredBanner.enabled ? 'ON' : 'OFF',
      onToggle: handleToggleSponsoredBanner,
      targetTab: 'ads-monetization',
    },
    {
      id: 'telegram-banner',
      label: 'Telegram Banner',
      detail: telegramBanner.enabled ? 'Visible on Home' : 'Hidden cleanly',
      enabled: telegramBanner.enabled,
      icon: Send,
      activeTone: 'bg-cyan-500/90 border-cyan-300/60',
      activeRing: 'border-cyan-400/35',
      iconTone: telegramBanner.enabled ? 'text-cyan-300' : 'text-neutral-300',
      statusText: telegramBanner.enabled ? 'ON' : 'OFF',
      onToggle: handleToggleTelegramBanner,
      targetTab: 'promo-ticker',
    },
    {
      id: 'force-update',
      label: 'Force APK Update',
      detail: appControlStatus.forceUpdate
        ? `Min build ${appControlStatus.minVersionCode}`
        : `Latest v${appControlStatus.latestVersion}`,
      enabled: appControlStatus.forceUpdate,
      icon: Smartphone,
      activeTone: 'bg-purple-500/90 border-purple-300/60',
      activeRing: 'border-purple-400/35',
      iconTone: appControlStatus.forceUpdate ? 'text-purple-300' : 'text-neutral-300',
      statusText: appControlStatus.forceUpdate ? 'ENFORCED' : 'OPTIONAL',
      onToggle: handleToggleForceUpdate,
      targetTab: 'app-control',
    },
  ];

  const studioLaunchpad = [
    {
      id: 'media-injector',
      label: 'Media Injector',
      hint: 'Instant stream & URL importer',
      icon: Wand2,
      accent: 'text-sky-300 bg-sky-500/15 border-sky-400/35',
      onClick: () =>
        onOpenMediaInjector ? onOpenMediaInjector() : onNavigateTab?.('media-injector'),
    },
    {
      id: 'bulk-csv',
      label: 'Bulk Import Studio',
      hint: 'Batch CSV & JSON ingestion',
      icon: Upload,
      accent: 'text-amber-300 bg-amber-500/15 border-amber-400/35',
      onClick: () =>
        onOpenBulkCsv ? onOpenBulkCsv() : onNavigateTab?.('bulk-anime-importer'),
    },
    {
      id: 'live-tv',
      label: 'Live TV & IPTV Hub',
      hint: `${liveChannelsCount.toLocaleString()} active HLS channels`,
      icon: Tv,
      accent: 'text-cyan-300 bg-cyan-500/15 border-cyan-400/35',
      onClick: () => onNavigateTab?.('livetv'),
    },
    {
      id: 'ads-studio',
      label: 'Ads & Monetization',
      hint: cmsConfig.monetization.enabled
        ? 'Monetag & banners active'
        : 'Monetization paused',
      icon: Sparkles,
      accent: 'text-emerald-300 bg-emerald-500/15 border-emerald-400/35',
      onClick: () =>
        onOpenAdsStudio ? onOpenAdsStudio() : onNavigateTab?.('ads-monetization'),
    },
  ];

  const activeSwitchesCount = liveSwitches.filter((sw) => sw.enabled).length;

  return (
    <div className="space-y-4 sm:space-y-5 text-white">
      {/* Live Firestore Switchboard Card */}
      <section
        aria-label="Live Firestore Control Switchboard"
        className="iphone-glass-panel rounded-3xl p-4 sm:p-6 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-white/10">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-cyan-500/15 border border-cyan-400/35 flex items-center justify-center shrink-0">
              <Zap className="w-5 h-5 text-cyan-300" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-black text-white tracking-tight">
                Live Firestore Switchboard &amp; Studio Launchpad
              </h2>
              <p className="text-[11.5px] text-neutral-400 mt-0.5 tabular-nums">
                {activeSwitchesCount} of {liveSwitches.length} global switches active · Real-time Cloud Firestore sync with instant rollback
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {openTicketsCount > 0 && (
              <button
                type="button"
                onClick={() => onNavigateTab?.('tickets')}
                className="cms-smooth-btn touch-manipulation min-h-[36px] px-3 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/35 text-[11px] font-extrabold text-rose-200 cursor-pointer whitespace-nowrap tabular-nums"
              >
                {openTicketsCount} Pending {openTicketsCount === 1 ? 'Report' : 'Reports'}
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigateTab?.('dashboard')}
              className="iphone-glass-btn touch-manipulation min-h-[36px] px-3.5 py-1.5 rounded-xl text-xs font-semibold text-neutral-200 hover:text-white cursor-pointer whitespace-nowrap"
            >
              Overview
            </button>
          </div>
        </div>

        {/* 5 Live Firestore System Switches */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
          {liveSwitches.map((sw) => {
            const Icon = sw.icon;
            const isBusy = busyKey === sw.id;
            return (
              <div
                key={sw.id}
                className={`cyber-hud-kpi rounded-2xl p-4 flex flex-col justify-between gap-3 transition-[border-color] duration-150 ${
                  sw.enabled ? sw.activeRing : ''
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-9 h-9 rounded-xl bg-white/[0.06] border border-white/10 flex items-center justify-center shrink-0">
                      <Icon className={`w-4 h-4 ${sw.iconTone}`} />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs sm:text-[13px] font-bold text-white truncate">
                        {sw.label}
                      </p>
                      <p className="text-[11px] text-neutral-400 truncate mt-0.5">
                        {sw.detail}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={sw.enabled}
                    aria-label={`Toggle ${sw.label}`}
                    disabled={isBusy}
                    onClick={() => void sw.onToggle()}
                    className={`touch-manipulation w-11 h-6 rounded-full relative transition-[background-color,border-color] duration-150 cursor-pointer shrink-0 border disabled:opacity-50 ${
                      sw.enabled ? sw.activeTone : 'bg-white/10 border-white/15'
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 left-0.5 w-4.5 h-4.5 rounded-full bg-white shadow transition-transform duration-150 ${
                        sw.enabled ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                <div className="flex items-center justify-between text-[11px] pt-2.5 border-t border-white/[0.08]">
                  <span
                    className={`font-mono font-extrabold tracking-wider ${
                      sw.enabled ? 'text-emerald-300' : 'text-neutral-500'
                    }`}
                  >
                    {isBusy ? 'SYNCING…' : sw.statusText}
                  </span>
                  <button
                    type="button"
                    onClick={() => onNavigateTab?.(sw.targetTab)}
                    className="touch-manipulation text-neutral-300 hover:text-white font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    <span>Configure</span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {/* 4 Studio Workflow Launch Tiles */}
        <div className="pt-2 border-t border-white/10 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold text-neutral-200 tracking-tight">
              Studio Workflow Launchpad
            </h3>
            <span className="text-[11px] text-neutral-400">
              Quick jump to ingestion &amp; monetization studios
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {studioLaunchpad.map((tile) => {
              const Icon = tile.icon;
              return (
                <button
                  key={tile.id}
                  type="button"
                  onClick={tile.onClick}
                  className="iphone-glass-surface cms-smooth-card touch-manipulation p-3.5 rounded-2xl border border-white/10 hover:border-white/25 text-left flex items-center justify-between gap-3 cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 ${tile.accent}`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-extrabold text-white truncate">
                        {tile.label}
                      </p>
                      <p className="text-[10.5px] text-neutral-400 truncate mt-0.5 tabular-nums">
                        {tile.hint}
                      </p>
                    </div>
                  </div>
                  <ArrowUpRight className="w-4 h-4 text-neutral-500 shrink-0" />
                </button>
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
};

export default LiveFirestoreSwitchboard;
