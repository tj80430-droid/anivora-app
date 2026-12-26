import React, { useState, useEffect, Suspense, lazy, useMemo, useRef, useCallback, startTransition } from 'react';
import { createPortal } from 'react-dom';
import {
  ShieldCheck,
  LogOut,
  Sparkles,
  Settings,
  MessageCircle,
  ChevronRight,
  Play,
  X,
  Volume2,
  Download,
  Clock,
  Bookmark,
  Trash2,
  Film,
  Star,
  CheckCircle2,
  Loader2,
  ExternalLink,
  RefreshCw,
  Code2,
  QrCode,
  Copy,
  Check,
  Share2,
  Globe,
  Send,
  Instagram,
  Mail,
  VolumeX,
  Pencil,
  Zap,
  Pause,
} from 'lucide-react';
import { Anime, UserProfile } from '../types';
import { auth } from '../firebase';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import { signOutGoogleNativeIfNeeded } from '../utils/nativeGoogleAuth';
import {
  cacheVerifiedFirebaseEmail,
  clearAdminSessionState,
  resolveAccountDisplayName,
  resolveFirebaseUserEmail,
  VERIFIED_OWNER_DISPLAY_NAME,
  VERIFIED_OWNER_UID,
} from '../services/adminAuthService';
import { getWatchHistory } from '../services/firestoreService';
import { useI18n } from '../i18n/I18nContext';
import { SettingsAudioModal } from './SettingsAudioModal';
import { PosterArtwork } from './PosterArtwork';
import { ChangeAvatarProfileModal, CharacterAvatarThumb } from './AvatarPicker';
import {
  clearUserSessionBackup,
  getCharacterAvatarOption,
  getCharacterAvatarUrl,
  inferCharacterAvatarId,
  isHighResAnimePortraitUrl,
  resolveAccountCardTheme,
  resolveEffectiveAccountAvatar,
  saveAccountProfileOverride,
  useCharacterAvatars,
} from '../utils/avatar';
import {
  AniVoraEmblem,
  PERMANENT_ANIVORA_LOGO_ASSET,
} from './AniVoraEmblem';
import {
  getOrCreateDeviceGuestEmail,
  isGuestEmail,
  useCmsSiteConfig,
} from '../services/cmsConfigService';
import {
  attachOfflineHlsToVideoElement,
  cancelMediaDownload,
  deleteMediaDownload,
  formatBytes,
  getDownloadStatusLabel,
  getOfflinePlayableSource,
  OfflineDownloadItem,
  openInNativeGalleryPlayer,
  pauseMediaDownload,
  resumeMediaDownload,
  saveExistingDownloadToDevice,
  startMediaDownload,
  useOfflineDownloads,
} from '../services/downloadManagerService';

const SupportTicketModal = lazy(() =>
  import('./SupportTicketModal').then((m) => ({ default: m.SupportTicketModal }))
);

interface ContinueWatchingEntry {
  id: string;
  mediaId: string;
  mediaTitle: string;
  watchedSeconds: number;
  totalDuration: number;
  completionPercentage: number;
  matchedAnime?: Anime;
}

interface ProfileViewProps {
  userProfile: UserProfile | null;
  firebaseUser?: User | null;
  isMasterAdmin: boolean;
  onOpenAdmin: () => void;
  onLogout: () => void;
  onUpdateProfile?: (updated: Partial<UserProfile>) => void;
  animeList?: Anime[];
  watchlistIds?: string[];
  userId?: string | null;
  onToggleWatchlist?: (animeId: string) => void;
  onSelectAnime?: (anime: Anime) => void;
  onNavigateTab?: (tab: 'home' | 'search' | 'hub' | 'watchlist' | 'profile') => void;
  isActive?: boolean;
}

export const ProfileView: React.FC<ProfileViewProps> = React.memo(({
  userProfile,
  firebaseUser = null,
  isMasterAdmin,
  onOpenAdmin,
  onLogout,
  onUpdateProfile,
  animeList = [],
  watchlistIds = [],
  userId,
  onToggleWatchlist,
  onSelectAnime,
  onNavigateTab,
  isActive = true,
}) => {
  const { t, language, languageMeta } = useI18n();
  const cmsConfig = useCmsSiteConfig();
  const accountConfig = cmsConfig.accountSettings;

  const MASTER_ADMIN_EMAIL = 'taniyaop29@gmail.com';
  const [authStateUser, setAuthStateUser] = useState<User | null>(() => auth.currentUser || firebaseUser);
  const [adminSessionTick, setAdminSessionTick] = useState(0);

  useEffect(() => {
    let active = true;
    const syncAuthUser = (firebaseCurrentUser: User | null) => {
      if (!active) return;
      setAuthStateUser(firebaseCurrentUser);
      if (
        firebaseCurrentUser &&
        !firebaseCurrentUser.isAnonymous &&
        !resolveFirebaseUserEmail(firebaseCurrentUser)
      ) {
        void firebaseCurrentUser
          .getIdTokenResult(false)
          .then((tokenRes) => {
            const claimEmail = String(tokenRes?.claims?.email || '').trim().toLowerCase();
            if (claimEmail) {
              cacheVerifiedFirebaseEmail(firebaseCurrentUser.uid, claimEmail);
              if (active) {
                setAdminSessionTick((prev) => prev + 1);
              }
            }
          })
          .catch(() => {});
      }
    };
    syncAuthUser(auth.currentUser || firebaseUser);
    const unsubscribe = onAuthStateChanged(auth, syncAuthUser);
    const onAdminSessionUpdated = () => {
      if (active) {
        setAdminSessionTick((prev) => prev + 1);
      }
    };
    window.addEventListener('anivora-admin-session-updated', onAdminSessionUpdated);
    return () => {
      active = false;
      unsubscribe();
      window.removeEventListener('anivora-admin-session-updated', onAdminSessionUpdated);
    };
  }, [firebaseUser]);

  const activeFirebaseUser = authStateUser || firebaseUser || auth.currentUser;
  const resolvedAuthEmail = resolveFirebaseUserEmail(activeFirebaseUser);
  void adminSessionTick;

  const rawProfileEmail = (
    userProfile?.email ||
    resolvedAuthEmail ||
    ''
  ).trim();
  const email =
    !rawProfileEmail || rawProfileEmail.toLowerCase() === 'guest@anivora.stream'
      ? getOrCreateDeviceGuestEmail()
      : rawProfileEmail;

  const isMasterAdminAccount = useMemo(() => {
    const activeProfileUid = String(userProfile?.uid || '').trim();
    const activeProfileEmail = String(userProfile?.email || '').trim().toLowerCase();
    const activeLiveEmail = resolvedAuthEmail;
    const isSignedIn = Boolean(activeFirebaseUser || userProfile);

    // Hard-block signed-out, anonymous, guest, or any non-taniyaop29@gmail.com account
    if (
      !isSignedIn ||
      activeFirebaseUser?.isAnonymous ||
      activeProfileUid.startsWith('guest_') ||
      isGuestEmail(activeProfileEmail) ||
      isGuestEmail(activeLiveEmail) ||
      isGuestEmail(email)
    ) {
      return false;
    }

    // If Firebase Auth reports an email, it MUST strictly match taniyaop29@gmail.com
    if (activeLiveEmail && activeLiveEmail !== MASTER_ADMIN_EMAIL) {
      return false;
    }

    // If active profile reports an email, it MUST strictly match taniyaop29@gmail.com
    if (activeProfileEmail && activeProfileEmail !== MASTER_ADMIN_EMAIL) {
      return false;
    }

    if (activeLiveEmail === MASTER_ADMIN_EMAIL) {
      return true;
    }

    if (activeFirebaseUser && activeFirebaseUser.uid === VERIFIED_OWNER_UID) {
      return true;
    }

    // Active non-guest signed-in profile strictly matching taniyaop29@gmail.com
    return Boolean(
      activeProfileEmail === MASTER_ADMIN_EMAIL &&
        (!activeProfileUid || !activeProfileUid.startsWith('guest_'))
    );
  }, [isMasterAdmin, activeFirebaseUser, email, resolvedAuthEmail, userProfile]);

  const username = useMemo(() => {
    if (isGuestEmail(email) && !isMasterAdminAccount) {
      return userProfile?.username || 'Guest Otaku';
    }
    if (isMasterAdminAccount || email.trim().toLowerCase() === MASTER_ADMIN_EMAIL) {
      return resolveAccountDisplayName(
        userProfile?.username || activeFirebaseUser?.displayName,
        MASTER_ADMIN_EMAIL
      );
    }
    return resolveAccountDisplayName(
      userProfile?.username || activeFirebaseUser?.displayName,
      email
    );
  }, [
    email,
    isMasterAdminAccount,
    userProfile?.username,
    activeFirebaseUser?.displayName,
  ]);
  const effectiveUserId =
    userId || userProfile?.uid || activeFirebaseUser?.uid || null;

  const hydratedAvatarUrls = useCharacterAvatars(isActive);
  const resolvedProfileAvatar = useMemo(() => {
    const resolved = resolveEffectiveAccountAvatar({
      uid: effectiveUserId,
      email,
      localAvatar: userProfile?.avatar,
      localAvatarUrl: userProfile?.avatarUrl,
      localAvatarId: userProfile?.avatarId,
    });
    const charId = inferCharacterAvatarId(resolved.avatarId, resolved.avatarUrl);
    const canonicalUrl = charId ? getCharacterAvatarUrl(charId, hydratedAvatarUrls) : '';
    const liveUrl =
      canonicalUrl && isHighResAnimePortraitUrl(canonicalUrl)
        ? canonicalUrl
        : charId && charId !== 'default' && hydratedAvatarUrls[charId]
          ? hydratedAvatarUrls[charId]
          : resolved.avatarUrl;
    return {
      avatarId: resolved.avatarId || charId || 'default',
      avatarUrl: liveUrl,
    };
  }, [
    effectiveUserId,
    email,
    userProfile?.avatar,
    userProfile?.avatarUrl,
    userProfile?.avatarId,
    hydratedAvatarUrls,
  ]);

  const accountCardTheme = useMemo(
    () =>
      resolveAccountCardTheme({
        avatarId: resolvedProfileAvatar.avatarId,
        avatarUrl: resolvedProfileAvatar.avatarUrl,
        seed: email || effectiveUserId || username,
      }),
    [resolvedProfileAvatar.avatarId, resolvedProfileAvatar.avatarUrl, email, effectiveUserId, username]
  );

  const activeCharacterOption = useMemo(
    () => getCharacterAvatarOption(resolvedProfileAvatar.avatarId),
    [resolvedProfileAvatar.avatarId]
  );

  const accountRoleCaption = useMemo(() => {
    const roleLabel = isMasterAdminAccount
      ? 'Owner Admin'
      : isGuestEmail(email)
        ? 'Guest Viewer'
        : 'Member Account';
    const charName =
      activeCharacterOption && activeCharacterOption.id !== 'default'
        ? activeCharacterOption.fullName
        : 'AniVora Profile';
    return { roleLabel, charName };
  }, [isMasterAdminAccount, email, activeCharacterOption]);

  const [showEditProfileModal, setShowEditProfileModal] = useState(false);
  const [profileSavedToast, setProfileSavedToast] = useState(false);
  const profileSavedTimerRef = useRef<number | null>(null);
  const [showSupportModal, setShowSupportModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [showShareQrModal, setShowShareQrModal] = useState(false);
  const [showDevelopersModal, setShowDevelopersModal] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [activeLibrarySheet, setActiveLibrarySheet] = useState<'downloads' | 'continue' | 'mylist' | null>(null);

  const downloads = useOfflineDownloads();
  const [continueItems, setContinueItems] = useState<ContinueWatchingEntry[]>([]);
  const [downloadToast, setDownloadToast] = useState<string | null>(null);
  const [offlinePlayer, setOfflinePlayer] = useState<{
    item: OfflineDownloadItem;
    src: string;
    isObjectUrl: boolean;
    isOffline: boolean;
    isOfflineHls?: boolean;
  } | null>(null);
  const offlineVideoRef = useRef<HTMLVideoElement | null>(null);
  const devVideoRef = useRef<HTMLVideoElement | null>(null);
  const downloadToastTimerRef = useRef<number | null>(null);
  const [videoUnmuted, setVideoUnmuted] = useState(false);

  useEffect(() => {
    if (!offlinePlayer?.isOfflineHls || !offlineVideoRef.current) return;
    let disposed = false;
    let destroyFn: (() => void) | null = null;
    void attachOfflineHlsToVideoElement(offlinePlayer.item.id, offlineVideoRef.current).then((fn) => {
      if (disposed) {
        fn();
      } else {
        destroyFn = fn;
      }
    });
    return () => {
      disposed = true;
      if (destroyFn) destroyFn();
    };
  }, [offlinePlayer]);

  useEffect(() => {
    if (!showDevelopersModal) {
      setVideoUnmuted(false);
      return;
    }
    const vid = devVideoRef.current;
    if (!vid) return;

    vid.volume = 1.0;
    vid.muted = false;

    // Attempt unmuted play first
    const playPromise = vid.play();
    if (playPromise !== undefined) {
      playPromise
        .then(() => {
          setVideoUnmuted(true);
        })
        .catch(() => {
          // If browser/webview blocks unmuted autoplay, play muted first then unmute on user interaction
          vid.muted = true;
          vid.play().catch(() => {});
        });
    }

    // On user tap/click anywhere inside or on the modal, unmute automatically
    const handleGestureUnmute = () => {
      const v = devVideoRef.current;
      if (v) {
        v.muted = false;
        v.volume = 1.0;
        if (v.paused) {
          v.play().catch(() => {});
        }
        setVideoUnmuted(true);
      }
    };

    window.addEventListener('click', handleGestureUnmute, { once: true, capture: true });
    window.addEventListener('touchstart', handleGestureUnmute, { once: true, capture: true, passive: true });

    return () => {
      window.removeEventListener('click', handleGestureUnmute, { capture: true });
      window.removeEventListener('touchstart', handleGestureUnmute, { capture: true });
      if (vid) {
        vid.pause();
        vid.currentTime = 0;
      }
    };
  }, [showDevelopersModal]);

  useEffect(() => {
    return () => {
      if (downloadToastTimerRef.current !== null) {
        window.clearTimeout(downloadToastTimerRef.current);
        downloadToastTimerRef.current = null;
      }
    };
  }, []);

  const showDownloadNotice = useCallback((msg: string) => {
    setDownloadToast(msg);
    if (downloadToastTimerRef.current !== null) {
      window.clearTimeout(downloadToastTimerRef.current);
    }
    downloadToastTimerRef.current = window.setTimeout(() => {
      downloadToastTimerRef.current = null;
      setDownloadToast((prev) => (prev === msg ? null : prev));
    }, 3600);
  }, []);

  const closeOfflinePlayer = useCallback(() => {
    setOfflinePlayer((prev) => {
      if (prev?.isObjectUrl && prev.src) {
        try {
          URL.revokeObjectURL(prev.src);
        } catch {
          // ignore
        }
      }
      return null;
    });
  }, []);

  useEffect(() => {
    if (offlinePlayer && offlineVideoRef.current) {
      const vid = offlineVideoRef.current;
      vid.muted = false;
      vid.volume = 1.0;
    }
  }, [offlinePlayer]);

  const watchlistSet = useMemo(() => new Set(watchlistIds), [watchlistIds]);

  const animeByIdMap = useMemo(() => {
    const map = new Map<string, Anime>();
    if (!isActive) return map;
    for (let i = 0; i < animeList.length; i++) {
      const a = animeList[i];
      if (a && a.id && !map.has(a.id)) {
        map.set(a.id, a);
      }
    }
    return map;
  }, [animeList, isActive]);

  // Load Continue Watching progress (local + Firestore read-only)
  useEffect(() => {
    if (!isActive) return;
    let mounted = true;
    const loadContinueWatching = async () => {
      const collected: ContinueWatchingEntry[] = [];
      const seenKeys = new Set<string>();
      try {
        const raw = localStorage.getItem('anivora_analytics_watch_time');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            for (const rec of parsed) {
              if (!effectiveUserId || !rec.userId || rec.userId === effectiveUserId) {
                const directMatch = rec.mediaId ? animeByIdMap.get(rec.mediaId) : undefined;
                const matchedAnime =
                  directMatch ||
                  animeList.find(
                    (a) =>
                      rec.mediaId?.startsWith(a.id) ||
                      (rec.mediaTitle && a.title && rec.mediaTitle.toLowerCase().includes(a.title.toLowerCase()))
                  );
                const key = matchedAnime?.id || rec.mediaId || rec.id;
                if (!key || seenKeys.has(key)) continue;
                seenKeys.add(key);
                collected.push({
                  id: rec.id || key,
                  mediaId: rec.mediaId || key,
                  mediaTitle: rec.mediaTitle || matchedAnime?.title || 'Watched Title',
                  watchedSeconds: Number(rec.watchedSeconds) || 0,
                  totalDuration: Number(rec.totalDuration) || 0,
                  completionPercentage: Number(rec.completionPercentage) || 0,
                  matchedAnime,
                });
              }
            }
          }
        }
      } catch {
        // ignore local storage parse errors
      }

      if (effectiveUserId) {
        try {
          const remote = await getWatchHistory(effectiveUserId);
          for (const r of remote) {
            const matchedAnime = animeByIdMap.get(r.animeId);
            const key = matchedAnime?.id || r.animeId || r.episodeId;
            if (!key || seenKeys.has(key)) continue;
            seenKeys.add(key);
            const pct = r.duration > 0 ? Math.min(100, Math.round((r.progress / r.duration) * 100)) : 0;
            collected.push({
              id: `${r.animeId}_${r.episodeId}`,
              mediaId: r.episodeId || r.animeId,
              mediaTitle: r.title || matchedAnime?.title || 'Watched Title',
              watchedSeconds: Number(r.progress) || 0,
              totalDuration: Number(r.duration) || 0,
              completionPercentage: pct,
              matchedAnime,
            });
          }
        } catch {
          // ignore read-only history fetch errors
        }
      }

      if (mounted) {
        const filtered = collected.filter((item) => item.completionPercentage < 95);
        startTransition(() => {
          setContinueItems(filtered);
        });
      }
    };

    const rafId = requestAnimationFrame(() => {
      if (mounted) {
        void loadContinueWatching();
      }
    });
    return () => {
      mounted = false;
      cancelAnimationFrame(rafId);
    };
  }, [isActive, effectiveUserId, animeList, animeByIdMap, activeLibrarySheet]);

  const myListAnime = useMemo(() => {
    if (!isActive || watchlistSet.size === 0) return [];
    const seen = new Set<string>();
    return animeList.filter((a) => {
      if (!watchlistSet.has(a.id) || seen.has(a.id)) return false;
      seen.add(a.id);
      return true;
    });
  }, [animeList, watchlistSet, isActive]);

  const handleRemoveDownload = useCallback(
    async (id: string) => {
      await deleteMediaDownload(id);
      showDownloadNotice('Removed from My Downloads.');
    },
    [showDownloadNotice]
  );

  const handleOpenDownloadTitle = useCallback(
    async (entry: OfflineDownloadItem) => {
      if (entry.status === 'downloading') {
        showDownloadNotice(`Downloading (${entry.progress}%)... tap Pause or wait to finish.`);
        return;
      }
      if (entry.status === 'paused') {
        void resumeMediaDownload(entry.id, showDownloadNotice);
        return;
      }

      // 1. Prefer real offline playback (IndexedDB/Cache HLS segments, Blob, or Android downloaded file)
      const resolved = await getOfflinePlayableSource(entry);
      if (resolved.src && resolved.isOffline) {
        setOfflinePlayer({
          item: entry,
          src: resolved.src,
          isObjectUrl: resolved.isObjectUrl,
          isOffline: true,
          isOfflineHls: resolved.isOfflineHls,
        });
        return;
      }

      // 2. On Android, try opening directly from Gallery MediaStore if nativeUri exists
      if (openInNativeGalleryPlayer(entry)) {
        return;
      }

      // 3. Otherwise open matching movie/anime strictly INSIDE AniVora
      const matched = animeList.find(
        (a) =>
          a.id === entry.animeId ||
          a.id === entry.id ||
          (entry.tmdbId && Number(a.tmdbId) === Number(entry.tmdbId)) ||
          (entry.title && a.title.toLowerCase() === entry.title.toLowerCase())
      );
      const isDirectHtml5Video =
        Boolean(resolved.src) &&
        entry.storageMode !== 'in_app_stream' &&
        /\.(mp4|mkv|webm|mov)(\?|$)/i.test(resolved.src) &&
        !/\.m3u8(\?|$)/i.test(resolved.src);

      if (matched && onSelectAnime) {
        setActiveLibrarySheet(null);
        onSelectAnime(matched);
      } else if (resolved.src && isDirectHtml5Video) {
        setOfflinePlayer({
          item: entry,
          src: resolved.src,
          isObjectUrl: resolved.isObjectUrl,
          isOffline: false,
        });
      } else if (onSelectAnime && (entry.animeId || entry.tmdbId || entry.title)) {
        setActiveLibrarySheet(null);
        onSelectAnime({
          id: entry.animeId || entry.id,
          title: entry.title,
          posterUrl: entry.posterUrl || '',
          bannerUrl: entry.posterUrl || '',
          tmdbId: entry.tmdbId,
          type: entry.mediaType === 'tv' ? 'TV Series' : 'Movie',
          category: entry.mediaType === 'tv' ? 'Web Series' : 'Movies',
          status: 'Completed',
          rating: 8.4,
          releaseYear: new Date().getFullYear(),
          totalSeasons: 1,
          totalEpisodes: 1,
          synopsis: '',
          description: '',
          genres: ['Action', 'Drama'],
          videoUrl: entry.videoUrl || '',
        } as unknown as Anime);
      } else if (onNavigateTab) {
        setActiveLibrarySheet(null);
        onNavigateTab('home');
      }
    },
    [animeList, onSelectAnime, onNavigateTab, showDownloadNotice]
  );

  const handleLogoutClick = () => {
    try {
      clearUserSessionBackup();
      clearAdminSessionState(true);
      void signOut(auth).catch(() => {});
      void signOutGoogleNativeIfNeeded().catch(() => {});
    } catch {
      // Logout cleanup fallback
    } finally {
      onLogout();
    }
  };
  // Permanent AniVora 'A' circular profile avatar is locked for all logged-in & guest accounts.

  const resolvedShareUrl = useMemo(() => {
    if (accountConfig?.shareUrl && /^https?:\/\//i.test(accountConfig.shareUrl.trim())) {
      return accountConfig.shareUrl.trim();
    }
    if (typeof window !== 'undefined' && window.location.origin) {
      return window.location.origin;
    }
    return 'https://anivora.stream';
  }, [accountConfig?.shareUrl]);

  const handleCopyShareLink = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(resolvedShareUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2400);
    } catch {
      // Fallback
    }
  }, [resolvedShareUrl]);

  const handleNativeShare = useCallback(async () => {
    const title = accountConfig?.shareTitle || 'AniVora';
    const text = accountConfig?.shareSubtitle
      ? `${title} — ${accountConfig.shareSubtitle}`
      : 'Stream movies and live TV in full HD on AniVora';
    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({
          title,
          text,
          url: resolvedShareUrl,
        });
        return;
      } catch {
        // User dismissed share dialog
      }
    }
    await handleCopyShareLink();
  }, [accountConfig, resolvedShareUrl, handleCopyShareLink]);

  // Full original set of buttons restored, with Master Admin Panel right above Developers
  const menuItems = useMemo(() => {
    const items: Array<{
      id: string;
      label: string;
      icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
      iconTone: string;
      desc: string;
      count?: number;
      badge?: string;
      isAdminCard?: boolean;
      action: () => void;
    }> = [
      {
        id: 'my-downloads',
        label: 'My Downloads',
        icon: Download,
        iconTone: 'text-white/95',
        desc: 'Saved movies & offline library',
        count: downloads.length,
        action: () => setActiveLibrarySheet('downloads'),
      },
      {
        id: 'continue-watching',
        label: 'Continue Watching',
        icon: Clock,
        iconTone: 'text-white/95',
        desc: 'Resume episodes & movies right where you left off',
        count: continueItems.length,
        action: () => setActiveLibrarySheet('continue'),
      },
      {
        id: 'my-list',
        label: 'My List',
        icon: Bookmark,
        iconTone: 'text-white/95',
        desc: 'Your saved series & favorite movies',
        count: myListAnime.length,
        action: () => setActiveLibrarySheet('mylist'),
      },
      ...(isMasterAdminAccount
        ? [
            {
              id: 'admin-panel',
              label: 'Admin Panel',
              icon: ShieldCheck,
              iconTone: 'text-emerald-300',
              desc: 'Control Center • Users, Content & Settings',
              badge: 'OWNER',
              isAdminCard: true,
              action: () => {
                if (isMasterAdminAccount) {
                  onOpenAdmin();
                }
              },
            },
          ]
        : []),
      ...(accountConfig?.developersEnabled !== false
        ? [
            {
              id: 'developers',
              label: accountConfig?.developersTitle || 'Developers',
              icon: Code2,
              iconTone: 'text-white/95',
              desc: accountConfig?.developersSubtitle || 'AniVora engineering team & developer contact',
              badge: 'DEV',
              action: () => setShowDevelopersModal(true),
            },
          ]
        : []),
      {
        id: 'ticket-support',
        label: t('profile.ticketSupport'),
        icon: MessageCircle,
        iconTone: 'text-white/95',
        desc: t('profile.ticketSupportDesc'),
        action: () => setShowSupportModal(true),
      },
    ];

    return items;
  }, [
    t,
    language,
    languageMeta,
    downloads.length,
    continueItems.length,
    myListAnime.length,
    isMasterAdminAccount,
    onOpenAdmin,
    accountConfig?.developersEnabled,
    accountConfig?.developersTitle,
    accountConfig?.developersSubtitle,
  ]);

  return (
    <div className="pb-[calc(8.5rem+env(safe-area-inset-bottom,0px))] scroll-pb-[calc(6.5rem+env(safe-area-inset-bottom,0px))] w-full max-w-[100vw] overflow-x-clip md:max-w-2xl lg:max-w-4xl mx-auto select-none font-sans">
      {/* 1. Dynamic Adaptive Profile Header Card (adapts automatically on login / account / avatar changes) */}
      <div className="px-4 pt-4 pb-1">
        <div
          className="relative rounded-[26px] p-4 md:p-5 flex items-center justify-between gap-3.5 overflow-hidden transition-[background,border-color,box-shadow] duration-300 ease-out"
          style={{
            background: accountCardTheme.surfaceGradient,
            border: `1px solid ${accountCardTheme.borderRgba}`,
            boxShadow: `0 16px 36px -14px ${accountCardTheme.shadowRgba}, inset 0 1px 0 rgba(255, 255, 255, 0.24)`,
          }}
        >
          {/* Specular Top Edge & Crisp Editorial Sheen (zero GPU blur filter) */}
          <div
            aria-hidden="true"
            className="absolute inset-x-6 top-0 h-[1px] bg-gradient-to-r from-transparent via-white/40 to-transparent pointer-events-none"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 pointer-events-none"
            style={{
              background:
                'linear-gradient(125deg, rgba(255, 255, 255, 0.06) 0%, transparent 42%)',
            }}
          />
          <div
            aria-hidden="true"
            className="absolute -top-12 -left-10 w-48 h-48 rounded-full pointer-events-none"
            style={{
              background: accountCardTheme.ambientGlowGradient,
            }}
          />
          <div
            aria-hidden="true"
            className="absolute -bottom-14 -right-10 w-44 h-44 rounded-full pointer-events-none opacity-65"
            style={{
              background: accountCardTheme.ambientGlowGradient,
            }}
          />

          <div className="flex items-center gap-3.5 min-w-0 flex-1 relative z-10">
            {/* Crisp Crunchyroll-Inspired Circular Character Avatar (tap to Change Avatar & Profile) */}
            <button
              type="button"
              onClick={() => setShowEditProfileModal(true)}
              title="Change Avatar & Profile"
              aria-label="Change Avatar & Profile"
              className="ios-spring-press relative shrink-0 select-none cursor-pointer touch-manipulation group focus:outline-none focus-visible:ring-2 focus-visible:ring-white rounded-full p-[3px]"
              style={{
                border: `1.5px solid ${accountCardTheme.ringColor}`,
                boxShadow: `0 8px 22px -6px ${accountCardTheme.shadowRgba}`,
              }}
            >
              <div className="w-[74px] h-[74px] rounded-full overflow-hidden bg-[#0c131a] border border-white/15 flex items-center justify-center transition-transform duration-200 group-hover:scale-[1.02]">
                <CharacterAvatarThumb
                  avatarId={resolvedProfileAvatar.avatarId}
                  avatarUrl={resolvedProfileAvatar.avatarUrl}
                  alt={username}
                  hydratedUrls={hydratedAvatarUrls}
                  className="w-full h-full rounded-full"
                />
              </div>
              <span
                aria-hidden="true"
                className="absolute bottom-0 right-0 w-6 h-6 rounded-full bg-[#12131a] border border-white/30 flex items-center justify-center text-white shadow-md group-hover:scale-105 transition-transform"
              >
                <Pencil className="w-3 h-3" strokeWidth={2.2} />
              </span>
            </button>

            {/* Name + Edit Action + Email + Active Character / Account Line */}
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <h1 className="text-[19px] font-black text-white truncate tracking-[-0.02em] leading-tight">
                  {username}
                </h1>
                <button
                  type="button"
                  onClick={() => setShowEditProfileModal(true)}
                  aria-label="Edit display name and avatar"
                  title="Change Avatar & Profile"
                  className="ios-spring-press w-7 h-7 rounded-full flex items-center justify-center text-white/90 hover:text-white shrink-0 cursor-pointer touch-manipulation transition-colors"
                  style={{
                    backgroundColor: accountCardTheme.accentSoftRgba,
                    border: `1px solid ${accountCardTheme.borderRgba}`,
                  }}
                >
                  <Pencil className="w-3.5 h-3.5" strokeWidth={2.1} />
                </button>
              </div>
              <p className="text-[12.5px] text-white/80 truncate font-medium mt-0.5">
                {email}
              </p>
              <div className="flex items-center gap-1.5 text-[11px] font-semibold mt-1.5 truncate">
                <span style={{ color: accountCardTheme.accentHex }} className="shrink-0">
                  {accountRoleCaption.roleLabel}
                </span>
                <span className="text-white/35 shrink-0" aria-hidden="true">
                  ·
                </span>
                <span className="text-white/75 truncate">
                  {accountRoleCaption.charName}
                </span>
              </div>
            </div>
          </div>

          {/* Top-Right QR / Share Button */}
          {accountConfig?.shareQrEnabled !== false && (
            <button
              type="button"
              onClick={() => setShowShareQrModal(true)}
              aria-label="Share AniVora App"
              title="Share AniVora"
              className="ios-spring-press w-11 h-11 rounded-2xl flex items-center justify-center text-white cursor-pointer shrink-0 relative z-10 transition-colors hover:brightness-110"
              style={{
                backgroundColor: accountCardTheme.accentSoftRgba,
                border: `1px solid ${accountCardTheme.borderRgba}`,
              }}
            >
              <QrCode className="w-[19px] h-[19px] text-white" strokeWidth={1.85} />
            </button>
          )}
        </div>
      </div>

      {/* 2. Profile Options (with Performance Mode Toggle + Master Admin Panel right above Developers) */}
      <div className="px-4 pt-4 space-y-4">
        <div className="space-y-2.5">
          {menuItems.map((item) => {
            const Icon = item.icon;
            const isAdmin = Boolean(item.isAdminCard);
            return (
              <button
                key={item.id}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  item.action();
                }}
                className={`relative z-10 touch-manipulation select-none w-full min-h-[60px] text-left px-3.5 py-3 rounded-2xl flex items-center justify-between gap-3 cursor-pointer ${
                  isAdmin ? 'ott-more-row-admin' : 'ott-more-row'
                }`}
              >
                <div className="flex items-center gap-3.5 min-w-0 flex-1">
                  <div
                    className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                      isAdmin
                        ? 'bg-emerald-500/12 border border-emerald-400/28'
                        : 'ott-more-icon'
                    }`}
                  >
                    <Icon className={`w-[18px] h-[18px] ${item.iconTone}`} strokeWidth={1.85} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h4 className="text-[13px] font-bold text-white truncate tracking-tight">
                      {item.label}
                    </h4>
                    <p
                      className={`text-[11px] truncate mt-0.5 ${
                        isAdmin ? 'text-emerald-100/75' : 'text-neutral-400'
                      }`}
                    >
                      {item.desc}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {'count' in item && typeof item.count === 'number' && item.count > 0 && (
                    <span className="text-xs font-semibold text-neutral-300 tabular-nums">
                      {item.count}
                    </span>
                  )}
                  {'badge' in item && item.badge && (
                    <span
                      className={`px-2 py-0.5 rounded-lg text-[10px] font-bold whitespace-nowrap ${
                        isAdmin
                          ? 'bg-emerald-500/15 border border-emerald-400/35 text-emerald-300'
                          : 'bg-[#E50914]/15 border border-[#E50914]/35 text-white'
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                  <ChevronRight
                    className={`w-4 h-4 ${isAdmin ? 'text-emerald-300/90' : 'text-neutral-500'}`}
                    strokeWidth={1.9}
                  />
                </div>
              </button>
            );
          })}
        </div>

        {/* Account Action Button: Log Out for signed-in users, Sign In / Switch Account for Guests */}
        <button
          type="button"
          onClick={handleLogoutClick}
          className="w-full min-h-[48px] py-3.5 ott-more-row-danger text-white rounded-2xl text-xs font-bold tracking-wider flex items-center justify-center gap-2 cursor-pointer"
        >
          <LogOut className="w-[17px] h-[17px] text-white" strokeWidth={1.85} />
          <span>
            {isGuestEmail(email) && !isMasterAdmin && !isMasterAdminAccount
              ? 'Sign In / Switch Account'
              : t('profile.logOut')}
          </span>
        </button>

        {/* App Version Info Footer */}
        <div className="pt-3 pb-1 text-center select-none">
          <p className="text-[11px] font-semibold text-white/40 tracking-wider">
            AniVora v3.6.0 (Build 13)
          </p>
        </div>
      </div>

      {/* 3. Top QR / Share Modal Belonging Exclusively to AniVora (Centered iPhone Frosted Glass) */}
      {showShareQrModal && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setShowShareQrModal(false)}
          className="fixed inset-0 z-[200] bg-black/75 flex items-center justify-center p-4 select-none overflow-hidden"
        >
          {/* Translucent iPhone / iOS Frosted Glass Modal (Single blur(20px) GPU shell — zero nested backdrop-filter passes) */}
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background:
                'linear-gradient(145deg, rgba(255, 255, 255, 0.16) 0%, rgba(22, 22, 34, 0.62) 45%, rgba(12, 12, 20, 0.78) 100%)',
              backdropFilter: 'blur(20px) saturate(180%)',
              WebkitBackdropFilter: 'blur(20px) saturate(180%)',
              boxShadow:
                '0 24px 70px rgba(0, 0, 0, 0.65), inset 0 1px 0 rgba(255, 255, 255, 0.45), inset 0 -1px 0 rgba(255, 255, 255, 0.12)',
            }}
            className="ios-modal-enter relative z-10 w-full max-w-sm max-h-[90dvh] border border-white/30 rounded-3xl p-6 flex flex-col overflow-y-auto space-y-4 shadow-2xl"
          >
            {/* Header */}
            <div className="flex items-center justify-between pb-3 border-b border-white/15">
              <div className="flex items-center gap-3">
                {/* Circled AniVora App Logo in Frosted Glass Orb */}
                <div
                  style={{
                    background: 'rgba(255, 255, 255, 0.14)',
                    boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.35)',
                  }}
                  className="w-10 h-10 rounded-full border border-white/30 flex items-center justify-center shrink-0 p-1 shadow-md"
                >
                  <AniVoraEmblem
                    size="xs"
                    className="!rounded-full !shadow-none"
                  />
                </div>
                <div>
                  <h3 className="text-base font-black text-white tracking-tight drop-shadow-sm">
                    {accountConfig?.shareTitle || 'Share AniVora'}
                  </h3>
                  <p className="text-[11px] text-neutral-200 drop-shadow-sm">
                    {accountConfig?.shareSubtitle || 'Stream HD Movies & Live TV'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowShareQrModal(false)}
                aria-label="Close"
                style={{
                  background: 'rgba(255, 255, 255, 0.15)',
                  boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.35)',
                }}
                className="ios-spring-press w-9 h-9 rounded-full border border-white/25 flex items-center justify-center text-white hover:bg-white/25 cursor-pointer touch-manipulation shadow-md"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* AniVora Branding Tag */}
            <div className="flex items-center justify-center gap-2 py-0.5">
              <span
                style={{
                  background: 'rgba(229, 9, 20, 0.18)',
                  boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.25)',
                }}
                className="px-3.5 py-1 rounded-full border border-[#E50914]/40 text-[#FF453A] text-xs font-black flex items-center gap-1.5 uppercase tracking-wider shadow-sm"
              >
                <Sparkles className="w-3.5 h-3.5" />
                AniVora Streaming
              </span>
            </div>

            <p className="text-xs text-neutral-200 text-center leading-relaxed px-2 drop-shadow-sm">
              {accountConfig?.shareDescription ||
                'Scan this QR code with any camera or share the link with friends to enjoy free HD streaming on AniVora.'}
            </p>

            {/* High-Resolution QR Card */}
            <div className="p-4 rounded-3xl bg-white shadow-2xl flex flex-col items-center justify-center mx-auto max-w-[220px] w-full relative ring-1 ring-black/5">
              <img
                src={`https://api.qrserver.com/v1/create-qr-code/?size=260x260&margin=2&color=0d0e15&bgcolor=ffffff&data=${encodeURIComponent(
                  resolvedShareUrl
                )}`}
                alt="AniVora QR Code"
                className="w-44 h-44 rounded-xl object-contain select-none"
                loading="eager"
              />
              <div className="mt-2 text-center">
                <span className="text-[10px] font-black tracking-widest uppercase text-neutral-900">
                  AniVora • Scan to Watch
                </span>
              </div>
            </div>

            {/* Frosted Glass URL Display Pill */}
            <div
              style={{
                background: 'rgba(255, 255, 255, 0.10)',
                boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.25)',
              }}
              className="p-3 rounded-2xl border border-white/20 flex items-center justify-between gap-2 shadow-sm"
            >
              <p className="text-xs font-mono text-neutral-100 truncate select-all pl-1">
                {resolvedShareUrl}
              </p>
              <button
                type="button"
                onClick={() => void handleCopyShareLink()}
                style={{
                  background: 'rgba(255, 255, 255, 0.16)',
                  boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.35)',
                }}
                className="ios-spring-press px-3 py-1.5 rounded-xl border border-white/25 text-xs font-bold text-white flex items-center gap-1.5 shrink-0 cursor-pointer touch-manipulation shadow-md"
              >
                {copiedLink ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                    <span className="text-emerald-300">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5 text-neutral-200" />
                    <span>Copy</span>
                  </>
                )}
              </button>
            </div>

            {/* Primary Action Buttons */}
            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => void handleCopyShareLink()}
                style={{
                  background:
                    'linear-gradient(180deg, rgba(255, 255, 255, 0.20) 0%, rgba(255, 255, 255, 0.08) 100%)',
                  boxShadow:
                    'inset 0 1px 0 rgba(255, 255, 255, 0.40), 0 6px 18px rgba(0, 0, 0, 0.35)',
                }}
                className="ios-spring-press py-3 px-4 rounded-2xl border border-white/25 text-white text-xs font-bold flex items-center justify-center gap-2 cursor-pointer touch-manipulation shadow-md"
              >
                <Copy className="w-4 h-4 text-cyan-300" />
                <span>{copiedLink ? 'Link Copied!' : 'Copy Link'}</span>
              </button>

              <button
                type="button"
                onClick={() => void handleNativeShare()}
                style={{
                  background:
                    'linear-gradient(180deg, rgba(255, 64, 74, 0.92) 0%, rgba(229, 9, 20, 0.88) 52%, rgba(182, 7, 16, 0.94) 100%)',
                  boxShadow:
                    'inset 0 1px 0 rgba(255, 255, 255, 0.36), 0 6px 16px rgba(0, 0, 0, 0.42)',
                }}
                className="ios-spring-press py-3 px-4 rounded-2xl border border-pink-400/40 text-white text-xs font-black flex items-center justify-center gap-2 cursor-pointer touch-manipulation shadow-lg"
              >
                <Share2 className="w-4 h-4 text-white" />
                <span>Share App</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 4. Developers Modal with Full-Screen Background Video & True iPhone Frosted Glass */}
      {showDevelopersModal && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setShowDevelopersModal(false)}
          className="fixed inset-0 z-[200] flex items-center justify-center p-4 animate-in fade-in duration-200 overflow-hidden select-none"
        >
          {/* Full-Screen Looping Background Video with Sound */}
          <div className="absolute inset-0 overflow-hidden pointer-events-none select-none">
            <video
              ref={devVideoRef}
              src="/media/developers-bg.mp4"
              autoPlay
              loop
              playsInline
              preload="auto"
              className="w-full h-full object-cover scale-105"
            />
            {/* Soft ambient overlay so background video remains vibrant while modal glass shines */}
            <div className="absolute inset-0 bg-black/30" />
          </div>

          {/* Translucent iPhone / iOS Frosted Glass Modal ("Kanch ke jaisa") */}
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background:
                'linear-gradient(145deg, rgba(255, 255, 255, 0.14) 0%, rgba(20, 20, 32, 0.50) 45%, rgba(10, 10, 18, 0.62) 100%)',
              backdropFilter: 'blur(20px) saturate(180%)',
              WebkitBackdropFilter: 'blur(20px) saturate(180%)',
              boxShadow:
                '0 24px 70px rgba(0, 0, 0, 0.65), inset 0 1px 0 rgba(255, 255, 255, 0.42), inset 0 -1px 0 rgba(255, 255, 255, 0.12)',
            }}
            className="relative z-10 w-full max-w-sm max-h-[90dvh] border border-white/30 rounded-3xl p-5 sm:p-6 flex flex-col overflow-y-auto space-y-4 animate-in zoom-in-95 duration-200"
          >
            {/* Header */}
            <div className="flex items-center justify-between pb-3 border-b border-white/15">
              <div className="flex items-center gap-3">
                {/* Circled Animated AniVora App Logo in Frosted Glass Orb */}
                <div
                  style={{
                    background: 'rgba(255, 255, 255, 0.14)',
                    boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.32)',
                  }}
                  className="w-10 h-10 rounded-full border border-white/30 flex items-center justify-center shrink-0 p-1 shadow-md"
                >
                  <AniVoraEmblem
                    size="xs"
                    className="!rounded-full !shadow-none"
                  />
                </div>
                <div>
                  <h3 className="text-base font-black text-white tracking-tight drop-shadow-sm">
                    {accountConfig?.developersTitle || 'Developers'}
                  </h3>
                  <p className="text-[11px] text-neutral-200 drop-shadow-sm">
                    Developer Contact &amp; Credits
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {/* Frosted Glass Sound Indicator & Quick Toggle */}
                <button
                  type="button"
                  onClick={() => {
                    const vid = devVideoRef.current;
                    if (vid) {
                      const nextMuted = !vid.muted;
                      vid.muted = nextMuted;
                      vid.volume = 1.0;
                      if (!nextMuted && vid.paused) {
                        vid.play().catch(() => {});
                      }
                      setVideoUnmuted(!nextMuted);
                    }
                  }}
                  style={{
                    background: videoUnmuted
                      ? 'linear-gradient(180deg, rgba(6, 182, 212, 0.28) 0%, rgba(8, 51, 68, 0.50) 100%)'
                      : 'rgba(255, 255, 255, 0.14)',
                    boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.35)',
                  }}
                  className="ios-spring-press px-3 py-1.5 rounded-full border border-white/25 flex items-center gap-1.5 text-[11px] font-bold text-white cursor-pointer touch-manipulation shadow-md"
                  title={videoUnmuted ? 'Mute Sound' : 'Enable Sound'}
                >
                  {videoUnmuted ? (
                    <>
                      <Volume2 className="w-3.5 h-3.5 text-cyan-300" />
                      <span className="text-cyan-200 text-[10px] tracking-wider font-extrabold">SOUND ON</span>
                    </>
                  ) : (
                    <>
                      <VolumeX className="w-3.5 h-3.5 text-neutral-300" />
                      <span className="text-neutral-200 text-[10px] tracking-wider font-extrabold">UNMUTE</span>
                    </>
                  )}
                </button>

                {/* Frosted Glass Close Icon Button */}
                <button
                  type="button"
                  onClick={() => setShowDevelopersModal(false)}
                  aria-label="Close"
                  style={{
                    background: 'rgba(255, 255, 255, 0.15)',
                    boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.35)',
                  }}
                  className="ios-spring-press w-9 h-9 rounded-full border border-white/25 flex items-center justify-center text-white hover:bg-white/25 cursor-pointer touch-manipulation shadow-md"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Developer Details: Compact Animated AniVora App Logo, Title, Short Description & Instagram */}
            <div className="flex flex-col items-center text-center space-y-3 py-1.5">
              <AniVoraEmblem
                size="md"
                className="shadow-xl ring-1 ring-white/20"
              />

              <div className="space-y-1 flex flex-col items-center">
                <h4 className="text-xl font-black text-white tracking-tight drop-shadow-md">
                  {accountConfig?.developerName || 'AniVora'}
                </h4>
                <p className="text-[11.5px] text-neutral-200/90 max-w-[270px] leading-snug font-medium drop-shadow-sm px-1">
                  {accountConfig?.developerBio ||
                    'Smooth HD movies, anime & live TV streaming experience crafted with precision.'}
                </p>
              </div>

              {/* Frosted Glass Instagram Pill dynamically configured from Admin Panel */}
              {(() => {
                const rawIg = (accountConfig?.developerInstagram || 'manirul_90').trim();
                if (!rawIg) return null;
                const cleanIg = rawIg.replace(/^@+/, '');
                const igUrl = `https://instagram.com/${cleanIg}`;
                return (
                  <a
                    href={igUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{
                      background:
                        'linear-gradient(135deg, rgba(236, 72, 153, 0.25) 0%, rgba(147, 51, 234, 0.28) 50%, rgba(20, 20, 30, 0.52) 100%)',
                      boxShadow:
                        'inset 0 1px 0 rgba(255, 255, 255, 0.35), 0 8px 24px rgba(0, 0, 0, 0.35)',
                    }}
                    className="ios-spring-press w-full max-w-xs px-4 py-2.5 rounded-2xl border border-pink-400/35 hover:border-pink-300/60 flex items-center justify-center gap-2.5 text-white text-xs font-bold shadow-lg transition-[transform,opacity,border-color] duration-150 touch-manipulation group mt-0.5"
                  >
                    <Instagram className="w-4 h-4 text-pink-300 group-hover:scale-110 transition-transform shrink-0 drop-shadow" />
                    <span className="truncate tracking-wide text-white font-black text-sm">@{cleanIg}</span>
                    <ExternalLink className="w-3.5 h-3.5 text-pink-200/80 ml-auto shrink-0" />
                  </a>
                );
              })()}
            </div>

            {/* Frosted Glass Clean CLOSE Button */}
            <button
              type="button"
              onClick={() => setShowDevelopersModal(false)}
              style={{
                background:
                  'linear-gradient(180deg, rgba(255, 255, 255, 0.22) 0%, rgba(255, 255, 255, 0.10) 100%)',
                boxShadow:
                  'inset 0 1px 0 rgba(255, 255, 255, 0.42), 0 8px 20px rgba(0, 0, 0, 0.40)',
              }}
              className="ios-spring-press w-full py-3.5 rounded-2xl border border-white/30 text-xs font-black uppercase tracking-wider text-white hover:bg-white/25 cursor-pointer touch-manipulation shadow-lg"
            >
              CLOSE
            </button>
          </div>
        </div>
      )}

      {/* 5. My Downloads Centered Modal (Portaled to document.body above BottomNav) */}
      {activeLibrarySheet === 'downloads' &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label="My Downloads"
            onClick={() => setActiveLibrarySheet(null)}
            className="fixed inset-0 z-[100020] bg-black/80 backdrop-blur-sm flex items-center justify-center px-4 pt-[calc(1rem+env(safe-area-inset-top,0px))] pb-[calc(5.25rem+env(safe-area-inset-bottom,0px))] sm:p-6"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md max-h-[72dvh] bg-[#121218]/95 border border-white/20 rounded-3xl p-5 flex flex-col shadow-[0_24px_64px_rgba(0,0,0,0.85)] space-y-4 overflow-hidden"
            >
              <div className="flex items-center justify-between pb-3 border-b border-white/10 shrink-0">
                <div className="flex items-center gap-2.5">
                  <Download className="w-4 h-4 text-sky-400" />
                  <h3 className="text-sm font-black text-white tracking-tight">My Downloads</h3>
                  <span className="text-xs text-neutral-400 tabular-nums">· {downloads.length}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveLibrarySheet(null)}
                  aria-label="Close"
                  className="w-9 h-9 rounded-full iphone-glass-icon flex items-center justify-center text-neutral-200 hover:text-white cursor-pointer active:scale-95 transition-transform"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {downloadToast && (
                <div className="px-3 py-2 rounded-xl bg-sky-500/15 border border-sky-400/35 text-sky-200 text-[11px] font-bold shrink-0">
                  {downloadToast}
                </div>
              )}

              {downloads.length === 0 ? (
                <div className="py-8 text-center space-y-3 overflow-y-auto">
                  <div className="w-12 h-12 rounded-2xl iphone-glass-icon flex items-center justify-center mx-auto text-sky-400">
                    <Download className="w-5 h-5" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-sm font-bold text-white">No Downloads Yet</p>
                    <p className="text-xs text-neutral-400 max-w-xs mx-auto leading-relaxed">
                      Tap Download on any movie, episode, or inside the player to save it here inside AniVora.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveLibrarySheet(null);
                      onNavigateTab?.('home');
                    }}
                    className="px-5 py-2.5 rounded-xl iphone-glass-btn-red text-white text-xs font-bold cursor-pointer"
                  >
                    Browse Movies &amp; Shows
                  </button>
                </div>
              ) : (
                <div className="space-y-2.5 overflow-y-auto pr-0.5 min-h-0 flex-1">
                  {downloads.map((item) => {
                    const matched = animeList.find((a) => a.id === item.animeId || a.id === item.id);
                    const isDownloading = item.status === 'downloading';
                    const isPaused = item.status === 'paused';
                    const isFailed = item.status === 'failed';
                    const isInAppStreamOnly = item.status === 'completed' && item.storageMode === 'in_app_stream';
                    const hasRealProgress = item.progress > 0;
                    return (
                      <div
                        key={item.id}
                        className="p-3 rounded-2xl iphone-glass-btn flex flex-col gap-2"
                      >
                        <div className="flex items-center gap-3">
                          <div
                            onClick={() => void handleOpenDownloadTitle(item)}
                            className="w-12 h-16 rounded-xl overflow-hidden shrink-0 bg-[#1C1C1E] cursor-pointer"
                          >
                            <PosterArtwork
                              id={item.id}
                              title={item.title}
                              posterUrl={item.posterUrl || matched?.posterUrl}
                              posterPath={(matched as any)?.poster_path}
                              compact
                              className="w-full h-full relative"
                              imgClassName="w-full h-full object-cover"
                            />
                          </div>
                          <div
                            onClick={() => void handleOpenDownloadTitle(item)}
                            className="flex-1 min-w-0 cursor-pointer"
                          >
                            <h4 className="text-xs font-bold text-white truncate">{item.title}</h4>
                            {item.episodeTitle && (
                              <p className="text-[11px] text-neutral-400 truncate mt-0.5">
                                {item.episodeTitle}
                              </p>
                            )}
                            {isDownloading ? (
                              <p className="text-[10px] text-sky-300 font-bold mt-1 tabular-nums flex items-center gap-1">
                                <Loader2 className="w-3 h-3 anivora-gpu-spinner shrink-0" />
                                <span className="truncate">
                                  {hasRealProgress ? (
                                    <>
                                      {item.progress}%
                                      {item.totalSegments && item.completedSegments !== undefined
                                        ? ` · ${item.completedSegments}/${item.totalSegments} parts`
                                        : item.downloadedBytes
                                          ? ` · ${formatBytes(item.downloadedBytes)}`
                                          : ''}
                                      {item.sizeBytes ? ` / ${formatBytes(item.sizeBytes)}` : ''}
                                    </>
                                  ) : (
                                    item.statusNote || 'Checking active server stream...'
                                  )}
                                </span>
                              </p>
                            ) : isPaused ? (
                              <p className="text-[10px] text-amber-300 font-semibold mt-1 tabular-nums truncate">
                                {getDownloadStatusLabel(item)}
                              </p>
                            ) : isFailed ? (
                              <p className="text-[10px] text-rose-400 mt-1 leading-snug">
                                {item.errorMessage || 'Download failed — tap Retry'}
                              </p>
                            ) : isInAppStreamOnly ? (
                              <p className="text-[10px] text-sky-300 mt-1 tabular-nums flex items-start gap-1 leading-snug">
                                <Bookmark className="w-3 h-3 shrink-0 mt-0.5" />
                                <span>{getDownloadStatusLabel(item)}</span>
                              </p>
                            ) : (
                              <p className="text-[10px] text-emerald-300 mt-1 tabular-nums flex items-start gap-1 leading-snug">
                                <CheckCircle2 className="w-3 h-3 shrink-0 mt-0.5" />
                                <span>{getDownloadStatusLabel(item)}</span>
                              </p>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {isDownloading ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    pauseMediaDownload(item.id);
                                    showDownloadNotice(
                                      item.progress > 0
                                        ? `Paused ${item.title} at ${item.progress}%.`
                                        : `Paused ${item.title}.`
                                    );
                                  }}
                                  aria-label={`Pause ${item.title}`}
                                  title="Pause Download"
                                  className="w-9 h-9 rounded-xl iphone-glass-btn-cyan flex items-center justify-center text-sky-200 cursor-pointer"
                                >
                                  <Pause className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => cancelMediaDownload(item.id)}
                                  aria-label={`Cancel ${item.title}`}
                                  title="Cancel Download"
                                  className="w-9 h-9 rounded-xl iphone-glass-btn-danger flex items-center justify-center text-red-300 cursor-pointer"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </>
                            ) : isPaused ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => void resumeMediaDownload(item.id, showDownloadNotice)}
                                  aria-label={`Resume ${item.title}`}
                                  title="Resume Download"
                                  className="w-9 h-9 rounded-xl iphone-glass-btn-cyan flex items-center justify-center text-sky-200 cursor-pointer"
                                >
                                  <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleRemoveDownload(item.id)}
                                  aria-label={`Cancel ${item.title}`}
                                  title="Cancel & Remove"
                                  className="w-9 h-9 rounded-xl iphone-glass-icon flex items-center justify-center text-neutral-300 hover:text-red-400 cursor-pointer active:scale-95 transition-transform"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </>
                            ) : isFailed ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void startMediaDownload({
                                      id: item.id,
                                      animeId: item.animeId,
                                      episodeId: item.episodeId,
                                      tmdbId: item.tmdbId,
                                      mediaType: item.mediaType,
                                      title: item.title,
                                      episodeTitle: item.episodeTitle,
                                      posterUrl: item.posterUrl,
                                      videoUrl: item.videoUrl,
                                      allowStreamingSaveFallback: true,
                                      onToast: showDownloadNotice,
                                    })
                                  }
                                  aria-label={`Retry ${item.title}`}
                                  title="Retry Download"
                                  className="w-9 h-9 rounded-xl iphone-glass-btn-cyan flex items-center justify-center text-sky-200 cursor-pointer"
                                >
                                  <RefreshCw className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleRemoveDownload(item.id)}
                                  aria-label={`Remove ${item.title}`}
                                  className="w-9 h-9 rounded-xl iphone-glass-icon flex items-center justify-center text-neutral-300 hover:text-red-400 cursor-pointer active:scale-95 transition-transform"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => void handleOpenDownloadTitle(item)}
                                  aria-label={`Play ${item.title}`}
                                  title={isInAppStreamOnly ? 'Watch Inside AniVora' : 'Play Offline'}
                                  className="w-9 h-9 rounded-xl iphone-glass-btn-red flex items-center justify-center text-white cursor-pointer"
                                >
                                  <Play className="w-3.5 h-3.5 fill-white ml-0.5" />
                                </button>
                                {item.hasLocalBlob && item.storageMode === 'app_indexeddb' && (
                                  <button
                                    type="button"
                                    onClick={() => void saveExistingDownloadToDevice(item, showDownloadNotice)}
                                    aria-label={`Export ${item.title} file`}
                                    title="Save local video file"
                                    className="w-9 h-9 rounded-xl iphone-glass-icon flex items-center justify-center text-sky-300 hover:text-white cursor-pointer active:scale-95 transition-transform"
                                  >
                                    <Download className="w-3.5 h-3.5" />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => void handleRemoveDownload(item.id)}
                                  aria-label={`Remove ${item.title}`}
                                  className="w-9 h-9 rounded-xl iphone-glass-icon flex items-center justify-center text-neutral-300 hover:text-red-400 cursor-pointer active:scale-95 transition-transform"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        </div>

                        {(isDownloading || isPaused) && (
                          <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                            {isDownloading && !hasRealProgress ? (
                              <div className="h-full w-1/3 rounded-full bg-sky-400/75 animate-pulse" />
                            ) : (
                              <div
                                className={`h-full rounded-full transition-[width] duration-200 ${
                                  isPaused ? 'bg-amber-400' : 'bg-sky-400'
                                }`}
                                style={{ width: `${Math.max(2, item.progress)}%` }}
                              />
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>,
          document.body
        )}

      {/* 6. Built-in Offline Downloaded Video Player Modal */}
      {offlinePlayer &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-[100030] bg-black flex flex-col"
          >
            <div className="flex items-center justify-between px-4 py-3 pt-[calc(0.75rem+env(safe-area-inset-top,0px))] bg-gradient-to-b from-black/90 to-transparent">
              <div className="min-w-0 pr-3">
                <p className="text-xs font-black text-white truncate">{offlinePlayer.item.title}</p>
                <p className="text-[10px] text-emerald-300 font-semibold truncate">
                  {offlinePlayer.isOffline ? 'Playing Offline · Saved in My Downloads' : 'Playing Saved Stream'}
                  {offlinePlayer.item.episodeTitle ? ` · ${offlinePlayer.item.episodeTitle}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {(offlinePlayer.item.nativeUri || offlinePlayer.item.nativeFilePath) && (
                  <button
                    type="button"
                    onClick={() => openInNativeGalleryPlayer(offlinePlayer.item)}
                    className="px-3 py-1.5 rounded-xl iphone-glass-btn text-[11px] font-bold text-white flex items-center gap-1 cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" /> Gallery
                  </button>
                )}
                <button
                  type="button"
                  onClick={closeOfflinePlayer}
                  aria-label="Close offline player"
                  className="w-9 h-9 rounded-full iphone-glass-icon flex items-center justify-center text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 flex items-center justify-center bg-black px-2 pb-[calc(1rem+env(safe-area-inset-bottom,0px))]">
              <video
                ref={offlineVideoRef}
                src={offlinePlayer.isOfflineHls ? undefined : offlinePlayer.src}
                controls
                autoPlay
                playsInline
                onError={() => {
                  if (openInNativeGalleryPlayer(offlinePlayer.item)) {
                    closeOfflinePlayer();
                  } else {
                    showDownloadNotice('Playback issue — try resuming or playing inside AniVora.');
                  }
                }}
                className="w-full max-h-full rounded-xl bg-black"
              />
            </div>
          </div>,
          document.body
        )}

      {/* 7. Continue Watching Sheet */}
      {activeLibrarySheet === 'continue' && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setActiveLibrarySheet(null)}
          className="fixed inset-0 z-[110] bg-black/80 flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md max-h-[82dvh] bg-[#121218] border-t sm:border border-white/20 rounded-t-3xl sm:rounded-3xl p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] flex flex-col shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between pb-3 border-b border-white/10">
              <div className="flex items-center gap-2.5">
                <Clock className="w-4 h-4 text-amber-400" />
                <h3 className="text-sm font-black text-white tracking-tight">Continue Watching</h3>
                <span className="text-xs text-neutral-400 tabular-nums">· {continueItems.length}</span>
              </div>
              <button
                type="button"
                onClick={() => setActiveLibrarySheet(null)}
                aria-label="Close"
                className="w-9 h-9 rounded-full iphone-glass-icon flex items-center justify-center text-neutral-200 hover:text-white cursor-pointer active:scale-95 transition-transform"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {continueItems.length === 0 ? (
              <div className="py-10 text-center space-y-3">
                <div className="w-12 h-12 rounded-2xl iphone-glass-icon flex items-center justify-center mx-auto text-amber-400">
                  <Film className="w-5 h-5" />
                </div>
                <div className="space-y-1">
                  <p className="text-sm font-bold text-white">Nothing in Progress</p>
                  <p className="text-xs text-neutral-400 max-w-xs mx-auto leading-relaxed">
                    Start watching any movie or show and your resume progress will automatically appear right here.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setActiveLibrarySheet(null);
                    onNavigateTab?.('home');
                  }}
                  className="px-5 py-2.5 rounded-xl iphone-glass-btn-red text-white text-xs font-bold cursor-pointer"
                >
                  Start Watching
                </button>
              </div>
            ) : (
              <div className="space-y-2.5 overflow-y-auto pr-0.5">
                {continueItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (item.matchedAnime && onSelectAnime) {
                        setActiveLibrarySheet(null);
                        onSelectAnime(item.matchedAnime);
                      } else if (onNavigateTab) {
                        setActiveLibrarySheet(null);
                        onNavigateTab('watchlist');
                      }
                    }}
                    className="w-full text-left p-3 rounded-2xl iphone-glass-btn flex items-center gap-3 cursor-pointer"
                  >
                    <PosterArtwork
                      id={item.matchedAnime?.id || item.mediaId}
                      title={item.mediaTitle}
                      posterUrl={item.matchedAnime?.posterUrl}
                      posterPath={(item.matchedAnime as any)?.poster_path}
                      compact
                      className="w-12 h-16 rounded-xl relative overflow-hidden shrink-0 bg-[#1C1C1E]"
                      imgClassName="w-full h-full object-cover rounded-xl"
                    />
                    <div className="flex-1 min-w-0">
                      <h4 className="text-xs font-bold text-white truncate">{item.mediaTitle}</h4>
                      <p className="text-[11px] text-neutral-400 mt-0.5 tabular-nums">
                        {Math.max(1, Math.floor(item.watchedSeconds / 60))}m watched · {item.completionPercentage}%
                      </p>
                      <div className="w-full h-1.5 rounded-full bg-white/10 mt-2 overflow-hidden">
                        <div
                          className="h-full bg-[#E50914] rounded-full"
                          style={{ width: `${Math.max(6, item.completionPercentage)}%` }}
                        />
                      </div>
                    </div>
                    <div className="w-9 h-9 rounded-xl iphone-glass-btn-red flex items-center justify-center text-white shrink-0">
                      <Play className="w-3.5 h-3.5 fill-white ml-0.5" />
                    </div>
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    setActiveLibrarySheet(null);
                    onNavigateTab?.('watchlist');
                  }}
                  className="w-full py-2.5 rounded-xl iphone-glass-btn text-xs font-bold text-neutral-200 cursor-pointer mt-1"
                >
                  Open Full Watch History
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 8. My List Sheet */}
      {activeLibrarySheet === 'mylist' && (
        <div
          role="dialog"
          aria-modal="true"
          onClick={() => setActiveLibrarySheet(null)}
          className="fixed inset-0 z-[110] bg-black/80 flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md max-h-[82dvh] bg-[#121218] border-t sm:border border-white/20 rounded-t-3xl sm:rounded-3xl p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] flex flex-col shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between pb-3 border-b border-white/10">
              <div className="flex items-center gap-2.5">
                <Bookmark className="w-4 h-4 text-[#FF453A]" />
                <h3 className="text-sm font-black text-white tracking-tight">My List</h3>
                <span className="text-xs text-neutral-400 tabular-nums">· {myListAnime.length}</span>
              </div>
              <button
                type="button"
                onClick={() => setActiveLibrarySheet(null)}
                aria-label="Close"
                className="w-9 h-9 rounded-full iphone-glass-icon flex items-center justify-center text-neutral-200 hover:text-white cursor-pointer active:scale-95 transition-transform"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {myListAnime.length === 0 ? (
              <div className="py-10 text-center space-y-3">
                <div className="w-12 h-12 rounded-2xl iphone-glass-icon flex items-center justify-center mx-auto text-[#FF453A]">
                  <Bookmark className="w-5 h-5" />
                </div>
                <div className="space-y-1">
                  <p className="text-sm font-bold text-white">Your List is Empty</p>
                  <p className="text-xs text-neutral-400 max-w-xs mx-auto leading-relaxed">
                    Tap &ldquo;+ My List&rdquo; on any movie or series to bookmark it here for quick viewing.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setActiveLibrarySheet(null);
                    onNavigateTab?.('home');
                  }}
                  className="px-5 py-2.5 rounded-xl iphone-glass-btn-red text-white text-xs font-bold cursor-pointer"
                >
                  Explore Catalog
                </button>
              </div>
            ) : (
              <div className="space-y-2.5 overflow-y-auto pr-0.5">
                {myListAnime.map((anime) => (
                  <div
                    key={anime.id}
                    className="p-3 rounded-2xl iphone-glass-btn flex items-center gap-3"
                  >
                    <div
                      onClick={() => {
                        setActiveLibrarySheet(null);
                        onSelectAnime?.(anime);
                      }}
                      className="w-12 h-16 rounded-xl overflow-hidden shrink-0 bg-[#1C1C1E] cursor-pointer"
                    >
                      <PosterArtwork
                        id={anime.id}
                        title={anime.title}
                        posterUrl={anime.posterUrl || (anime as any).poster_url}
                        posterPath={(anime as any).poster_path}
                        compact
                        className="w-full h-full relative"
                        imgClassName="w-full h-full object-cover"
                      />
                    </div>
                    <div
                      onClick={() => {
                        setActiveLibrarySheet(null);
                        onSelectAnime?.(anime);
                      }}
                      className="flex-1 min-w-0 cursor-pointer"
                    >
                      <h4 className="text-xs font-bold text-white truncate">{anime.title}</h4>
                      <div className="flex items-center gap-1.5 text-[11px] text-neutral-400 mt-1 tabular-nums">
                        <Star className="w-3 h-3 text-amber-400 fill-amber-400" />
                        <span>{anime.rating || 4.8}</span>
                        <span>·</span>
                        <span>{anime.releaseYear || 2026}</span>
                        <span>·</span>
                        <span className="truncate">{anime.type || 'Series'}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveLibrarySheet(null);
                          onSelectAnime?.(anime);
                        }}
                        aria-label={`Watch ${anime.title}`}
                        className="w-9 h-9 rounded-xl iphone-glass-btn-red flex items-center justify-center text-white cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5 fill-white ml-0.5" />
                      </button>
                      {onToggleWatchlist && (
                        <button
                          type="button"
                          onClick={() => onToggleWatchlist(anime.id)}
                          aria-label={`Remove ${anime.title} from My List`}
                          className="w-9 h-9 rounded-xl iphone-glass-icon flex items-center justify-center text-neutral-300 hover:text-red-400 cursor-pointer active:scale-95 transition-transform"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    setActiveLibrarySheet(null);
                    onNavigateTab?.('watchlist');
                  }}
                  className="w-full py-2.5 rounded-xl iphone-glass-btn text-xs font-bold text-neutral-200 cursor-pointer mt-1"
                >
                  Open Full Watchlist
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 9. Settings & Audio Preferences Modal */}
      {showSettingsModal && (
        <SettingsAudioModal onClose={() => setShowSettingsModal(false)} />
      )}

      {/* 11. Support & Helpdesk Ticket Modal */}
      {showSupportModal && (
        <Suspense fallback={null}>
          <SupportTicketModal
            user={
              userProfile || {
                uid: effectiveUserId || (isMasterAdminAccount ? VERIFIED_OWNER_UID : `guest_${email}`),
                email,
                username: username || (isMasterAdminAccount ? VERIFIED_OWNER_DISPLAY_NAME : 'Guest Otaku'),
                avatar: resolvedProfileAvatar.avatarUrl || PERMANENT_ANIVORA_LOGO_ASSET,
                avatarUrl: resolvedProfileAvatar.avatarUrl || PERMANENT_ANIVORA_LOGO_ASSET,
                avatarId: resolvedProfileAvatar.avatarId,
                role: isMasterAdminAccount ? 'master_admin' : 'user',
                createdAt: '',
              }
            }
            onClose={() => setShowSupportModal(false)}
            animeList={animeList}
            onSelectAnime={onSelectAnime}
            onNavigateTab={onNavigateTab}
          />
        </Suspense>
      )}

      {/* 12. Change Avatar & Profile Modal */}
      <ChangeAvatarProfileModal
        isOpen={showEditProfileModal}
        initialUsername={username}
        initialAvatarId={resolvedProfileAvatar.avatarId}
        initialAvatarUrl={resolvedProfileAvatar.avatarUrl}
        onClose={() => setShowEditProfileModal(false)}
        onSave={({ username: nextUsername, avatarId: nextAvatarId, avatarUrl: nextAvatarUrl }) => {
          saveAccountProfileOverride(effectiveUserId, email, {
            username: nextUsername,
            avatarId: nextAvatarId,
            avatar: nextAvatarUrl,
            avatarUrl: nextAvatarUrl,
          });
          onUpdateProfile?.({
            username: nextUsername,
            avatar: nextAvatarUrl,
            avatarUrl: nextAvatarUrl,
            avatarId: nextAvatarId,
          });
          setShowEditProfileModal(false);
          setProfileSavedToast(true);
          if (profileSavedTimerRef.current) {
            window.clearTimeout(profileSavedTimerRef.current);
          }
          profileSavedTimerRef.current = window.setTimeout(() => {
            setProfileSavedToast(false);
            profileSavedTimerRef.current = null;
          }, 2600);
        }}
      />

      {/* Profile Saved Floating Toast */}
      {profileSavedToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-[calc(6.2rem+env(safe-area-inset-bottom,0px))] left-1/2 -translate-x-1/2 z-[230] px-4 py-2.5 rounded-2xl bg-[#1a1a22]/95 border border-white/15 shadow-2xl flex items-center gap-2 text-xs font-bold text-white whitespace-nowrap animate-in fade-in slide-in-from-bottom-2 duration-150"
          style={{
            backdropFilter: 'blur(20px)',
            WebkitBackdropFilter: 'blur(20px)',
          }}
        >
          <span className="w-5 h-5 rounded-md bg-[#E50914] flex items-center justify-center text-[10px] font-black text-white">
            A
          </span>
          <span>Profile Saved!</span>
        </div>
      )}

    </div>
  );
});

ProfileView.displayName = 'ProfileView';
