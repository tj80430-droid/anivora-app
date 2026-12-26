import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import type { VoiceSearchLang } from '../services/voiceSearchService';

interface SiriVoiceOrbModalProps {
  isOpen: boolean;
  isListening: boolean;
  transcript: string;
  voiceLang: VoiceSearchLang;
  onSwitchLang: (nextLang: VoiceSearchLang) => void;
  onConfirmOrToggle: () => void;
  onCancel: () => void;
}

export const SiriVoiceOrbModal: React.FC<SiriVoiceOrbModalProps> = React.memo(
  ({
    isOpen,
    isListening,
    transcript,
    voiceLang,
    onSwitchLang,
    onConfirmOrToggle,
    onCancel,
  }) => {
    useEffect(() => {
      if (!isOpen) return;
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onCancel();
        }
      };
      window.addEventListener('keydown', handleKeyDown);
      return () => {
        window.removeEventListener('keydown', handleKeyDown);
      };
    }, [isOpen, onCancel]);

    if (!isOpen) return null;

    const cleanTranscript = transcript.trim();
    const hasSpokenWords = cleanTranscript.length > 0;

    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Voice Search"
        onClick={onCancel}
        className="siri-voice-backdrop fixed inset-0 z-[100020] bg-black/72 flex items-center justify-center p-5 select-none touch-manipulation"
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="siri-voice-sheet relative w-full max-w-[304px] min-h-[276px] rounded-[32px] bg-[#0b0c12]/90 backdrop-blur-[20px] border border-white/[0.15] shadow-[0_24px_64px_rgba(0,0,0,0.74),inset_0_1px_0_rgba(255,255,255,0.22)] px-6 py-7 flex flex-col items-center justify-center overflow-hidden"
        >
          {/* Minimal Close Icon */}
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close voice search"
            className="absolute top-3.5 right-3.5 w-9 h-9 rounded-full bg-white/[0.08] hover:bg-white/[0.14] border border-white/10 flex items-center justify-center text-white/75 hover:text-white transition-transform duration-100 active:scale-95 cursor-pointer touch-manipulation"
          >
            <X className="w-4 h-4" />
          </button>

          {/* Compact Top-Left Language Switcher */}
          <div className="absolute top-3.5 left-3.5 inline-flex items-center p-0.5 rounded-full bg-white/[0.07] border border-white/10">
            <button
              type="button"
              onClick={() => onSwitchLang('en-IN')}
              className={`min-h-[30px] px-2.5 rounded-full text-[11px] font-semibold transition-transform duration-100 active:scale-95 cursor-pointer touch-manipulation ${
                voiceLang === 'en-IN'
                  ? 'bg-white text-[#0b0c12]'
                  : 'text-white/70 hover:text-white'
              }`}
            >
              EN
            </button>
            <button
              type="button"
              onClick={() => onSwitchLang('hi-IN')}
              className={`min-h-[30px] px-2.5 rounded-full text-[11px] font-semibold transition-transform duration-100 active:scale-95 cursor-pointer touch-manipulation ${
                voiceLang === 'hi-IN'
                  ? 'bg-white text-[#0b0c12]'
                  : 'text-white/70 hover:text-white'
              }`}
            >
              HI
            </button>
          </div>

          {/* Centered Siri / iOS Multi-Color Glowing Glass Orb */}
          <div className="w-full flex flex-col items-center justify-center">
            <button
              type="button"
              onClick={onConfirmOrToggle}
              aria-label={isListening ? 'Listening' : 'Tap to speak'}
              className="relative flex items-center justify-center cursor-pointer focus:outline-none touch-manipulation active:scale-95 transition-transform duration-150"
            >
              <span
                aria-hidden="true"
                className={`siri-orb-aura ${
                  isListening
                    ? hasSpokenWords
                      ? 'siri-orb-aura-speaking'
                      : 'siri-orb-aura-listening'
                    : 'siri-orb-aura-idle'
                }`}
              />

              <span
                className={`siri-orb-shell ${
                  isListening
                    ? hasSpokenWords
                      ? 'siri-orb-shell-speaking'
                      : 'siri-orb-shell-listening'
                    : 'siri-orb-shell-idle'
                }`}
              >
                <span aria-hidden="true" className="siri-orb-ribbon siri-orb-ribbon-1" />
                <span aria-hidden="true" className="siri-orb-ribbon siri-orb-ribbon-2" />
                <span aria-hidden="true" className="siri-orb-ribbon siri-orb-ribbon-3" />
                <span aria-hidden="true" className="siri-orb-core" />
                <span aria-hidden="true" className="siri-orb-specular" />
              </span>
            </button>

            {/* Show ONLY recognized spoken words when captured (zero extra helper/permission text) */}
            {hasSpokenWords && (
              <div role="status" aria-live="polite" className="mt-6 w-full px-1">
                <p className="text-[20px] font-semibold tracking-[-0.015em] leading-[1.25] text-white text-center text-balance break-words">
                  {cleanTranscript}
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }
);
SiriVoiceOrbModal.displayName = 'SiriVoiceOrbModal';
