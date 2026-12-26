import React, { useEffect, useRef, useState } from 'react';
import { Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { loadYouTubeIframeApi, YTPlayerInstance } from '../utils/youtubePlayerApi';

interface AniVoraTrailerPlayerProps {
  youtubeId: string;
  title: string;
  posterUrl?: string;
}

export const AniVoraTrailerPlayer: React.FC<AniVoraTrailerPlayerProps> = ({
  youtubeId,
  title,
  posterUrl,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<YTPlayerInstance | null>(null);
  const revealTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isPlaying, setIsPlaying] = useState(true);
  const [isMuted, setIsMuted] = useState(false);
  const [revealVideo, setRevealVideo] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  const isVisibleRef = useRef(true);

  useEffect(() => {
    const el = hostRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver(
      (entries) => {
        isVisibleRef.current = Boolean(entries[0]?.isIntersecting);
      },
      { threshold: 0.05 }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    setRevealVideo(false);
    setCurrentTime(0);
    setDuration(0);

    const scheduleReveal = () => {
      if (revealTimerRef.current) clearTimeout(revealTimerRef.current);
      revealTimerRef.current = setTimeout(() => {
        if (!cancelled) setRevealVideo(true);
      }, 420);
    };

    const hideCurtain = () => {
      if (revealTimerRef.current) {
        clearTimeout(revealTimerRef.current);
        revealTimerRef.current = null;
      }
      setRevealVideo(false);
    };

    loadYouTubeIframeApi()
      .then((YT) => {
        if (cancelled || !hostRef.current) return;
        hostRef.current.innerHTML = '';
        const mountDiv = document.createElement('div');
        mountDiv.style.width = '100%';
        mountDiv.style.height = '100%';
        mountDiv.style.pointerEvents = 'none';
        hostRef.current.appendChild(mountDiv);

        const player = new YT.Player(mountDiv, {
          videoId: youtubeId,
          width: '100%',
          height: '100%',
          playerVars: {
            autoplay: 1,
            controls: 0,
            modestbranding: 1,
            rel: 0,
            showinfo: 0,
            iv_load_policy: 3,
            cc_load_policy: 0,
            disablekb: 1,
            fs: 0,
            playsinline: 1,
            enablejsapi: 1,
            origin: window.location.origin,
          },
          events: {
            onReady: (ev: any) => {
              if (cancelled) return;
              playerRef.current = ev.target;
              try {
                const iframe = ev.target.getIframe?.() as HTMLIFrameElement | null;
                if (iframe) {
                  iframe.removeAttribute('sandbox');
                  iframe.setAttribute(
                    'allow',
                    'autoplay; fullscreen; encrypted-media; picture-in-picture; accelerometer; gyroscope'
                  );
                  iframe.setAttribute('allowfullscreen', 'true');
                  iframe.setAttribute('referrerpolicy', 'no-referrer-when-downgrade');
                }
              } catch {
                // ignore
              }
              ev.target.playVideo?.();
              const d = Number(ev.target.getDuration?.() || 0);
              if (d > 0) setDuration(d);

              setTimeout(() => {
                if (cancelled || !playerRef.current) return;
                const st = Number(playerRef.current.getPlayerState?.());
                if (st !== 1 && st !== 3) {
                  playerRef.current.mute?.();
                  setIsMuted(true);
                  playerRef.current.playVideo?.();
                } else if (st === 1) {
                  scheduleReveal();
                }
              }, 700);

              pollTimer = setInterval(() => {
                if (cancelled || !playerRef.current || document.hidden || !isVisibleRef.current) return;
                try {
                  setCurrentTime(Number(playerRef.current.getCurrentTime?.() || 0));
                  const dur = Number(playerRef.current.getDuration?.() || 0);
                  if (dur > 0) setDuration(dur);
                } catch {
                  // ignore
                }
              }, 350);
            },
            onStateChange: (ev: any) => {
              if (cancelled) return;
              const st = Number(ev?.data);
              if (st === 1) {
                setIsPlaying(true);
                scheduleReveal();
              } else if (st === 2 || st === 0) {
                hideCurtain();
                setIsPlaying(false);
              } else {
                hideCurtain();
              }
            },
          },
        });
        playerRef.current = player;
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      if (pollTimer) clearInterval(pollTimer);
      if (revealTimerRef.current) clearTimeout(revealTimerRef.current);
      if (playerRef.current) {
        try {
          playerRef.current.destroy?.();
        } catch {
          // ignore
        }
        playerRef.current = null;
      }
      if (hostRef.current) hostRef.current.innerHTML = '';
    };
  }, [youtubeId]);

  const togglePlay = () => {
    const p = playerRef.current;
    if (!p) return;
    if (isPlaying) {
      setRevealVideo(false);
      setIsPlaying(false);
      p.pauseVideo?.();
    } else {
      setIsPlaying(true);
      p.playVideo?.();
    }
  };

  const toggleMute = () => {
    const p = playerRef.current;
    const next = !isMuted;
    setIsMuted(next);
    if (p) {
      if (next) p.mute?.();
      else p.unMute?.();
    }
  };

  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  return (
    <div className="relative w-full h-full bg-black overflow-hidden select-none">
      <div
        className={`relative w-full h-full overflow-hidden transition-opacity ${
          revealVideo && isPlaying ? 'opacity-100 duration-300' : 'opacity-0 duration-75'
        }`}
      >
        <div
          ref={hostRef}
          style={{
            position: 'absolute',
            top: '-76px',
            left: 0,
            width: '100%',
            height: 'calc(100% + 152px)',
            transform: 'scale(1.06)',
            transformOrigin: 'center center',
            pointerEvents: 'none',
          }}
          className="pointer-events-none [&_iframe]:!pointer-events-none bg-black"
        />
      </div>

      {(!revealVideo || !isPlaying) && (
        <div className="pointer-events-none absolute inset-0 bg-[#050508] flex items-center justify-center">
          {posterUrl && (
            <img
              src={posterUrl}
              alt={title}
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover opacity-40 blur-sm"
            />
          )}
          <div className="absolute inset-0 bg-black/50" />
        </div>
      )}

      {/* Custom Touch Shield */}
      <button
        type="button"
        onClick={togglePlay}
        aria-label={isPlaying ? 'Pause trailer' : 'Play trailer'}
        className="absolute inset-0 z-10 flex items-center justify-center cursor-pointer"
      >
        {!isPlaying && (
          <span className="w-14 h-14 rounded-full bg-[#E50914] text-white flex items-center justify-center shadow-2xl border-2 border-white/25">
            <Play className="w-6 h-6 fill-white ml-0.5" />
          </span>
        )}
      </button>

      {/* Bottom Mini AniVora Bar */}
      <div className="absolute inset-x-0 bottom-0 z-20 px-3 py-2 bg-gradient-to-t from-black/95 via-black/70 to-transparent flex items-center gap-2.5">
        <button
          type="button"
          onClick={togglePlay}
          className="w-8 h-8 rounded-lg bg-white/10 hover:bg-white/20 text-white flex items-center justify-center cursor-pointer"
          aria-label={isPlaying ? 'Pause' : 'Play'}
        >
          {isPlaying ? <Pause className="w-3.5 h-3.5 fill-white" /> : <Play className="w-3.5 h-3.5 fill-white ml-0.5" />}
        </button>
        <div className="flex-1 h-1 rounded-full bg-white/25 overflow-hidden">
          <div
            className="h-full bg-[#E50914]"
            style={{ width: `${progressPct}%` }}
          />
        </div>
        <button
          type="button"
          onClick={toggleMute}
          className="w-8 h-8 rounded-lg bg-white/10 hover:bg-white/20 text-white flex items-center justify-center cursor-pointer"
          aria-label={isMuted ? 'Unmute' : 'Mute'}
        >
          {isMuted ? <VolumeX className="w-3.5 h-3.5 text-rose-400" /> : <Volume2 className="w-3.5 h-3.5" />}
        </button>
      </div>
    </div>
  );
};
