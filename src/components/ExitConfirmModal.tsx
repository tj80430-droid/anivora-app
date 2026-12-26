import React, { useCallback, useEffect, useRef, useState } from 'react';
import { LogOut, Play } from 'lucide-react';

interface ExitConfirmModalProps {
  isOpen: boolean;
  onStay: () => void;
  onExit: () => void;
}

let activeExitVoiceAudio: HTMLAudioElement | null = null;

function stopActiveExitVoice(audioRef?: React.MutableRefObject<HTMLAudioElement | null>) {
  const candidates = [audioRef?.current, activeExitVoiceAudio];
  for (const audio of candidates) {
    if (!audio) continue;
    try {
      audio.pause();
      audio.currentTime = 0;
      audio.src = '';
    } catch {
      // Ignore cleanup errors
    }
  }
  if (audioRef) audioRef.current = null;
  activeExitVoiceAudio = null;
}

export const ExitConfirmModal: React.FC<ExitConfirmModalProps> = ({
  isOpen,
  onStay,
  onExit,
}) => {
  const [shouldRender, setShouldRender] = useState(isOpen);
  const [isVisible, setIsVisible] = useState(false);
  const exitAudioRef = useRef<HTMLAudioElement | null>(null);

  const handleStayClick = useCallback(() => {
    stopActiveExitVoice(exitAudioRef);
    onStay();
  }, [onStay]);

  const handleExitClick = useCallback(() => {
    stopActiveExitVoice(exitAudioRef);
    onExit();
  }, [onExit]);

  useEffect(() => {
    if (!isOpen) {
      stopActiveExitVoice(exitAudioRef);
      return;
    }
    if (typeof window === 'undefined' || typeof Audio === 'undefined') return;

    stopActiveExitVoice(exitAudioRef);

    const audio = new Audio('/exit-voice.mp3');
    audio.preload = 'auto';
    audio.loop = false;
    exitAudioRef.current = audio;
    activeExitVoiceAudio = audio;

    let disposed = false;

    const handleEndedOrError = () => {
      if (exitAudioRef.current === audio) {
        exitAudioRef.current = null;
      }
      if (activeExitVoiceAudio === audio) {
        activeExitVoiceAudio = null;
      }
    };

    audio.addEventListener('ended', handleEndedOrError);
    audio.addEventListener('error', handleEndedOrError);

    try {
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise
          .then(() => {
            if (disposed) {
              stopActiveExitVoice(exitAudioRef);
            }
          })
          .catch(() => {
            // Ignore autoplay restriction silently without breaking modal UX
          });
      }
    } catch {
      // Ignore audio errors silently
    }

    return () => {
      disposed = true;
      audio.removeEventListener('ended', handleEndedOrError);
      audio.removeEventListener('error', handleEndedOrError);
      stopActiveExitVoice(exitAudioRef);
    };
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) {
      setShouldRender(true);
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          setIsVisible(true);
        });
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        if (raf2) window.cancelAnimationFrame(raf2);
      };
    }

    setIsVisible(false);
    const hideTimer = window.setTimeout(() => {
      setShouldRender(false);
    }, 190);
    return () => window.clearTimeout(hideTimer);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleStayClick();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, handleStayClick]);

  if (!shouldRender) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="anivora-exit-modal-title"
      aria-describedby="anivora-exit-modal-subtitle"
      onClick={handleStayClick}
      className="fixed inset-0 z-[260] flex items-center justify-center px-5 backdrop-blur-md bg-black/70 select-none touch-manipulation"
      style={{
        opacity: isVisible ? 1 : 0,
        transition: 'opacity 190ms cubic-bezier(0.22, 1, 0.36, 1)',
        willChange: 'opacity',
      }}
    >
      {/* Clean dark frosted modal frame */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-[356px] rounded-3xl p-[1px] bg-white/15 shadow-2xl"
        style={{
          opacity: isVisible ? 1 : 0,
          transform: isVisible
            ? 'translate3d(0, 0, 0) scale(1)'
            : 'translate3d(0, 10px, 0) scale(0.92)',
          transition:
            'transform 210ms cubic-bezier(0.22, 1, 0.36, 1), opacity 190ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
      >
        <div className="relative rounded-[23px] bg-gradient-to-b from-[#171622] via-[#111119] to-[#0b0b11] px-6 pt-6 pb-6 text-center overflow-hidden">
          {/* Top Pill Badge */}
          <div className="relative z-10 inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#1a1612]/90 border border-amber-400/35 text-amber-200 text-[11px] font-bold tracking-wide">
            <span>🍿 Wait! Don&apos;t Leave Me Yet! 🎬</span>
          </div>

          {/* Center Graphic: Popcorn Bucket */}
          <div className="relative z-10 mt-5 mb-4 flex items-center justify-center">
            <div className="relative flex items-center justify-center">
              <svg
                width="96"
                height="96"
                viewBox="0 0 96 96"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                aria-hidden="true"
              >
                <defs>
                  <linearGradient id="popBucketRed" x1="24" y1="38" x2="72" y2="86" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#FF4B5C" />
                    <stop offset="100%" stopColor="#C81E35" />
                  </linearGradient>
                  <linearGradient id="popBucketCream" x1="36" y1="38" x2="60" y2="86" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#FFF6DF" />
                    <stop offset="100%" stopColor="#F5DEB3" />
                  </linearGradient>
                  <linearGradient id="popRim" x1="20" y1="35" x2="76" y2="43" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#FDE68A" />
                    <stop offset="50%" stopColor="#FBBF24" />
                    <stop offset="100%" stopColor="#F59E0B" />
                  </linearGradient>
                  <radialGradient id="popKernel" cx="40%" cy="35%" r="65%">
                    <stop offset="0%" stopColor="#FFFBEB" />
                    <stop offset="65%" stopColor="#FDE68A" />
                    <stop offset="100%" stopColor="#F59E0B" />
                  </radialGradient>
                </defs>

                {/* Floating sparkles */}
                <circle cx="17" cy="28" r="2.2" fill="#FDE68A" opacity="0.9" />
                <circle cx="80" cy="24" r="2.6" fill="#C084FC" opacity="0.85" />
                <path
                  d="M78 39L79.6 42.4L83 44L79.6 45.6L78 49L76.4 45.6L73 44L76.4 42.4L78 39Z"
                  fill="#FDE68A"
                  opacity="0.9"
                />
                <path
                  d="M16 47L17.2 49.6L19.8 50.8L17.2 52L16 54.6L14.8 52L12.2 50.8L14.8 49.6L16 47Z"
                  fill="#FBBF24"
                  opacity="0.85"
                />

                {/* Fluffy popcorn cloud at top */}
                <circle cx="31" cy="31" r="9.5" fill="url(#popKernel)" />
                <circle cx="42" cy="24" r="11" fill="url(#popKernel)" />
                <circle cx="56" cy="25" r="10.5" fill="url(#popKernel)" />
                <circle cx="66" cy="32" r="9" fill="url(#popKernel)" />
                <circle cx="48" cy="32" r="11.5" fill="url(#popKernel)" />
                <circle cx="36" cy="36" r="8" fill="#FEF3C7" />
                <circle cx="60" cy="36" r="8" fill="#FEF3C7" />

                {/* Bucket body */}
                <path
                  d="M24 41H72L65.4 81.2C64.9 84.5 62 87 58.6 87H37.4C34 87 31.1 84.5 30.6 81.2L24 41Z"
                  fill="url(#popBucketRed)"
                />
                {/* Cream stripes clipped inside bucket contour */}
                <path d="M35.5 41H44L45.5 87H38.5L35.5 41Z" fill="url(#popBucketCream)" opacity="0.95" />
                <path d="M52 41H60.5L57.5 87H50.5L52 41Z" fill="url(#popBucketCream)" opacity="0.95" />

                {/* Gold rim */}
                <rect x="21.5" y="36.5" width="53" height="7" rx="3.5" fill="url(#popRim)" />

                {/* Cute kawaii face */}
                <rect x="36.5" y="55" width="23" height="15" rx="7.5" fill="#1C1418" opacity="0.88" />
                <circle cx="43.5" cy="61.5" r="2.1" fill="#FFFFFF" />
                <circle cx="52.5" cy="61.5" r="2.1" fill="#FFFFFF" />
                <circle cx="40.5" cy="64.5" r="1.4" fill="#FB7185" opacity="0.85" />
                <circle cx="55.5" cy="64.5" r="1.4" fill="#FB7185" opacity="0.85" />
                <path
                  d="M45.5 64.5C46.5 66.2 49.5 66.2 50.5 64.5"
                  stroke="#FBBF24"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
              </svg>
            </div>
          </div>

          {/* Heading */}
          <h2
            id="anivora-exit-modal-title"
            className="relative z-10 text-[21px] leading-snug font-extrabold text-white tracking-tight"
          >
            Leaving AniVora Already?
          </h2>

          {/* Subtitle */}
          <p
            id="anivora-exit-modal-subtitle"
            className="relative z-10 mt-2 text-[13px] leading-relaxed text-neutral-400"
          >
            Your favorite Anime, Movies &amp; Live TV are ready with hot popcorn! Are you sure you want to exit the app?
          </p>

          {/* Two side-by-side rounded buttons */}
          <div className="relative z-10 mt-6 grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={handleExitClick}
              className="h-12 px-3 rounded-2xl border border-rose-500/45 bg-[#191217]/95 hover:bg-rose-950/45 text-rose-200 font-bold text-[13px] flex items-center justify-center gap-2 cursor-pointer transition-transform duration-150 active:scale-95 touch-manipulation"
              style={{ willChange: 'transform' }}
            >
              <LogOut className="w-4 h-4 text-rose-400 shrink-0" />
              <span>Exit App</span>
            </button>

            <button
              type="button"
              data-tv-priority="true"
              onClick={handleStayClick}
              className="h-12 px-3 rounded-2xl bg-gradient-to-r from-[#10B981] to-[#00D26A] hover:brightness-105 text-[#042114] font-extrabold text-[13px] flex items-center justify-center gap-2 shadow-[0_8px_24px_rgba(16,185,129,0.38)] cursor-pointer transition-transform duration-150 active:scale-95 touch-manipulation"
              style={{ willChange: 'transform' }}
            >
              <Play className="w-4 h-4 fill-current shrink-0" />
              <span>Stay &amp; Watch</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
