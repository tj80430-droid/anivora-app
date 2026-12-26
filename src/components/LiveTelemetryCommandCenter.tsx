import React, { useState } from 'react';
import {
  Lock,
  RotateCcw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Unlock,
  Wrench,
} from 'lucide-react';
import {
  saveVideoServerLockConfig,
  useVideoServerLock,
} from '../services/videoServerLockService';
import {
  getVerificationGateEnabled,
  resetAll24hPassesForTesting,
  setClickAdPlayEnabled,
  setMasterMonetizationEnabled,
  setVerificationGateEnabled,
  useCmsSiteConfig,
} from '../services/cmsConfigService';
import {
  setMaintenanceMode,
  useMaintenanceMode,
} from '../services/maintenanceModeService';
import {
  isStrictOwnerSessionActive,
  saveAppLockConfig,
  useAppLockConfig,
} from '../services/appLockService';

interface LiveTelemetryCommandCenterProps {
  onShowToast?: (msg: string) => void;
  onNavigateTab?: (tab: any) => void;
}

export const LiveTelemetryCommandCenter: React.FC<LiveTelemetryCommandCenterProps> = ({
  onShowToast,
  onNavigateTab,
}) => {
  const videoServerLock = useVideoServerLock();
  const cmsConfig = useCmsSiteConfig();
  const liveMaintenance = useMaintenanceMode();
  const liveAppLock = useAppLockConfig();
  const canControlOwnerLocks = isStrictOwnerSessionActive();

  const [busyControl, setBusyControl] = useState<string | null>(null);

  const handleToggleVideoServerLock = async () => {
    if (busyControl) return;
    const next = !videoServerLock.locked;
    setBusyControl('video-server-lock');
    try {
      await saveVideoServerLockConfig({
        locked: next,
        hideRawStreamUrls: next,
        lockServerSwitcher: next,
        lockCustomServers: next,
      });
      onShowToast?.(
        next
          ? 'Video Server Lock ENABLED — raw stream URLs, server hosts & switcher are now locked for users.'
          : 'Video Server Lock UNLOCKED — server diagnostics & switcher unlocked.'
      );
    } catch (err: unknown) {
      onShowToast?.(
        err instanceof Error ? err.message : 'Unable to toggle Video Server Lock.'
      );
    } finally {
      setBusyControl(null);
    }
  };

  const handleToggleAdsMaster = async () => {
    if (busyControl) return;
    const next = !cmsConfig.monetization.enabled;
    setBusyControl('ads-master');
    try {
      const res = await setMasterMonetizationEnabled(next);
      onShowToast?.(
        res.enabled
          ? res.syncedRemote
            ? 'Ad Manager turned ON & synced to Firestore.'
            : 'Ad Manager turned ON on this device (Firestore sync pending).'
          : res.syncedRemote
            ? 'Ad Manager turned OFF & synced — direct movie playback enabled.'
            : 'Ad Manager turned OFF — direct movie playback enabled.'
      );
    } catch (err: unknown) {
      onShowToast?.(err instanceof Error ? err.message : 'Failed to update Ad Manager.');
    } finally {
      setBusyControl(null);
    }
  };

  const handleToggleClickAdPlay = async () => {
    if (busyControl) return;
    const next = !(cmsConfig.monetization.interstitialOnMovieClick !== false);
    setBusyControl('click-ad-play');
    try {
      const res = await setClickAdPlayEnabled(next);
      onShowToast?.(
        res.enabled
          ? res.syncedRemote
            ? 'Click-Ad -> Play Movie flow ENABLED & synced to Firestore.'
            : 'Click-Ad -> Play Movie flow ENABLED.'
          : res.syncedRemote
            ? 'Click-Ad -> Play Movie interstitial DISABLED & synced.'
            : 'Click-Ad -> Play Movie interstitial DISABLED.'
      );
    } catch (err: unknown) {
      onShowToast?.(err instanceof Error ? err.message : 'Failed to update Click-Ad flow.');
    } finally {
      setBusyControl(null);
    }
  };

  const handleToggle24hGate = async () => {
    if (busyControl) return;
    const next = !getVerificationGateEnabled(cmsConfig);
    setBusyControl('gate-24h');
    try {
      const res = await setVerificationGateEnabled(next);
      onShowToast?.(
        res.gateEnabled
          ? '24-Hour Unlock Gate ENABLED.'
          : '24-Hour Unlock Gate DISABLED.'
      );
    } catch (err: unknown) {
      onShowToast?.(err instanceof Error ? err.message : 'Failed to toggle 24h Gate.');
    } finally {
      setBusyControl(null);
    }
  };

  const handleReset24hPasses = async () => {
    if (busyControl) return;
    setBusyControl('reset-24h');
    try {
      const res = await resetAll24hPassesForTesting();
      onShowToast?.(
        `Reset 24-hour unlock passes (${res.deletedRemoteCount} remote pass records cleared${
          res.syncedRevokeTimestamp ? ' + global revoke timestamp synced' : ''
        }).`
      );
    } catch (err: unknown) {
      onShowToast?.(err instanceof Error ? err.message : 'Failed to reset 24h passes.');
    } finally {
      setBusyControl(null);
    }
  };

  const handleToggleFullAppLock = async () => {
    if (busyControl) return;
    const next = !liveAppLock.enabled;
    setBusyControl('app-lock');
    try {
      await saveAppLockConfig({
        enabled: next,
        telegramUrl: liveAppLock.telegramUrl,
      });
      onShowToast?.(
        next
          ? 'Full App Lock ENABLED (Master Admin remains unrestricted).'
          : 'Full App Lock DISABLED — app unlocked for users.'
      );
    } catch (err: unknown) {
      onShowToast?.(err instanceof Error ? err.message : 'Failed to toggle Full App Lock.');
    } finally {
      setBusyControl(null);
    }
  };

  const handleToggleMaintenance = async () => {
    if (busyControl) return;
    const next = !liveMaintenance.enabled;
    setBusyControl('maintenance');
    try {
      await setMaintenanceMode(next, { message: liveMaintenance.message });
      onShowToast?.(
        next
          ? 'Maintenance Mode ENABLED (Master Admin exempt).'
          : 'Maintenance Mode DISABLED — public access restored.'
      );
    } catch (err: unknown) {
      onShowToast?.(err instanceof Error ? err.message : 'Failed to update Maintenance Mode.');
    } finally {
      setBusyControl(null);
    }
  };

  const handleClearClientCache = () => {
    try {
      const keysToClear = [
        'anivora_home_feed_cache_v3',
        'anivora_home_feed_cache_v2',
        'anivora_expanded_movies_catalog_v1',
      ];
      keysToClear.forEach((k) => {
        try {
          localStorage.removeItem(k);
        } catch {
          // ignore
        }
      });
      onShowToast?.('Client catalog cache cleared (Admin session preserved).');
    } catch {
      onShowToast?.('Cleared session catalog cache.');
    }
  };

  const isGateActive = getVerificationGateEnabled(cmsConfig);
  const isClickAdActive = cmsConfig.monetization.interstitialOnMovieClick !== false;

  return (
    <div className="space-y-4 text-white">
      {/* FULL CONTROL COMMAND CENTER (LIVE SYNCED WITH VIDEO SERVER LOCK ON BY DEFAULT) */}
      <section
        aria-label="Full Control Command Center"
        className="iphone-glass-panel rounded-2xl sm:rounded-3xl p-4 sm:p-5 space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-3 border-b border-white/10">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-rose-500/15 border border-rose-400/35 flex items-center justify-center text-rose-300 shrink-0">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-black text-white tracking-tight">
                Admin Full Control Command Center
              </h3>
              <p className="text-[11px] text-neutral-400">
                Real-time Firestore switches — Master Admin remains completely unrestricted
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => onNavigateTab?.('livetv')}
              className="iphone-glass-btn touch-manipulation min-h-[32px] px-3 py-1 rounded-lg text-[11px] font-bold text-neutral-200 hover:text-white cursor-pointer"
            >
              Live TV Hub
            </button>
            <button
              type="button"
              onClick={handleClearClientCache}
              className="iphone-glass-btn touch-manipulation min-h-[32px] px-3 py-1 rounded-lg text-[11px] font-bold text-amber-200 hover:text-white flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" /> Clear Client Cache
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {/* Control 1: Full Video Server Lock (ON by default) */}
          <div
            className={`iphone-glass-surface rounded-2xl p-3.5 border flex flex-col justify-between gap-3 ${
              videoServerLock.locked ? 'border-emerald-400/45' : 'border-amber-400/35'
            }`}
          >
            <div className="flex items-start justify-between gap-2.5">
              <div className="flex items-start gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-400/35 flex items-center justify-center text-emerald-300 shrink-0">
                  {videoServerLock.locked ? (
                    <Lock className="w-4 h-4" />
                  ) : (
                    <Unlock className="w-4 h-4 text-amber-300" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <p className="text-xs font-black text-white">Video Server Lock</p>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase border ${
                        videoServerLock.locked
                          ? 'bg-emerald-500/20 border-emerald-400/45 text-emerald-300'
                          : 'bg-amber-500/20 border-amber-400/45 text-amber-200'
                      }`}
                    >
                      {videoServerLock.locked ? 'LOCKED (ON)' : 'UNLOCKED'}
                    </span>
                  </div>
                  <p className="text-[11px] text-neutral-400 mt-0.5">
                    {videoServerLock.locked
                      ? 'Raw URLs, hosts, server switcher & custom slots protected'
                      : 'Server switching & raw host diagnostics exposed to clients'}
                  </p>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={videoServerLock.locked}
                aria-label="Toggle Video Server Lock"
                disabled={busyControl === 'video-server-lock'}
                onClick={() => void handleToggleVideoServerLock()}
                className={`touch-manipulation w-11 h-6 rounded-full relative transition-colors cursor-pointer shrink-0 border disabled:opacity-50 ${
                  videoServerLock.locked
                    ? 'bg-emerald-500/90 border-emerald-300/60'
                    : 'bg-white/10 border-white/20'
                }`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 w-4.5 h-4.5 rounded-full bg-white shadow transition-transform ${
                    videoServerLock.locked ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
            <div className="flex items-center justify-between text-[10.5px] text-neutral-400 pt-2 border-t border-white/[0.06]">
              <span className="font-mono">app_config/video_server_lock</span>
              <span className="text-emerald-300 font-bold">Default: LOCKED</span>
            </div>
          </div>

          {/* Control 2: Ad Manager & Click-Ad-to-Play Movie */}
          <div className="iphone-glass-surface rounded-2xl p-3.5 border border-white/10 flex flex-col justify-between gap-3">
            <div className="flex items-start justify-between gap-2.5">
              <div className="flex items-start gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-amber-500/15 border border-amber-400/35 flex items-center justify-center text-amber-300 shrink-0">
                  <Sparkles className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-black text-white">Ad Manager &amp; Click-Ad Play</p>
                  <p className="text-[11px] text-neutral-400 mt-0.5">
                    {cmsConfig.monetization.enabled
                      ? isClickAdActive
                        ? 'ON · Click Ad → Play Movie active'
                        : 'ON · Interstitial disabled'
                      : 'OFF · Movies play immediately'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(cmsConfig.monetization.enabled)}
                aria-label="Toggle Ad Manager"
                disabled={busyControl === 'ads-master'}
                onClick={() => void handleToggleAdsMaster()}
                className={`touch-manipulation w-11 h-6 rounded-full relative transition-colors cursor-pointer shrink-0 border disabled:opacity-50 ${
                  cmsConfig.monetization.enabled
                    ? 'bg-amber-500/90 border-amber-300/60'
                    : 'bg-white/10 border-white/20'
                }`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 w-4.5 h-4.5 rounded-full bg-white shadow transition-transform ${
                    cmsConfig.monetization.enabled ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
            <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/[0.06]">
              <button
                type="button"
                disabled={busyControl === 'click-ad-play'}
                onClick={() => void handleToggleClickAdPlay()}
                className="text-[10.5px] font-bold text-amber-200 hover:text-white cursor-pointer disabled:opacity-50"
              >
                Click Ad → Play: {isClickAdActive ? 'ON' : 'OFF'} (Toggle)
              </button>
              <button
                type="button"
                onClick={() => onNavigateTab?.('ads-monetization')}
                className="text-[10.5px] font-bold text-neutral-300 hover:text-white cursor-pointer"
              >
                Configure →
              </button>
            </div>
          </div>

          {/* Control 3: 24-Hour Unlock Gate & Pass Reset */}
          <div className="iphone-glass-surface rounded-2xl p-3.5 border border-white/10 flex flex-col justify-between gap-3">
            <div className="flex items-start justify-between gap-2.5">
              <div className="flex items-start gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-cyan-500/15 border border-cyan-400/35 flex items-center justify-center text-cyan-300 shrink-0">
                  <Server className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-black text-white">24-Hour Unlock Gate</p>
                  <p className="text-[11px] text-neutral-400 mt-0.5">
                    {isGateActive
                      ? `${cmsConfig.monetization.timedAdGateCountdownSeconds || 15}s unlock active`
                      : 'Gate OFF · Instant direct watch'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={isGateActive}
                aria-label="Toggle 24h Unlock Gate"
                disabled={busyControl === 'gate-24h'}
                onClick={() => void handleToggle24hGate()}
                className={`touch-manipulation w-11 h-6 rounded-full relative transition-colors cursor-pointer shrink-0 border disabled:opacity-50 ${
                  isGateActive
                    ? 'bg-cyan-500/90 border-cyan-300/60'
                    : 'bg-white/10 border-white/20'
                }`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 w-4.5 h-4.5 rounded-full bg-white shadow transition-transform ${
                    isGateActive ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
            <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/[0.06]">
              <button
                type="button"
                disabled={busyControl === 'reset-24h'}
                onClick={() => void handleReset24hPasses()}
                className="text-[10.5px] font-bold text-rose-300 hover:text-rose-200 cursor-pointer disabled:opacity-50"
              >
                {busyControl === 'reset-24h' ? 'Resetting...' : 'Reset All 24h Passes'}
              </button>
              <button
                type="button"
                onClick={() => onNavigateTab?.('verification-gate')}
                className="text-[10.5px] font-bold text-neutral-300 hover:text-white cursor-pointer"
              >
                Settings →
              </button>
            </div>
          </div>

          {/* Control 4: Maintenance Mode */}
          <div className="iphone-glass-surface rounded-2xl p-3.5 border border-white/10 flex flex-col justify-between gap-3">
            <div className="flex items-start justify-between gap-2.5">
              <div className="flex items-start gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-purple-500/15 border border-purple-400/35 flex items-center justify-center text-purple-300 shrink-0">
                  <Wrench className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-black text-white">Maintenance Mode</p>
                  <p className="text-[11px] text-neutral-400 mt-0.5">
                    {liveMaintenance.enabled
                      ? 'Maintenance screen active for users'
                      : 'Public streaming live'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={liveMaintenance.enabled}
                aria-label="Toggle Maintenance Mode"
                disabled={busyControl === 'maintenance'}
                onClick={() => void handleToggleMaintenance()}
                className={`touch-manipulation w-11 h-6 rounded-full relative transition-colors cursor-pointer shrink-0 border disabled:opacity-50 ${
                  liveMaintenance.enabled
                    ? 'bg-rose-500/90 border-rose-300/60'
                    : 'bg-white/10 border-white/20'
                }`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 w-4.5 h-4.5 rounded-full bg-white shadow transition-transform ${
                    liveMaintenance.enabled ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
            <div className="flex items-center justify-between text-[10.5px] text-neutral-400 pt-2 border-t border-white/[0.06]">
              <span className="font-mono">app_config/maintenance</span>
              <button
                type="button"
                onClick={() => onNavigateTab?.('app-control')}
                className="font-bold text-neutral-300 hover:text-white cursor-pointer"
              >
                Configure →
              </button>
            </div>
          </div>

          {/* Control 5: Full App Lock (Owner Only) */}
          {canControlOwnerLocks && (
            <div className="iphone-glass-surface rounded-2xl p-3.5 border border-white/10 flex flex-col justify-between gap-3">
              <div className="flex items-start justify-between gap-2.5">
                <div className="flex items-start gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-rose-500/15 border border-rose-400/35 flex items-center justify-center text-rose-300 shrink-0">
                    <ShieldAlert className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-black text-white">Full App Lock</p>
                    <p className="text-[11px] text-neutral-400 mt-0.5">
                      {liveAppLock.enabled
                        ? 'All non-admin devices locked'
                        : 'Unlocked across all devices'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={liveAppLock.enabled}
                  aria-label="Toggle Full App Lock"
                  disabled={busyControl === 'app-lock'}
                  onClick={() => void handleToggleFullAppLock()}
                  className={`touch-manipulation w-11 h-6 rounded-full relative transition-colors cursor-pointer shrink-0 border disabled:opacity-50 ${
                    liveAppLock.enabled
                      ? 'bg-rose-500/90 border-rose-300/60'
                      : 'bg-white/10 border-white/20'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 left-0.5 w-4.5 h-4.5 rounded-full bg-white shadow transition-transform ${
                      liveAppLock.enabled ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
              <div className="flex items-center justify-between text-[10.5px] text-neutral-400 pt-2 border-t border-white/[0.06]">
                <span className="font-mono">config/appLock</span>
                <button
                  type="button"
                  onClick={() => onNavigateTab?.('app-control')}
                  className="font-bold text-neutral-300 hover:text-white cursor-pointer"
                >
                  Telegram URL →
                </button>
              </div>
            </div>
          )}

        </div>
      </section>
    </div>
  );
};

export default LiveTelemetryCommandCenter;
