import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Link2,
  Lock,
  RotateCcw,
  Save,
  ShieldCheck,
  Timer,
  Unlock,
} from 'lucide-react';
import {
  DEFAULT_MONETAG_DIRECT_URL,
  getTimedAdGateUnlockStatus,
  getVerificationGateEnabled,
  resetAll24hPassesForTesting,
  saveCmsSiteConfig,
  setVerificationGateEnabled,
  useCmsSiteConfig,
} from '../services/cmsConfigService';
import { auth } from '../firebase';
import { AdminFirebaseReauthBanner } from './AdminFirebaseReauthBanner';

interface VerificationPassGateCardProps {
  onShowToast?: (msg: string) => void;
}

type GateNoticeState =
  | { kind: 'gate'; expectedGate: boolean; text: string }
  | { kind: 'info'; text: string };

export const VerificationPassGateCard: React.FC<VerificationPassGateCardProps> = ({
  onShowToast,
}) => {
  const cmsConfig = useCmsSiteConfig();
  const [countdownInput, setCountdownInput] = useState<string>(
    String(cmsConfig.monetization.timedAdGateCountdownSeconds || 15)
  );
  const [sponsorUrlInput, setSponsorUrlInput] = useState<string>(
    cmsConfig.monetization.timedAdGateSponsorUrl || DEFAULT_MONETAG_DIRECT_URL
  );
  const [savingGate, setSavingGate] = useState(false);
  const [resettingPass, setResettingPass] = useState(false);
  const [gateSavedNotice, setGateSavedNotice] = useState<GateNoticeState | null>(null);
  const [passStatusTick, setPassStatusTick] = useState(0);
  const toggleLockRef = useRef(false);
  const noticeTimerRef = useRef<number | null>(null);

  const showNotice = (notice: GateNoticeState, durationMs = 4000) => {
    setGateSavedNotice(notice);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setGateSavedNotice(null);
      noticeTimerRef.current = null;
    }, durationMs);
  };

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setCountdownInput(String(cmsConfig.monetization.timedAdGateCountdownSeconds || 15));
    setSponsorUrlInput(cmsConfig.monetization.timedAdGateSponsorUrl || DEFAULT_MONETAG_DIRECT_URL);
  }, [
    cmsConfig.monetization.timedAdGateCountdownSeconds,
    cmsConfig.monetization.timedAdGateSponsorUrl,
  ]);

  useEffect(() => {
    const onPassChanged = () => setPassStatusTick((v) => v + 1);
    window.addEventListener('anivora-24h-ad-gate-updated', onPassChanged);
    window.addEventListener('anivora-24h-gate-updated', onPassChanged);
    window.addEventListener('anivora-device-binding-updated', onPassChanged);
    window.addEventListener('anivora-cms-config-updated', onPassChanged);
    return () => {
      window.removeEventListener('anivora-24h-ad-gate-updated', onPassChanged);
      window.removeEventListener('anivora-24h-gate-updated', onPassChanged);
      window.removeEventListener('anivora-device-binding-updated', onPassChanged);
      window.removeEventListener('anivora-cms-config-updated', onPassChanged);
    };
  }, []);

  const currentPassStatus = React.useMemo(() => {
    void passStatusTick;
    return getTimedAdGateUnlockStatus(auth.currentUser?.email || auth.currentUser?.uid || null);
  }, [passStatusTick, cmsConfig.monetization.passRevokedAt]);

  // Single canonical source of truth for toggle button, status badge, and banner text
  const gateEnabled = getVerificationGateEnabled(cmsConfig);

  const handleToggleVerificationGate = async () => {
    if (toggleLockRef.current || savingGate) return;
    toggleLockRef.current = true;
    setSavingGate(true);
    const nextEnabled = !gateEnabled;
    try {
      const result = await setVerificationGateEnabled(nextEnabled);
      const confirmedEnabled = result.gateEnabled;
      const msg = result.syncedRemote
        ? confirmedEnabled
          ? '24-Hour Verification Gate ENABLED globally (all users must complete pass).'
          : '24-Hour Verification Gate DISABLED globally (direct watch unlocked).'
        : 'Saved locally — verify Master Admin Firebase session above to sync to all users.';
      showNotice({ kind: 'gate', expectedGate: confirmedEnabled, text: msg }, 4000);
      onShowToast?.(msg);
    } catch (err: any) {
      onShowToast?.('Failed to toggle gate: ' + (err?.message || 'Unknown error'));
    } finally {
      toggleLockRef.current = false;
      setSavingGate(false);
    }
  };

  const handleSaveGateSettings = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const seconds = Math.max(3, Math.min(300, Number(countdownInput) || 15));
    const cleanedUrl = (sponsorUrlInput || '').trim() || DEFAULT_MONETAG_DIRECT_URL;
    setSavingGate(true);
    try {
      const result = await saveCmsSiteConfig({
        monetization: {
          ...cmsConfig.monetization,
          gateEnabled,
          timedAdGateCountdownSeconds: seconds,
          timedAdGateSponsorUrl: cleanedUrl,
        },
      });
      setCountdownInput(String(seconds));
      setSponsorUrlInput(cleanedUrl);
      const msg = result.syncedRemote
        ? `Gate timer (${seconds}s) & redirect URL synced live to Firestore.`
        : `Gate timer (${seconds}s) & redirect URL saved locally — verify Master Admin session to sync globally.`;
      showNotice({ kind: 'info', text: msg }, 4000);
      onShowToast?.(msg);
    } catch (err: any) {
      onShowToast?.('Error saving gate settings: ' + (err?.message || 'Error'));
    } finally {
      setSavingGate(false);
    }
  };

  const handleQuickTimerPreset = async (sec: number) => {
    const clampedSec = Math.max(3, Math.min(300, sec));
    setCountdownInput(String(clampedSec));
    setSavingGate(true);
    try {
      const result = await saveCmsSiteConfig({
        monetization: {
          ...cmsConfig.monetization,
          gateEnabled,
          timedAdGateCountdownSeconds: clampedSec,
        },
      });
      const msg = result.syncedRemote
        ? `Verification timer set to ${clampedSec}s and synced live to Firestore!`
        : `Verification timer set to ${clampedSec}s locally — verify Master Admin session to sync globally.`;
      showNotice({ kind: 'info', text: msg }, 3000);
      onShowToast?.(msg);
    } catch (err: any) {
      onShowToast?.('Error saving timer preset: ' + (err?.message || 'Error'));
    } finally {
      setSavingGate(false);
    }
  };

  const handleRestoreDefaultRedirectUrl = async () => {
    setSponsorUrlInput(DEFAULT_MONETAG_DIRECT_URL);
    setSavingGate(true);
    try {
      const result = await saveCmsSiteConfig({
        monetization: {
          ...cmsConfig.monetization,
          gateEnabled,
          timedAdGateSponsorUrl: DEFAULT_MONETAG_DIRECT_URL,
        },
      });
      const msg = result.syncedRemote
        ? `Default redirect URL restored & synced live (${DEFAULT_MONETAG_DIRECT_URL}).`
        : `Default redirect URL restored locally (${DEFAULT_MONETAG_DIRECT_URL}).`;
      showNotice({ kind: 'info', text: msg }, 3500);
      onShowToast?.(msg);
    } catch (err: any) {
      onShowToast?.('Error restoring default URL: ' + (err?.message || 'Error'));
    } finally {
      setSavingGate(false);
    }
  };

  const handleReset24hPass = async () => {
    setResettingPass(true);
    try {
      const result = await resetAll24hPassesForTesting();
      setPassStatusTick((v) => v + 1);
      const msg = result.syncedRevokeTimestamp
        ? `All 24-hour passes REVOKED (${result.deletedRemoteCount} Firestore + local cleared). Gate ready for testing.`
        : 'Local 24-hour pass reset for testing. Verification Gate is ready.';
      showNotice({ kind: 'info', text: msg }, 4500);
      onShowToast?.(msg);
    } catch (err: any) {
      onShowToast?.('Error resetting pass: ' + (err?.message || 'Error'));
    } finally {
      setResettingPass(false);
    }
  };

  const formatTimeRemaining = (ms: number) => {
    if (ms <= 0) return 'Expired / Locked';
    const totalMins = Math.floor(ms / 60000);
    const hrs = Math.floor(totalMins / 60);
    const mins = totalMins % 60;
    return `${hrs}h ${mins}m left`;
  };

  const visibleNoticeText =
    gateSavedNotice &&
    (gateSavedNotice.kind !== 'gate' || gateSavedNotice.expectedGate === gateEnabled)
      ? gateSavedNotice.text
      : null;

  return (
    <div className="iphone-glass-panel rounded-3xl p-4 sm:p-6 space-y-5 relative overflow-hidden text-white">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-white/10">
        <div className="flex items-start gap-3.5 min-w-0">
          <div
            className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 border ${
              gateEnabled
                ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-300'
                : 'bg-rose-500/15 border-rose-400/35 text-rose-300'
            }`}
          >
            {gateEnabled ? <ShieldCheck className="w-6 h-6" /> : <Unlock className="w-6 h-6" />}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base sm:text-lg font-black text-white tracking-tight">
                24-Hour Verification Pass Gate
              </h2>
              <span
                className={`px-2.5 py-0.5 rounded-lg text-[10px] font-black uppercase tracking-wider border ${
                  gateEnabled
                    ? 'bg-emerald-500/20 border-emerald-400/45 text-emerald-300'
                    : 'bg-rose-500/15 border-rose-400/35 text-rose-300'
                }`}
              >
                {gateEnabled ? 'VERIFICATION GATE: ON' : 'VERIFICATION GATE: OFF'}
              </span>
              <span
                className={`px-2.5 py-0.5 rounded-lg text-[10px] font-bold border tabular-nums ${
                  currentPassStatus.isUnlocked
                    ? 'bg-cyan-500/15 border-cyan-400/35 text-cyan-200'
                    : 'bg-amber-500/15 border-amber-400/35 text-amber-200'
                }`}
              >
                {currentPassStatus.isUnlocked
                  ? `This Device: Active (${formatTimeRemaining(currentPassStatus.remainingMs)})`
                  : 'This Device: Gate Required'}
              </span>
            </div>
            <p className="text-xs text-neutral-300/90 mt-1">
              Enforces per-email + device 24-hour unlock pass, sponsor wait countdown, and instant pass revocation for live testing.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            role="switch"
            aria-checked={gateEnabled}
            onClick={handleToggleVerificationGate}
            disabled={savingGate}
            className={`px-4 py-2.5 rounded-2xl text-xs font-black tracking-wide flex items-center gap-2 cursor-pointer disabled:opacity-50 ${
              gateEnabled
                ? 'iphone-glass-btn-emerald text-emerald-200'
                : 'iphone-glass-btn-danger text-rose-200'
            }`}
          >
            {gateEnabled ? <Lock className="w-4 h-4" /> : <Unlock className="w-4 h-4" />}
            <span>{gateEnabled ? 'Gate Active (Tap to Disable)' : 'Gate Off (Tap to Enable)'}</span>
          </button>

          <button
            type="button"
            onClick={handleReset24hPass}
            disabled={resettingPass}
            className="iphone-glass-btn-amber px-4 py-2.5 rounded-2xl text-xs font-black text-amber-200 flex items-center gap-2 cursor-pointer disabled:opacity-50"
          >
            <RotateCcw className={`w-4 h-4 ${resettingPass ? 'animate-spin' : ''}`} />
            <span>{resettingPass ? 'Revoking...' : 'Reset / Revoke Pass'}</span>
          </button>
        </div>
      </div>

      {visibleNoticeText && (
        <div className="p-3 rounded-2xl text-xs font-bold flex items-center gap-2 border bg-emerald-500/15 border-emerald-400/35 text-emerald-200">
          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
          <span>{visibleNoticeText}</span>
        </div>
      )}

      <form onSubmit={handleSaveGateSettings} noValidate className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
        <div className="lg:col-span-5 iphone-glass-surface rounded-2xl p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <label className="text-[11px] font-black text-amber-300 uppercase tracking-wider flex items-center gap-1.5">
              <Timer className="w-3.5 h-3.5" /> Sponsor Wait Timer (Seconds)
            </label>
            <span className="text-[11px] font-mono font-bold text-neutral-300 tabular-nums">
              Active: {cmsConfig.monetization.timedAdGateCountdownSeconds || 15}s
            </span>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="number"
              min={3}
              max={300}
              value={countdownInput}
              onChange={(e) => setCountdownInput(e.target.value)}
              className="iphone-glass-input w-24 rounded-xl px-3 py-2 text-sm font-black text-white outline-none tabular-nums"
            />
            <div className="flex flex-wrap gap-1.5">
              {[10, 15, 20, 30, 45, 60].map((sec) => (
                <button
                  key={sec}
                  type="button"
                  onClick={() => void handleQuickTimerPreset(sec)}
                  disabled={savingGate}
                  className={`px-2.5 py-1.5 rounded-xl text-[11px] font-black cursor-pointer tabular-nums transition ${
                    Number(countdownInput) === sec
                      ? 'iphone-glass-btn-amber text-amber-200'
                      : 'iphone-glass-btn text-neutral-300 hover:text-white'
                  }`}
                >
                  {sec}s
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="lg:col-span-5 iphone-glass-surface rounded-2xl p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <label className="text-[11px] font-black text-cyan-300 uppercase tracking-wider flex items-center gap-1.5">
              <Link2 className="w-3.5 h-3.5" /> Sponsor Redirect URL
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleRestoreDefaultRedirectUrl()}
                disabled={savingGate}
                className="text-[10px] font-bold text-amber-300 hover:text-amber-200 cursor-pointer"
              >
                Restore Default
              </button>
              <a
                href={sponsorUrlInput || DEFAULT_MONETAG_DIRECT_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[10px] font-bold text-cyan-300 hover:text-white flex items-center gap-1"
              >
                Test <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          </div>
          <input
            type="text"
            inputMode="url"
            value={sponsorUrlInput}
            onChange={(e) => setSponsorUrlInput(e.target.value)}
            placeholder={DEFAULT_MONETAG_DIRECT_URL}
            className="iphone-glass-input w-full rounded-xl px-3.5 py-2 text-xs font-mono text-white outline-none"
          />
        </div>

        <div className="lg:col-span-2">
          <button
            type="submit"
            disabled={savingGate}
            className="iphone-glass-btn-purple w-full py-3.5 rounded-2xl text-xs font-black text-white flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
          >
            <Save className="w-4 h-4" />
            <span>{savingGate ? 'Saving...' : 'Save Gate'}</span>
          </button>
        </div>
      </form>
    </div>
  );
};

export default VerificationPassGateCard;
