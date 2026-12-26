import React, { useState, useEffect, useMemo } from 'react';
import {
  Radio,
  Users,
  Smartphone,
  Monitor,
  Volume2,
  VolumeX,
  Activity,
  Sparkles,
  Clock,
  Eye,
  PlayCircle,
  Download,
  Search,
  Filter,
  Terminal,
  Sliders,
  X,
  Copy,
  CheckCircle2,
  BarChart3,
  Zap,
  Globe,
  ShieldCheck,
} from 'lucide-react';
import {
  LiveVisitorRecord,
  LiveRadarSnapshot,
  subscribeToLiveVisitorsRadar,
  formatRelativeTimeAgo,
  isRadarChimeEnabled,
  setRadarChimeEnabled,
  playAdminVisitorChime,
} from '../services/visitorTelemetryService';
import { getVerifiedAdminEmail } from '../services/adminAuthService';
import { useWindowedList } from '../hooks/useWindowedList';
import {
  GuestUserRecord,
  isGuestCurrentlyOnline,
  formatGuestPassStatus,
} from '../services/guestTrackingService';
import {
  getLatestUnifiedAdminUsersSnapshot,
  subscribeToUnifiedAdminUsers,
} from '../services/analyticsService';

interface LiveVisitorRadarSectionProps {
  onNewVisitorToast?: (visitor: LiveVisitorRecord) => void;
  onActiveCountChange?: (activeCount: number, visitorsToday: number) => void;
}

interface RadarActivityLogItem {
  id: string;
  visitorId: string;
  deviceBadge: 'Android' | 'iOS' | 'PC';
  action: string;
  screen: string;
  timestamp: number;
}

const LiveRelativeTime = React.memo(({ timestamp, fast }: { timestamp: number; fast: boolean }) => {
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      setTick(Date.now());
    }, fast ? 1000 : 2500);
    return () => clearInterval(timer);
  }, [fast]);
  return <>{formatRelativeTimeAgo(timestamp, tick)}</>;
});

const LiveSessionDuration = React.memo(({ joinedAt }: { joinedAt: number }) => {
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      setTick(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, []);
  return <>{Math.max(1, Math.round((tick - joinedAt) / 1000))}s active</>;
});

export const LiveVisitorRadarSection: React.FC<LiveVisitorRadarSectionProps> = ({
  onNewVisitorToast,
  onActiveCountChange,
}) => {
  const [snapshot, setSnapshot] = useState<LiveRadarSnapshot>({
    activeCount: 0,
    watchingCount: 0,
    browsingCount: 0,
    visitorsToday: 0,
    peakConcurrentToday: 0,
    visitors: [],
    updatedAt: Date.now(),
  });
  const [chimeEnabled, setChimeEnabled] = useState<boolean>(() => isRadarChimeEnabled());

  // Interactive Filters & Search
  const [deviceFilter, setDeviceFilter] = useState<'ALL' | 'Android' | 'iOS' | 'PC' | 'WATCHING' | 'DOWNLOAD'>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Interactive Configuration Toggles
  const [fastSweepMode, setFastSweepMode] = useState<boolean>(false);
  const [highlightStreamsOnly, setHighlightStreamsOnly] = useState<boolean>(false);
  const [autoLogCapture, setAutoLogCapture] = useState<boolean>(true);

  // Real-Time Activity Log Stream & Pulse History
  const [activityLogs, setActivityLogs] = useState<RadarActivityLogItem[]>([]);
  const [pulseBuckets, setPulseBuckets] = useState<Array<{ label: string; active: number; watching: number }>>([]);

  // Interactive Visitor Session Inspector Modal
  const [inspectedVisitor, setInspectedVisitor] = useState<LiveVisitorRecord | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Individual Unique Guest Users (Unified Canonical Source of Truth)
  const [guestUsers, setGuestUsers] = useState<GuestUserRecord[]>(
    () => getLatestUnifiedAdminUsersSnapshot().guestUsers
  );
  const [guestSearch, setGuestSearch] = useState<string>('');
  const [guestStatusFilter, setGuestStatusFilter] = useState<'ALL' | 'ONLINE' | 'UNLOCKED'>('ALL');

  useEffect(() => {
    const unsubUnified = subscribeToUnifiedAdminUsers((snap) => {
      setGuestUsers(snap.guestUsers);
    });
    return () => unsubUnified();
  }, []);

  useEffect(() => {
    const unsub = subscribeToLiveVisitorsRadar(
      (nextSnap) => {
        setSnapshot(nextSnap);
        onActiveCountChange?.(nextSnap.activeCount, nextSnap.visitorsToday);

        // Record real-time pulse bucket
        const watchingNow = nextSnap.visitors.filter((v) =>
          v.entryPage.toLowerCase().startsWith('watching:')
        ).length;
        const timeLabel = new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        });

        setPulseBuckets((prev) => {
          const next = [...prev, { label: timeLabel, active: nextSnap.activeCount, watching: watchingNow }];
          return next.slice(-10);
        });

        // Populate initial activity logs from live visitors if empty
        setActivityLogs((prev) => {
          if (prev.length > 0) return prev;
          return nextSnap.visitors.slice(0, 12).map((v, idx) => ({
            id: `init-${v.visitorId}-${idx}`,
            visitorId: v.visitorId,
            deviceBadge: v.deviceBadge,
            action: v.entryPage.toLowerCase().startsWith('watching:') ? 'STREAM_ACTIVE' : 'HEARTBEAT_SYNC',
            screen: v.entryPage,
            timestamp: v.lastSeen || Date.now(),
          }));
        });
      }
    );

    return () => {
      unsub();
    };
  }, [onNewVisitorToast, onActiveCountChange]);

  const handleToggleChime = () => {
    const next = !chimeEnabled;
    setChimeEnabled(next);
    setRadarChimeEnabled(next);
    if (next) {
      playAdminVisitorChime();
    }
  };

  const handleCopyVisitorId = (id: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(id);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1800);
    }
  };

  const androidCount = snapshot.visitors.filter((v) => v.deviceBadge === 'Android').length;
  const iosCount = snapshot.visitors.filter((v) => v.deviceBadge === 'iOS').length;
  const pcCount = snapshot.visitors.filter((v) => v.deviceBadge === 'PC').length;
  const watchingCount = snapshot.visitors.filter((v) =>
    v.entryPage.toLowerCase().startsWith('watching:')
  ).length;
  const downloadPageCount = snapshot.visitors.filter((v) =>
    v.entryPage.toLowerCase().includes('download')
  ).length;

  const filteredVisitors = useMemo(() => {
    return snapshot.visitors.filter((v) => {
      if (deviceFilter === 'Android' && v.deviceBadge !== 'Android') return false;
      if (deviceFilter === 'iOS' && v.deviceBadge !== 'iOS') return false;
      if (deviceFilter === 'PC' && v.deviceBadge !== 'PC') return false;
      if (deviceFilter === 'WATCHING' && !v.entryPage.toLowerCase().startsWith('watching:')) return false;
      if (deviceFilter === 'DOWNLOAD' && !v.entryPage.toLowerCase().includes('download')) return false;
      if (highlightStreamsOnly && !v.entryPage.toLowerCase().startsWith('watching:')) return false;

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchId = v.visitorId.toLowerCase().includes(q);
        const matchPage = v.entryPage.toLowerCase().includes(q);
        const matchDevice = v.deviceBadge.toLowerCase().includes(q);
        if (!matchId && !matchPage && !matchDevice) return false;
      }
      return true;
    });
  }, [snapshot.visitors, deviceFilter, highlightStreamsOnly, searchQuery]);

  const {
    visibleItems: visibleVisitors,
    visibleCount: visibleVisitorsCount,
    totalCount: totalVisitorsCount,
    hasMore: hasMoreVisitors,
    loadMore: loadMoreVisitors,
  } = useWindowedList(filteredVisitors, 25, `${deviceFilter}-${highlightStreamsOnly}-${searchQuery}`);
  const remainingVisitorsCount = Math.max(0, totalVisitorsCount - visibleVisitorsCount);

  const maxPulseValue = useMemo(() => {
    return Math.max(4, ...pulseBuckets.map((b) => b.active));
  }, [pulseBuckets]);

  const nowGuestTick = snapshot.updatedAt || Date.now();
  const onlineGuestsCount = useMemo(
    () => guestUsers.filter((g) => isGuestCurrentlyOnline(g, nowGuestTick)).length,
    [guestUsers, nowGuestTick]
  );
  const unlockedGuestsCount = useMemo(
    () => guestUsers.filter((g) => g.passUnlockedUntil > nowGuestTick).length,
    [guestUsers, nowGuestTick]
  );
  const filteredGuestUsers = useMemo(() => {
    const q = guestSearch.trim().toLowerCase();
    return guestUsers.filter((g) => {
      if (guestStatusFilter === 'ONLINE' && !isGuestCurrentlyOnline(g, nowGuestTick)) return false;
      if (guestStatusFilter === 'UNLOCKED' && g.passUnlockedUntil <= nowGuestTick) return false;
      if (!q) return true;
      return (
        g.guestId.toLowerCase().includes(q) ||
        g.deviceId.toLowerCase().includes(q) ||
        g.deviceInfo.toLowerCase().includes(q) ||
        (g.currentScreen || '').toLowerCase().includes(q)
      );
    });
  }, [guestUsers, guestSearch, guestStatusFilter, nowGuestTick]);

  return (
    <div className="relative overflow-hidden rounded-3xl bg-[#040608] border-2 border-emerald-500/45 shadow-[0_0_40px_rgba(16,185,129,0.18)] p-5 sm:p-6 space-y-5 gpu-accel">
        {/* Ambient Emerald Radar Sweeps */}
        <div className="pointer-events-none absolute -top-24 -left-24 w-72 h-72 rounded-full bg-emerald-500/10 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-24 -right-24 w-72 h-72 rounded-full bg-cyan-500/10 blur-3xl" />

      {/* Top Header Bar */}
      <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-emerald-500/20">
        <div className="flex items-start sm:items-center gap-3.5">
          {/* Animated Radar Sweep Emblem */}
          <div className="relative flex items-center justify-center w-12 h-12 rounded-2xl bg-emerald-950/80 border border-emerald-400/60 shadow-[0_0_20px_rgba(16,185,129,0.4)] shrink-0">
            <span className="absolute w-9 h-9 rounded-full bg-emerald-500/25 animate-ping" />
            <span className="absolute w-2.5 h-2.5 top-1.5 right-1.5 rounded-full bg-emerald-400 shadow-[0_0_10px_#34d399]" />
            <Radio className="w-5 h-5 text-emerald-400 relative z-10 animate-pulse" />
          </div>

          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="px-2.5 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-400/50 text-[10px] font-black uppercase tracking-widest text-emerald-300 flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping" />
                LIVE USERS RADAR • PRO TELEMETRY
              </span>
              <span className="text-[11px] font-mono text-cyan-400">
                ADMIN ONLY • {getVerifiedAdminEmail() || 'Verified Admin'}
              </span>
            </div>
            <h3 className="text-lg sm:text-xl font-black text-white tracking-tight mt-1">
              Real-Time Visitor Entry Tracker, Live Screen Feed &amp; Session Inspector
            </h3>
            <p className="text-xs text-neutral-400">
              Click any active visitor row to open the Deep-Dive Session Inspector Modal • Real-time Firestore &amp; local telemetry sync
            </p>
          </div>
        </div>

        {/* Right Controls: Chime Toggle */}
        <div className="flex items-center gap-2.5 flex-wrap self-start lg:self-center">
          <button
            type="button"
            onClick={handleToggleChime}
            className={`cms-smooth-btn px-3.5 py-2 rounded-xl border text-xs font-black tracking-wide flex items-center gap-2 transition cursor-pointer ${
              chimeEnabled
                ? 'bg-emerald-950/80 border-emerald-400/60 text-emerald-300 shadow-[0_0_16px_rgba(16,185,129,0.25)]'
                : 'bg-neutral-900/90 border-neutral-700 text-neutral-400 hover:text-white'
            }`}
            title="Toggle sound chime for Live Radar"
          >
            {chimeEnabled ? (
              <>
                <Volume2 className="w-4 h-4 text-emerald-400 animate-pulse" />
                <span>Entry Chime: ON</span>
              </>
            ) : (
              <>
                <VolumeX className="w-4 h-4 text-neutral-500" />
                <span>Entry Chime: OFF</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* 4 High-Contrast Radar Summary Cards */}
      <div className="relative z-10 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        {/* Card 1: Pulsing Green Live Count */}
        <div
          onClick={() => setDeviceFilter('ALL')}
          className="cms-smooth-card cursor-pointer rounded-2xl bg-[#07110d] border border-emerald-500/45 p-4 shadow-[0_0_24px_rgba(16,185,129,0.14)] flex items-center justify-between"
        >
          <div>
            <p className="text-[11px] font-black uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-ping" />
              Active Inside App
            </p>
            <div className="flex items-baseline gap-2.5 mt-2">
              <span className="text-3xl font-black text-white tracking-tight tabular-nums">
                {snapshot.activeCount}
              </span>
              <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-400/40 text-[10px] font-black text-emerald-300 uppercase">
                LIVE NOW
              </span>
            </div>
          </div>
          <div className="w-11 h-11 rounded-2xl bg-emerald-500/15 border border-emerald-400/40 flex items-center justify-center text-emerald-400">
            <Users className="w-5 h-5 animate-pulse" />
          </div>
        </div>

        {/* Card 2: Total Visitors Today & Peak Concurrent */}
        <div className="cms-smooth-card rounded-2xl bg-[#080b12] border border-cyan-500/40 p-4 shadow-[0_0_20px_rgba(6,182,212,0.12)] flex items-center justify-between">
          <div>
            <p className="text-[11px] font-black uppercase tracking-wider text-cyan-400 flex items-center gap-1.5">
              <Eye className="w-3.5 h-3.5" />
              Today&apos;s Visitors &amp; Peak
            </p>
            <div className="flex items-baseline gap-2.5 mt-2">
              <span className="text-3xl font-black text-white tracking-tight tabular-nums">
                {snapshot.visitorsToday.toLocaleString()}
              </span>
              <span className="text-[11px] font-bold text-cyan-300 uppercase tabular-nums">
                PEAK: {snapshot.peakConcurrentToday}
              </span>
            </div>
          </div>
          <div className="w-11 h-11 rounded-2xl bg-cyan-500/15 border border-cyan-400/40 flex items-center justify-center text-cyan-400">
            <Activity className="w-5 h-5" />
          </div>
        </div>

        {/* Card 3: Active Video Streams vs Browsing/Searching */}
        <div
          onClick={() => setDeviceFilter(deviceFilter === 'WATCHING' ? 'ALL' : 'WATCHING')}
          className="cms-smooth-card cursor-pointer rounded-2xl bg-[#120810] border border-rose-500/40 p-4 shadow-[0_0_20px_rgba(244,63,94,0.12)] flex items-center justify-between"
        >
          <div>
            <p className="text-[11px] font-black uppercase tracking-wider text-rose-400 flex items-center gap-1.5">
              <PlayCircle className="w-3.5 h-3.5" />
              Watching Stream Now
            </p>
            <div className="flex items-baseline gap-2.5 mt-2">
              <span className="text-3xl font-black text-white tracking-tight tabular-nums">
                {watchingCount}
              </span>
              <span className="text-[10px] font-black text-rose-300 uppercase tabular-nums">
                {snapshot.browsingCount} BROWSING · {downloadPageCount} APK
              </span>
            </div>
          </div>
          <div className="w-11 h-11 rounded-2xl bg-rose-500/15 border border-rose-400/40 flex items-center justify-center text-rose-400">
            <PlayCircle className="w-5 h-5 animate-pulse" />
          </div>
        </div>

        {/* Card 4: Live Device Breakdown */}
        <div className="cms-smooth-card rounded-2xl bg-[#090812] border border-purple-500/40 p-3.5 shadow-[0_0_20px_rgba(168,85,247,0.12)] flex flex-col justify-between">
          <p className="text-[10px] font-black uppercase tracking-wider text-purple-300 flex items-center gap-1.5">
            <Smartphone className="w-3.5 h-3.5 text-purple-400" />
            Click Device Filter
          </p>
          <div className="grid grid-cols-3 gap-1.5 mt-2">
            <button
              type="button"
              onClick={() => setDeviceFilter(deviceFilter === 'Android' ? 'ALL' : 'Android')}
              className={`rounded-xl border px-2 py-1 text-center cursor-pointer transition ${
                deviceFilter === 'Android'
                  ? 'bg-emerald-500/25 border-emerald-400'
                  : 'bg-black/60 border-emerald-500/30 hover:border-emerald-400/60'
              }`}
            >
              <p className="text-[9px] font-bold text-emerald-400">Android</p>
              <p className="text-sm font-black text-white tabular-nums">{androidCount}</p>
            </button>
            <button
              type="button"
              onClick={() => setDeviceFilter(deviceFilter === 'iOS' ? 'ALL' : 'iOS')}
              className={`rounded-xl border px-2 py-1 text-center cursor-pointer transition ${
                deviceFilter === 'iOS'
                  ? 'bg-cyan-500/25 border-cyan-400'
                  : 'bg-black/60 border-cyan-500/30 hover:border-cyan-400/60'
              }`}
            >
              <p className="text-[9px] font-bold text-cyan-400">iOS</p>
              <p className="text-sm font-black text-white tabular-nums">{iosCount}</p>
            </button>
            <button
              type="button"
              onClick={() => setDeviceFilter(deviceFilter === 'PC' ? 'ALL' : 'PC')}
              className={`rounded-xl border px-2 py-1 text-center cursor-pointer transition ${
                deviceFilter === 'PC'
                  ? 'bg-purple-500/25 border-purple-400'
                  : 'bg-black/60 border-purple-500/30 hover:border-purple-400/60'
              }`}
            >
              <p className="text-[9px] font-bold text-purple-400">PC</p>
              <p className="text-sm font-black text-white tabular-nums">{pcCount}</p>
            </button>
          </div>
        </div>
      </div>

      {/* Interactive Radar Configuration Toggles & Live Velocity Chart */}
      <div className="relative z-10 grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Left: Live Radar Pulse Velocity Chart */}
        <div className="lg:col-span-2 rounded-2xl bg-[#070a10] border border-emerald-500/25 p-4 flex flex-col justify-between space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-emerald-400" />
              <h4 className="text-xs font-black uppercase tracking-wider text-white">
                Real-Time Radar Pulse Velocity (Live Heartbeat Intervals)
              </h4>
            </div>
            <div className="flex items-center gap-3 text-[10px] font-bold">
              <span className="flex items-center gap-1 text-emerald-300">
                <span className="w-2 h-2 rounded-full bg-emerald-400" /> Total Online
              </span>
              <span className="flex items-center gap-1 text-rose-300">
                <span className="w-2 h-2 rounded-full bg-rose-400" /> Streaming Video
              </span>
            </div>
          </div>

          <div className="h-28 flex items-end gap-2 pt-4 pb-1 px-2 border-b border-white/10">
            {(pulseBuckets.length > 0
              ? pulseBuckets
              : [{ label: 'Now', active: snapshot.activeCount, watching: watchingCount }]
            ).map((bucket, idx) => {
              const activeHeightPct = Math.max(15, Math.round((bucket.active / maxPulseValue) * 100));
              const watchHeightPct =
                bucket.watching > 0 ? Math.max(10, Math.round((bucket.watching / maxPulseValue) * 100)) : 0;
              return (
                <div key={`${bucket.label}-${idx}`} className="flex-1 flex flex-col items-center gap-1 h-full justify-end">
                  <span className="text-[9px] font-mono text-emerald-300 font-bold tabular-nums">
                    {bucket.active}
                  </span>
                  <div className="w-full max-w-[28px] h-16 bg-black/50 rounded-t-lg overflow-hidden flex items-end gap-0.5 p-0.5 border border-emerald-500/20">
                    <div
                      className="flex-1 bg-gradient-to-t from-emerald-600 to-emerald-400 rounded-t transition-all duration-300"
                      style={{ height: `${activeHeightPct}%` }}
                      title={`Active: ${bucket.active}`}
                    />
                    {watchHeightPct > 0 && (
                      <div
                        className="w-2 bg-gradient-to-t from-rose-600 to-rose-400 rounded-t transition-all duration-300"
                        style={{ height: `${watchHeightPct}%` }}
                        title={`Streaming: ${bucket.watching}`}
                      />
                    )}
                  </div>
                  <span className="text-[8px] font-mono text-neutral-500 truncate max-w-full">
                    {bucket.label.slice(-5)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right: Interactive Radar Configuration Toggles */}
        <div className="rounded-2xl bg-[#070a10] border border-cyan-500/25 p-4 space-y-3">
          <div className="flex items-center gap-2 pb-2 border-b border-white/10">
            <Sliders className="w-4 h-4 text-cyan-400" />
            <h4 className="text-xs font-black uppercase tracking-wider text-white">
              Live Radar Controls &amp; Toggles
            </h4>
          </div>

          <div className="space-y-2.5 text-xs">
            <label className="flex items-center justify-between p-2 rounded-xl bg-black/50 border border-white/5 cursor-pointer hover:border-emerald-500/30 transition">
              <span className="text-neutral-300 font-semibold flex items-center gap-2">
                <Zap className="w-3.5 h-3.5 text-emerald-400" /> High-Speed Sweep (0.5s)
              </span>
              <input
                type="checkbox"
                checked={fastSweepMode}
                onChange={(e) => setFastSweepMode(e.target.checked)}
                className="w-4 h-4 accent-emerald-400 cursor-pointer"
              />
            </label>

            <label className="flex items-center justify-between p-2 rounded-xl bg-black/50 border border-white/5 cursor-pointer hover:border-rose-500/30 transition">
              <span className="text-neutral-300 font-semibold flex items-center gap-2">
                <PlayCircle className="w-3.5 h-3.5 text-rose-400" /> Focus Active Streams Only
              </span>
              <input
                type="checkbox"
                checked={highlightStreamsOnly}
                onChange={(e) => setHighlightStreamsOnly(e.target.checked)}
                className="w-4 h-4 accent-rose-400 cursor-pointer"
              />
            </label>

            <label className="flex items-center justify-between p-2 rounded-xl bg-black/50 border border-white/5 cursor-pointer hover:border-cyan-500/30 transition">
              <span className="text-neutral-300 font-semibold flex items-center gap-2">
                <Terminal className="w-3.5 h-3.5 text-cyan-400" /> Capture Live Event Stream
              </span>
              <input
                type="checkbox"
                checked={autoLogCapture}
                onChange={(e) => setAutoLogCapture(e.target.checked)}
                className="w-4 h-4 accent-cyan-400 cursor-pointer"
              />
            </label>
          </div>
        </div>
      </div>

      {/* Filter Pills + Search Input + Real-Time Live Entry Feed + Activity Log */}
      <div className="relative z-10 grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Main Live Entry Feed Table (2 cols) */}
        <div className="lg:col-span-2 rounded-2xl bg-[#07090e] border border-emerald-500/25 overflow-hidden flex flex-col">
          <div className="px-4 py-3 bg-[#0a0e17] border-b border-emerald-500/20 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping" />
                <h4 className="text-xs font-black uppercase tracking-wider text-white">
                  Real-Time Live Entry Feed ({filteredVisitors.length} / {snapshot.visitors.length} Active)
                </h4>
              </div>
              <span className="text-[11px] font-mono text-emerald-400 flex items-center gap-1">
                <Clock className="w-3 h-3" />
                Click any user to inspect session
              </span>
            </div>

            {/* Filter & Search Bar */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 flex-wrap">
                <Filter className="w-3.5 h-3.5 text-neutral-400 mr-0.5" />
                {(['ALL', 'Android', 'iOS', 'PC', 'WATCHING', 'DOWNLOAD'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setDeviceFilter(f)}
                    className={`px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider cursor-pointer transition ${
                      deviceFilter === f
                        ? 'bg-emerald-500 text-black shadow-[0_0_10px_rgba(16,185,129,0.4)]'
                        : 'bg-white/5 text-neutral-300 hover:bg-white/10'
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-neutral-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search ID or screen..."
                  className="w-full sm:w-44 bg-black/70 border border-white/10 focus:border-emerald-400 rounded-lg pl-8 pr-2.5 py-1 text-xs text-white outline-none"
                />
              </div>
            </div>
          </div>

          <div className="divide-y divide-white/5 max-h-80 overflow-y-auto">
            {filteredVisitors.length === 0 ? (
              <div className="p-8 text-center text-xs text-neutral-400">
                No active visitors match the current filter. Click &quot;ALL&quot; or &quot;Test Entry Ping&quot;.
              </div>
            ) : (
              visibleVisitors.map((visitor) => {
                const isJustEntered = snapshot.updatedAt - visitor.joinedAt < 25_000;
                const isWatching = visitor.entryPage.toLowerCase().startsWith('watching:');
                const isDownloadPage = visitor.entryPage.toLowerCase().includes('download');

                return (
                  <div
                    key={visitor.visitorId}
                    onClick={() => setInspectedVisitor(visitor)}
                    className={`cv-row px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 transition cursor-pointer ${
                      isJustEntered
                        ? 'bg-emerald-950/30 hover:bg-emerald-950/45'
                        : 'hover:bg-white/[0.04]'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {/* Live Pulsing Dot */}
                      <span className="relative flex h-2.5 w-2.5 shrink-0">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                        <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-400 shadow-[0_0_8px_#34d399]" />
                      </span>

                      {/* Masked Visitor ID */}
                      <span className="font-mono text-xs font-black text-white bg-black/70 border border-emerald-500/35 px-2.5 py-1 rounded-lg shrink-0">
                        {visitor.visitorId}
                      </span>

                      {/* Device Badge (Android / iOS / PC) */}
                      <span
                        className={`px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider flex items-center gap-1 shrink-0 ${
                          visitor.deviceBadge === 'Android'
                            ? 'bg-emerald-500/15 border border-emerald-400/40 text-emerald-300'
                            : visitor.deviceBadge === 'iOS'
                              ? 'bg-cyan-500/15 border border-cyan-400/40 text-cyan-300'
                              : 'bg-purple-500/15 border border-purple-400/40 text-purple-300'
                        }`}
                      >
                        {visitor.deviceBadge === 'PC' ? (
                          <Monitor className="w-3 h-3" />
                        ) : (
                          <Smartphone className="w-3 h-3" />
                        )}
                        <span>{visitor.deviceBadge}</span>
                      </span>

                      {/* Current Screen / Movie Title */}
                      <div className="flex items-center gap-1.5 min-w-0">
                        {isWatching ? (
                          <PlayCircle className="w-3.5 h-3.5 text-rose-400 shrink-0 animate-pulse" />
                        ) : isDownloadPage ? (
                          <Download className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                        ) : null}
                        <span
                          className={`text-xs font-bold truncate ${
                            isWatching
                              ? 'text-rose-300'
                              : isDownloadPage
                                ? 'text-cyan-300'
                                : 'text-neutral-200'
                          }`}
                          title={visitor.entryPage}
                        >
                          {visitor.entryPage}
                        </span>
                      </div>
                    </div>

                    {/* Right: Structured Episode/Audio/Server Badges + Live Timestamp */}
                    <div className="flex items-center gap-1.5 self-end sm:self-center shrink-0 tabular-nums">
                      {visitor.episodeTag && (
                        <span className="px-2 py-0.5 rounded bg-purple-500/20 border border-purple-400/40 text-[9px] font-black text-purple-300 uppercase">
                          {visitor.episodeTag}
                        </span>
                      )}
                      {visitor.audioLang && (
                        <span className="px-2 py-0.5 rounded bg-rose-500/20 border border-rose-400/40 text-[9px] font-black text-rose-300 uppercase">
                          {visitor.audioLang}
                        </span>
                      )}
                      {visitor.serverLabel && (
                        <span className="px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/40 text-[9px] font-black text-emerald-300 uppercase">
                          {visitor.serverLabel}
                        </span>
                      )}
                      {isJustEntered && (
                        <span className="px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/40 text-[9px] font-black text-emerald-300 uppercase">
                          NEW ENTRY
                        </span>
                      )}
                      <span className="text-[11px] font-mono text-emerald-400 bg-emerald-950/60 border border-emerald-500/30 px-2.5 py-1 rounded-lg">
                        <LiveRelativeTime timestamp={visitor.lastSeen} fast={fastSweepMode} />
                      </span>
                    </div>
                  </div>
                );
              })
            )}
            {hasMoreVisitors && (
              <div className="p-2.5 text-center">
                <button
                  type="button"
                  onClick={loadMoreVisitors}
                  className="px-4 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/30 text-[11px] font-bold text-emerald-300 cursor-pointer"
                >
                  Load More Visitors ({remainingVisitorsCount} remaining)
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Right: Real-Time Activity Event Log Stream (1 col) */}
        <div className="rounded-2xl bg-[#07090e] border border-cyan-500/25 overflow-hidden flex flex-col">
          <div className="px-4 py-3 bg-[#0a0e17] border-b border-cyan-500/20 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Terminal className="w-3.5 h-3.5 text-cyan-400" />
              <h4 className="text-xs font-black uppercase tracking-wider text-white">
                Live Radar Event Log
              </h4>
            </div>
            <button
              type="button"
              onClick={() => setActivityLogs([])}
              className="text-[10px] font-bold text-neutral-400 hover:text-white cursor-pointer"
            >
              Clear
            </button>
          </div>

          <div className="p-3 space-y-2 max-h-80 overflow-y-auto font-mono text-[11px]">
            {activityLogs.length === 0 ? (
              <p className="text-neutral-500 text-center py-6">Listening for live radar events...</p>
            ) : (
              activityLogs.map((log) => (
                <div
                  key={log.id}
                  className="p-2.5 rounded-xl bg-black/60 border border-white/5 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 text-[9px] font-bold">
                      {log.action}
                    </span>
                    <span className="text-[10px] text-neutral-500">
                      <LiveRelativeTime timestamp={log.timestamp} fast={fastSweepMode} />
                    </span>
                  </div>
                  <p className="text-white font-bold truncate">
                    {log.visitorId} <span className="text-emerald-400">({log.deviceBadge})</span>
                  </p>
                  <p className="text-neutral-400 text-[10px] truncate">{log.screen}</p>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Individual Unique Guest Users Directory (`guest_users/{guestId}`) */}
      <div className="relative z-10 rounded-2xl bg-[#07090e] border border-purple-500/35 overflow-hidden">
        <div className="px-4 py-3.5 bg-[#0c0a18] border-b border-purple-500/25 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="px-2 py-0.5 rounded-md bg-purple-500/20 border border-purple-400/45 text-[10px] font-black uppercase tracking-wider text-purple-300">
                INDIVIDUAL GUEST TRACKER
              </span>
              <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-400/35 text-[10px] font-black text-emerald-300 tabular-nums">
                {guestUsers.length} Unique Guests
              </span>
              <span className="px-2 py-0.5 rounded-md bg-cyan-500/15 border border-cyan-400/35 text-[10px] font-black text-cyan-300 tabular-nums">
                {onlineGuestsCount} Online Now
              </span>
              <span className="px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-400/35 text-[10px] font-black text-amber-300 tabular-nums">
                {unlockedGuestsCount} 24h Pass Active
              </span>
            </div>
            <h4 className="text-sm font-black text-white">
              Individual Guest Users Log (<code className="text-purple-300 font-mono text-xs">guest_users/{'{guestId}'}</code>)
            </h4>
            <p className="text-[11px] text-neutral-400">
              Every device &amp; guest visitor is stored under its own unique guestId with live heartbeat and 24-hour unlock pass status.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(['ALL', 'ONLINE', 'UNLOCKED'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setGuestStatusFilter(tab)}
                className={`px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider cursor-pointer transition ${
                  guestStatusFilter === tab
                    ? 'bg-purple-500 text-white shadow-[0_0_12px_rgba(168,85,247,0.4)]'
                    : 'bg-white/5 text-neutral-300 hover:bg-white/10'
                }`}
              >
                {tab === 'ALL' ? `All (${guestUsers.length})` : tab === 'ONLINE' ? `Online (${onlineGuestsCount})` : `24h Pass (${unlockedGuestsCount})`}
              </button>
            ))}

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-neutral-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={guestSearch}
                onChange={(e) => setGuestSearch(e.target.value)}
                placeholder="Search guestId or device..."
                className="w-44 bg-black/70 border border-white/10 focus:border-purple-400 rounded-lg pl-8 pr-2.5 py-1 text-xs text-white outline-none"
              />
            </div>
          </div>
        </div>

        <div className="overflow-x-auto max-h-96 overflow-y-auto">
          {filteredGuestUsers.length === 0 ? (
            <div className="p-8 text-center text-xs text-neutral-400">
              No individual guest records found for the current filter yet. Guests appear here automatically as soon as someone opens the app or taps Continue as Guest.
            </div>
          ) : (
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#0e0f18] border-b border-white/10 text-[10px] font-black uppercase tracking-wider text-purple-300">
                  <th className="py-2.5 px-4">Guest ID &amp; Device ID</th>
                  <th className="py-2.5 px-4">Device Info</th>
                  <th className="py-2.5 px-4">Status / Heartbeat</th>
                  <th className="py-2.5 px-4">First Seen &amp; Last Active</th>
                  <th className="py-2.5 px-4">24h Pass Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {filteredGuestUsers.map((guest) => {
                  const online = isGuestCurrentlyOnline(guest, nowGuestTick);
                  const passInfo = formatGuestPassStatus(guest.passUnlockedUntil, nowGuestTick);
                  return (
                    <tr key={guest.guestId} className="hover:bg-white/[0.03] transition">
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              online
                                ? 'bg-emerald-400 shadow-[0_0_8px_#34d399]'
                                : 'bg-neutral-600'
                            }`}
                          />
                          <div className="min-w-0">
                            <button
                              type="button"
                              onClick={() => handleCopyVisitorId(guest.guestId)}
                              className="font-mono font-black text-white hover:text-purple-300 text-[11px] flex items-center gap-1 cursor-pointer"
                              title="Click to copy Guest ID"
                            >
                              <span>{guest.guestId}</span>
                              {copiedId === guest.guestId ? (
                                <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
                              ) : (
                                <Copy className="w-3 h-3 text-neutral-500 shrink-0" />
                              )}
                            </button>
                            <p className="font-mono text-[10px] text-neutral-500 truncate">
                              Dev: {guest.deviceId}
                            </p>
                          </div>
                        </div>
                      </td>

                      <td className="py-3 px-4">
                        <div className="space-y-1">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-black uppercase ${
                              guest.deviceBadge === 'Android'
                                ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-400/35'
                                : guest.deviceBadge === 'iOS'
                                  ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-400/35'
                                  : 'bg-purple-500/15 text-purple-300 border border-purple-400/35'
                            }`}
                          >
                            {guest.deviceBadge === 'PC' ? (
                              <Monitor className="w-3 h-3" />
                            ) : (
                              <Smartphone className="w-3 h-3" />
                            )}
                            {guest.deviceBadge}
                          </span>
                          <p className="text-[11px] text-neutral-300 truncate max-w-[210px]" title={guest.deviceInfo}>
                            {guest.deviceInfo}
                          </p>
                          {guest.currentScreen && (
                            <p className="text-[10px] text-cyan-300/80 truncate max-w-[210px]">
                              {guest.currentScreen}
                            </p>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-4">
                        <div className="space-y-1">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[10px] font-black uppercase ${
                              online
                                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/40'
                                : 'bg-neutral-800 text-neutral-400 border border-white/10'
                            }`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${
                                online ? 'bg-emerald-400 shadow-[0_0_6px_#34d399]' : 'bg-neutral-500'
                              }`}
                            />
                            {online ? 'ONLINE' : 'OFFLINE'}
                          </span>
                          <p className="text-[10px] font-mono text-neutral-400">
                            Beat: <LiveRelativeTime timestamp={guest.lastHeartbeat} fast={fastSweepMode} />
                          </p>
                        </div>
                      </td>

                      <td className="py-3 px-4 font-mono text-[10px] text-neutral-300 space-y-0.5">
                        <p>
                          <span className="text-neutral-500">First:</span>{' '}
                          {new Date(guest.firstSeenAt).toLocaleString([], {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </p>
                        <p>
                          <span className="text-neutral-500">Last:</span>{' '}
                          {new Date(guest.lastActiveAt).toLocaleString([], {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </p>
                      </td>

                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-black ${
                            passInfo.isUnlocked
                              ? 'bg-amber-500/20 border border-amber-400/40 text-amber-300'
                              : 'bg-white/5 border border-white/10 text-neutral-400'
                          }`}
                        >
                          {passInfo.isUnlocked ? '🔓' : '🔒'} {passInfo.label}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Interactive Visitor Session Deep-Dive Inspector Modal */}
      {inspectedVisitor && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4"
          onClick={() => setInspectedVisitor(null)}
        >
          <div
            className="w-full max-w-lg rounded-3xl bg-[#060911] border-2 border-emerald-400/60 shadow-[0_0_50px_rgba(16,185,129,0.3)] p-6 space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-emerald-500/20">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-400/50 flex items-center justify-center text-emerald-300">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <span className="text-[10px] font-black uppercase tracking-widest text-emerald-400">
                    LIVE VISITOR SESSION INSPECTOR
                  </span>
                  <h3 className="text-base font-black text-white font-mono">
                    {inspectedVisitor.visitorId}
                  </h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInspectedVisitor(null)}
                className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-neutral-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-black/60 border border-white/10">
                <p className="text-[10px] font-bold uppercase text-neutral-400">Device Platform</p>
                <p className="text-sm font-black text-emerald-300 mt-1">
                  {inspectedVisitor.deviceType} ({inspectedVisitor.deviceBadge})
                </p>
              </div>
              <div className="p-3 rounded-xl bg-black/60 border border-white/10">
                <p className="text-[10px] font-bold uppercase text-neutral-400">Heartbeat Status</p>
                <p className="text-sm font-black text-cyan-300 mt-1">
                  ● ONLINE (<LiveRelativeTime timestamp={inspectedVisitor.lastSeen} fast={fastSweepMode} />)
                </p>
              </div>
              <div className="col-span-2 p-3 rounded-xl bg-black/60 border border-white/10">
                <p className="text-[10px] font-bold uppercase text-neutral-400 flex items-center gap-1">
                  <Globe className="w-3 h-3 text-purple-400" /> Active Screen / Playback Stream
                </p>
                <p className="text-sm font-black text-white mt-1 break-words">
                  {inspectedVisitor.entryPage}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-black/60 border border-white/10">
                <p className="text-[10px] font-bold uppercase text-neutral-400">Session Duration</p>
                <p className="text-sm font-black text-white mt-1 tabular-nums">
                  <LiveSessionDuration joinedAt={inspectedVisitor.joinedAt} />
                </p>
              </div>
              <div className="p-3 rounded-xl bg-black/60 border border-white/10">
                <p className="text-[10px] font-bold uppercase text-neutral-400">Entry Time</p>
                <p className="text-xs font-mono text-neutral-200 mt-1">
                  {new Date(inspectedVisitor.joinedAt).toLocaleTimeString()}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => handleCopyVisitorId(inspectedVisitor.visitorId)}
                className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-bold text-white flex items-center gap-1.5 cursor-pointer"
              >
                {copiedId === inspectedVisitor.visitorId ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> Copied ID
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" /> Copy Visitor ID
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => setInspectedVisitor(null)}
                className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black text-xs font-black uppercase cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default LiveVisitorRadarSection;

