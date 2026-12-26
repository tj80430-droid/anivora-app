import React from 'react';
import { Subtitles, Check, X, Volume2, Sparkles, Type } from 'lucide-react';
import { CaptionSize } from '../services/playbackPreferences';

export interface AudioTrackOption {
  id: string;
  lang: string;
  label: string;
}

export interface SubtitleTrackOption {
  id: string;
  lang: string;
  label: string;
}

interface AudioSubtitlesModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeAudio: string;
  availableAudioTracks: AudioTrackOption[];
  onSelectAudio: (lang: string, label: string) => void;
  captionsEnabled: boolean;
  onToggleCaptions: (enabled: boolean) => void;
  activeSubtitle: string;
  availableSubtitleTracks: SubtitleTrackOption[];
  onSelectSubtitle: (lang: string, label: string) => void;
  captionSize: CaptionSize;
  onChangeCaptionSize: (size: CaptionSize) => void;
}

export const AudioSubtitlesModal: React.FC<AudioSubtitlesModalProps> = ({
  isOpen,
  onClose,
  activeAudio,
  availableAudioTracks,
  onSelectAudio,
  captionsEnabled,
  onToggleCaptions,
  activeSubtitle,
  availableSubtitleTracks,
  onSelectSubtitle,
  captionSize,
  onChangeCaptionSize,
}) => {
  if (!isOpen) return null;

  // Build audio choices with Hindi Dub first
  const audioOptions: AudioTrackOption[] =
    availableAudioTracks.length > 0
      ? availableAudioTracks
      : [
          { id: 'aud-hi', lang: 'hi', label: 'हिन्दी (Hindi Dub / Audio)' },
          { id: 'aud-en', lang: 'en', label: 'English (Original Audio)' },
          { id: 'aud-ja', lang: 'ja', label: 'Japanese (Original)' },
        ];

  // Build subtitle choices with Hindi Sub first
  const subOptions: SubtitleTrackOption[] = [
    { id: 'sub-hi', lang: 'hi', label: 'हिन्दी (Hindi Subtitles)' },
    { id: 'sub-en', lang: 'en', label: 'English (English Subtitles)' },
    ...(availableSubtitleTracks.filter(
      (t) => t.lang !== 'hi' && t.lang !== 'en' && t.lang !== 'off'
    )),
    { id: 'sub-off', lang: 'off', label: 'Off (Disabled)' },
  ];

  return (
    <div
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
      className="fixed inset-0 z-[100030] bg-black/80 flex items-center justify-center p-4 touch-manipulation"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="ios-modal-enter cms-scroll-gpu iphone-glass-modal w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-3xl p-5 sm:p-6 shadow-[0_24px_64px_rgba(0,0,0,0.8),inset_0_1px_0_rgba(255,255,255,0.22)] space-y-5"
      >
        {/* Header */}
        <div className="flex items-center justify-between pb-3.5 border-b border-white/12">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-full bg-red-600/20 border border-red-500/40 flex items-center justify-center text-[#E50914]">
              <Subtitles className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-bold text-white tracking-tight flex items-center gap-2">
                Audio & Subtitles
              </h3>
              <p className="text-[11px] text-white/60">Persistent Hindi audio & caption preferences</p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="min-w-[40px] min-h-[40px] rounded-full bg-white/[0.08] hover:bg-white/[0.18] border border-white/15 text-white/80 hover:text-white flex items-center justify-center transition-transform duration-100 active:scale-95 cursor-pointer touch-manipulation"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Section 1: Audio Track Selection */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-white/90 flex items-center gap-1.5 uppercase tracking-wider">
              <Volume2 className="w-3.5 h-3.5 text-red-500" />
              Audio Track
            </span>
            <span className="text-[10px] font-semibold text-emerald-400 bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 rounded-full">
              Hindi Auto-Applied
            </span>
          </div>

          <div className="grid grid-cols-1 gap-1.5">
            {audioOptions.map((aud) => {
              const isSelected =
                activeAudio === aud.lang ||
                (aud.lang === 'hi' && (activeAudio.includes('hi') || activeAudio.includes('Hindi')));
              return (
                <button
                  key={aud.id}
                  type="button"
                  onClick={() => onSelectAudio(aud.lang, aud.label)}
                  className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-2xl border text-xs font-semibold text-left flex items-center justify-between transition cursor-pointer active:scale-[0.99] ${
                    isSelected
                      ? 'bg-red-600/25 border-red-500/60 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.25)]'
                      : 'bg-white/[0.06] hover:bg-white/[0.12] border-white/12 text-white/80'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    {aud.lang === 'hi' && <span className="text-[#E50914] font-black">★</span>}
                    <span>{aud.label}</span>
                  </span>
                  {isSelected && <Check className="w-4 h-4 text-[#E50914] shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>

        {/* Section 2: Subtitles & Captions */}
        <div className="space-y-3 pt-2 border-t border-white/10">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-white/90 flex items-center gap-1.5 uppercase tracking-wider">
              <Subtitles className="w-3.5 h-3.5 text-sky-400" />
              Captions & Subtitles
            </span>

            {/* Master Toggle */}
            <button
              type="button"
              onClick={() => onToggleCaptions(!captionsEnabled)}
              className={`px-3 py-1 rounded-full text-[11px] font-bold border transition cursor-pointer flex items-center gap-1.5 ${
                captionsEnabled
                  ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                  : 'bg-white/[0.08] border-white/15 text-white/60'
              }`}
            >
              <span>{captionsEnabled ? 'CAPTIONS ON' : 'CAPTIONS OFF'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 gap-1.5">
            {subOptions.map((sub) => {
              const isSelected =
                (!captionsEnabled && sub.lang === 'off') ||
                (captionsEnabled &&
                  (activeSubtitle === sub.lang ||
                    (sub.lang === 'hi' && (activeSubtitle.includes('hi') || activeSubtitle.includes('Hindi')))));
              return (
                <button
                  key={sub.id}
                  type="button"
                  onClick={() => onSelectSubtitle(sub.lang, sub.label)}
                  className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-2xl border text-xs font-semibold text-left flex items-center justify-between transition cursor-pointer active:scale-[0.99] ${
                    isSelected
                      ? 'bg-sky-500/25 border-sky-400/60 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.25)]'
                      : 'bg-white/[0.06] hover:bg-white/[0.12] border-white/12 text-white/80'
                  }`}
                >
                  <span className="flex items-center gap-2">
                    {sub.lang === 'hi' && <span className="text-sky-400 font-black">★</span>}
                    <span>{sub.label}</span>
                  </span>
                  {isSelected && <Check className="w-4 h-4 text-sky-400 shrink-0" />}
                </button>
              );
            })}
          </div>

          {/* Caption Size Control */}
          <div className="pt-2 space-y-1.5">
            <span className="text-[11px] font-medium text-white/70 flex items-center gap-1">
              <Type className="w-3.5 h-3.5 text-white/60" />
              Caption Text Size
            </span>
            <div className="grid grid-cols-3 gap-2">
              {(['small', 'normal', 'large'] as const).map((sz) => (
                <button
                  key={sz}
                  type="button"
                  onClick={() => onChangeCaptionSize(sz)}
                  className={`min-h-[38px] py-1.5 rounded-xl text-xs font-semibold capitalize border transition cursor-pointer ${
                    captionSize === sz
                      ? 'bg-white/25 border-white/50 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.3)]'
                      : 'bg-white/[0.06] border-white/12 text-white/70 hover:bg-white/[0.12]'
                  }`}
                >
                  {sz === 'small' ? 'Small' : sz === 'normal' ? 'Normal' : 'Large'}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Bottom Persistent Indicator */}
        <div className="pt-2 border-t border-white/10 flex items-center justify-center">
          <div className="w-full py-2 px-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-center gap-2 text-emerald-300 text-xs font-semibold shadow-[0_2px_12px_rgba(16,185,129,0.15)]">
            <Check className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
            <span>Auto-Saved as Default for all Movies & Series</span>
          </div>
        </div>
      </div>
    </div>
  );
};
