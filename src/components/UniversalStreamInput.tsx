import { resolveBackendApiUrl } from '../utils/apiBaseUrl';
import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  ClipboardPaste,
  Link2,
  Loader2,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { validateVideoUrl, type StreamFormatKind } from '../services/firestoreService';
import { parseMegaVideoLink } from '../utils/megaStreamParser';

interface UniversalStreamInputProps {
  value: string;
  onChange: (nextUrl: string) => void;
  onDetectedStreamType?: (streamType: 'mp4' | 'hls' | 'embed') => void;
  label?: string;
  placeholder?: string;
  helperText?: string;
  required?: boolean;
  compact?: boolean;
  className?: string;
}

function mapFormatToStreamType(format: StreamFormatKind): 'mp4' | 'hls' | 'embed' {
  if (format === 'hls') return 'hls';
  if (format === 'youtube' || format === 'telegram') return 'embed';
  return 'mp4';
}

export const UniversalStreamInput: React.FC<UniversalStreamInputProps> = ({
  value,
  onChange,
  onDetectedStreamType,
  label = 'Universal Streaming Link (MP4, HLS .m3u8, Mega.nz, Drive, Dropbox, Telegram, CDN)',
  placeholder = 'https://cdn.example.com/movie.mp4, .m3u8, https://mega.nz/file/ID#KEY, Drive or /api/stream/...',
  helperText,
  required = false,
  compact = false,
  className = '',
}) => {
  const [verifying, setVerifying] = useState(false);
  const [verifyFeedback, setVerifyFeedback] = useState<{
    status: 'ok' | 'error';
    message: string;
  } | null>(null);

  const trimmed = value.trim();

  const validation = useMemo(() => {
    if (!trimmed) return null;
    return validateVideoUrl(trimmed);
  }, [trimmed]);

  const handleInputChange = (nextVal: string) => {
    setVerifyFeedback(null);
    onChange(nextVal);
    if (onDetectedStreamType && nextVal.trim()) {
      const res = validateVideoUrl(nextVal.trim());
      if (res.valid) {
        onDetectedStreamType(mapFormatToStreamType(res.format));
      }
    }
  };

  const handlePasteClipboard = async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
        const clip = await navigator.clipboard.readText();
        if (clip && clip.trim()) {
          handleInputChange(clip.trim());
        }
      }
    } catch {
      // Clipboard permission denied — ignore silently
    }
  };

  const handleVerifyLink = async () => {
    if (!trimmed) return;
    const res = validateVideoUrl(trimmed);
    if (!res.valid) {
      setVerifyFeedback({
        status: 'error',
        message: res.error || 'Invalid stream link format.',
      });
      return;
    }

    setVerifying(true);
    setVerifyFeedback(null);
    try {
      // 1. MEGA Cloud link live verification via AES-CTR metadata resolver
      const megaInfo = parseMegaVideoLink(trimmed);
      if (megaInfo) {
        const resp = await fetch(megaInfo.resolveApiUrl);
        const data = await resp.json().catch(() => null);
        if (resp.ok && data && !data.error) {
          const sizeLabel =
            typeof data.size === 'number' && data.size > 0
              ? ` · ${(data.size / (1024 * 1024)).toFixed(0)} MB`
              : '';
          setVerifyFeedback({
            status: 'ok',
            message: `MEGA ready: ${data.name || megaInfo.fileId}${sizeLabel}`,
          });
        } else {
          setVerifyFeedback({
            status: 'error',
            message: data?.error || 'Could not resolve MEGA file. Check link & #KEY.',
          });
        }
        return;
      }

      // 2. Telegram link live verification
      if (res.format === 'telegram') {
        const resp = await fetch(resolveBackendApiUrl(`/api/telegram/meta?url=${encodeURIComponent(trimmed)}`));
        const data = await resp.json().catch(() => null);
        if (resp.ok && data?.directVideoUrl) {
          setVerifyFeedback({
            status: 'ok',
            message: 'Telegram direct MP4 stream resolved cleanly.',
          });
        } else {
          setVerifyFeedback({
            status: 'error',
            message: 'Telegram post has no public direct MP4 or may be private.',
          });
        }
        return;
      }

      // 3. Local uploaded video check
      if (trimmed.startsWith('/api/stream/uploaded-video/')) {
        const resp = await fetch(trimmed, { method: 'HEAD' });
        if (resp.ok) {
          setVerifyFeedback({ status: 'ok', message: 'Uploaded video file verified on server.' });
        } else {
          setVerifyFeedback({ status: 'error', message: `Server returned HTTP ${resp.status}.` });
        }
        return;
      }

      // 4. YouTube / Google Drive / Dropbox / Direct HTTP(S) CDN
      if (res.format === 'youtube') {
        setVerifyFeedback({
          status: 'ok',
          message: 'Valid YouTube URL detected (routed to bottom YouTube/Trailer showcase).',
        });
        return;
      }

      if (res.format === 'gdrive' || res.format === 'dropbox') {
        setVerifyFeedback({
          status: 'ok',
          message: `${res.detectedLabel} formatted & ready for player.`,
        });
        return;
      }

      // Direct HTTP/HTTPS stream format probe (best-effort HEAD; some CDNs block CORS HEAD, so treat opaque/validated as ready)
      try {
        const probe = await fetch(trimmed, { method: 'HEAD', mode: 'cors' });
        if (probe.ok) {
          const ct = probe.headers.get('content-type') || '';
          setVerifyFeedback({
            status: 'ok',
            message: `Reachable (${probe.status}${ct ? ` · ${ct.split(';')[0]}` : ''}).`,
          });
        } else {
          setVerifyFeedback({
            status: 'error',
            message: `Stream returned HTTP ${probe.status}. Verify link permissions or expiry.`,
          });
        }
      } catch {
        setVerifyFeedback({
          status: 'ok',
          message: `${res.detectedLabel} syntax valid (CORS HEAD skipped by CDN; ready for native player).`,
        });
      }
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div className={`space-y-1.5 ${className}`}>
      <div className="flex items-center justify-between gap-2">
        <label className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider ml-0.5 flex items-center gap-1.5">
          <Link2 className="w-3 h-3 text-emerald-400 shrink-0" />
          <span className="truncate">{label}</span>
        </label>
        {validation && (
          <span
            className={`text-[10px] font-semibold whitespace-nowrap shrink-0 flex items-center gap-1 ${
              validation.valid ? 'text-emerald-400' : 'text-red-400'
            }`}
          >
            {validation.valid ? (
              <>
                <Sparkles className="w-3 h-3" />
                {validation.detectedLabel}
              </>
            ) : (
              <>
                <ShieldAlert className="w-3 h-3" />
                {validation.detectedLabel}
              </>
            )}
          </span>
        )}
      </div>

      <div className="flex items-stretch gap-1.5">
        <div className="relative flex-1 min-w-0">
          <input
            type="text"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            required={required}
            value={value}
            onChange={(e) => handleInputChange(e.target.value)}
            placeholder={placeholder}
            className={`w-full bg-neutral-950 border rounded-xl text-xs text-white font-mono outline-none transition pr-8 ${
              compact ? 'px-3 py-2' : 'px-3.5 py-2.5'
            } ${
              validation && !validation.valid
                ? 'border-red-500/70 focus:border-red-400'
                : validation?.valid
                  ? 'border-emerald-500/40 focus:border-emerald-400'
                  : 'border-neutral-800 focus:border-emerald-500'
            }`}
          />
          {value && (
            <button
              type="button"
              onClick={() => handleInputChange('')}
              aria-label="Clear stream URL"
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-neutral-500 hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={handlePasteClipboard}
          title="Paste link"
          className="px-2.5 rounded-xl bg-neutral-900 hover:bg-neutral-800 border border-white/10 text-neutral-300 hover:text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 min-h-[38px]"
        >
          <ClipboardPaste className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Paste</span>
        </button>

        <button
          type="button"
          disabled={!trimmed || verifying}
          onClick={handleVerifyLink}
          className="px-3 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/35 disabled:opacity-40 border border-emerald-500/35 text-emerald-300 text-[11px] font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 min-h-[38px]"
        >
          {verifying ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5" />
          )}
          <span>Verify</span>
        </button>
      </div>

      {validation && !validation.valid && (
        <p className="text-[11px] text-red-400 font-medium px-0.5">{validation.error}</p>
      )}

      {verifyFeedback && (
        <p
          className={`text-[11px] font-medium px-0.5 ${
            verifyFeedback.status === 'ok' ? 'text-emerald-400' : 'text-amber-400'
          }`}
        >
          {verifyFeedback.message}
        </p>
      )}

      {helperText && !verifyFeedback && (!validation || validation.valid) && (
        <p className="text-[10px] text-neutral-500 px-0.5">{helperText}</p>
      )}
    </div>
  );
};
