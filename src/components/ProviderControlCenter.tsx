import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clock,
  Globe,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
  Wifi,
  Wrench,
  X,
  Edit3,
} from 'lucide-react';
import {
  deleteStreamProviderConfig,
  saveStreamProviderConfig,
  seedDefaultStreamProvidersToFirestore,
  subscribeToStreamProviders,
} from '../services/streamProviders/providerRegistryService';
import { testProviderConnectivity } from '../services/streamProviders/adapters';
import {
  ProviderConnectivityTestResult,
  ProviderKind,
  StreamPlayerMode,
  StreamProviderConfig,
} from '../services/streamProviders/types';

interface ProviderControlCenterProps {
  onShowToast?: (msg: string) => void;
}

const KIND_LABELS: Record<ProviderKind, string> = {
  'direct-storage': 'Direct Storage / CDN',
  'archive-org': 'Archive.org Resolver',
  'custom-http': 'Custom Direct Stream',
  'metadata-discovery': 'Metadata Discovery',
};

const BUILTIN_PROTECTED_IDS = new Set([
  'direct-storage',
  'archive-org',
  'meta-tmdb',
  'meta-imdb',
  'meta-jikan',
  'meta-anilist',
  'meta-cinemeta',
]);

export const ProviderControlCenter: React.FC<ProviderControlCenterProps> = ({
  onShowToast,
}) => {
  const [providers, setProviders] = useState<StreamProviderConfig[]>([]);
  const [filterGroup, setFilterGroup] = useState<'all' | 'streams' | 'metadata'>('all');
  const [testingIds, setTestingIds] = useState<Record<string, boolean>>({});
  const [testResults, setTestResults] = useState<Record<string, ProviderConnectivityTestResult>>({});
  const [isTestingAll, setIsTestingAll] = useState(false);
  const [isSeeding, setIsSeeding] = useState(false);
  const [editingProvider, setEditingProvider] = useState<StreamProviderConfig | null>(null);
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  const [expandedLogsId, setExpandedLogsId] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // Modal form state
  const [formId, setFormId] = useState('');
  const [formName, setFormName] = useState('');
  const [formKind, setFormKind] = useState<ProviderKind>('custom-http');
  const [formBaseUrl, setFormBaseUrl] = useState('');
  const [formTemplate, setFormTemplate] = useState('');
  const [formPlayerMode, setFormPlayerMode] = useState<StreamPlayerMode>('native');
  const [formPriority, setFormPriority] = useState(5);
  const [formTimeoutMs, setFormTimeoutMs] = useState(9000);
  const [formMovies, setFormMovies] = useState(true);
  const [formSeries, setFormSeries] = useState(true);
  const [formAnime, setFormAnime] = useState(false);
  const [formLiveTv, setFormLiveTv] = useState(false);
  const [formDescription, setFormDescription] = useState('');

  useEffect(() => {
    const unsub = subscribeToStreamProviders((list) => {
      setProviders(list);
    });
    return () => unsub();
  }, []);

  const filteredProviders = useMemo(() => {
    if (filterGroup === 'streams') {
      return providers.filter((p) => p.kind !== 'metadata-discovery');
    }
    if (filterGroup === 'metadata') {
      return providers.filter((p) => p.kind === 'metadata-discovery');
    }
    return providers;
  }, [providers, filterGroup]);

  const summary = useMemo(() => {
    const streamOnes = providers.filter((p) => p.kind !== 'metadata-discovery');
    const metaOnes = providers.filter((p) => p.kind === 'metadata-discovery');
    const totalSuccess = providers.reduce((sum, p) => sum + (p.stats?.successCount || 0), 0);
    const totalFail = providers.reduce((sum, p) => sum + (p.stats?.failureCount || 0), 0);
    const rate = totalSuccess + totalFail > 0 ? Math.round((totalSuccess / (totalSuccess + totalFail)) * 100) : 100;
    return {
      activeStreams: streamOnes.filter((p) => p.enabled).length,
      totalStreams: streamOnes.length,
      activeMeta: metaOnes.filter((p) => p.enabled).length,
      totalMeta: metaOnes.length,
      totalSuccess,
      totalFail,
      rate,
    };
  }, [providers]);

  const openNewModal = () => {
    setIsCreatingNew(true);
    setEditingProvider(null);
    setFormId(`custom_${Date.now().toString(36)}`);
    setFormName('');
    setFormKind('custom-http');
    setFormBaseUrl('https://');
    setFormTemplate('https://example.com/api/stream?id={tmdbId}&s={season}&e={episode}');
    setFormPlayerMode('native');
    setFormPriority(4);
    setFormTimeoutMs(9000);
    setFormMovies(true);
    setFormSeries(true);
    setFormAnime(false);
    setFormLiveTv(false);
    setFormDescription('');
  };

  const openEditModal = (p: StreamProviderConfig) => {
    setIsCreatingNew(false);
    setEditingProvider(p);
    setFormId(p.id);
    setFormName(p.name);
    setFormKind(p.kind);
    setFormBaseUrl(p.baseUrl || '');
    setFormTemplate(p.streamUrlTemplate || '');
    setFormPlayerMode(p.playerMode);
    setFormPriority(p.priority);
    setFormTimeoutMs(p.timeoutMs || 9000);
    setFormMovies(p.supportsMovies);
    setFormSeries(p.supportsSeries);
    setFormAnime(p.supportsAnime);
    setFormLiveTv(p.supportsLiveTv);
    setFormDescription(p.description || '');
  };

  const handleSaveProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formName.trim() || !formBaseUrl.trim()) {
      onShowToast?.('Provider name and Base URL are required.');
      return;
    }
    setIsSaving(true);
    try {
      const target: StreamProviderConfig = {
        id: formId.trim().replace(/[^a-zA-Z0-9_-]/g, '_') || `provider_${Date.now()}`,
        name: formName.trim(),
        kind: formKind,
        enabled: editingProvider ? editingProvider.enabled : true,
        priority: Math.max(1, Math.min(999, Number(formPriority) || 10)),
        timeoutMs: Math.max(2000, Math.min(30000, Number(formTimeoutMs) || 9000)),
        baseUrl: formBaseUrl.trim(),
        streamUrlTemplate: formTemplate.trim() || undefined,
        playerMode: formPlayerMode,
        supportsMovies: formMovies,
        supportsSeries: formSeries,
        supportsAnime: formAnime,
        supportsLiveTv: formLiveTv,
        description: formDescription.trim(),
        updatedAt: new Date().toISOString(),
        stats: editingProvider?.stats || {
          successCount: 0,
          failureCount: 0,
          avgResponseMs: 0,
          recentErrors: [],
        },
      };
      await saveStreamProviderConfig(target);
      onShowToast?.(`Saved provider "${target.name}" to Firestore.`);
      setEditingProvider(null);
      setIsCreatingNew(false);
    } catch (err: any) {
      onShowToast?.(err?.message || 'Failed to save provider config.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleToggleEnabled = async (p: StreamProviderConfig) => {
    try {
      await saveStreamProviderConfig({
        ...p,
        enabled: !p.enabled,
        updatedAt: new Date().toISOString(),
      });
      onShowToast?.(`${p.name} ${!p.enabled ? 'enabled' : 'disabled'}.`);
    } catch (err: any) {
      onShowToast?.(err?.message || 'Failed to update provider status.');
    }
  };

  const handleAdjustPriority = async (p: StreamProviderConfig, delta: number) => {
    const nextPriority = Math.max(1, Math.min(999, (p.priority || 10) + delta));
    if (nextPriority === p.priority) return;
    try {
      await saveStreamProviderConfig({
        ...p,
        priority: nextPriority,
        updatedAt: new Date().toISOString(),
      });
    } catch (err: any) {
      onShowToast?.(err?.message || 'Failed to reorder priority.');
    }
  };

  const handleDelete = async (p: StreamProviderConfig) => {
    if (BUILTIN_PROTECTED_IDS.has(p.id)) {
      onShowToast?.('Built-in core providers can be disabled instead of deleted.');
      return;
    }
    try {
      await deleteStreamProviderConfig(p.id);
      onShowToast?.(`Deleted custom provider "${p.name}".`);
    } catch (err: any) {
      onShowToast?.(err?.message || 'Failed to delete provider.');
    }
  };

  const handleTestOne = async (p: StreamProviderConfig) => {
    setTestingIds((prev) => ({ ...prev, [p.id]: true }));
    try {
      const result = await testProviderConnectivity(p);
      setTestResults((prev) => ({ ...prev, [p.id]: result }));
      const updatedStats = {
        ...p.stats,
        avgResponseMs: result.latencyMs || p.stats.avgResponseMs,
        lastCheckedAt: result.checkedAt,
        lastError: result.ok ? p.stats.lastError : result.message,
        recentErrors: result.ok
          ? p.stats.recentErrors
          : [{ at: result.checkedAt, reason: result.message, url: p.baseUrl }, ...(p.stats.recentErrors || [])].slice(0, 6),
      };
      await saveStreamProviderConfig({ ...p, stats: updatedStats }).catch(() => {});
    } finally {
      setTestingIds((prev) => ({ ...prev, [p.id]: false }));
    }
  };

  const handleTestAll = async () => {
    setIsTestingAll(true);
    try {
      await Promise.all(filteredProviders.map((p) => handleTestOne(p)));
      onShowToast?.(`Tested ${filteredProviders.length} providers.`);
    } finally {
      setIsTestingAll(false);
    }
  };

  const handleSeedFirestore = async () => {
    setIsSeeding(true);
    try {
      const count = await seedDefaultStreamProvidersToFirestore();
      onShowToast?.(
        count > 0
          ? `Synced ${count} default providers into Firestore.`
          : 'All default providers are already synced in Firestore.'
      );
    } catch (err: any) {
      onShowToast?.(err?.message || 'Failed to sync defaults to Firestore.');
    } finally {
      setIsSeeding(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Global Controls */}
      <div className="bg-[#0d0e15] border border-cyan-500/30 rounded-3xl p-5 sm:p-6 shadow-[0_0_32px_rgba(6,182,212,0.12)] space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-white/10 pb-4">
          <div className="flex items-start gap-3.5">
            <div className="w-12 h-12 rounded-2xl bg-cyan-500/15 border border-cyan-400/40 flex items-center justify-center text-cyan-300 shrink-0">
              <Server className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-lg sm:text-xl font-black text-white tracking-tight">
                Stream Providers, Extractors &amp; Discovery Control Center
              </h2>
              <p className="text-xs text-neutral-400 mt-0.5 max-w-2xl">
                Manage authorized stream extractors, Smart Auto-Server priority, Web Player fallback, timeouts, and metadata discovery endpoints. Health metrics reflect real playback verification.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleSeedFirestore}
              disabled={isSeeding}
              className="px-3.5 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-neutral-200 flex items-center gap-1.5 cursor-pointer transition disabled:opacity-50"
            >
              {isSeeding ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              Sync Defaults
            </button>
            <button
              type="button"
              onClick={handleTestAll}
              disabled={isTestingAll}
              className="px-3.5 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/40 text-xs font-bold text-emerald-200 flex items-center gap-1.5 cursor-pointer transition disabled:opacity-50"
            >
              {isTestingAll ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wifi className="w-3.5 h-3.5" />}
              Test All
            </button>
            <button
              type="button"
              onClick={openNewModal}
              className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-black flex items-center gap-1.5 cursor-pointer transition shadow-lg shadow-cyan-500/20"
            >
              <Plus className="w-4 h-4" />
              Add Provider
            </button>
          </div>
        </div>

        {/* Live KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-2xl bg-white/[0.03] border border-white/10 p-3.5">
            <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">Active Stream Servers</p>
            <p className="text-xl font-black text-white mt-1 tabular-nums">
              {summary.activeStreams} <span className="text-xs font-bold text-neutral-500">/ {summary.totalStreams}</span>
            </p>
          </div>
          <div className="rounded-2xl bg-white/[0.03] border border-white/10 p-3.5">
            <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">Discovery Endpoints</p>
            <p className="text-xl font-black text-cyan-300 mt-1 tabular-nums">
              {summary.activeMeta} <span className="text-xs font-bold text-neutral-500">/ {summary.totalMeta}</span>
            </p>
          </div>
          <div className="rounded-2xl bg-white/[0.03] border border-white/10 p-3.5">
            <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">Verified Playbacks</p>
            <p className="text-xl font-black text-emerald-400 mt-1 tabular-nums">{summary.totalSuccess}</p>
          </div>
          <div className="rounded-2xl bg-white/[0.03] border border-white/10 p-3.5">
            <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">Playback Health Rate</p>
            <p className="text-xl font-black text-amber-300 mt-1 tabular-nums">{summary.rate}%</p>
          </div>
        </div>

        {/* Filter Tabs */}
        <div className="flex items-center gap-2">
          {([
            { id: 'all', label: `All (${providers.length})` },
            { id: 'streams', label: `Stream Extractors (${summary.totalStreams})` },
            { id: 'metadata', label: `Metadata Discovery (${summary.totalMeta})` },
          ] as const).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilterGroup(tab.id)}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-bold border cursor-pointer transition ${
                filterGroup === tab.id
                  ? 'bg-cyan-500/20 border-cyan-400/50 text-cyan-200'
                  : 'bg-white/5 border-white/10 text-neutral-400 hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Providers List */}
      <div className="space-y-3">
        {filteredProviders.map((provider) => {
          const isTesting = Boolean(testingIds[provider.id]);
          const liveTest = testResults[provider.id];
          const sCount = provider.stats?.successCount || 0;
          const fCount = provider.stats?.failureCount || 0;
          const healthPct = sCount + fCount > 0 ? Math.round((sCount / (sCount + fCount)) * 100) : null;
          const isMeta = provider.kind === 'metadata-discovery';
          const logsOpen = expandedLogsId === provider.id;

          return (
            <div
              key={provider.id}
              className={`rounded-2xl border p-4 sm:p-5 transition ${
                provider.enabled
                  ? 'bg-[#10121b] border-white/12'
                  : 'bg-[#0b0c12] border-white/5 opacity-70'
              }`}
            >
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="space-y-1.5 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2 py-0.5 rounded-lg bg-white/10 text-[10px] font-black text-cyan-300 tabular-nums">
                      P{provider.priority}
                    </span>
                    <h3 className="text-sm sm:text-base font-black text-white truncate">
                      {provider.name}
                    </h3>
                    <span className="px-2 py-0.5 rounded-lg bg-white/5 border border-white/10 text-[10px] font-bold text-neutral-300">
                      {KIND_LABELS[provider.kind] || provider.kind}
                    </span>
                    {!isMeta && (
                      <span className="px-2 py-0.5 rounded-lg text-[10px] font-black uppercase bg-emerald-500/20 text-emerald-300 border border-emerald-400/30">
                        Direct Native
                      </span>
                    )}
                    <span
                      className={`px-2 py-0.5 rounded-lg text-[10px] font-black ${
                        provider.enabled
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-rose-500/15 text-rose-300'
                      }`}
                    >
                      {provider.enabled ? 'ENABLED' : 'DISABLED'}
                    </span>
                  </div>

                  <p className="text-xs text-neutral-400 font-mono truncate">
                    {provider.baseUrl}
                    {provider.streamUrlTemplate ? ` · ${provider.streamUrlTemplate}` : ''}
                  </p>
                  {provider.description && (
                    <p className="text-xs text-neutral-400">{provider.description}</p>
                  )}

                  {/* Capabilities & Real Health Metrics */}
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-1 text-[11px] text-neutral-300">
                    <span className="flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                      Success: <strong className="text-white tabular-nums">{sCount}</strong>
                    </span>
                    <span className="flex items-center gap-1">
                      <AlertTriangle className="w-3.5 h-3.5 text-rose-400" />
                      Failures: <strong className="text-white tabular-nums">{fCount}</strong>
                    </span>
                    <span className="flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5 text-cyan-400" />
                      Avg: <strong className="text-white tabular-nums">{provider.stats?.avgResponseMs || 0}ms</strong>
                    </span>
                    <span className="text-neutral-400">
                      Timeout: <strong className="text-neutral-200 tabular-nums">{provider.timeoutMs}ms</strong>
                    </span>
                    {healthPct !== null && (
                      <span className="text-emerald-300 font-bold tabular-nums">
                        Health: {healthPct}%
                      </span>
                    )}
                    <span className="text-neutral-500">
                      {[
                        provider.supportsMovies ? 'Movies' : '',
                        provider.supportsSeries ? 'Series' : '',
                        provider.supportsAnime ? 'Anime' : '',
                        provider.supportsLiveTv ? 'Live TV' : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </div>

                  {/* Live Test Banner */}
                  {liveTest && (
                    <div
                      className={`mt-2 px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-2 ${
                        liveTest.ok
                          ? 'bg-emerald-500/15 border border-emerald-400/30 text-emerald-200'
                          : 'bg-rose-500/15 border border-rose-400/30 text-rose-200'
                      }`}
                    >
                      {liveTest.ok ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>{liveTest.message}</span>
                    </div>
                  )}
                </div>

                {/* Action Buttons */}
                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleAdjustPriority(provider, -1)}
                    title="Increase Priority"
                    className="p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-neutral-300 hover:text-white cursor-pointer transition"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAdjustPriority(provider, 1)}
                    title="Decrease Priority"
                    className="p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-neutral-300 hover:text-white cursor-pointer transition"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleTestOne(provider)}
                    disabled={isTesting}
                    className="px-3 py-2 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/35 text-xs font-bold text-cyan-200 flex items-center gap-1.5 cursor-pointer transition disabled:opacity-50"
                  >
                    {isTesting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                    Test
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditModal(provider)}
                    className="px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-neutral-200 flex items-center gap-1.5 cursor-pointer transition"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleEnabled(provider)}
                    className={`px-3 py-2 rounded-xl text-xs font-black border cursor-pointer transition ${
                      provider.enabled
                        ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-200 hover:bg-emerald-500/30'
                        : 'bg-white/5 border-white/10 text-neutral-400 hover:text-white'
                    }`}
                  >
                    {provider.enabled ? 'On' : 'Off'}
                  </button>
                  {(provider.stats?.recentErrors?.length || 0) > 0 && (
                    <button
                      type="button"
                      onClick={() => setExpandedLogsId(logsOpen ? null : provider.id)}
                      className="px-2.5 py-2 rounded-xl bg-rose-500/15 border border-rose-400/30 text-xs font-bold text-rose-200 cursor-pointer"
                    >
                      Logs ({provider.stats.recentErrors.length})
                    </button>
                  )}
                  {!BUILTIN_PROTECTED_IDS.has(provider.id) && (
                    <button
                      type="button"
                      onClick={() => handleDelete(provider)}
                      title="Delete Custom Provider"
                      className="p-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/30 text-rose-300 cursor-pointer transition"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Error Logs Drawer */}
              {logsOpen && provider.stats?.recentErrors?.length > 0 && (
                <div className="mt-3 pt-3 border-t border-white/10 space-y-1.5">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-rose-300">
                    Recent Failure Logs
                  </p>
                  {provider.stats.recentErrors.map((err, i) => (
                    <div
                      key={`${provider.id}-err-${i}`}
                      className="px-3 py-2 rounded-xl bg-black/40 border border-rose-500/20 text-[11px] text-neutral-300 flex flex-col sm:flex-row sm:items-center justify-between gap-1"
                    >
                      <span className="text-rose-200 font-medium break-all">{err.reason}</span>
                      <span className="text-neutral-500 font-mono shrink-0">
                        {new Date(err.at).toLocaleString()}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Add / Edit Provider Modal */}
      {(isCreatingNew || editingProvider) && (
        <div className="fixed inset-0 z-[120] bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveProvider}
            className="w-full max-w-lg max-h-[90dvh] overflow-y-auto bg-[#121420] border border-cyan-500/40 rounded-3xl p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h3 className="text-base font-black text-white flex items-center gap-2">
                <Wrench className="w-4 h-4 text-cyan-400" />
                {isCreatingNew ? 'Add Stream / Discovery Provider' : `Edit ${editingProvider?.name}`}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setIsCreatingNew(false);
                  setEditingProvider(null);
                }}
                className="p-1.5 rounded-full hover:bg-white/10 text-neutral-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-neutral-400 mb-1">Provider ID</label>
                <input
                  type="text"
                  value={formId}
                  onChange={(e) => setFormId(e.target.value)}
                  disabled={!isCreatingNew}
                  required
                  className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/15 text-xs text-white disabled:opacity-50"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-neutral-400 mb-1">Display Name</label>
                <input
                  type="text"
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  required
                  placeholder="e.g. Fast CDN Mirror"
                  className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/15 text-xs text-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-neutral-400 mb-1">Adapter Type</label>
                <select
                  value={formKind}
                  onChange={(e) => setFormKind(e.target.value as ProviderKind)}
                  disabled={!isCreatingNew && BUILTIN_PROTECTED_IDS.has(formId)}
                  className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/15 text-xs text-white disabled:opacity-50"
                >
                  <option value="custom-http">Custom Direct HTTP/JSON</option>
                  <option value="direct-storage">Direct Storage</option>
                  <option value="archive-org">Archive.org</option>
                  <option value="metadata-discovery">Metadata Discovery</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-neutral-400 mb-1">Player Mode</label>
                <select
                  value={formPlayerMode}
                  onChange={(e) => setFormPlayerMode(e.target.value as StreamPlayerMode)}
                  className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/15 text-xs text-white"
                >
                  <option value="native">Direct Stream (Native)</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-neutral-400 mb-1">Priority (1=Top)</label>
                <input
                  type="number"
                  min={1}
                  max={999}
                  value={formPriority}
                  onChange={(e) => setFormPriority(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/15 text-xs text-white"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-bold text-neutral-400 mb-1">Base URL</label>
              <input
                type="url"
                value={formBaseUrl}
                onChange={(e) => setFormBaseUrl(e.target.value)}
                required
                placeholder="https://..."
                className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/15 text-xs text-white font-mono"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-neutral-400 mb-1">
                Stream URL Template (supports {'{id}'}, {'{tmdbId}'}, {'{imdbId}'}, {'{title}'}, {'{season}'}, {'{episode}'})
              </label>
              <input
                type="text"
                value={formTemplate}
                onChange={(e) => setFormTemplate(e.target.value)}
                placeholder="https://.../stream?id={tmdbId}&s={season}&e={episode}"
                className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/15 text-xs text-white font-mono"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-neutral-400 mb-1">Request Timeout (ms)</label>
                <input
                  type="number"
                  min={2000}
                  max={30000}
                  step={500}
                  value={formTimeoutMs}
                  onChange={(e) => setFormTimeoutMs(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/15 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-neutral-400 mb-1">Notes</label>
                <input
                  type="text"
                  value={formDescription}
                  onChange={(e) => setFormDescription(e.target.value)}
                  placeholder="Optional admin notes"
                  className="w-full px-3 py-2 rounded-xl bg-black/40 border border-white/15 text-xs text-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
              {[
                { label: 'Movies', val: formMovies, set: setFormMovies },
                { label: 'Series', val: formSeries, set: setFormSeries },
                { label: 'Anime', val: formAnime, set: setFormAnime },
                { label: 'Live TV', val: formLiveTv, set: setFormLiveTv },
              ].map((cap) => (
                <label
                  key={cap.label}
                  className="flex items-center gap-2 px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-xs font-bold text-neutral-200 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={cap.val}
                    onChange={(e) => cap.set(e.target.checked)}
                    className="accent-cyan-400"
                  />
                  {cap.label}
                </label>
              ))}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/10">
              <button
                type="button"
                onClick={() => {
                  setIsCreatingNew(false);
                  setEditingProvider(null);
                }}
                className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-bold text-neutral-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSaving}
                className="px-5 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-black flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                Save to Firestore
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

export default ProviderControlCenter;
