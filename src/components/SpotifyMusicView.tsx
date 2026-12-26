import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  Heart,
  ListMusic,
  Loader2,
  Music2,
  Pause,
  Play,
  Plus,
  Repeat,
  Repeat1,
  Search,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  MusicAudioQuality,
  MusicPlaylist,
  MusicTrack,
  fetchMusicHomePlaylists,
  formatMusicDuration,
  getCachedMusicHomePlaylists,
  getSavedLikedTracks,
  getSavedRecentTracks,
  getTrackStreamUrlForQuality,
  pushSavedRecentTrack,
  resolveFallbackAudioStream,
  searchFreeMusicTracks,
  toggleSavedLikedTrack,
} from '../services/musicService';
import {
  clearMediaSessionMetadata,
  registerMediaSessionHandlers,
  updateMediaSessionProgress,
  updateMediaSessionTrackAndPlayback,
} from '../services/mediaSessionService';
import { extractPosterAmbientPalette } from '../utils/posterColorExtractor';

interface SpotifyMusicViewProps {
  onClose: () => void;
}

type CategoryTabId = 'all' | 'sidhu' | 'punjabi' | 'hindi' | 'lofi' | 'anime' | 'global' | 'liked';

const CATEGORY_TABS: Array<{ id: CategoryTabId; label: string }> = [
  { id: 'all', label: 'For You' },
  { id: 'sidhu', label: 'Sidhu Moose Wala' },
  { id: 'punjabi', label: 'Punjabi' },
  { id: 'hindi', label: 'Hindi' },
  { id: 'lofi', label: 'Lo-Fi' },
  { id: 'anime', label: 'Anime OST' },
  { id: 'global', label: 'Global' },
  { id: 'liked', label: 'Liked' },
];

const CATEGORY_MORE_QUERIES: Record<Exclude<CategoryTabId, 'liked'>, string[]> = {
  all: [
    'Sidhu Moose Wala Punjabi Hits',
    'Karan Aujla Diljit Dosanjh',
    'Arijit Singh Bollywood Hits',
    'Shubh AP Dhillon Punjabi',
    'Bollywood Top Hindi Songs',
  ],
  sidhu: [
    'Sidhu Moose Wala Moosetape',
    'Sidhu Moose Wala PBX 1',
    'Sidhu Moose Wala No Name',
    'Sidhu Moose Wala 295 Levels',
    'Sidhu Moose Wala Old Skool SYL',
  ],
  punjabi: [
    'Karan Aujla Punjabi Songs',
    'Diljit Dosanjh Punjabi Hits',
    'Shubh AP Dhillon Punjabi',
    'Arjan Dhillon Talwiinder Punjabi',
    'Guru Randhawa Parmish Verma',
  ],
  hindi: [
    'Arijit Singh Best Hindi Songs',
    'Bollywood Hits 2025 Hindi',
    'Atif Aslam Shreya Ghoshal Hindi',
    'KK Sonu Nigam Pritam Hindi',
    'Badshah Yo Yo Honey Singh Hindi',
  ],
  lofi: ['Hindi Lofi Slowed Reverb', 'Punjabi Lofi Slowed Reverb', 'Arijit Singh Lofi Slowed'],
  anime: ['Anime Opening OST', 'Naruto Demon Slayer OST', 'Phonk Workout Remix'],
  global: ['The Weeknd Billie Eilish Dua Lipa', 'English Pop Hits 2025', 'Ed Sheeran Bruno Mars'],
};

const QUICK_ARTIST_CHIPS = [
  'Sidhu Moose Wala',
  'Karan Aujla',
  'Diljit Dosanjh',
  'Shubh',
  'AP Dhillon',
  'Arjan Dhillon',
  'Talwiinder',
  'Parmish Verma',
  'Guru Randhawa',
  'Arijit Singh',
  'Atif Aslam',
  'Pritam',
  'Shreya Ghoshal',
  'Vishal Mishra',
  'Jubin Nautiyal',
  'KK',
  'Badshah',
  'Yo Yo Honey Singh',
  'Hindi Lofi',
  'Demon Slayer',
];

const SPOTIFY_ICON_SRC = '/assets/platforms/spotify.jpg';

const TrackCoverArtwork: React.FC<{
  src?: string;
  alt: string;
  sizeClass?: string;
  radiusClass?: string;
}> = React.memo(({ src, alt, sizeClass = 'w-12 h-12', radiusClass = 'rounded-xl' }) => {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) {
    return (
      <div
        className={`${sizeClass} ${radiusClass} shrink-0 bg-gradient-to-br from-[#1DB954]/25 via-[#14221a] to-[#0b0d11] border border-white/10 flex items-center justify-center`}
      >
        <Music2 className="w-5 h-5 text-[#1DB954]" />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`${sizeClass} ${radiusClass} shrink-0 object-cover bg-[#14161c] border border-white/[0.08] select-none`}
    />
  );
});
TrackCoverArtwork.displayName = 'TrackCoverArtwork';

export const SpotifyMusicView: React.FC<SpotifyMusicViewProps> = ({ onClose }) => {
  const [playlists, setPlaylists] = useState<MusicPlaylist[]>(() => getCachedMusicHomePlaylists());
  const [isLoadingHome, setIsLoadingHome] = useState<boolean>(() => getCachedMusicHomePlaylists().length === 0);
  const [activeCategory, setActiveCategory] = useState<CategoryTabId>('all');
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<MusicTrack[]>([]);
  const [searchPage, setSearchPage] = useState(1);
  const [isLoadingMoreSearch, setIsLoadingMoreSearch] = useState(false);
  const [hasMoreSearch, setHasMoreSearch] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);

  const [extraCategoryTracks, setExtraCategoryTracks] = useState<Record<string, MusicTrack[]>>({});
  const [categoryPageMap, setCategoryPageMap] = useState<Record<string, number>>({});
  const [isLoadingMoreCategory, setIsLoadingMoreCategory] = useState(false);

  const [likedTracks, setLikedTracks] = useState<MusicTrack[]>(() => getSavedLikedTracks());
  const [recentTracks, setRecentTracks] = useState<MusicTrack[]>(() => getSavedRecentTracks());

  // Audio playback state
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const mainScrollRef = useRef<HTMLDivElement | null>(null);
  const [queue, setQueue] = useState<MusicTrack[]>([]);
  const [currentIndex, setCurrentIndex] = useState<number>(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [shuffleEnabled, setShuffleEnabled] = useState(false);
  const [repeatMode, setRepeatMode] = useState<'off' | 'all' | 'one'>('all');
  const [audioQuality, setAudioQuality] = useState<MusicAudioQuality>('high');
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [isNowPlayingOpen, setIsNowPlayingOpen] = useState(false);
  const [showQueueDrawer, setShowQueueDrawer] = useState(false);
  const [playbackNotice, setPlaybackNotice] = useState<string | null>(null);
  const [ambientRgb, setAmbientRgb] = useState<string>('29, 185, 84');
  const [visibleTrackLimit, setVisibleTrackLimit] = useState(60);
  const [isClosing, setIsClosing] = useState(false);
  const [spotlightSlideIndex, setSpotlightSlideIndex] = useState(0);

  const spotlightTrackRef = useRef<HTMLDivElement | null>(null);
  const spotlightScrollRafRef = useRef<number | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchSeqRef = useRef(0);
  const searchAbortRef = useRef<AbortController | null>(null);
  const qualityFallbackTriedRef = useRef<Set<string>>(new Set());
  const playRequestTokenRef = useRef(0);
  const activeLoadedSrcRef = useRef('');
  const fallbackAbortRef = useRef<AbortController | null>(null);
  const displayedCountRef = useRef(0);

  const handleSmoothClose = useCallback(() => {
    if (isClosing) return;
    setIsClosing(true);
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      onClose();
    }, 150);
  }, [isClosing, onClose]);

  const currentTrack: MusicTrack | null =
    currentIndex >= 0 && currentIndex < queue.length ? queue[currentIndex] : null;

  const likedIdSet = useMemo(() => new Set(likedTracks.map((t) => t.id)), [likedTracks]);

  const showNotice = useCallback((msg: string) => {
    setPlaybackNotice(msg);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => {
      setPlaybackNotice(null);
    }, 2200);
  }, []);

  // Hide global AniVora top sticky header cleanly while Spotify view is mounted
  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    document.documentElement.dataset.anivoraPlatformOpen = 'true';
    window.dispatchEvent(new CustomEvent('anivora-player-visibility-change'));
    return () => {
      delete document.documentElement.dataset.anivoraPlatformOpen;
      window.dispatchEvent(new CustomEvent('anivora-player-visibility-change'));
    };
  }, []);

  // Reset progressive list slice & spotlight slide on tab/playlist/search change
  useEffect(() => {
    setVisibleTrackLimit(60);
    setSpotlightSlideIndex(0);
    if (spotlightTrackRef.current) {
      spotlightTrackRef.current.scrollTo({ left: 0, behavior: 'auto' });
    }
  }, [activeCategory, selectedPlaylistId, searchQuery]);

  useEffect(() => {
    return () => {
      if (spotlightScrollRafRef.current !== null) {
        cancelAnimationFrame(spotlightScrollRafRef.current);
      }
    };
  }, []);

  // Load curated playlists on mount
  useEffect(() => {
    const controller = new AbortController();
    let mounted = true;
    const cached = getCachedMusicHomePlaylists();
    if (cached.length > 0) {
      setPlaylists(cached);
      setIsLoadingHome(false);
    } else {
      setIsLoadingHome(true);
    }

    fetchMusicHomePlaylists(controller.signal)
      .then((loaded) => {
        if (!mounted || controller.signal.aborted) return;
        if (loaded.length > 0) {
          setPlaylists(loaded);
        }
      })
      .finally(() => {
        if (mounted) setIsLoadingHome(false);
      });

    return () => {
      mounted = false;
      controller.abort();
    };
  }, []);

  // Clean unmount teardown
  useEffect(() => {
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      if (searchAbortRef.current) searchAbortRef.current.abort();
      if (fallbackAbortRef.current) fallbackAbortRef.current.abort();
      clearMediaSessionMetadata();
      const el = audioRef.current;
      if (el) {
        try {
          el.pause();
          el.removeAttribute('src');
          el.load();
        } catch {
          // ignore
        }
      }
    };
  }, []);

  // Extract ambient glow color from active track artwork
  useEffect(() => {
    const art = currentTrack?.artwork;
    if (!art) {
      setAmbientRgb('29, 185, 84');
      return;
    }
    let active = true;
    extractPosterAmbientPalette(art)
      .then((palette) => {
        if (!active || !Array.isArray(palette?.primary) || palette.primary.length < 3) return;
        setAmbientRgb(palette.primary.join(', '));
      })
      .catch(() => {
        if (active) setAmbientRgb('29, 185, 84');
      });
    return () => {
      active = false;
    };
  }, [currentTrack?.artwork]);

  // Debounced live search with AbortController + sequence guard
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (searchAbortRef.current) {
      searchAbortRef.current.abort();
      searchAbortRef.current = null;
    }
    const reqId = ++searchSeqRef.current;

    if (trimmed.length < 2) {
      setSearchResults([]);
      setSearchPage(1);
      setHasMoreSearch(false);
      setIsSearching(false);
      setHasSearched(false);
      return;
    }

    setIsSearching(true);
    setSearchPage(1);
    const controller = new AbortController();
    searchAbortRef.current = controller;

    const timer = setTimeout(async () => {
      try {
        const tracks = await searchFreeMusicTracks(trimmed, 28, controller.signal, 1);
        if (reqId !== searchSeqRef.current || controller.signal.aborted) return;
        setSearchResults(tracks);
        setHasMoreSearch(tracks.length >= 12);
        setHasSearched(true);
      } catch {
        if (reqId !== searchSeqRef.current) return;
        setSearchResults([]);
        setHasMoreSearch(false);
        setHasSearched(true);
      } finally {
        if (reqId === searchSeqRef.current) {
          setIsSearching(false);
        }
      }
    }, 260);

    return () => {
      clearTimeout(timer);
      controller.abort();
      if (reqId === searchSeqRef.current) {
        setIsSearching(false);
      }
    };
  }, [searchQuery]);

  const handleLoadMoreSearch = useCallback(async () => {
    const trimmed = searchQuery.trim();
    if (trimmed.length < 2 || isLoadingMoreSearch) return;
    const nextPage = searchPage + 1;
    setIsLoadingMoreSearch(true);
    try {
      const more = await searchFreeMusicTracks(trimmed, 28, undefined, nextPage);
      if (more.length === 0) {
        setHasMoreSearch(false);
      } else {
        setSearchResults((prev) => {
          const seen = new Set(prev.map((t) => t.id));
          const fresh = more.filter((t) => !seen.has(t.id));
          return [...prev, ...fresh];
        });
        setSearchPage(nextPage);
        setHasMoreSearch(more.length >= 10 && nextPage < 6);
      }
    } finally {
      setIsLoadingMoreSearch(false);
    }
  }, [searchQuery, searchPage, isLoadingMoreSearch]);

  const handleLoadMoreCategory = useCallback(async () => {
    if (activeCategory === 'liked' || isLoadingMoreCategory) return;

    if (visibleTrackLimit < displayedCountRef.current) {
      setVisibleTrackLimit((prev) => prev + 60);
      return;
    }

    const catKey = selectedPlaylistId ? `pl:${selectedPlaylistId}` : activeCategory;
    const currentStep = categoryPageMap[catKey] || 0;
    const nextStep = currentStep + 1;
    const queriesForCat = CATEGORY_MORE_QUERIES[activeCategory] || CATEGORY_MORE_QUERIES.all;
    const baseQuery = selectedPlaylistId
      ? playlists.find((p) => p.id === selectedPlaylistId)?.title.replace(/·/g, ' ') ||
        queriesForCat[currentStep % queriesForCat.length]
      : queriesForCat[currentStep % queriesForCat.length];
    const pageNum = selectedPlaylistId
      ? nextStep + 1
      : Math.floor(currentStep / queriesForCat.length) + 2;

    setIsLoadingMoreCategory(true);
    try {
      const more = await searchFreeMusicTracks(baseQuery, 32, undefined, pageNum);
      if (more.length > 0) {
        setExtraCategoryTracks((prev) => {
          const existing = prev[catKey] || [];
          const seen = new Set(existing.map((t) => t.id));
          const fresh = more.filter((t) => !seen.has(t.id));
          return { ...prev, [catKey]: [...existing, ...fresh] };
        });
        setCategoryPageMap((prev) => ({ ...prev, [catKey]: nextStep }));
        setVisibleTrackLimit((prev) => prev + 60);
      } else {
        setCategoryPageMap((prev) => ({ ...prev, [catKey]: nextStep }));
        showNotice('All songs loaded for this mix');
      }
    } finally {
      setIsLoadingMoreCategory(false);
    }
  }, [
    activeCategory,
    selectedPlaylistId,
    categoryPageMap,
    isLoadingMoreCategory,
    playlists,
    showNotice,
    visibleTrackLimit,
  ]);

  // Unified audio loader/starter (safe to invoke synchronously inside user taps & from effects)
  const startAudioElement = useCallback(
    (track: MusicTrack, srcUrl: string, resumePos: number = 0) => {
      const el = audioRef.current;
      if (!el || !track || !srcUrl) return;
      const reqToken = ++playRequestTokenRef.current;
      if (fallbackAbortRef.current) {
        fallbackAbortRef.current.abort();
        fallbackAbortRef.current = null;
      }

      const needsNewSrc = activeLoadedSrcRef.current !== srcUrl || el.src !== srcUrl;
      if (needsNewSrc) {
        activeLoadedSrcRef.current = srcUrl;
        el.dataset.trackId = track.id;
        el.src = srcUrl;
        el.load();
        if (resumePos > 1) {
          try {
            el.currentTime = resumePos;
          } catch {
            // ignore
          }
        }
      }

      setIsBuffering(true);
      const playPromise = el.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise
          .then(() => {
            if (playRequestTokenRef.current !== reqToken) return;
            setIsPlaying(true);
            setIsBuffering(false);
          })
          .catch((err: unknown) => {
            if (playRequestTokenRef.current !== reqToken) return;
            const errName = String((err as { name?: string } | null)?.name || '');
            // Benign interruption caused by rapid song switching or quality change
            if (errName === 'AbortError') return;
            setIsBuffering(false);
            setIsPlaying(false);
            if (errName === 'NotAllowedError') {
              showNotice('Tap Play to start audio');
            } else {
              showNotice('Unable to start audio — retrying…');
            }
          });
      }
    },
    [showNotice]
  );

  // Play track from list (starts <audio> immediately inside tap gesture for zero-delay APK/mobile playback)
  const playTrackFromList = useCallback(
    (track: MusicTrack, list: MusicTrack[], openFullPlayer = false) => {
      const safeList = list.length > 0 ? list : [track];
      const idx = safeList.findIndex((t) => t.id === track.id);
      const nextIdx = idx >= 0 ? idx : 0;
      qualityFallbackTriedRef.current.clear();
      setQueue(safeList);
      setCurrentIndex(nextIdx);
      setCurrentTime(0);
      setDuration(track.durationSec || 0);
      setIsBuffering(true);
      setIsPlaying(true);
      setRecentTracks(pushSavedRecentTrack(track));
      if (openFullPlayer) setIsNowPlayingOpen(true);

      const srcUrl = getTrackStreamUrlForQuality(track, audioQuality);
      if (srcUrl) {
        qualityFallbackTriedRef.current.add(srcUrl);
        startAudioElement(track, srcUrl, 0);
      } else {
        showNotice('Finding audio stream…');
      }
    },
    [audioQuality, startAudioElement, showNotice]
  );

  // Sync <audio> element when switching tracks via Next/Prev or changing audio quality
  useEffect(() => {
    const el = audioRef.current;
    if (!el || !currentTrack) return;
    const srcUrl = getTrackStreamUrlForQuality(currentTrack, audioQuality);
    if (!srcUrl) return;

    // Already started for this exact track + URL synchronously inside playTrackFromList
    if (activeLoadedSrcRef.current === srcUrl && el.dataset.trackId === currentTrack.id && !el.paused) {
      return;
    }

    const resumePos =
      el.src && el.src !== srcUrl && el.dataset.trackId === currentTrack.id ? el.currentTime : 0;
    qualityFallbackTriedRef.current.add(srcUrl);
    startAudioElement(currentTrack, srcUrl, resumePos);
  }, [currentTrack, audioQuality, startAudioElement]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.volume = isMuted ? 0 : Math.max(0, Math.min(1, volume));
  }, [volume, isMuted]);

  const handlePlayTrackOnly = useCallback(() => {
    const el = audioRef.current;
    if (!el || !currentTrack) return;
    const srcUrl = getTrackStreamUrlForQuality(currentTrack, audioQuality);
    if (!el.src && srcUrl) {
      qualityFallbackTriedRef.current.add(srcUrl);
      startAudioElement(currentTrack, srcUrl, currentTimeRef.current || 0);
      return;
    }
    if (el.paused) {
      const reqToken = ++playRequestTokenRef.current;
      setIsBuffering(true);
      el.play()
        .then(() => {
          if (playRequestTokenRef.current !== reqToken) return;
          setIsPlaying(true);
          setIsBuffering(false);
        })
        .catch((err: unknown) => {
          if (playRequestTokenRef.current !== reqToken) return;
          const errName = String((err as { name?: string } | null)?.name || '');
          if (errName === 'AbortError') return;
          setIsBuffering(false);
          setIsPlaying(false);
          if (srcUrl) {
            activeLoadedSrcRef.current = '';
            startAudioElement(currentTrack, srcUrl, el.currentTime || 0);
          } else {
            showNotice('Tap Play to retry audio');
          }
        });
    }
  }, [currentTrack, audioQuality, startAudioElement, showNotice]);

  const handlePauseTrackOnly = useCallback(() => {
    const el = audioRef.current;
    if (!el) return;
    playRequestTokenRef.current++;
    if (!el.paused) {
      el.pause();
    }
    setIsBuffering(false);
    setIsPlaying(false);
  }, []);

  const handleStopTrackOnly = useCallback(() => {
    const el = audioRef.current;
    if (el) {
      try {
        el.pause();
        el.currentTime = 0;
      } catch {
        // ignore
      }
    }
    setIsPlaying(false);
    setCurrentTime(0);
    clearMediaSessionMetadata();
  }, []);

  const handleTogglePlayPause = useCallback(() => {
    const el = audioRef.current;
    if (!el || !currentTrack) return;
    if (el.paused) {
      handlePlayTrackOnly();
    } else {
      handlePauseTrackOnly();
    }
  }, [currentTrack, handlePlayTrackOnly, handlePauseTrackOnly]);

  const handleNextTrack = useCallback(() => {
    if (queue.length === 0) return;
    qualityFallbackTriedRef.current.clear();
    if (repeatMode === 'one' && audioRef.current) {
      audioRef.current.currentTime = 0;
      audioRef.current.play().catch(() => {});
      return;
    }
    let nextIdx = currentIndex + 1;
    if (shuffleEnabled && queue.length > 1) {
      let rand = currentIndex;
      while (rand === currentIndex) {
        rand = Math.floor(Math.random() * queue.length);
      }
      nextIdx = rand;
    } else if (nextIdx >= queue.length) {
      if (repeatMode === 'all') {
        nextIdx = 0;
      } else {
        setIsPlaying(false);
        return;
      }
    }
    const nextTrack = queue[nextIdx];
    if (nextTrack) {
      setCurrentIndex(nextIdx);
      setCurrentTime(0);
      setDuration(nextTrack.durationSec || 0);
      setRecentTracks(pushSavedRecentTrack(nextTrack));
    }
  }, [queue, currentIndex, shuffleEnabled, repeatMode]);

  const handlePrevTrack = useCallback(() => {
    const el = audioRef.current;
    if (el && el.currentTime > 3) {
      el.currentTime = 0;
      setCurrentTime(0);
      return;
    }
    if (queue.length === 0) return;
    qualityFallbackTriedRef.current.clear();
    const prevIdx = currentIndex > 0 ? currentIndex - 1 : queue.length - 1;
    const prevTrack = queue[prevIdx];
    if (prevTrack) {
      setCurrentIndex(prevIdx);
      setCurrentTime(0);
      setDuration(prevTrack.durationSec || 0);
      setRecentTracks(pushSavedRecentTrack(prevTrack));
    }
  }, [queue, currentIndex]);

  const handleSeek = useCallback(
    (nextSeconds: number) => {
      const el = audioRef.current;
      if (!el || !Number.isFinite(nextSeconds)) return;
      const clamped = Math.max(0, nextSeconds);
      try {
        el.currentTime = clamped;
        setCurrentTime(clamped);
        const dur =
          Number.isFinite(el.duration) && el.duration > 0
            ? el.duration
            : duration > 0
              ? duration
              : currentTrack?.durationSec || 0;
        updateMediaSessionProgress({
          isPlaying: !el.paused,
          positionSec: clamped,
          durationSec: dur,
          forceNativeSync: true,
        });
      } catch {
        // ignore
      }
    },
    [duration, currentTrack?.durationSec]
  );

  const handleToggleLike = useCallback(
    (track: MusicTrack, e?: React.MouseEvent) => {
      e?.stopPropagation();
      const wasLiked = likedIdSet.has(track.id);
      const updated = toggleSavedLikedTrack(track);
      setLikedTracks(updated);
      showNotice(wasLiked ? 'Removed from Liked Songs' : 'Saved to Liked Songs');
    },
    [likedIdSet, showNotice]
  );

  const handleAudioError = useCallback(() => {
    if (!currentTrack) return;
    const el = audioRef.current;
    if (!el) return;
    const tried = qualityFallbackTriedRef.current;
    if (el.src) tried.add(el.src);

    // 1. Try alternate bitrates on the same track first
    const fallbackOrder: MusicAudioQuality[] = ['medium', 'low', 'high'];
    for (const q of fallbackOrder) {
      const url = getTrackStreamUrlForQuality(currentTrack, q);
      if (url && !tried.has(url) && el.src !== url) {
        tried.add(url);
        startAudioElement(currentTrack, url, el.currentTime || 0);
        return;
      }
    }

    // 2. Resolve a fresh HTTPS fallback stream for this exact song before skipping
    const trackIdSnapshot = currentTrack.id;
    const reqToken = ++playRequestTokenRef.current;
    if (fallbackAbortRef.current) fallbackAbortRef.current.abort();
    const controller = new AbortController();
    fallbackAbortRef.current = controller;

    setIsBuffering(true);
    showNotice('Switching audio source…');

    resolveFallbackAudioStream(currentTrack, tried, controller.signal)
      .then((freshUrl) => {
        if (controller.signal.aborted || playRequestTokenRef.current !== reqToken) return;
        if (freshUrl && !tried.has(freshUrl) && el.dataset.trackId === trackIdSnapshot) {
          tried.add(freshUrl);
          startAudioElement(currentTrack, freshUrl, 0);
          return;
        }
        setIsBuffering(false);
        setIsPlaying(false);
        showNotice('Track unavailable — trying next');
        if (queue.length > 1) {
          setTimeout(() => handleNextTrack(), 450);
        }
      })
      .catch(() => {
        if (controller.signal.aborted || playRequestTokenRef.current !== reqToken) return;
        setIsBuffering(false);
        setIsPlaying(false);
        showNotice('Track unavailable — trying next');
        if (queue.length > 1) {
          setTimeout(() => handleNextTrack(), 450);
        }
      });
  }, [currentTrack, queue.length, handleNextTrack, showNotice, startAudioElement]);

  // Keep latest playback callbacks & values in refs so OS lock-screen buttons never hit stale closures
  const playHandlerRef = useRef(handlePlayTrackOnly);
  const pauseHandlerRef = useRef(handlePauseTrackOnly);
  const stopHandlerRef = useRef(handleStopTrackOnly);
  const prevHandlerRef = useRef(handlePrevTrack);
  const nextHandlerRef = useRef(handleNextTrack);
  const seekHandlerRef = useRef(handleSeek);
  const currentTimeRef = useRef(currentTime);
  const effectiveDurationRef = useRef(duration > 0 ? duration : currentTrack?.durationSec || 0);
  const isPlayingRef = useRef(isPlaying);

  playHandlerRef.current = handlePlayTrackOnly;
  pauseHandlerRef.current = handlePauseTrackOnly;
  stopHandlerRef.current = handleStopTrackOnly;
  prevHandlerRef.current = handlePrevTrack;
  nextHandlerRef.current = handleNextTrack;
  seekHandlerRef.current = handleSeek;
  currentTimeRef.current = currentTime;
  effectiveDurationRef.current = duration > 0 ? duration : currentTrack?.durationSec || 0;
  isPlayingRef.current = isPlaying;

  // Register unified Web MediaSession + native Android MediaPlaybackService handlers once
  useEffect(() => {
    return registerMediaSessionHandlers({
      onPlay: () => playHandlerRef.current(),
      onPause: () => pauseHandlerRef.current(),
      onPreviousTrack: () => prevHandlerRef.current(),
      onNextTrack: () => nextHandlerRef.current(),
      onSeekTo: (positionSec) => seekHandlerRef.current(positionSec),
      onSeekBackward: (offsetSec) => {
        const target = Math.max(0, currentTimeRef.current - offsetSec);
        seekHandlerRef.current(target);
      },
      onSeekForward: (offsetSec) => {
        const dur = effectiveDurationRef.current;
        const raw = currentTimeRef.current + offsetSec;
        seekHandlerRef.current(dur > 0 ? Math.min(dur, raw) : raw);
      },
      onStop: () => stopHandlerRef.current(),
    });
  }, []);

  // Push full track metadata & artwork whenever active track changes
  useEffect(() => {
    if (!currentTrack) {
      clearMediaSessionMetadata();
      return;
    }
    const el = audioRef.current;
    const activeDur =
      el && Number.isFinite(el.duration) && el.duration > 0
        ? el.duration
        : currentTrack.durationSec || 0;
    const activePos = el && Number.isFinite(el.currentTime) ? el.currentTime : 0;
    updateMediaSessionTrackAndPlayback(
      {
        id: currentTrack.id,
        title: currentTrack.title,
        artist: currentTrack.artist,
        album: currentTrack.album || 'AniVora Music',
        artwork: currentTrack.artwork,
        durationSec: activeDur,
      },
      {
        isPlaying: el ? !el.paused || isPlayingRef.current : isPlayingRef.current,
        positionSec: activePos,
        durationSec: activeDur,
      }
    );
  }, [currentTrack]);

  const deferredCategory = useDeferredValue(activeCategory);
  const deferredPlaylistId = useDeferredValue(selectedPlaylistId);

  // Active playlist & filtered playlists
  const activePlaylist = useMemo(
    () => (deferredPlaylistId ? playlists.find((p) => p.id === deferredPlaylistId) || null : null),
    [playlists, deferredPlaylistId]
  );

  const visiblePlaylists = useMemo(() => {
    if (deferredCategory === 'all') return playlists;
    if (deferredCategory === 'liked') return [];
    return playlists.filter((p) => p.category === deferredCategory);
  }, [playlists, deferredCategory]);

  // Focal spotlight playlist for hero banner when browsing Home / Sidhu / Punjabi / Hindi
  const spotlightPlaylist = useMemo(() => {
    if (activePlaylist) return activePlaylist;
    if (deferredCategory === 'liked') return null;
    if (deferredCategory === 'all') {
      return playlists.find((p) => p.id === 'sidhu-legend') || playlists[0] || null;
    }
    return visiblePlaylists[0] || null;
  }, [activePlaylist, deferredCategory, playlists, visiblePlaylists]);

  const displayedTracks = useMemo(() => {
    if (searchQuery.trim().length >= 2) return searchResults;

    const catKey = deferredPlaylistId ? `pl:${deferredPlaylistId}` : deferredCategory;
    const extras = extraCategoryTracks[catKey] || [];
    const mergeUnique = (base: MusicTrack[], more: MusicTrack[]): MusicTrack[] => {
      const seen = new Set<string>();
      const out: MusicTrack[] = [];
      for (const t of [...base, ...more]) {
        if (!t || !t.id || seen.has(t.id)) continue;
        seen.add(t.id);
        out.push(t);
      }
      return out;
    };

    if (activePlaylist) return mergeUnique(activePlaylist.tracks, extras);
    if (deferredCategory === 'liked') return likedTracks;
    if (deferredCategory !== 'all') {
      const catTracks = playlists
        .filter((p) => p.category === deferredCategory)
        .flatMap((p) => p.tracks);
      return mergeUnique(catTracks, extras);
    }

    // "For You": rich interleaved mix across all Sidhu Moose Wala, Punjabi & Hindi playlists
    const priorityOrder = [
      'sidhu-legend',
      'punjabi-top',
      'hindi-trending',
      'hindi-arijit',
      'sidhu-unstoppable',
      'punjabi-aujla-diljit',
      'hindi-romance',
      'sidhu-albums',
      'punjabi-drive',
      'hindi-party',
      'sidhu-collabs',
      'punjabi-bhangra',
      'hindi-evergreen',
      'lofi-chill',
      'lofi-punjabi',
      'anime-ost',
      'global-pop',
    ];
    const orderedPlaylists = [
      ...priorityOrder
        .map((id) => playlists.find((p) => p.id === id))
        .filter((p): p is MusicPlaylist => Boolean(p)),
      ...playlists.filter((p) => !priorityOrder.includes(p.id)),
    ];

    const maxPlaylistLen = orderedPlaylists.reduce((m, p) => Math.max(m, p.tracks.length), 0);
    const interleaved: MusicTrack[] = [];
    for (let i = 0; i < maxPlaylistLen; i++) {
      for (const pl of orderedPlaylists) {
        const t = pl.tracks[i];
        if (t) interleaved.push(t);
      }
    }
    return mergeUnique(interleaved, extras);
  }, [
    searchQuery,
    searchResults,
    deferredPlaylistId,
    deferredCategory,
    extraCategoryTracks,
    activePlaylist,
    likedTracks,
    playlists,
  ]);

  displayedCountRef.current = displayedTracks.length;
  const visibleTrackSlice = useMemo(
    () =>
      searchQuery.trim().length >= 2 || deferredCategory === 'liked'
        ? displayedTracks
        : displayedTracks.slice(0, visibleTrackLimit),
    [displayedTracks, visibleTrackLimit, searchQuery, deferredCategory]
  );

  const activeListHeading = useMemo(() => {
    if (searchQuery.trim().length >= 2) {
      return isSearching ? `Searching "${searchQuery.trim()}"…` : `Results for "${searchQuery.trim()}"`;
    }
    if (activePlaylist) return activePlaylist.title;
    if (deferredCategory === 'liked') return 'Liked Songs';
    if (deferredCategory === 'sidhu') return 'All Sidhu Moose Wala Tracks';
    if (deferredCategory === 'punjabi') return 'All Punjabi Hits';
    if (deferredCategory === 'hindi') return 'All Hindi & Bollywood Songs';
    const tab = CATEGORY_TABS.find((t) => t.id === deferredCategory);
    return tab && tab.id !== 'all' ? `${tab.label} Tracks` : 'Top Tracks · Sidhu, Punjabi & Hindi';
  }, [searchQuery, isSearching, activePlaylist, deferredCategory]);

  const effectiveDuration = duration > 0 ? duration : currentTrack?.durationSec || 0;
  const progressPct = effectiveDuration > 0 ? Math.min(100, (currentTime / effectiveDuration) * 100) : 0;

  const selectCategoryTab = useCallback((tabId: CategoryTabId) => {
    setSelectedPlaylistId(null);
    setActiveCategory(tabId);
    requestAnimationFrame(() => {
      mainScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }, []);

  return (
    <div
      className={`fixed inset-0 z-[99985] ${isClosing ? 'ios-modal-exit' : 'ios-modal-enter'} bg-[#08090c] text-white flex flex-col overflow-hidden select-none`}
      style={{
        isolation: 'isolate',
        fontFamily:
          '-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "Segoe UI", Roboto, sans-serif',
      }}
    >
      {/* Dynamic Cover-Art Ambient Glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-0 transition-opacity duration-700"
        style={{
          background: `radial-gradient(ellipse 90% 45% at 50% -12%, rgba(${ambientRgb}, 0.26) 0%, rgba(${ambientRgb}, 0.07) 44%, rgba(8,9,12,0) 78%)`,
        }}
      />

      {/* HTML5 Audio Engine */}
      <audio
        ref={audioRef}
        preload="auto"
        playsInline
        onTimeUpdate={(e) => {
          const el = e.currentTarget;
          const pos = el.currentTime || 0;
          setCurrentTime(pos);
          if (currentTrack) {
            const dur =
              Number.isFinite(el.duration) && el.duration > 0
                ? el.duration
                : currentTrack.durationSec || 0;
            updateMediaSessionProgress({
              isPlaying: !el.paused,
              positionSec: pos,
              durationSec: dur,
            });
          }
        }}
        onLoadedMetadata={(e) => {
          const el = e.currentTarget;
          const d = el.duration;
          if (Number.isFinite(d) && d > 0) {
            setDuration(d);
            if (currentTrack) {
              updateMediaSessionProgress({
                isPlaying: !el.paused,
                positionSec: el.currentTime || 0,
                durationSec: d,
                forceNativeSync: true,
              });
            }
          }
        }}
        onPlaying={(e) => {
          const el = e.currentTarget;
          setIsPlaying(true);
          setIsBuffering(false);
          if (currentTrack) {
            const dur =
              Number.isFinite(el.duration) && el.duration > 0
                ? el.duration
                : duration > 0
                  ? duration
                  : currentTrack.durationSec || 0;
            updateMediaSessionProgress({
              isPlaying: true,
              positionSec: el.currentTime || 0,
              durationSec: dur,
              forceNativeSync: true,
            });
          }
        }}
        onWaiting={() => setIsBuffering(true)}
        onCanPlay={() => setIsBuffering(false)}
        onPause={(e) => {
          const el = e.currentTarget;
          setIsPlaying(false);
          if (currentTrack) {
            const dur =
              Number.isFinite(el.duration) && el.duration > 0
                ? el.duration
                : duration > 0
                  ? duration
                  : currentTrack.durationSec || 0;
            updateMediaSessionProgress({
              isPlaying: false,
              positionSec: el.currentTime || 0,
              durationSec: dur,
              forceNativeSync: true,
            });
          }
        }}
        onSeeked={(e) => {
          const el = e.currentTarget;
          if (currentTrack) {
            const dur =
              Number.isFinite(el.duration) && el.duration > 0
                ? el.duration
                : duration > 0
                  ? duration
                  : currentTrack.durationSec || 0;
            updateMediaSessionProgress({
              isPlaying: !el.paused,
              positionSec: el.currentTime || 0,
              durationSec: dur,
              forceNativeSync: true,
            });
          }
        }}
        onEnded={handleNextTrack}
        onError={handleAudioError}
      />

      {/* Clean Sticky Glass Header */}
      <header
        aria-hidden={Boolean(currentTrack && isNowPlayingOpen)}
        className={`relative z-30 shrink-0 border-b border-white/[0.08] bg-[#0a0c10]/92 transition-opacity duration-150 ${
          currentTrack && isNowPlayingOpen ? 'invisible pointer-events-none' : ''
        }`}
        style={{
          backdropFilter: 'blur(20px)',
          WebkitBackdropFilter: 'blur(20px)',
        }}
      >
        <div className="max-w-6xl mx-auto px-3.5 sm:px-6 pt-[calc(env(safe-area-inset-top,0px)+10px)] pb-3 space-y-2.5">
          {/* Row 1: Fixed Back Button + Spotify Brand + Desktop Inline Search */}
          <div className="flex items-center justify-between gap-3 min-h-[44px]">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => {
                  if (selectedPlaylistId) {
                    setSelectedPlaylistId(null);
                  } else if (searchQuery.trim().length > 0) {
                    setSearchQuery('');
                  } else {
                    handleSmoothClose();
                  }
                }}
                aria-label={selectedPlaylistId ? 'Back to Spotify Home' : 'Back to AniVora'}
                className="ios-spring-press w-11 h-11 rounded-full bg-white/[0.08] hover:bg-white/[0.15] border border-white/15 flex items-center justify-center text-white shrink-0 cursor-pointer touch-manipulation"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>

              <div className="flex items-center gap-2.5 min-w-0">
                <img
                  src={SPOTIFY_ICON_SRC}
                  alt="Spotify"
                  referrerPolicy="no-referrer"
                  className="w-8 h-8 rounded-full object-cover border border-white/15 shrink-0"
                />
                <h1 className="text-[17px] sm:text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0 leading-none">
                  Spotify
                </h1>
              </div>
            </div>

            {/* Desktop Inline Search */}
            <div className="hidden sm:block flex-1 max-w-md relative">
              <Search className="w-4 h-4 text-white/50 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search Sidhu Moose Wala, Punjabi, Hindi..."
                aria-label="Search music"
                className="w-full h-10 pl-10 pr-9 rounded-full bg-white/[0.08] hover:bg-white/[0.11] focus:bg-white/[0.13] border border-white/12 focus:border-[#1DB954]/70 text-sm text-white placeholder:text-white/50 outline-none transition-colors"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="w-8 h-8 rounded-full flex items-center justify-center text-white/60 hover:text-white absolute right-1 top-1/2 -translate-y-1/2 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Right Liked Quick Access */}
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                selectCategoryTab(activeCategory === 'liked' ? 'all' : 'liked');
              }}
              aria-label="Liked Songs"
              className={`h-10 px-3.5 rounded-full border text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors touch-manipulation ${
                activeCategory === 'liked' && !searchQuery
                  ? 'bg-[#1DB954] text-black border-[#1DB954]'
                  : 'bg-white/[0.07] text-white/85 border-white/12 hover:bg-white/[0.13]'
              }`}
            >
              <Heart className={`w-3.5 h-3.5 ${activeCategory === 'liked' ? 'fill-black' : 'text-[#1DB954] fill-[#1DB954]'}`} />
              <span className="tabular-nums">{likedTracks.length}</span>
            </button>
          </div>

          {/* Mobile Dedicated Full-Width Search Bar (Zero Cramping) */}
          <div className="sm:hidden relative">
            <Search className="w-4 h-4 text-white/50 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Sidhu Moose Wala, Punjabi, Hindi..."
              aria-label="Search music"
              className="w-full h-10 pl-10 pr-9 rounded-full bg-white/[0.08] focus:bg-white/[0.13] border border-white/12 focus:border-[#1DB954]/70 text-[13.5px] text-white placeholder:text-white/50 outline-none transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="w-8 h-8 rounded-full flex items-center justify-center text-white/60 hover:text-white absolute right-1 top-1/2 -translate-y-1/2 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {/* Clean Category Filter Bar */}
          {searchQuery.trim().length < 2 && (
            <nav
              aria-label="Music Categories"
              className="scroll-x-touch flex items-center gap-2 overflow-x-auto no-scrollbar pt-0.5"
            >
              {CATEGORY_TABS.map((tab) => {
                const isActive = activeCategory === tab.id && !selectedPlaylistId;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => selectCategoryTab(tab.id)}
                    className={`min-h-[36px] px-3.5 rounded-full text-xs sm:text-[13px] font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors touch-manipulation ${
                      isActive
                        ? 'bg-[#1DB954] text-black'
                        : 'bg-white/[0.07] text-white/80 hover:bg-white/[0.13] hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </nav>
          )}
        </div>
      </header>

      {/* Main Scrollable Content */}
      <main
        ref={mainScrollRef}
        aria-hidden={Boolean(currentTrack && isNowPlayingOpen)}
        className={`relative z-10 flex-1 min-h-0 overflow-y-auto overscroll-contain ${
          currentTrack && isNowPlayingOpen ? 'invisible pointer-events-none' : ''
        }`}
      >
        <div
          className={`max-w-6xl mx-auto px-3.5 sm:px-6 pt-4 space-y-6 ${
            currentTrack
              ? 'pb-[calc(7.75rem+env(safe-area-inset-bottom,0px))]'
              : 'pb-[calc(3rem+env(safe-area-inset-bottom,0px))]'
          }`}
        >
          {/* Compact 2-Column Quick-Access Mix Grid (Spotify Home Layout — Real Live Playlists & Liked Songs) */}
          {searchQuery.trim().length < 2 &&
            !activePlaylist &&
            activeCategory === 'all' &&
            visiblePlaylists.length > 0 && (
              <section aria-label="Quick Mixes" className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-2.5">
                {/* Tile 1: Liked Songs */}
                <button
                  type="button"
                  onClick={() => selectCategoryTab('liked')}
                  className="ios-spring-press group h-[56px] sm:h-[60px] rounded-[10px] overflow-hidden bg-white/[0.075] hover:bg-white/[0.13] border border-white/[0.08] flex items-center gap-2.5 pr-2.5 text-left transition-colors cursor-pointer touch-manipulation"
                >
                  <div
                    className="w-[56px] h-[56px] sm:w-[60px] sm:h-[60px] shrink-0 flex items-center justify-center"
                    style={{
                      background: 'linear-gradient(135deg, #4f46e5 0%, #818cf8 55%, #c7d2fe 100%)',
                    }}
                  >
                    <Heart className="w-5 h-5 text-white fill-white drop-shadow-sm" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-[12.5px] sm:text-[13px] font-bold text-white leading-tight line-clamp-2">
                      Liked Songs
                    </p>
                  </div>
                </button>

                {/* Tiles 2–8: Live Curated Playlists */}
                {visiblePlaylists.slice(0, 7).map((pl) => {
                  const isPlActive =
                    Boolean(currentTrack) &&
                    isPlaying &&
                    pl.tracks.some((t) => t.id === currentTrack?.id);
                  return (
                    <button
                      key={`quick-mix-${pl.id}`}
                      type="button"
                      onClick={() => {
                        setSelectedPlaylistId(pl.id);
                        mainScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                      className={`ios-spring-press group h-[56px] sm:h-[60px] rounded-[10px] overflow-hidden border flex items-center gap-2.5 pr-2.5 text-left transition-colors cursor-pointer touch-manipulation ${
                        isPlActive
                          ? 'bg-[#1DB954]/16 border-[#1DB954]/40'
                          : 'bg-white/[0.075] hover:bg-white/[0.13] border-white/[0.08]'
                      }`}
                    >
                      <TrackCoverArtwork
                        src={pl.coverUrl}
                        alt={pl.title}
                        sizeClass="w-[56px] h-[56px] sm:w-[60px] sm:h-[60px]"
                        radiusClass="rounded-none"
                      />
                      <div className="min-w-0 flex-1">
                        <p
                          className={`text-[12.5px] sm:text-[13px] font-bold leading-tight line-clamp-2 ${
                            isPlActive ? 'text-[#1DB954]' : 'text-white'
                          }`}
                        >
                          {pl.title}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </section>
            )}

          {/* Swipeable Featured Mix Spotlight Carousel (Borderless Spotify Native Framing) */}
          {spotlightPlaylist && searchQuery.trim().length < 2 && (() => {
            const spotlightSlides = activePlaylist
              ? [activePlaylist]
              : visiblePlaylists.slice(0, 5);
            if (spotlightSlides.length === 0) return null;
            const handleSpotlightTrackScroll = () => {
              if (spotlightScrollRafRef.current !== null) return;
              spotlightScrollRafRef.current = requestAnimationFrame(() => {
                spotlightScrollRafRef.current = null;
                const el = spotlightTrackRef.current;
                if (!el || el.clientWidth <= 0) return;
                const next = Math.max(
                  0,
                  Math.min(spotlightSlides.length - 1, Math.round(el.scrollLeft / el.clientWidth))
                );
                setSpotlightSlideIndex((prev) => (prev === next ? prev : next));
              });
            };
            const scrollToSpotlightSlide = (idx: number) => {
              const clamped = Math.max(0, Math.min(spotlightSlides.length - 1, idx));
              setSpotlightSlideIndex(clamped);
              const el = spotlightTrackRef.current;
              if (el && el.clientWidth > 0) {
                el.scrollTo({ left: clamped * el.clientWidth, behavior: 'smooth' });
              }
            };

            return (
              <section aria-label="Featured Mixes" className="w-full">
                <div className="relative w-full overflow-hidden rounded-3xl shadow-[0_20px_46px_-16px_rgba(0,0,0,0.85)]">
                  <div
                    ref={spotlightTrackRef}
                    onScroll={handleSpotlightTrackScroll}
                    className="flex w-full overflow-x-auto snap-x snap-mandatory no-scrollbar"
                    style={{
                      touchAction: 'pan-x pan-y',
                      WebkitOverflowScrolling: 'touch',
                      scrollSnapType: 'x mandatory',
                      overscrollBehaviorX: 'contain',
                    }}
                  >
                    {spotlightSlides.map((pl) => (
                      <div
                        key={`spot-${pl.id}`}
                        className="relative w-full shrink-0 snap-center snap-always p-4 sm:p-6 bg-gradient-to-br from-[#1DB954]/22 via-[#121916] to-[#0b0d10] flex items-center gap-4 sm:gap-5 overflow-hidden select-none"
                      >
                        <TrackCoverArtwork
                          src={pl.coverUrl}
                          alt={pl.title}
                          sizeClass="w-24 h-24 sm:w-32 sm:h-32"
                          radiusClass="rounded-2xl"
                        />
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <p className="text-[11.5px] font-semibold text-[#1DB954] tabular-nums">
                            {activePlaylist ? 'Playlist' : 'Featured Mix'} · {pl.tracks.length} songs
                          </p>
                          <h2 className="text-lg sm:text-2xl font-extrabold tracking-tight text-white truncate">
                            {pl.title}
                          </h2>
                          <p className="text-xs sm:text-sm text-white/65 line-clamp-1">
                            {pl.subtitle}
                          </p>
                          <div className="pt-1.5 flex items-center gap-2.5">
                            <button
                              type="button"
                              onClick={() => {
                                if (pl.tracks[0]) {
                                  playTrackFromList(pl.tracks[0], pl.tracks);
                                }
                              }}
                              className="min-h-[42px] px-5 rounded-full bg-[#1DB954] hover:bg-[#1ed760] text-black font-bold text-xs sm:text-sm flex items-center gap-1.5 cursor-pointer active:scale-95 transition whitespace-nowrap shrink-0 touch-manipulation"
                            >
                              <Play className="w-4 h-4 fill-black" />
                              <span>Play Now</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                if (pl.tracks.length > 0) {
                                  const randIdx = Math.floor(Math.random() * pl.tracks.length);
                                  setShuffleEnabled(true);
                                  playTrackFromList(pl.tracks[randIdx], pl.tracks);
                                }
                              }}
                              className="min-h-[42px] px-4 rounded-full bg-white/[0.11] hover:bg-white/[0.18] text-white font-semibold text-xs sm:text-sm flex items-center gap-1.5 cursor-pointer active:scale-95 transition whitespace-nowrap shrink-0 touch-manipulation"
                            >
                              <Shuffle className="w-3.5 h-3.5" />
                              <span>Shuffle</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
                {spotlightSlides.length > 1 && (
                  <div
                    role="tablist"
                    aria-label="Featured mix slides"
                    className="flex items-center justify-center gap-1.5 pt-2.5"
                  >
                    {spotlightSlides.map((pl, idx) => {
                      const active = idx === spotlightSlideIndex;
                      return (
                        <button
                          key={`spot-dot-${pl.id}`}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          aria-label={`Show featured mix ${idx + 1}`}
                          onClick={() => scrollToSpotlightSlide(idx)}
                          className="py-1.5 px-0.5 flex items-center justify-center cursor-pointer touch-manipulation"
                        >
                          <span
                            className={`block h-[5px] rounded-full transition-all duration-200 ease-out ${
                              active ? 'w-6 bg-[#1DB954]' : 'w-[6px] bg-white/30 hover:bg-white/55'
                            }`}
                          />
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })()}

          {/* Uniform Horizontal Playlist Shelf (Mobile) / 5-Col Grid (Desktop) — Zero Orphan Cards */}
          {searchQuery.trim().length < 2 && !activePlaylist && visiblePlaylists.length > 0 && (
            <section aria-label="Curated Playlists" className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[15px] sm:text-lg font-bold tracking-tight text-white">
                  Curated Playlists
                </h2>
                <span className="text-xs text-white/45 tabular-nums">
                  {visiblePlaylists.length} mixes
                </span>
              </div>

              <div className="scroll-x-touch flex lg:grid lg:grid-cols-5 items-stretch gap-3 sm:gap-3.5 overflow-x-auto lg:overflow-visible no-scrollbar pb-1 snap-x">
                {visiblePlaylists.map((pl) => {
                  const isPlaylistPlaying =
                    Boolean(currentTrack) &&
                    isPlaying &&
                    pl.tracks.some((t) => t.id === currentTrack?.id);

                  return (
                    <div
                      key={pl.id}
                      onClick={() => {
                        setSelectedPlaylistId(pl.id);
                        mainScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelectedPlaylistId(pl.id);
                        }
                      }}
                      className="group w-[148px] sm:w-[168px] lg:w-auto shrink-0 snap-start rounded-2xl p-2.5 bg-white/[0.045] hover:bg-white/[0.095] border border-white/[0.07] transition-colors cursor-pointer flex flex-col gap-2"
                    >
                      <div className="relative aspect-square w-full overflow-hidden rounded-xl bg-[#14161c]">
                        <TrackCoverArtwork
                          src={pl.coverUrl}
                          alt={pl.title}
                          sizeClass="w-full h-full"
                          radiusClass="rounded-xl"
                        />
                        <button
                          type="button"
                          aria-label={`Play ${pl.title}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (pl.tracks[0]) {
                              playTrackFromList(pl.tracks[0], pl.tracks);
                            }
                          }}
                          className="w-10 h-10 rounded-full bg-[#1DB954] hover:bg-[#1ed760] text-black shadow-lg flex items-center justify-center absolute right-2 bottom-2 active:scale-95 transition cursor-pointer"
                        >
                          {isPlaylistPlaying ? (
                            <Pause className="w-4.5 h-4.5 fill-black" />
                          ) : (
                            <Play className="w-4.5 h-4.5 fill-black ml-0.5" />
                          )}
                        </button>
                      </div>
                      <div className="min-w-0 space-y-0.5 px-0.5">
                        <h3 className="text-[13px] font-semibold text-white truncate leading-snug">
                          {pl.title}
                        </h3>
                        <p className="text-[11px] text-white/50 truncate tabular-nums">
                          {pl.tracks.length} songs · {pl.subtitle}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Browse Genres & Moods — 2-Col Vibrant Category Tiles with Angled Live Cover Art */}
          {searchQuery.trim().length < 2 && !activePlaylist && activeCategory === 'all' && (
            <section aria-label="Browse Genres" className="space-y-2.5">
              <h2 className="text-[15px] sm:text-lg font-bold tracking-tight text-white">
                Browse Genres &amp; Moods
              </h2>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 sm:gap-3">
                {(
                  [
                    {
                      id: 'sidhu',
                      label: 'Sidhu Moose Wala',
                      gradient: 'linear-gradient(135deg, #e11d74 0%, #9f1239 100%)',
                    },
                    {
                      id: 'punjabi',
                      label: 'Punjabi Hits',
                      gradient: 'linear-gradient(135deg, #0d9488 0%, #065f46 100%)',
                    },
                    {
                      id: 'hindi',
                      label: 'Bollywood',
                      gradient: 'linear-gradient(135deg, #2563eb 0%, #1e3a8a 100%)',
                    },
                    {
                      id: 'lofi',
                      label: 'Lo-Fi Chill',
                      gradient: 'linear-gradient(135deg, #9333ea 0%, #581c87 100%)',
                    },
                    {
                      id: 'anime',
                      label: 'Anime OST',
                      gradient: 'linear-gradient(135deg, #1d4ed8 0%, #1e293b 100%)',
                    },
                    {
                      id: 'global',
                      label: 'Global Pop',
                      gradient: 'linear-gradient(135deg, #a21caf 0%, #4c1d95 100%)',
                    },
                  ] as const
                ).map((tile) => {
                  const samplePl =
                    playlists.find((p) => p.category === tile.id) || playlists[0];
                  return (
                    <button
                      key={`music-genre-tile-${tile.id}`}
                      type="button"
                      onClick={() => selectCategoryTab(tile.id)}
                      style={{ background: tile.gradient }}
                      className="ios-spring-press group relative h-[92px] sm:h-[104px] rounded-[14px] overflow-hidden p-3.5 text-left border border-white/14 shadow-[0_10px_24px_-12px_rgba(0,0,0,0.8)] cursor-pointer touch-manipulation select-none"
                    >
                      <span className="relative z-10 block text-[14.5px] sm:text-[15px] font-extrabold tracking-tight text-white leading-[1.18] max-w-[66%] drop-shadow-[0_2px_8px_rgba(0,0,0,0.45)]">
                        {tile.label}
                      </span>
                      {samplePl?.coverUrl && (
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute -right-2 -bottom-2 w-[62px] h-[62px] sm:w-[68px] sm:h-[68px] rounded-[10px] overflow-hidden rotate-[22deg] shadow-[0_10px_22px_rgba(0,0,0,0.6)] ring-1 ring-white/22 transition-transform duration-200 group-hover:scale-105"
                        >
                          <TrackCoverArtwork
                            src={samplePl.coverUrl}
                            alt={tile.label}
                            sizeClass="w-full h-full"
                            radiusClass="rounded-[10px]"
                          />
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Quick Artist Search Strip */}
          {searchQuery.trim().length < 2 && !activePlaylist && activeCategory !== 'liked' && (
            <section aria-label="Popular Artists" className="space-y-2.5">
              <h2 className="text-[15px] sm:text-base font-bold tracking-tight text-white">
                Quick Artist Search
              </h2>
              <div className="scroll-x-touch flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
                {QUICK_ARTIST_CHIPS.map((artist) => (
                  <button
                    key={artist}
                    type="button"
                    onClick={() => setSearchQuery(artist)}
                    className="min-h-[38px] px-3.5 rounded-full bg-white/[0.06] hover:bg-white/[0.13] border border-white/[0.09] text-xs font-medium text-white/85 hover:text-white whitespace-nowrap shrink-0 cursor-pointer transition-colors touch-manipulation"
                  >
                    {artist}
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* Recently Played Strip */}
          {searchQuery.trim().length < 2 &&
            !activePlaylist &&
            activeCategory === 'all' &&
            recentTracks.length > 0 && (
              <section aria-label="Recently Played" className="space-y-2.5">
                <h2 className="text-[15px] sm:text-base font-bold tracking-tight text-white">
                  Jump Back In
                </h2>
                <div className="scroll-x-touch flex items-stretch gap-2.5 overflow-x-auto no-scrollbar pb-1 snap-x">
                  {recentTracks.slice(0, 10).map((track) => {
                    const isActive = currentTrack?.id === track.id;
                    return (
                      <button
                        key={`recent-${track.id}`}
                        type="button"
                        onClick={() => playTrackFromList(track, recentTracks)}
                        className={`w-32 sm:w-36 shrink-0 snap-start rounded-2xl p-2 text-left border transition-colors cursor-pointer flex flex-col gap-2 ${
                          isActive
                            ? 'bg-[#1DB954]/14 border-[#1DB954]/40'
                            : 'bg-white/[0.04] hover:bg-white/[0.08] border-white/[0.07]'
                        }`}
                      >
                        <TrackCoverArtwork
                          src={track.artwork}
                          alt={track.title}
                          sizeClass="w-full aspect-square"
                          radiusClass="rounded-xl"
                        />
                        <div className="min-w-0 px-0.5">
                          <p
                            className={`text-xs font-semibold truncate ${
                              isActive ? 'text-[#1DB954]' : 'text-white'
                            }`}
                          >
                            {track.title}
                          </p>
                          <p className="text-[11px] text-white/50 truncate">{track.artist}</p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

          {/* Tracks List Section */}
          <section aria-label={activeListHeading} className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[15px] sm:text-lg font-bold tracking-tight text-white truncate">
                {activeListHeading}
              </h2>
              {displayedTracks.length > 0 && !isSearching && (
                <span className="text-xs text-white/45 tabular-nums whitespace-nowrap shrink-0">
                  {displayedTracks.length} songs
                </span>
              )}
            </div>

            {isLoadingHome || isSearching ? (
              <div className="space-y-2">
                {Array.from({ length: 7 }).map((_, idx) => (
                  <div
                    key={`skel-${idx}`}
                    className="h-16 rounded-2xl bg-white/[0.045] border border-white/[0.05] animate-pulse"
                  />
                ))}
              </div>
            ) : displayedTracks.length === 0 ? (
              <div className="rounded-2xl p-8 text-center bg-white/[0.04] border border-white/[0.08] space-y-2">
                <Music2 className="w-8 h-8 text-white/35 mx-auto" />
                <p className="text-sm font-semibold text-white/85">
                  {activeCategory === 'liked'
                    ? 'No liked songs yet'
                    : hasSearched
                      ? 'No matching tracks found'
                      : 'Unable to load tracks right now'}
                </p>
                <p className="text-xs text-white/50">
                  {activeCategory === 'liked'
                    ? 'Tap the heart on any Sidhu Moose Wala, Punjabi, or Hindi song to save it here.'
                    : 'Try searching for Sidhu Moose Wala, Karan Aujla, Arijit Singh, or any song title.'}
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="divide-y divide-white/[0.06] rounded-2xl overflow-hidden bg-white/[0.03] border border-white/[0.07]">
                  {visibleTrackSlice.map((track, idx) => {
                    const isActive = currentTrack?.id === track.id;
                    const isLiked = likedIdSet.has(track.id);
                    return (
                      <div
                        key={`${track.id}-${idx}`}
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          if (isActive) {
                            handleTogglePlayPause();
                          } else {
                            playTrackFromList(track, displayedTracks);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            if (isActive) handleTogglePlayPause();
                            else playTrackFromList(track, displayedTracks);
                          }
                        }}
                        className={`min-h-[64px] px-3 sm:px-4 py-2 flex items-center gap-3 transition-colors cursor-pointer touch-manipulation ${
                          isActive ? 'bg-[#1DB954]/12' : 'hover:bg-white/[0.055] active:bg-white/[0.09]'
                        }`}
                      >
                        <span className="w-6 text-center text-xs font-medium text-white/40 tabular-nums shrink-0 hidden sm:inline">
                          {isActive && isPlaying ? (
                            <span className="text-[#1DB954] font-bold">▶</span>
                          ) : (
                            idx + 1
                          )}
                        </span>

                        <div className="relative shrink-0">
                          <TrackCoverArtwork
                            src={track.artwork}
                            alt={track.title}
                            sizeClass="w-12 h-12"
                            radiusClass="rounded-xl"
                          />
                          {isActive && (
                            <span className="absolute inset-0 rounded-xl bg-black/55 flex items-center justify-center">
                              {isBuffering ? (
                                <Loader2 className="w-4 h-4 text-[#1DB954] animate-spin" />
                              ) : isPlaying ? (
                                <Pause className="w-4 h-4 text-[#1DB954] fill-[#1DB954]" />
                              ) : (
                                <Play className="w-4 h-4 text-[#1DB954] fill-[#1DB954] ml-0.5" />
                              )}
                            </span>
                          )}
                        </div>

                        <div className="min-w-0 flex-1">
                          <p
                            className={`text-[13.5px] sm:text-sm font-semibold truncate leading-snug ${
                              isActive ? 'text-[#1DB954]' : 'text-white'
                            }`}
                          >
                            {track.title}
                          </p>
                          <p className="text-xs text-white/55 truncate mt-0.5">
                            {track.artist}
                            {track.year ? ` · ${track.year}` : ''}
                          </p>
                        </div>

                        <div className="flex items-center gap-1 sm:gap-2.5 shrink-0">
                          <span className="text-xs text-white/45 tabular-nums">
                            {formatMusicDuration(track.durationSec)}
                          </span>
                          <button
                            type="button"
                            onClick={(e) => handleToggleLike(track, e)}
                            aria-label={isLiked ? 'Unlike song' : 'Like song'}
                            className="w-11 h-11 rounded-full flex items-center justify-center text-white/55 hover:text-white cursor-pointer touch-manipulation"
                          >
                            <Heart
                              className={`w-4.5 h-4.5 ${
                                isLiked ? 'text-[#1DB954] fill-[#1DB954]' : ''
                              }`}
                            />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Continuous Load More Button for Search & Categories */}
                {searchQuery.trim().length >= 2 ? (
                  hasMoreSearch && (
                    <div className="flex justify-center pt-1">
                      <button
                        type="button"
                        disabled={isLoadingMoreSearch}
                        onClick={handleLoadMoreSearch}
                        className="min-h-[44px] px-6 rounded-full bg-white/[0.08] hover:bg-white/[0.14] border border-white/12 text-xs sm:text-sm font-semibold text-white flex items-center gap-2 cursor-pointer transition-colors disabled:opacity-50 touch-manipulation"
                      >
                        {isLoadingMoreSearch ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin text-[#1DB954]" />
                            <span>Loading more songs…</span>
                          </>
                        ) : (
                          <>
                            <Plus className="w-4 h-4 text-[#1DB954]" />
                            <span>Load More Results</span>
                          </>
                        )}
                      </button>
                    </div>
                  )
                ) : activeCategory !== 'liked' ? (
                  <div className="flex justify-center pt-1">
                    <button
                      type="button"
                      disabled={isLoadingMoreCategory}
                      onClick={handleLoadMoreCategory}
                      className="min-h-[44px] px-6 rounded-full bg-white/[0.08] hover:bg-white/[0.14] border border-white/12 text-xs sm:text-sm font-semibold text-white flex items-center gap-2 cursor-pointer transition-colors disabled:opacity-50 touch-manipulation"
                    >
                      {isLoadingMoreCategory ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin text-[#1DB954]" />
                          <span>Loading more tracks…</span>
                        </>
                      ) : (
                        <>
                          <Plus className="w-4 h-4 text-[#1DB954]" />
                          <span>Load More Songs</span>
                        </>
                      )}
                    </button>
                  </div>
                ) : null}
              </div>
            )}
          </section>
        </div>
      </main>

      {/* Subtle Toast Notice */}
      {playbackNotice && (
        <div
          className="fixed left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-[#151821]/92 border border-white/15 text-xs font-semibold text-white shadow-xl pointer-events-none whitespace-nowrap"
          style={{
            bottom: currentTrack ? 'calc(5.75rem + env(safe-area-inset-bottom, 0px))' : '1.5rem',
            backdropFilter: 'blur(20px)',
            WebkitBackdropFilter: 'blur(20px)',
          }}
        >
          {playbackNotice}
        </div>
      )}

      {/* Floating Glass Mini-Player Bar */}
      {currentTrack && !isNowPlayingOpen && (
        <div className="fixed inset-x-0 bottom-0 z-40 px-3 sm:px-6 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] pt-2 pointer-events-none">
          <div
            onClick={() => setIsNowPlayingOpen(true)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setIsNowPlayingOpen(true);
              }
            }}
            className="pointer-events-auto max-w-4xl mx-auto rounded-2xl bg-[#14171f]/90 border border-white/15 shadow-[0_18px_48px_rgba(0,0,0,0.75)] overflow-hidden cursor-pointer"
            style={{
              backdropFilter: 'blur(20px)',
              WebkitBackdropFilter: 'blur(20px)',
            }}
          >
            <div className="px-3 py-2 flex items-center gap-3">
              <TrackCoverArtwork
                src={currentTrack.artwork}
                alt={currentTrack.title}
                sizeClass="w-11 h-11"
                radiusClass="rounded-xl"
              />
              <div className="min-w-0 flex-1">
                <p className="text-[13.5px] font-semibold text-white truncate leading-tight">
                  {currentTrack.title}
                </p>
                <p className="text-xs text-white/60 truncate mt-0.5">{currentTrack.artist}</p>
              </div>
              <div className="flex items-center gap-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  onClick={(e) => handleToggleLike(currentTrack, e)}
                  aria-label="Toggle Like"
                  className="w-11 h-11 rounded-full flex items-center justify-center text-white/75 hover:text-white cursor-pointer touch-manipulation"
                >
                  <Heart
                    className={`w-4.5 h-4.5 ${
                      likedIdSet.has(currentTrack.id) ? 'text-[#1DB954] fill-[#1DB954]' : ''
                    }`}
                  />
                </button>
                <button
                  type="button"
                  onClick={handleTogglePlayPause}
                  aria-label={isPlaying ? 'Pause' : 'Play'}
                  className="w-11 h-11 rounded-full bg-[#1DB954] hover:bg-[#1ed760] text-black flex items-center justify-center cursor-pointer active:scale-95 transition touch-manipulation"
                >
                  {isBuffering ? (
                    <Loader2 className="w-5 h-5 animate-spin" />
                  ) : isPlaying ? (
                    <Pause className="w-5 h-5 fill-black" />
                  ) : (
                    <Play className="w-5 h-5 fill-black ml-0.5" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleNextTrack}
                  aria-label="Next Track"
                  className="w-11 h-11 rounded-full flex items-center justify-center text-white/80 hover:text-white cursor-pointer touch-manipulation"
                >
                  <SkipForward className="w-5 h-5" />
                </button>
              </div>
            </div>
            <div className="h-[2.5px] w-full bg-white/10">
              <div
                className="h-full bg-[#1DB954] transition-[width] duration-150"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Full-Screen Expandable Now Playing Sheet (100% Opaque Full-Bleed Surface) */}
      {currentTrack && isNowPlayingOpen && (
        <div
          className="fixed inset-0 z-[80] isolate ios-sheet-enter bg-[#08090d] flex flex-col overflow-hidden"
          style={{
            backgroundColor: '#08090d',
            backgroundImage: `linear-gradient(180deg, rgba(${ambientRgb}, 0.34) 0%, rgba(12, 15, 22, 0.96) 52%, #08090d 100%)`,
          }}
        >
          {/* Fixed, Non-Shifting 3-Column Header Bar */}
          <div className="pt-[calc(env(safe-area-inset-top,0px)+12px)] pb-3 px-4 sm:px-6 grid grid-cols-[44px_minmax(0,1fr)_44px] items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => {
                setShowQueueDrawer(false);
                setIsNowPlayingOpen(false);
              }}
              aria-label="Minimize Now Playing"
              className="w-11 h-11 rounded-full bg-white/[0.08] hover:bg-white/[0.16] border border-white/15 flex items-center justify-center text-white cursor-pointer touch-manipulation shrink-0"
            >
              <ChevronDown className="w-5 h-5" />
            </button>

            <div className="min-w-0 flex flex-col items-center justify-center text-center px-1">
              <p className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-white/60 leading-none">
                Now Playing
              </p>
              <p className="text-[13px] sm:text-sm font-bold text-white truncate max-w-full mt-1 leading-tight">
                {currentTrack.album || 'Spotify'}
              </p>
            </div>

            <button
              type="button"
              onClick={() => setShowQueueDrawer((v) => !v)}
              aria-label="Toggle Up Next Queue"
              className={`w-11 h-11 rounded-full border flex items-center justify-center cursor-pointer touch-manipulation transition-colors shrink-0 ${
                showQueueDrawer
                  ? 'bg-[#1DB954] text-black border-[#1DB954]'
                  : 'bg-white/[0.08] hover:bg-white/[0.16] border-white/15 text-white'
              }`}
            >
              <ListMusic className="w-5 h-5" />
            </button>
          </div>

          {showQueueDrawer ? (
            <div className="flex-1 overflow-y-auto px-4 sm:px-6 pb-8 max-w-2xl w-full mx-auto space-y-3">
              <div className="flex items-center justify-between pt-1">
                <h3 className="text-base font-bold text-white">Up Next Queue</h3>
                <span className="text-xs text-white/55 tabular-nums">{queue.length} tracks</span>
              </div>
              <div className="divide-y divide-white/[0.08] rounded-2xl bg-black/45 border border-white/10 overflow-hidden">
                {queue.map((t, idx) => {
                  const active = idx === currentIndex;
                  return (
                    <button
                      key={`q-${t.id}-${idx}`}
                      type="button"
                      onClick={() => {
                        setCurrentIndex(idx);
                        setCurrentTime(0);
                        setDuration(t.durationSec || 0);
                        setShowQueueDrawer(false);
                      }}
                      className={`w-full min-h-[60px] px-3.5 py-2.5 flex items-center gap-3 text-left cursor-pointer transition-colors ${
                        active ? 'bg-[#1DB954]/18' : 'hover:bg-white/[0.07]'
                      }`}
                    >
                      <TrackCoverArtwork src={t.artwork} alt={t.title} sizeClass="w-11 h-11" radiusClass="rounded-lg" />
                      <div className="min-w-0 flex-1">
                        <p className={`text-sm font-semibold truncate ${active ? 'text-[#1DB954]' : 'text-white'}`}>
                          {t.title}
                        </p>
                        <p className="text-xs text-white/55 truncate mt-0.5">{t.artist}</p>
                      </div>
                      <span className="text-xs text-white/50 tabular-nums shrink-0">
                        {formatMusicDuration(t.durationSec)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="flex-1 min-h-0 flex flex-col justify-between max-w-lg w-full mx-auto px-5 sm:px-8 pt-2 pb-[calc(1.75rem+env(safe-area-inset-bottom,0px))] overflow-y-auto">
              <div className="flex-1 flex items-center justify-center py-4 min-h-[220px]">
                <div className="w-full max-w-[300px] sm:max-w-[340px] aspect-square rounded-3xl overflow-hidden bg-[#12151e] shadow-[0_28px_70px_rgba(0,0,0,0.75)] border border-white/15">
                  <TrackCoverArtwork
                    src={currentTrack.artwork}
                    alt={currentTrack.title}
                    sizeClass="w-full h-full"
                    radiusClass="rounded-3xl"
                  />
                </div>
              </div>

              <div className="space-y-5 shrink-0 pt-2">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-white truncate leading-snug">
                      {currentTrack.title}
                    </h2>
                    <p className="text-sm text-white/75 truncate mt-1 leading-snug">
                      {currentTrack.artist}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => handleToggleLike(currentTrack, e)}
                    aria-label="Toggle Like"
                    className="w-11 h-11 rounded-full flex items-center justify-center text-white/75 hover:text-white cursor-pointer touch-manipulation shrink-0"
                  >
                    <Heart
                      className={`w-6 h-6 ${
                        likedIdSet.has(currentTrack.id) ? 'text-[#1DB954] fill-[#1DB954]' : ''
                      }`}
                    />
                  </button>
                </div>

                <div className="space-y-2">
                  <input
                    type="range"
                    min={0}
                    max={Math.max(1, effectiveDuration)}
                    step={0.5}
                    value={Math.min(currentTime, Math.max(1, effectiveDuration))}
                    onChange={(e) => handleSeek(Number(e.target.value))}
                    aria-label="Seek track position"
                    className="w-full h-1.5 accent-[#1DB954] cursor-pointer"
                  />
                  <div className="flex items-center justify-between text-xs font-medium text-white/65 tabular-nums leading-none">
                    <span>{formatMusicDuration(currentTime)}</span>
                    <span>{formatMusicDuration(effectiveDuration)}</span>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setShuffleEnabled((v) => !v)}
                    aria-label="Toggle Shuffle"
                    className={`w-11 h-11 rounded-full flex items-center justify-center cursor-pointer touch-manipulation transition-colors ${
                      shuffleEnabled ? 'text-[#1DB954]' : 'text-white/65 hover:text-white'
                    }`}
                  >
                    <Shuffle className="w-5 h-5" />
                  </button>

                  <button
                    type="button"
                    onClick={handlePrevTrack}
                    aria-label="Previous Track"
                    className="w-12 h-12 rounded-full flex items-center justify-center text-white hover:bg-white/10 cursor-pointer active:scale-95 transition touch-manipulation"
                  >
                    <SkipBack className="w-7 h-7 fill-white" />
                  </button>

                  <button
                    type="button"
                    onClick={handleTogglePlayPause}
                    aria-label={isPlaying ? 'Pause' : 'Play'}
                    className="w-16 h-16 rounded-full bg-[#1DB954] hover:bg-[#1ed760] text-black shadow-[0_12px_32px_rgba(29,185,84,0.4)] flex items-center justify-center cursor-pointer active:scale-95 transition touch-manipulation"
                  >
                    {isBuffering ? (
                      <Loader2 className="w-7 h-7 animate-spin" />
                    ) : isPlaying ? (
                      <Pause className="w-7 h-7 fill-black" />
                    ) : (
                      <Play className="w-7 h-7 fill-black ml-0.5" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={handleNextTrack}
                    aria-label="Next Track"
                    className="w-12 h-12 rounded-full flex items-center justify-center text-white hover:bg-white/10 cursor-pointer active:scale-95 transition touch-manipulation"
                  >
                    <SkipForward className="w-7 h-7 fill-white" />
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setRepeatMode((m) => (m === 'off' ? 'all' : m === 'all' ? 'one' : 'off'))
                    }
                    aria-label={`Repeat mode: ${repeatMode}`}
                    className={`w-11 h-11 rounded-full flex items-center justify-center cursor-pointer touch-manipulation transition-colors ${
                      repeatMode !== 'off' ? 'text-[#1DB954]' : 'text-white/65 hover:text-white'
                    }`}
                  >
                    {repeatMode === 'one' ? (
                      <Repeat1 className="w-5 h-5" />
                    ) : (
                      <Repeat className="w-5 h-5" />
                    )}
                  </button>
                </div>

                <div className="flex items-center justify-between gap-3 pt-1">
                  <div className="flex items-center gap-1 p-1 rounded-xl bg-white/[0.08] border border-white/[0.08] shrink-0">
                    {(
                      [
                        { id: 'high', label: '320k' },
                        { id: 'medium', label: '160k' },
                        { id: 'low', label: '96k' },
                      ] as const
                    ).map((q) => (
                      <button
                        key={q.id}
                        type="button"
                        onClick={() => setAudioQuality(q.id)}
                        className={`min-h-[28px] px-2.5 py-1 rounded-lg text-[11px] font-semibold tabular-nums whitespace-nowrap cursor-pointer transition-colors ${
                          audioQuality === q.id
                            ? 'bg-[#1DB954] text-black'
                            : 'text-white/70 hover:text-white'
                        }`}
                      >
                        {q.label}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center gap-2 min-w-0">
                    <button
                      type="button"
                      onClick={() => setIsMuted((m) => !m)}
                      aria-label={isMuted ? 'Unmute' : 'Mute'}
                      className="w-9 h-9 rounded-full flex items-center justify-center text-white/75 hover:text-white cursor-pointer shrink-0"
                    >
                      {isMuted || volume === 0 ? (
                        <VolumeX className="w-4.5 h-4.5" />
                      ) : (
                        <Volume2 className="w-4.5 h-4.5" />
                      )}
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={isMuted ? 0 : volume}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setVolume(v);
                        if (v > 0 && isMuted) setIsMuted(false);
                      }}
                      aria-label="Volume"
                      className="w-24 sm:w-28 h-1 accent-[#1DB954] cursor-pointer"
                    />
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default SpotifyMusicView;
