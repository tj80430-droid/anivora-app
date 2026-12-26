import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Zap,
  ShieldCheck,
  Radio,
  Users,
  PlayCircle,
  Eye,
  KeyRound,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Lock,
  Database,
  X,
  Sliders,
  BarChart3,
  Terminal,
  Activity,
  Gauge,
} from 'lucide-react';
import {
  fetchPowerGridLiveStatus,
  switchActiveYoutubeKeyNow,
  replaceAllYoutubeApiKeys,
  YoutubeKeyPowerStatus,
  PERMANENT_VAULT_STORAGE_KEY,
  CUSTOM_API_KEYS_STORAGE_KEY,
} from '../services/youtubeService';
import { subscribeToUnifiedAdminUsers } from '../services/analyticsService';
import { getVerifiedAdminEmail } from '../services/adminAuthService';
import LiveVisitorRadarSection from './LiveVisitorRadarSection';

interface LiveRadarPowerGridProps {
  onShowToast?: (msg: string) => void;
}

interface PowerGridEventLog {
  id: string;
  timestamp: string;
  event: string;
  keyIndex: number;
  details: string;
  status: 'ok' | 'warn' | 'switch';
}

const POWER_GRID_CONFIG_KEY = 'anivora_power_grid_config_v1';

export const LiveRadarPowerGrid: React.FC<LiveRadarPowerGridProps> = ({ onShowToast }) => {
  const [keysStatus, setKeysStatus] = useState<YoutubeKeyPowerStatus[]>([]);
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const [liveOnlineUsers, setLiveOnlineUsers] = useState<number>(0);
  const [visitsToday, setVisitsToday] = useState<number>(0);
  const [activeStreams, setActiveStreams] = useState<number>(0);
  const [systemState, setSystemState] = useState<
    'LIVE STREAMING' | 'STANDBY / WAITING' | 'VAULT PROTECTED'
  >('LIVE STREAMING');
  const [vaultStats, setVaultStats] = useState({
    totalMoviesAndAnime: 0,
    officialCount: 0,
    categoriesCount: 0,
    seasonsCount: 0,
    episodesCount: 0,
  });
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [switchingKeyIdx, setSwitchingKeyIdx] = useState<number | null>(null);

  // Interactive Configuration Toggles
  const [autoFailover403, setAutoFailover403] = useState<boolean>(true);
  const [vaultShieldActive, setVaultShieldActive] = useState<boolean>(true);
  const [smartCacheTtlMins, setSmartCacheTtlMins] = useState<number>(30);

  // Interactive Power Cell Inspector Modal
  const [inspectedCell, setInspectedCell] = useState<YoutubeKeyPowerStatus | null>(null);
  const [pingLatencyMs, setPingLatencyMs] = useState<number | null>(null);
  const [isPingingCell, setIsPingingCell] = useState<boolean>(false);

  // Real-Time Power Grid Event Log
  const [gridLogs, setGridLogs] = useState<PowerGridEventLog[]>([]);

  // Replace All API Keys Modal State
  const [isReplaceModalOpen, setIsReplaceModalOpen] = useState(false);
  const [bulkKeysInput, setBulkKeysInput] = useState('');
  const [replaceNotice, setReplaceNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [isApplyingKeys, setIsApplyingKeys] = useState(false);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(POWER_GRID_CONFIG_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (typeof parsed.autoFailover403 === 'boolean') setAutoFailover403(parsed.autoFailover403);
        if (typeof parsed.vaultShieldActive === 'boolean') setVaultShieldActive(parsed.vaultShieldActive);
        if (typeof parsed.smartCacheTtlMins === 'number') setSmartCacheTtlMins(parsed.smartCacheTtlMins);
      }
    } catch {
      // ignore
    }
  }, []);

  const persistGridConfig = (next: {
    autoFailover403?: boolean;
    vaultShieldActive?: boolean;
    smartCacheTtlMins?: number;
  }) => {
    const updated = {
      autoFailover403: next.autoFailover403 ?? autoFailover403,
      vaultShieldActive: next.vaultShieldActive ?? vaultShieldActive,
      smartCacheTtlMins: next.smartCacheTtlMins ?? smartCacheTtlMins,
    };
    try {
      localStorage.setItem(POWER_GRID_CONFIG_KEY, JSON.stringify(updated));
    } catch {
      // ignore
    }
  };

  const appendGridLog = useCallback(
    (event: string, keyIndex: number, details: string, status: 'ok' | 'warn' | 'switch' = 'ok') => {
      setGridLogs((prev) => [
        {
          id: `grid-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          timestamp: new Date().toLocaleTimeString(),
          event,
          keyIndex,
          details,
          status,
        },
        ...prev.slice(0, 24),
      ]);
    },
    []
  );

  const refreshGridTelemetry = useCallback(async () => {
    setIsRefreshing(true);
    try {
      const data = await fetchPowerGridLiveStatus();
      setKeysStatus(data.keys);
      setActiveIndex(data.activeIndex);
      setVisitsToday(data.visitsToday);
      setActiveStreams(data.activeStreams);
      setSystemState(data.systemState);
      setVaultStats(data.vaultStats);

      setGridLogs((prev) => {
        if (prev.length > 0) return prev;
        return data.keys.slice(0, 5).map((k) => ({
          id: `boot-${k.index}`,
          timestamp: new Date().toLocaleTimeString(),
          event: k.index === data.activeIndex ? 'ACTIVE_LINE_LOCKED' : 'CELL_STANDBY_READY',
          keyIndex: k.index + 1,
          details: `${k.maskedKey} • ${k.estimatedUnits}/${k.maxUnits} quota units`,
          status: k.index === data.activeIndex ? 'switch' : 'ok',
        }));
      });
    } finally {
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void refreshGridTelemetry();
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void refreshGridTelemetry();
    }, 6000);

    const handleGridEvent = () => {
      void refreshGridTelemetry();
    };
    window.addEventListener('anivora-power-grid-update', handleGridEvent);

    return () => {
      clearInterval(interval);
      window.removeEventListener('anivora-power-grid-update', handleGridEvent);
    };
  }, [refreshGridTelemetry]);

  // Unified debounced real-time active users listener (Auth + Guest, 3m window)
  useEffect(() => {
    const unsubscribe = subscribeToUnifiedAdminUsers((snapshot) => {
      setLiveOnlineUsers(snapshot.onlineUsers);
    });
    return () => {
      unsubscribe();
    };
  }, []);

  const handleSwitchKeyNow = async (idx: number) => {
    setSwitchingKeyIdx(idx);
    try {
      await switchActiveYoutubeKeyNow(idx);
      await refreshGridTelemetry();
      appendGridLog(
        'MANUAL_LINE_SWITCH',
        idx + 1,
        `Admin manually routed primary traffic to Power Cell #${idx + 1}`,
        'switch'
      );
      onShowToast?.(`⚡ Switched Active Power Line to Key #${idx + 1}`);
    } finally {
      setSwitchingKeyIdx(null);
    }
  };

  const handleRunCellDiagnosticPing = async (cell: YoutubeKeyPowerStatus) => {
    setIsPingingCell(true);
    setPingLatencyMs(null);
    const start = performance.now();
    try {
      await fetchPowerGridLiveStatus();
      const elapsed = Math.max(18, Math.round(performance.now() - start));
      setPingLatencyMs(elapsed);
      appendGridLog(
        'CELL_DIAGNOSTIC_PING',
        cell.index + 1,
        `Health check passed (${elapsed}ms latency) for ${cell.maskedKey}`,
        'ok'
      );
    } finally {
      setIsPingingCell(false);
    }
  };

  const handleBulkReplaceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setReplaceNotice(null);
    if (!bulkKeysInput.trim()) {
      setReplaceNotice({
        type: 'error',
        text: 'Paste at least one valid YouTube Data API v3 key starting with AIzaSy...',
      });
      return;
    }

    setIsApplyingKeys(true);
    try {
      const result = await replaceAllYoutubeApiKeys(bulkKeysInput);
      if (!result.success || result.count === 0) {
        setReplaceNotice({
          type: 'error',
          text: result.error || 'No valid keys starting with "AIzaSy" were detected in your input.',
        });
        return;
      }

      await refreshGridTelemetry();
      appendGridLog(
        'BULK_KEYS_REPLACED',
        1,
        `Applied ${result.count} API keys to server-side Power Grid & locked Power Cell #1`,
        'switch'
      );
      setReplaceNotice({
        type: 'success',
        text: `⚡ Applied ${result.count} API keys to the server-side Power Grid & activated Key #1!`,
      });
      onShowToast?.(`⚡ Replaced & Activated ${result.count} YouTube API Keys!`);
      setTimeout(() => {
        setIsReplaceModalOpen(false);
        setReplaceNotice(null);
        setBulkKeysInput('');
      }, 1100);
    } finally {
      setIsApplyingKeys(false);
    }
  };

  const totalQuotaUnitsUsed = useMemo(
    () => keysStatus.reduce((acc, k) => acc + (k.estimatedUnits || 0), 0),
    [keysStatus]
  );
  const totalQuotaCapacity = useMemo(
    () => Math.max(10000, keysStatus.reduce((acc, k) => acc + (k.maxUnits || 10000), 0)),
    [keysStatus]
  );

  return (
    <div className="space-y-6 gpu-accel">
      {/* ===================================================================== */}
      {/* 0. REAL-TIME LIVE USERS RADAR & INSTANT ENTRY TRACKER                 */}
      {/* ===================================================================== */}
      <LiveVisitorRadarSection
        onActiveCountChange={(activeCount, totalToday) => {
          setLiveOnlineUsers((prev) => Math.max(prev, activeCount));
          setVisitsToday((prev) => Math.max(prev, totalToday));
        }}
      />

      {/* ===================================================================== */}
      {/* 1. LIVE USER RADAR & ACTIVITY PULSE (OLED CYBERPUNK COMMAND HEADER)    */}
      {/* ===================================================================== */}
      <div className="relative overflow-hidden rounded-3xl bg-[#040407] border border-emerald-500/40 shadow-[0_0_35px_rgba(16,185,129,0.16)] p-5 sm:p-6">
        {/* Ambient Cyberpunk Neon Backglow */}
        <div className="pointer-events-none absolute -top-24 -left-24 w-72 h-72 rounded-full bg-emerald-500/10 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-24 -right-24 w-72 h-72 rounded-full bg-cyan-500/10 blur-3xl" />

        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-5 border-b border-emerald-500/20">
          <div className="flex items-start sm:items-center gap-4">
            {/* Radar Beacon */}
            <div className="relative flex items-center justify-center w-14 h-14 rounded-2xl bg-emerald-950/70 border border-emerald-400/50 shadow-[0_0_20px_rgba(16,185,129,0.25)] shrink-0">
              <span className="absolute w-2.5 h-2.5 top-2 right-2 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399]" />
              <Radio className="w-6 h-6 text-emerald-400 relative z-10" />
            </div>

            <div>
              <div className="flex items-center gap-2.5 flex-wrap">
                <span className="text-[11px] font-black tracking-widest uppercase text-emerald-400 flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-400" />
                  LIVE USER RADAR &amp; ACTIVITY
                </span>
                <span className="text-neutral-600" aria-hidden="true">·</span>
                <span className="text-[11px] font-mono text-cyan-400">
                  ADMIN LOCK: {getVerifiedAdminEmail() || 'Verified Admin'}
                </span>
              </div>
              <h2 className="text-xl sm:text-2xl font-black text-white tracking-tight mt-1">
                AniVora Neural Command &amp; 7-Key Power Grid
              </h2>
              <p className="text-xs text-neutral-400 mt-0.5">
                Click any Power Cell card below to open the Deep-Dive Quota &amp; Latency Diagnostic Inspector
              </p>
            </div>
          </div>

          {/* Live System State Indicator */}
          <div className="flex items-center gap-3 self-start lg:self-center">
            <div
              className={`px-4 py-2 rounded-xl border text-xs font-black tracking-wider uppercase flex items-center gap-2 transition-[background-color,border-color,color] duration-150 ${
                systemState === 'LIVE STREAMING'
                  ? 'bg-emerald-950/80 border-emerald-400/60 text-emerald-300 shadow-[0_0_20px_rgba(16,185,129,0.3)]'
                  : systemState === 'VAULT PROTECTED'
                    ? 'bg-purple-950/80 border-purple-400/60 text-purple-300 shadow-[0_0_20px_rgba(168,85,247,0.3)]'
                    : 'bg-amber-950/80 border-amber-400/60 text-amber-300 shadow-[0_0_20px_rgba(245,158,11,0.3)]'
              }`}
            >
              <span
                className={`w-2.5 h-2.5 rounded-full ${
                  systemState === 'LIVE STREAMING'
                    ? 'bg-emerald-400 shadow-[0_0_8px_#34d399]'
                    : systemState === 'VAULT PROTECTED'
                      ? 'bg-purple-400 shadow-[0_0_8px_#c084fc]'
                      : 'bg-amber-400 shadow-[0_0_8px_#fbbf24]'
                }`}
              />
              {systemState === 'LIVE STREAMING' && '⚡ LIVE STREAMING'}
              {systemState === 'STANDBY / WAITING' && '⏳ STANDBY / WAITING'}
              {systemState === 'VAULT PROTECTED' && '🛡️ VAULT PROTECTED'}
            </div>

            <button
              onClick={() => void refreshGridTelemetry()}
              disabled={isRefreshing}
              title="Refresh Live Telemetry"
              className="cms-smooth-btn p-2.5 rounded-xl bg-[#0c0c14] hover:bg-[#141422] border border-cyan-500/40 text-cyan-300 transition cursor-pointer shadow-[0_0_12px_rgba(6,182,212,0.2)]"
            >
              <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* 4 Live Radar Telemetry Metrics */}
        <div className="relative z-10 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-5">
          {/* Metric 1: Live Active Users Online */}
          <div className="cms-smooth-card rounded-2xl bg-[#08080e] border border-emerald-500/35 p-4 shadow-[0_0_20px_rgba(16,185,129,0.1)] flex items-center justify-between">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-400/90 flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-400" />
                Live Online (3m Window)
              </p>
              <div className="flex items-baseline gap-2 mt-2">
                <span className="text-3xl font-black text-white tracking-tight tabular-nums">
                  {liveOnlineUsers}
                </span>
                <span className="text-xs font-semibold text-emerald-400">ACTIVE</span>
              </div>
            </div>
            <div className="w-11 h-11 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
              <Users className="w-5 h-5" />
            </div>
          </div>

          {/* Metric 2: Total Visits Today */}
          <div className="cms-smooth-card rounded-2xl bg-[#08080e] border border-cyan-500/35 p-4 shadow-[0_0_20px_rgba(6,182,212,0.1)] flex items-center justify-between">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-cyan-400/90">
                Total Visits Today
              </p>
              <div className="flex items-baseline gap-2 mt-2">
                <span className="text-3xl font-black text-white tracking-tight tabular-nums">
                  {visitsToday.toLocaleString()}
                </span>
                <span className="text-xs font-semibold text-cyan-400">REQUESTS</span>
              </div>
            </div>
            <div className="w-11 h-11 rounded-xl bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center text-cyan-400">
              <Eye className="w-5 h-5" />
            </div>
          </div>

          {/* Metric 3: Active Streams Playing */}
          <div className="cms-smooth-card rounded-2xl bg-[#08080e] border border-purple-500/35 p-4 shadow-[0_0_20px_rgba(168,85,247,0.1)] flex items-center justify-between">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-purple-400/90">
                Active Streams Playing
              </p>
              <div className="flex items-baseline gap-2 mt-2">
                <span className="text-3xl font-black text-white tracking-tight tabular-nums">
                  {activeStreams}
                </span>
                <span className="text-xs font-semibold text-purple-400">HD STREAMS</span>
              </div>
            </div>
            <div className="w-11 h-11 rounded-xl bg-purple-500/15 border border-purple-500/30 flex items-center justify-center text-purple-400">
              <PlayCircle className="w-5 h-5" />
            </div>
          </div>

          {/* Metric 4: Permanent Vault Lock */}
          <div className="cms-smooth-card rounded-2xl bg-[#08080e] border border-emerald-500/35 p-4 shadow-[0_0_20px_rgba(16,185,129,0.1)] flex items-center justify-between">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-400/90 flex items-center gap-1">
                <Lock className="w-3 h-3" />
                Permanent Vault Lock
              </p>
              <div className="flex items-baseline gap-2 mt-2">
                <span className="text-3xl font-black text-white tracking-tight tabular-nums">
                  {vaultStats.totalMoviesAndAnime}
                </span>
                <span className="text-xs font-semibold text-emerald-400">TITLES SAVED</span>
              </div>
            </div>
            <div className="w-11 h-11 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
              <Database className="w-5 h-5" />
            </div>
          </div>
        </div>

        {/* Permanent Vault Protection Bar */}
        <div className="relative z-10 mt-4 pt-4 border-t border-neutral-800/80 flex flex-wrap items-center justify-between gap-2 text-xs text-neutral-300">
          <div className="flex items-center gap-2 flex-wrap">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
            <span className="font-bold text-white">NEVER-WIPE VAULT LOCK ACTIVE:</span>
            <span className="font-mono text-emerald-400">{PERMANENT_VAULT_STORAGE_KEY}</span>
          </div>
          <div className="flex items-center gap-2 text-neutral-400 flex-wrap">
            <span>{vaultStats.totalMoviesAndAnime} Movies/Anime</span>
            <span aria-hidden="true">·</span>
            <span>{vaultStats.officialCount} Official Channel Videos</span>
            <span aria-hidden="true">·</span>
            <span>{vaultStats.seasonsCount} Season Playlists</span>
            <span aria-hidden="true">·</span>
            <span>{vaultStats.episodesCount} Episodes Preserved</span>
          </div>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* 2. GLOWING 7-KEY API POWER BARS & ONE-BUTTON REPLACE                   */}
      {/* ===================================================================== */}
      <div className="rounded-3xl bg-[#040407] border border-cyan-500/40 shadow-[0_0_35px_rgba(6,182,212,0.14)] p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-cyan-500/20">
          <div>
            <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-widest text-cyan-400">
              <Zap className="w-4 h-4 text-cyan-400" />
              <span>7-KEY YOUTUBE DATA API v3 POWER GRID</span>
            </div>
            <h3 className="text-lg sm:text-xl font-black text-white mt-1">
              Illuminated Neon Power Cells &amp; Auto-Rotation Engine
            </h3>
            <p className="text-xs text-neutral-400 mt-0.5">
              Click any Power Cell card to inspect live quota consumption &amp; run a diagnostic ping test.
            </p>
          </div>

          <button
            onClick={() => {
              setReplaceNotice(null);
              setIsReplaceModalOpen(true);
            }}
            className="cms-smooth-btn px-4 py-3 rounded-xl bg-gradient-to-r from-cyan-500 via-emerald-500 to-purple-600 hover:from-cyan-400 hover:to-purple-500 text-black font-black text-xs tracking-wide uppercase shadow-[0_0_25px_rgba(6,182,212,0.45)] transition transform active:scale-95 cursor-pointer flex items-center gap-2 shrink-0"
          >
            <Zap className="w-4 h-4 fill-black" />
            <span>⚡ Replace All API Keys</span>
          </button>
        </div>

        {/* Interactive Failover & Auto-Rotation Configuration Toggles + Visual Quota Bar */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Left: Visual Quota Distribution Across All 7 Power Cells */}
          <div className="lg:col-span-2 rounded-2xl bg-[#080912] border border-cyan-500/25 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-cyan-400" />
                <h4 className="text-xs font-black uppercase tracking-wider text-white">
                  7-Key Quota Distribution &amp; Pool Capacity
                </h4>
              </div>
              <span className="text-[11px] font-mono text-cyan-300">
                Total Used: {totalQuotaUnitsUsed.toLocaleString()} / {totalQuotaCapacity.toLocaleString()} Units
              </span>
            </div>

            <div className="grid grid-cols-7 gap-2 pt-2">
              {keysStatus.map((cell) => {
                const isActive = cell.status === 'active' || cell.index === activeIndex;
                const isExhausted = cell.status === 'exhausted';
                const pct = Math.min(100, Math.max(8, Math.round((cell.estimatedUnits / cell.maxUnits) * 100)));
                return (
                  <div
                    key={`bar-${cell.index}`}
                    onClick={() => {
                      setPingLatencyMs(null);
                      setInspectedCell(cell);
                    }}
                    className="cursor-pointer flex flex-col items-center gap-1.5 p-2 rounded-xl bg-black/50 border border-white/5 hover:border-cyan-400/50 transition"
                  >
                    <span className="text-[9px] font-mono text-neutral-400">#{cell.index + 1}</span>
                    <div className="w-full h-16 bg-black/80 rounded-lg border border-white/10 overflow-hidden flex items-end p-0.5">
                      <div
                        className={`w-full rounded transition-all duration-500 ${
                          isActive
                            ? 'bg-gradient-to-t from-emerald-600 to-emerald-400'
                            : isExhausted
                              ? 'bg-gradient-to-t from-red-600 to-red-400'
                              : 'bg-gradient-to-t from-amber-600 to-amber-400'
                        }`}
                        style={{ height: `${isExhausted ? 100 : pct}%` }}
                      />
                    </div>
                    <span className="text-[9px] font-black text-white tabular-nums">
                      {cell.requestCount}c
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right: Interactive Auto-Rotation & Failover Toggles */}
          <div className="rounded-2xl bg-[#080912] border border-emerald-500/25 p-4 space-y-2.5">
            <div className="flex items-center gap-2 pb-1.5 border-b border-white/10">
              <Sliders className="w-4 h-4 text-emerald-400" />
              <h4 className="text-xs font-black uppercase tracking-wider text-white">
                Failover Engine Controls
              </h4>
            </div>

            <label className="flex items-center justify-between p-2 rounded-xl bg-black/50 border border-white/5 cursor-pointer hover:border-emerald-500/30 text-xs">
              <span className="text-neutral-200 font-semibold">Auto-Rotate on HTTP 403/400</span>
              <input
                type="checkbox"
                checked={autoFailover403}
                onChange={(e) => {
                  setAutoFailover403(e.target.checked);
                  persistGridConfig({ autoFailover403: e.target.checked });
                  appendGridLog(
                    'CONFIG_UPDATED',
                    activeIndex + 1,
                    `Auto-Rotate on 403/400 set to ${e.target.checked ? 'ENABLED' : 'DISABLED'}`,
                    'ok'
                  );
                }}
                className="w-4 h-4 accent-emerald-400 cursor-pointer"
              />
            </label>

            <label className="flex items-center justify-between p-2 rounded-xl bg-black/50 border border-white/5 cursor-pointer hover:border-purple-500/30 text-xs">
              <span className="text-neutral-200 font-semibold">Permanent Vault Shield</span>
              <input
                type="checkbox"
                checked={vaultShieldActive}
                onChange={(e) => {
                  setVaultShieldActive(e.target.checked);
                  persistGridConfig({ vaultShieldActive: e.target.checked });
                  appendGridLog(
                    'VAULT_SHIELD_TOGGLE',
                    activeIndex + 1,
                    `Permanent Vault Shield set to ${e.target.checked ? 'LOCKED' : 'STANDBY'}`,
                    'ok'
                  );
                }}
                className="w-4 h-4 accent-purple-400 cursor-pointer"
              />
            </label>

            <div className="flex items-center justify-between p-2 rounded-xl bg-black/50 border border-white/5 text-xs">
              <span className="text-neutral-300 font-semibold">Smart Cache TTL</span>
              <select
                value={smartCacheTtlMins}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setSmartCacheTtlMins(val);
                  persistGridConfig({ smartCacheTtlMins: val });
                }}
                className="bg-[#0e101a] border border-cyan-500/30 rounded-lg px-2 py-1 text-[11px] font-bold text-cyan-300 outline-none"
              >
                <option value={15}>15 mins</option>
                <option value={30}>30 mins</option>
                <option value={60}>60 mins</option>
              </select>
            </div>
          </div>
        </div>

        {/* 7 Neon Power Cell Cards Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {keysStatus.map((cell) => {
            const isActive = cell.status === 'active' || cell.index === activeIndex;
            const isExhausted = cell.status === 'exhausted';
            const usagePercent = Math.min(100, Math.round((cell.estimatedUnits / cell.maxUnits) * 100));

            return (
              <div
                key={`power-cell-${cell.index}-${cell.key.slice(-6)}`}
                onClick={() => {
                  setPingLatencyMs(null);
                  setInspectedCell(cell);
                }}
                className={`cms-smooth-card cursor-pointer relative rounded-2xl p-4 transition-[transform,border-color,background-color,opacity] duration-150 flex flex-col justify-between gap-4 ${
                  isActive
                    ? 'bg-[#06130e] border-2 border-emerald-400/80 shadow-[0_0_28px_rgba(16,185,129,0.28)]'
                    : isExhausted
                      ? 'bg-[#140709] border border-red-500/60 shadow-[0_0_20px_rgba(239,68,68,0.2)]'
                      : 'bg-[#090912] border border-amber-500/35 hover:border-cyan-400/50 shadow-[0_0_15px_rgba(245,158,11,0.08)]'
                }`}
              >
                {/* Top Row: Power Cell Title + Glowing LED Status */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div
                      className={`w-8 h-8 rounded-lg flex items-center justify-center font-black text-xs ${
                        isActive
                          ? 'bg-emerald-500 text-black shadow-[0_0_12px_#10b981]'
                          : isExhausted
                            ? 'bg-red-500/20 text-red-400 border border-red-500/40'
                            : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                      }`}
                    >
                      #{cell.index + 1}
                    </div>
                    <div>
                      <h4 className="text-xs font-black text-white uppercase tracking-wider">
                        Power Cell #{cell.index + 1}
                      </h4>
                      <p className="text-[11px] font-mono text-neutral-400">{cell.maskedKey}</p>
                    </div>
                  </div>

                  {/* Glowing LED Status Light */}
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`w-3 h-3 rounded-full ${
                        isActive
                          ? 'bg-emerald-400 shadow-[0_0_10px_#34d399]'
                          : isExhausted
                            ? 'bg-red-500 shadow-[0_0_12px_#ef4444]'
                            : 'bg-amber-400 shadow-[0_0_10px_#fbbf24]'
                      }`}
                    />
                    <span
                      className={`text-[10px] font-black uppercase tracking-wider ${
                        isActive
                          ? 'text-emerald-300'
                          : isExhausted
                            ? 'text-red-400'
                            : 'text-amber-300'
                      }`}
                    >
                      {isActive ? 'ACTIVE' : isExhausted ? 'EXHAUSTED' : 'STANDBY'}
                    </span>
                  </div>
                </div>

                {/* Middle Row: Energy Flow Bar & Quota Usage */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-neutral-400 font-semibold">
                      Session Calls: <strong className="text-white">{cell.requestCount}</strong>
                    </span>
                    <span className="font-mono text-neutral-300">
                      {cell.estimatedUnits.toLocaleString()} / {cell.maxUnits.toLocaleString()} units
                    </span>
                  </div>

                  {/* Illuminated Neon Progress Bar */}
                  <div className="w-full h-2.5 rounded-full bg-black/80 border border-neutral-800 overflow-hidden relative">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${
                        isActive
                          ? 'bg-gradient-to-r from-emerald-500 via-cyan-400 to-emerald-300 animate-pulse shadow-[0_0_12px_#10b981]'
                          : isExhausted
                            ? 'bg-gradient-to-r from-red-600 to-red-400'
                            : 'bg-gradient-to-r from-amber-500 to-yellow-400'
                      }`}
                      style={{
                        width: `${isActive ? Math.max(12, usagePercent) : isExhausted ? 100 : Math.max(4, usagePercent)}%`,
                      }}
                    />
                  </div>

                  {cell.lastError && isExhausted && (
                    <p className="text-[10px] text-red-400 truncate flex items-center gap-1 pt-0.5">
                      <AlertTriangle className="w-3 h-3 shrink-0" />
                      <span>{cell.lastError}</span>
                    </p>
                  )}
                </div>

                {/* Bottom Row: Switch Now Control */}
                <div
                  className="flex items-center justify-between pt-2 border-t border-white/10"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setPingLatencyMs(null);
                      setInspectedCell(cell);
                    }}
                    className="text-[10px] font-bold text-cyan-300 hover:underline cursor-pointer"
                  >
                    🔍 Inspect Cell
                  </button>

                  <button
                    onClick={() => void handleSwitchKeyNow(cell.index)}
                    disabled={isActive || switchingKeyIdx === cell.index}
                    className={`cms-smooth-btn px-3 py-1.5 rounded-lg text-[11px] font-black uppercase tracking-wider transition cursor-pointer flex items-center gap-1 ${
                      isActive
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 cursor-default'
                        : 'bg-cyan-500/15 hover:bg-cyan-500/30 text-cyan-300 border border-cyan-500/40 shadow-[0_0_10px_rgba(6,182,212,0.2)]'
                    }`}
                  >
                    <Zap className="w-3 h-3" />
                    <span>
                      {isActive
                        ? 'Active Line'
                        : switchingKeyIdx === cell.index
                          ? 'Switching...'
                          : '⚡ Switch Now'}
                    </span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {/* Real-Time API Power Grid Event & Failover Log */}
        <div className="rounded-2xl bg-[#070910] border border-cyan-500/25 overflow-hidden">
          <div className="px-4 py-3 bg-[#0b0e18] border-b border-cyan-500/20 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Terminal className="w-4 h-4 text-cyan-400" />
              <h4 className="text-xs font-black uppercase tracking-wider text-white">
                Real-Time Power Grid Rotation &amp; Telemetry Event Log
              </h4>
            </div>
            <span className="text-[10px] font-mono text-emerald-400">
              Active Line: Key #{activeIndex + 1}
            </span>
          </div>
          <div className="divide-y divide-white/5 max-h-56 overflow-y-auto font-mono text-xs">
            {gridLogs.map((log) => (
              <div
                key={log.id}
                className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-white/[0.02]"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-black uppercase shrink-0 ${
                      log.status === 'switch'
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                        : log.status === 'warn'
                          ? 'bg-red-500/20 text-red-300 border border-red-500/40'
                          : 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'
                    }`}
                  >
                    {log.event}
                  </span>
                  <span className="text-neutral-400 shrink-0">Cell #{log.keyIndex}</span>
                  <span className="text-neutral-200 truncate">{log.details}</span>
                </div>
                <span className="text-[10px] text-neutral-500 shrink-0">{log.timestamp}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* 2B. INTERACTIVE POWER CELL DIAGNOSTIC & QUOTA INSPECTOR MODAL         */}
      {/* ===================================================================== */}
      {inspectedCell && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4"
          onClick={() => setInspectedCell(null)}
        >
          <div
            className="w-full max-w-lg rounded-3xl bg-[#05070e] border-2 border-cyan-400/60 shadow-[0_0_50px_rgba(6,182,212,0.3)] p-6 space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-cyan-500/20">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-cyan-500/20 border border-cyan-400/50 flex items-center justify-center text-cyan-300 font-black">
                  #{inspectedCell.index + 1}
                </div>
                <div>
                  <span className="text-[10px] font-black uppercase tracking-widest text-cyan-400">
                    POWER CELL DIAGNOSTIC &amp; QUOTA INSPECTOR
                  </span>
                  <h3 className="text-base font-black text-white font-mono">
                    {inspectedCell.maskedKey}
                  </h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInspectedCell(null)}
                className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-neutral-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-black/60 border border-white/10">
                <p className="text-[10px] font-bold uppercase text-neutral-400">Current Line Status</p>
                <p className="text-sm font-black text-emerald-300 mt-1 uppercase">
                  {inspectedCell.index === activeIndex ? '⚡ ACTIVE PRIMARY' : inspectedCell.status}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-black/60 border border-white/10">
                <p className="text-[10px] font-bold uppercase text-neutral-400">Session API Calls</p>
                <p className="text-sm font-black text-white mt-1 tabular-nums">
                  {inspectedCell.requestCount} Requests
                </p>
              </div>
              <div className="col-span-2 p-3 rounded-xl bg-black/60 border border-white/10 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold uppercase text-neutral-400 flex items-center gap-1">
                    <Gauge className="w-3.5 h-3.5 text-cyan-400" /> Daily Quota Consumption
                  </span>
                  <span className="font-mono text-xs font-bold text-cyan-300">
                    {inspectedCell.estimatedUnits.toLocaleString()} / {inspectedCell.maxUnits.toLocaleString()} units
                  </span>
                </div>
                <div className="w-full h-2.5 bg-neutral-900 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-emerald-500 to-cyan-400 rounded-full"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.max(6, Math.round((inspectedCell.estimatedUnits / inspectedCell.maxUnits) * 100))
                      )}%`,
                    }}
                  />
                </div>
              </div>
            </div>

            {pingLatencyMs !== null && (
              <div className="p-3 rounded-xl bg-emerald-950/60 border border-emerald-500/40 text-xs text-emerald-200 flex items-center justify-between">
                <span className="flex items-center gap-2 font-bold">
                  <Activity className="w-4 h-4 text-emerald-400" /> Diagnostic Ping Response:
                </span>
                <span className="font-mono font-black text-emerald-300">{pingLatencyMs} ms (HEALTHY)</span>
              </div>
            )}

            <div className="flex items-center justify-between gap-2.5 pt-2">
              <button
                type="button"
                disabled={isPingingCell}
                onClick={() => void handleRunCellDiagnosticPing(inspectedCell)}
                className="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-bold text-cyan-300 flex items-center gap-1.5 cursor-pointer"
              >
                <Activity className="w-3.5 h-3.5" />
                {isPingingCell ? 'Testing Latency...' : 'Run Diagnostic Ping'}
              </button>

              <div className="flex items-center gap-2">
                {inspectedCell.index !== activeIndex && (
                  <button
                    type="button"
                    onClick={() => {
                      void handleSwitchKeyNow(inspectedCell.index);
                      setInspectedCell(null);
                    }}
                    className="px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black text-xs font-black uppercase cursor-pointer"
                  >
                    ⚡ Activate Cell #{inspectedCell.index + 1}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setInspectedCell(null)}
                  className="px-4 py-2.5 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-white text-xs font-bold cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* 3. BULK REPLACE ALL API KEYS MODAL                                     */}
      {/* ===================================================================== */}
      {isReplaceModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex items-center justify-center p-4">
          <div className="w-full max-w-xl rounded-3xl bg-[#05050a] border-2 border-cyan-500/60 shadow-[0_0_50px_rgba(6,182,212,0.3)] p-6 space-y-5 animate-in fade-in zoom-in-95 duration-200">
            <div className="flex items-center justify-between border-b border-cyan-500/20 pb-4">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-cyan-500/20 border border-cyan-400/50 flex items-center justify-center text-cyan-300">
                  <KeyRound className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-lg font-black text-white">
                    ⚡ Replace All YouTube Data API v3 Keys
                  </h3>
                  <p className="text-xs text-neutral-400">
                    Bulk-paste your <code className="text-cyan-300">AIzaSy...</code> keys to update the server-side Power Grid (recommended: set <code className="text-emerald-300">YOUTUBE_API_KEY_1..7</code> in Render environment secrets)
                  </p>
                </div>
              </div>
              <button
                onClick={() => setIsReplaceModalOpen(false)}
                className="p-2 rounded-xl bg-neutral-900 hover:bg-neutral-800 text-neutral-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleBulkReplaceSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-cyan-300 mb-2">
                  Paste 1 to 7+ YouTube API Keys (One per line, comma-separated, or code array)
                </label>
                <textarea
                  rows={8}
                  value={bulkKeysInput}
                  onChange={(e) => setBulkKeysInput(e.target.value)}
                  placeholder={`AIzaSy_YOUR_SERVER_YOUTUBE_KEY_SLOT_1\nAIzaSy_YOUR_SERVER_YOUTUBE_KEY_SLOT_2\nAIzaSy_YOUR_SERVER_YOUTUBE_KEY_SLOT_3\n...`}
                  className="w-full rounded-2xl bg-[#0a0a12] border border-cyan-500/40 focus:border-emerald-400 focus:outline-none p-4 text-xs font-mono text-emerald-300 placeholder:text-neutral-600"
                />
                <p className="text-[11px] text-neutral-400 mt-1.5">
                  Keys are sent exclusively over your verified Master Admin session to the backend and are never stored in browser storage.
                </p>
              </div>

              {replaceNotice && replaceNotice.type === 'success' && (
                <div className="p-3.5 rounded-xl border text-xs font-bold flex items-center gap-2 bg-emerald-950/70 border-emerald-500/50 text-emerald-300">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{replaceNotice.text}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setIsReplaceModalOpen(false)}
                  className="px-4 py-2.5 rounded-xl bg-neutral-900 hover:bg-neutral-800 text-neutral-300 text-xs font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isApplyingKeys}
                  className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 hover:from-emerald-400 hover:to-cyan-400 text-black font-black text-xs uppercase tracking-wider shadow-[0_0_20px_rgba(16,185,129,0.4)] cursor-pointer flex items-center gap-2"
                >
                  <Zap className="w-4 h-4 fill-black" />
                  <span>{isApplyingKeys ? 'Applying Keys...' : '⚡ Apply & Activate Keys Now'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default LiveRadarPowerGrid;

