import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Download,
  RefreshCw,
  Smartphone,
  UserCheck,
  Users,
  AlertTriangle,
  Database,
} from 'lucide-react';
import {
  fetchRealAdminTelemetrySnapshot,
  RealAdminTelemetrySnapshot,
} from '../services/appInstallTrackingService';
import {
  getLatestUnifiedAdminUsersSnapshot,
  subscribeToUnifiedAdminUsers,
  type UnifiedAdminUsersSnapshot,
} from '../services/analyticsService';
import firebaseConfig from '../../firebase-applet-config.json';

interface RealInstallMetricsCardProps {
  onShowToast?: (message: string) => void;
  onOpenUsersTab?: () => void;
}

export const RealInstallMetricsCard: React.FC<RealInstallMetricsCardProps> = ({
  onShowToast,
  onOpenUsersTab,
}) => {
  const [snapshot, setSnapshot] = useState<RealAdminTelemetrySnapshot | null>(null);
  const [unifiedUsers, setUnifiedUsers] = useState<UnifiedAdminUsersSnapshot>(() =>
    getLatestUnifiedAdminUsersSnapshot()
  );
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const unifiedUsersRef = React.useRef(unifiedUsers);
  unifiedUsersRef.current = unifiedUsers;

  const loadSnapshot = useCallback(
    async (manual = false) => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const data = await fetchRealAdminTelemetrySnapshot();
        setSnapshot(data);
        if (manual) {
          const latest = unifiedUsersRef.current;
          onShowToast?.(
            `Refreshed live telemetry: ${latest.totalUsers} Total Users (${latest.authUsersCount} Auth + ${latest.guestUsersCount} Guest) · ${latest.onlineUsers} Online.`
          );
        }
      } catch (err: unknown) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Unable to fetch live install metrics from Firestore.';
        setErrorMsg(msg);
        if (manual) {
          onShowToast?.(msg);
        }
      } finally {
        setLoading(false);
      }
    },
    [onShowToast]
  );

  useEffect(() => {
    void loadSnapshot(false);
    const unsubUnified = subscribeToUnifiedAdminUsers((next) => {
      setUnifiedUsers(next);
    });
    return () => {
      unsubUnified();
    };
  }, [loadSnapshot]);

  const registeredCount = unifiedUsers.authUsersCount;
  const onlineRegisteredCount = unifiedUsers.onlineAuthUsersCount;
  const guestsCount = unifiedUsers.guestUsersCount;
  const onlineGuestsCount = unifiedUsers.onlineGuestUsersCount;
  const totalUsersCombined = unifiedUsers.totalUsers;
  const liveActiveCombined = unifiedUsers.onlineUsers;

  return (
    <div className="iphone-glass-panel rounded-3xl p-4 sm:p-6 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3.5 border-b border-white/10">
        <div className="flex items-start gap-3">
          <div className="w-11 h-11 rounded-2xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center text-emerald-300 shrink-0">
            <Database className="w-5 h-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base sm:text-lg font-black text-white tracking-tight">
                Real-Time Users, Guests, Live Active &amp; Installs
              </h2>
              <span className="px-2 py-0.5 rounded-lg bg-emerald-500/15 border border-emerald-400/35 text-[10px] font-black uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                Live Sync
              </span>
            </div>
            <p className="text-xs text-neutral-400 mt-0.5">
              Zero missed sessions — tracks Total Users (Registered + Guest combined), Signed-In Email/Google users, Active Guests, and Live Online users in real time.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onOpenUsersTab && (
            <button
              type="button"
              onClick={onOpenUsersTab}
              className="iphone-glass-btn touch-manipulation min-h-[38px] px-3.5 py-2 rounded-xl text-xs font-bold text-neutral-200 hover:text-white cursor-pointer"
            >
              Open Full Users Directory →
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadSnapshot(true)}
            disabled={loading}
            className="iphone-glass-btn-cyan touch-manipulation min-h-[38px] px-3.5 py-2 rounded-xl text-xs font-black text-cyan-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 min-[380px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
        {/* 1. Total Users (Registered + Guest combined) */}
        <div
          onClick={onOpenUsersTab}
          className="iphone-glass-surface rounded-2xl p-4 border border-emerald-500/30 cursor-pointer hover:border-emerald-400/60 transition"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-black uppercase tracking-wider text-emerald-300">
              Total Users (All)
            </span>
            <Users className="w-4 h-4 text-emerald-400 shrink-0" />
          </div>
          <p className="text-2xl sm:text-3xl font-black text-white mt-2 tabular-nums">
            {totalUsersCombined.toLocaleString()}
          </p>
          <p className="text-[10px] text-emerald-200/90 mt-1 font-semibold tabular-nums">
            {registeredCount} Registered + {guestsCount} Guests
          </p>
        </div>

        {/* 2. Live / Currently Active Users */}
        <div
          onClick={onOpenUsersTab}
          className="iphone-glass-surface rounded-2xl p-4 border border-teal-500/30 cursor-pointer hover:border-teal-400/60 transition"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-black uppercase tracking-wider text-teal-300 flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-emerald-400" />
              Live Active Now (3m)
            </span>
            <Activity className="w-4 h-4 text-teal-400 shrink-0" />
          </div>
          <p className="text-2xl sm:text-3xl font-black text-white mt-2 tabular-nums">
            {liveActiveCombined.toLocaleString()}
          </p>
          <p className="text-[10px] text-teal-200/90 mt-1 font-semibold tabular-nums">
            {onlineRegisteredCount} Signed-In · {onlineGuestsCount} Guests Online
          </p>
        </div>

        {/* 3. Signed-In / Registered Users */}
        <div
          onClick={onOpenUsersTab}
          className="iphone-glass-surface rounded-2xl p-4 border border-cyan-500/25 cursor-pointer hover:border-cyan-400/60 transition"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-black uppercase tracking-wider text-cyan-300">
              Signed-In Users
            </span>
            <UserCheck className="w-4 h-4 text-cyan-400 shrink-0" />
          </div>
          <p className="text-2xl sm:text-3xl font-black text-white mt-2 tabular-nums">
            {registeredCount.toLocaleString()}
          </p>
          <p className="text-[10px] text-cyan-200/90 mt-1 font-semibold tabular-nums">
            Google &amp; Email ({onlineRegisteredCount} online)
          </p>
        </div>

        {/* 4. Active Guest Users */}
        <div
          onClick={onOpenUsersTab}
          className="iphone-glass-surface rounded-2xl p-4 border border-purple-500/25 cursor-pointer hover:border-purple-400/60 transition"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-black uppercase tracking-wider text-purple-300">
              Guest Users
            </span>
            <Users className="w-4 h-4 text-purple-400 shrink-0" />
          </div>
          <p className="text-2xl sm:text-3xl font-black text-white mt-2 tabular-nums">
            {guestsCount.toLocaleString()}
          </p>
          <p className="text-[10px] text-purple-200/90 mt-1 font-semibold tabular-nums">
            {onlineGuestsCount} active online now
          </p>
        </div>

        {/* 5. Real Unique App Installs */}
        <div className="iphone-glass-surface rounded-2xl p-4 border border-emerald-500/20">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-black uppercase tracking-wider text-emerald-300">
              Unique Device Installs
            </span>
            <Smartphone className="w-4 h-4 text-emerald-400 shrink-0" />
          </div>
          <p className="text-2xl sm:text-3xl font-black text-white mt-2 tabular-nums">
            {loading && !snapshot ? '—' : (snapshot?.uniqueAppInstalls ?? 0).toLocaleString()}
          </p>
          <p className="text-[10px] text-neutral-400 mt-1 tabular-nums">
            {snapshot
              ? `${snapshot.nativeAndroidInstalls} Android · ${snapshot.webInstalls} Web`
              : 'Syncing deviceId records...'}
          </p>
        </div>

        {/* 6. Tracked APK Downloads */}
        <div className="iphone-glass-surface rounded-2xl p-4 border border-amber-500/20">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-black uppercase tracking-wider text-amber-300">
              APK Download Clicks
            </span>
            <Download className="w-4 h-4 text-amber-400 shrink-0" />
          </div>
          <p className="text-2xl sm:text-3xl font-black text-white mt-2 tabular-nums">
            {loading && !snapshot ? '—' : (snapshot?.trackedApkDownloads ?? 0).toLocaleString()}
          </p>
          <p className="text-[10px] text-neutral-400 mt-1">
            Recorded APK &amp; Update clicks
          </p>
        </div>
      </div>

      {snapshot && (
        <div className="flex items-center justify-between text-[10px] font-mono text-neutral-400 pt-0.5">
          <span>Source: Firestore ({firebaseConfig.projectId}) + Live Session Sync</span>
          <span>Last refreshed: {new Date(snapshot.refreshedAt).toLocaleTimeString()}</span>
        </div>
      )}
    </div>
  );
};

export default RealInstallMetricsCard;
