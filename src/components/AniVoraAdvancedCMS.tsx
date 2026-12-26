import React, { useEffect, useMemo, useState } from 'react';
import {
  collection,
  query,
  orderBy,
  limit,
  addDoc,
  onSnapshot,
  where,
  Timestamp,
  serverTimestamp,
  deleteDoc,
  doc,
} from 'firebase/firestore';
import { usePaginatedList } from '../hooks/useWindowedList';
import { PaginationControls } from './PaginationControls';
import {
  Activity,
  Bell,
  Send,
  Trash2,
  Users,
  CheckCircle2,
  AlertCircle,
  Clock,
  Database,
  BarChart3,
  Sliders,
  X,
  Eye,
  Film,
  Tv,
  Radio,
  PlayCircle,
} from 'lucide-react';
import {
  auth,
  db,
  isFirestoreQuotaError,
  isFirestoreUsersQuotaPaused,
  markFirestoreUsersQuotaExceeded,
} from '../firebase';
import {
  showSystemNotificationBanner,
} from '../hooks/useAppNotifications';
import { WatchProgressRecord } from '../services/analyticsService';

interface BroadcastItem {
  id: string;
  title: string;
  message: string;
  target?: string;
  createdAt?: any;
}

interface AniVoraAdvancedCMSProps {
  onShowToast?: (msg: string) => void;
}

function formatNotifDate(val: any): string {
  if (!val) return 'Just now';
  if (typeof val?.toDate === 'function') return val.toDate().toLocaleString();
  if (typeof val?.seconds === 'number') return new Date(val.seconds * 1000).toLocaleString();
  const parsed = new Date(val);
  return isNaN(parsed.getTime()) ? 'Just now' : parsed.toLocaleString();
}

export default function AniVoraAdvancedCMS({ onShowToast }: AniVoraAdvancedCMSProps) {
  const [activeUsers, setActiveUsers] = useState<number>(1);
  const [liveSyncConnected, setLiveSyncConnected] = useState<boolean>(!!auth.currentUser);
  const [notifications, setNotifications] = useState<BroadcastItem[]>([]);
  const [watchAnalytics, setWatchAnalytics] = useState<WatchProgressRecord[]>([]);
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [targetSegment, setTargetSegment] = useState<'All Users' | 'VIP Subscribers' | 'Mobile App Users'>('All Users');
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Live Firestore Collection Telemetry Counts & Raw Docs for Deep-Dive Inspection
  const [collectionDocsMap, setCollectionDocsMap] = useState<Record<string, Record<string, any>[]>>({
    users: [],
    movies: [],
    anime: [],
    episodes: [],
    live_channels: [],
  });
  const [inspectedCollectionKey, setInspectedCollectionKey] = useState<string | null>(null);
  const [inspectedWatchSession, setInspectedWatchSession] = useState<WatchProgressRecord | null>(null);

  // Interactive Analytics Toggles
  const [onlyCompletedFilter, setOnlyCompletedFilter] = useState<boolean>(false);
  const [nativePushBannerToggle, setNativePushBannerToggle] = useState<boolean>(true);

  // 0. Real-Time Firestore Collection Listeners for Database Explorer
  useEffect(() => {
    const cols: Array<{ name: string; cap: number }> = [
      { name: 'users', cap: 300 },
      { name: 'movies', cap: 300 },
      { name: 'anime', cap: 300 },
      { name: 'episodes', cap: 300 },
      { name: 'live_channels', cap: 200 },
    ];
    const unsubs: Array<() => void> = [];

    cols.forEach(({ name: colName, cap }) => {
      try {
        const unsub = onSnapshot(
          query(collection(db, colName), limit(cap)),
          (snap) => {
            const list: Record<string, any>[] = [];
            snap.forEach((d) => list.push({ id: d.id, ...d.data() }));
            setCollectionDocsMap((prev) => ({ ...prev, [colName]: list }));
          },
          () => {
            // keep existing
          }
        );
        unsubs.push(unsub);
      } catch {
        // ignore
      }
    });

    return () => {
      unsubs.forEach((u) => u());
    };
  }, []);

  // 1. Track live active users (active within the last 5 minutes)
  useEffect(() => {
    if (!auth.currentUser || isFirestoreUsersQuotaPaused()) {
      setLiveSyncConnected(false);
      setActiveUsers(1);
      return;
    }

    let disposed = false;
    let unsubscribe = () => {};
    const fiveMinutesAgo = new Timestamp(Math.floor(Date.now() / 1000) - 300, 0);
    const q = query(collection(db, 'users'), where('lastActive', '>=', fiveMinutesAgo));

    try {
      unsubscribe = onSnapshot(
        q,
        (snapshot) => {
          if (disposed) return;
          setLiveSyncConnected(true);
          setActiveUsers(Math.max(1, snapshot.size));
        },
        (error) => {
          setLiveSyncConnected(false);
          if (isFirestoreQuotaError(error)) {
            markFirestoreUsersQuotaExceeded('Firestore quota exceeded on CMS live users listener');
            unsubscribe();
            unsubscribe = () => {};
          }
        }
      );
    } catch (err) {
      setLiveSyncConnected(false);
      if (isFirestoreQuotaError(err)) {
        markFirestoreUsersQuotaExceeded('Firestore quota exceeded on CMS live users listener');
      }
    }

    const handleQuotaPause = () => {
      setLiveSyncConnected(false);
      unsubscribe();
      unsubscribe = () => {};
    };
    window.addEventListener('anivora-firestore-users-quota-paused', handleQuotaPause);

    return () => {
      disposed = true;
      window.removeEventListener('anivora-firestore-users-quota-paused', handleQuotaPause);
      unsubscribe();
    };
  }, []);

  // 2. Load & sync notifications in real time
  useEffect(() => {
    const q = query(collection(db, 'notifications'), orderBy('createdAt', 'desc'), limit(60));

    const mergeWithLocal = (remote: BroadcastItem[]) => {
      const combined = [...remote];
      try {
        const localRaw = localStorage.getItem('anivora_notifications');
        if (localRaw) {
          const parsed = JSON.parse(localRaw) as BroadcastItem[];
          for (const item of parsed) {
            if (!combined.some((c) => c.id === item.id)) {
              combined.push(item);
            }
          }
        }
      } catch {
        // ignore localStorage errors
      }
      setNotifications(combined);
    };

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const list: BroadcastItem[] = snapshot.docs.map((d) => {
          const data = d.data() as Record<string, any>;
          return {
            id: d.id,
            title: data.title || '',
            message: data.message || '',
            target: data.target || 'All Users',
            createdAt: data.createdAt,
          };
        });
        mergeWithLocal(list);
      },
      () => {
        mergeWithLocal([]);
      }
    );

    return () => unsubscribe();
  }, []);

  // 2B. Load live watch time & completion analytics
  useEffect(() => {
    const mergeWatchLocal = (remote: WatchProgressRecord[]) => {
      const merged = [...remote];
      try {
        const raw = localStorage.getItem('anivora_analytics_watch_time');
        if (raw) {
          const parsed = JSON.parse(raw) as WatchProgressRecord[];
          for (const item of parsed) {
            if (!merged.some((m) => m.id === item.id)) {
              merged.push(item);
            }
          }
        }
      } catch {
        // ignore
      }
      setWatchAnalytics(merged.slice(0, 30));
    };

    if (!auth.currentUser) {
      mergeWatchLocal([]);
      return;
    }

    const q = query(collection(db, 'analytics_watch_time'), orderBy('lastUpdated', 'desc'), limit(50));
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const list: WatchProgressRecord[] = snapshot.docs.map((d) => {
          const data = d.data() as Record<string, any>;
          return {
            id: d.id,
            userId: data.userId || '',
            mediaId: data.mediaId || '',
            mediaTitle: data.mediaTitle || data.mediaId || 'Unknown Title',
            watchedSeconds: Number(data.watchedSeconds) || 0,
            totalDuration: Number(data.totalDuration) || 0,
            completionPercentage: Number(data.completionPercentage) || 0,
            lastUpdated: data.lastUpdated,
          };
        });
        mergeWatchLocal(list);
      },
      () => {
        mergeWatchLocal([]);
      }
    );

    return () => unsubscribe();
  }, []);

  // 3. Broadcast Push Notification
  const handleSendNotification = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !message.trim()) {
      setFeedback({ type: 'error', text: 'Please fill in both title and message!' });
      return;
    }

    setLoading(true);
    setFeedback(null);

    const trimmedTitle = title.trim();
    const trimmedMessage = message.trim();
    const localItem: BroadcastItem & {
      sender?: string;
      textOnly?: boolean;
    } = {
      id: `notif-${Date.now()}`,
      title: trimmedTitle,
      message: trimmedMessage,
      target: targetSegment,
      sender: 'Admin',
      createdAt: new Date().toISOString(),
      textOnly: true,
    };

    try {
      if (auth.currentUser) {
        const docRef = await addDoc(collection(db, 'notifications'), {
          title: trimmedTitle,
          message: trimmedMessage,
          target: targetSegment,
          sender: 'Admin',
          posterUrl: null,
          image: null,
          imageUrl: null,
          icon: null,
          textOnly: true,
          createdAt: serverTimestamp(),
        });
        localItem.id = docRef.id;
      } else {
        const existingRaw = localStorage.getItem('anivora_notifications');
        const existing = existingRaw ? JSON.parse(existingRaw) : [];
        localStorage.setItem(
          'anivora_notifications',
          JSON.stringify([localItem, ...existing].slice(0, 50))
        );
        setNotifications((prev) => [localItem, ...prev.filter((n) => n.id !== localItem.id)]);
      }

      window.dispatchEvent(new CustomEvent('anivora-local-notification', { detail: localItem }));

      if (nativePushBannerToggle) {
        showSystemNotificationBanner(trimmedTitle, trimmedMessage, localItem.id, {
          textOnly: true,
        });
      }

      setTitle('');
      setMessage('');
      setFeedback({ type: 'success', text: 'Push Notification Broadcasted Successfully!' });
      onShowToast?.('Push Notification Broadcasted Successfully!');
      setTimeout(() => setFeedback(null), 4000);
    } catch (error: any) {
      setFeedback({
        type: 'error',
        text: error?.message || 'Failed to send notification. Check your Admin Firebase session.',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteNotification = async (id: string) => {
    try {
      if (auth.currentUser) {
        await deleteDoc(doc(db, 'notifications', id));
      }
      const existingRaw = localStorage.getItem('anivora_notifications');
      if (existingRaw) {
        const parsed = JSON.parse(existingRaw) as BroadcastItem[];
        localStorage.setItem(
          'anivora_notifications',
          JSON.stringify(parsed.filter((n) => n.id !== id))
        );
      }
      setNotifications((prev) => prev.filter((n) => n.id !== id));
      onShowToast?.('Notification removed');
    } catch {
      // Non-blocking notification deletion fallback
    }
  };

  const filteredWatchSessions = useMemo(() => {
    if (!onlyCompletedFilter) return watchAnalytics;
    return watchAnalytics.filter((w) => w.completionPercentage >= 75);
  }, [watchAnalytics, onlyCompletedFilter]);

  const avgCompletionRate = useMemo(() => {
    if (watchAnalytics.length === 0) return 0;
    const sum = watchAnalytics.reduce((acc, w) => acc + (w.completionPercentage || 0), 0);
    return Math.round(sum / watchAnalytics.length);
  }, [watchAnalytics]);

  const totalWatchedMinutes = useMemo(() => {
    const secs = watchAnalytics.reduce((acc, w) => acc + (w.watchedSeconds || 0), 0);
    return Math.round(secs / 60);
  }, [watchAnalytics]);

  const {
    page: notifsPage,
    totalPages: notifsTotalPages,
    pageItems: pagedNotifications,
    setPage: setNotifsPage,
    totalItems: notifsTotalItems,
    pageSize: notifsPageSize,
  } = usePaginatedList(notifications, 15);

  const {
    page: watchPage,
    totalPages: watchTotalPages,
    pageItems: pagedWatchSessions,
    setPage: setWatchPage,
    totalItems: watchTotalItems,
    pageSize: watchPageSize,
  } = usePaginatedList(filteredWatchSessions, 12, onlyCompletedFilter ? 'completed' : 'all');

  const inspectedCollectionDocs = inspectedCollectionKey
    ? collectionDocsMap[inspectedCollectionKey] || []
    : [];
  const {
    page: modalColPage,
    totalPages: modalColTotalPages,
    pageItems: pagedModalColDocs,
    setPage: setModalColPage,
    totalItems: modalColTotalItems,
    pageSize: modalColPageSize,
  } = usePaginatedList(inspectedCollectionDocs, 25, inspectedCollectionKey ?? undefined);

  const collectionCards = useMemo(() => [
    {
      key: 'users',
      label: 'Users Collection',
      count: collectionDocsMap.users?.length || 0,
      icon: Users,
      accent: 'text-emerald-400 border-emerald-500/35 bg-emerald-500/10',
    },
    {
      key: 'movies',
      label: 'Movies Collection',
      count: collectionDocsMap.movies?.length || 0,
      icon: Film,
      accent: 'text-cyan-400 border-cyan-500/35 bg-cyan-500/10',
    },
    {
      key: 'anime',
      label: 'Anime & Series',
      count: collectionDocsMap.anime?.length || 0,
      icon: Tv,
      accent: 'text-purple-400 border-purple-500/35 bg-purple-500/10',
    },
    {
      key: 'episodes',
      label: 'Episodes Collection',
      count: collectionDocsMap.episodes?.length || 0,
      icon: PlayCircle,
      accent: 'text-pink-400 border-pink-500/35 bg-pink-500/10',
    },
    {
      key: 'live_channels',
      label: 'Live TV Channels',
      count: collectionDocsMap.live_channels?.length || 0,
      icon: Radio,
      accent: 'text-amber-400 border-amber-500/35 bg-amber-500/10',
    },
  ], [collectionDocsMap]);

  return (
    <div className="bg-[#0b0b0f] text-white space-y-6 rounded-2xl gpu-accel">
      {/* Header & Live Active Users Meter */}
      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-4 bg-[#121218] p-6 rounded-2xl border border-gray-800">
        <div>
          <span className="px-2.5 py-0.5 rounded-md bg-purple-500/15 border border-purple-500/40 text-[10px] font-black uppercase tracking-widest text-purple-300">
            REAL-TIME FIRESTORE TELEMETRY &amp; DEEP INSPECTOR
          </span>
          <h1 className="text-xl sm:text-2xl font-black bg-gradient-to-r from-purple-400 via-pink-500 to-cyan-400 bg-clip-text text-transparent mt-1">
            AniVora Live Analytics &amp; Database Explorer
          </h1>
          <p className="text-xs text-gray-400 mt-0.5">
            Click any Firestore collection card or watch session below to open a live document inspector modal
          </p>
        </div>

        <div className="flex items-center gap-3 bg-[#1a1a24] px-4 py-3 rounded-xl border border-purple-500/30 shrink-0">
          <div className="relative flex h-3 w-3">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
            <span className="relative inline-flex rounded-full h-3 w-3 bg-emerald-500" />
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-wider text-gray-400 font-bold flex items-center gap-1">
              <Activity className="w-3 h-3 text-emerald-400" />
              Active Users (5m)
            </p>
            <p className="text-lg font-black text-white leading-tight tabular-nums">
              {activeUsers}
              {!liveSyncConnected && (
                <span className="ml-2 text-[10px] font-normal text-amber-400">(Local Session)</span>
              )}
            </p>
          </div>
        </div>
      </div>

      {/* Live Firestore Collections Explorer Bar (Clickable Deep-Dive Cards) */}
      <div className="bg-[#121218] p-5 rounded-2xl border border-gray-800 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-cyan-400" />
            <h2 className="text-sm font-black uppercase tracking-wider text-white">
              Live Firestore Collection Health &amp; Document Inspector
            </h2>
          </div>
          <span className="text-[11px] font-mono text-cyan-300">
            Click any collection to inspect live records
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          {collectionCards.map((c) => {
            const IconComp = c.icon;
            return (
              <button
                key={c.key}
                type="button"
                onClick={() => setInspectedCollectionKey(c.key)}
                className="cms-smooth-card text-left p-3.5 rounded-xl bg-[#181822] border border-white/10 hover:border-cyan-400/50 transition cursor-pointer flex flex-col justify-between gap-2"
              >
                <div className="flex items-center justify-between">
                  <div className={`w-8 h-8 rounded-lg border flex items-center justify-center ${c.accent}`}>
                    <IconComp className="w-4 h-4" />
                  </div>
                  <span className="text-[10px] font-bold text-cyan-300 flex items-center gap-1">
                    <Eye className="w-3 h-3" /> Inspect
                  </span>
                </div>
                <div>
                  <p className="text-xl font-black text-white tabular-nums">{c.count}</p>
                  <p className="text-[11px] font-semibold text-gray-400 truncate">{c.label}</p>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Detail Completion Chart + Interactive Telemetry Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left: Completion Rate Distribution Bar Chart */}
        <div className="lg:col-span-2 bg-[#121218] p-5 rounded-2xl border border-gray-800 space-y-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-purple-400" />
              <h3 className="text-sm font-black uppercase tracking-wider text-white">
                Top Streamed Titles Completion Rate Chart
              </h3>
            </div>
            <div className="flex items-center gap-3 text-xs">
              <span className="text-purple-300 font-bold">
                Avg Completion: <strong>{avgCompletionRate}%</strong>
              </span>
              <span className="text-cyan-300 font-bold">
                Watch Time: <strong>{totalWatchedMinutes}m</strong>
              </span>
            </div>
          </div>

          {watchAnalytics.length === 0 ? (
            <div className="h-36 rounded-xl bg-[#181822] border border-white/5 flex items-center justify-center text-xs text-gray-400">
              Play any movie or episode to populate real-time watch completion bars.
            </div>
          ) : (
            <div className="space-y-2.5 pt-1">
              {watchAnalytics.slice(0, 5).map((w) => (
                <div
                  key={`chart-${w.id}`}
                  onClick={() => setInspectedWatchSession(w)}
                  className="cursor-pointer space-y-1 p-2 rounded-xl bg-[#181822] hover:bg-[#1e1e2c] transition"
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-white truncate max-w-[70%]">{w.mediaTitle}</span>
                    <span className="font-mono font-black text-purple-300">
                      {w.completionPercentage}% ({w.watchedSeconds}s)
                    </span>
                  </div>
                  <div className="w-full h-2 bg-black/60 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-purple-500 via-pink-500 to-cyan-400 rounded-full"
                      style={{ width: `${Math.min(100, Math.max(6, w.completionPercentage))}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right: Interactive Analytics Configuration Toggles */}
        <div className="bg-[#121218] p-5 rounded-2xl border border-gray-800 space-y-3">
          <div className="flex items-center gap-2 pb-2 border-b border-gray-800">
            <Sliders className="w-4 h-4 text-pink-400" />
            <h3 className="text-sm font-black uppercase tracking-wider text-white">
              Telemetry &amp; Push Controls
            </h3>
          </div>

          <label className="flex items-center justify-between p-3 rounded-xl bg-[#1a1a22] border border-white/5 cursor-pointer text-xs">
            <span className="text-gray-200 font-semibold">Filter High Completion (&ge;75%)</span>
            <input
              type="checkbox"
              checked={onlyCompletedFilter}
              onChange={(e) => setOnlyCompletedFilter(e.target.checked)}
              className="w-4 h-4 accent-purple-500 cursor-pointer"
            />
          </label>

          <label className="flex items-center justify-between p-3 rounded-xl bg-[#1a1a22] border border-white/5 cursor-pointer text-xs">
            <span className="text-gray-200 font-semibold">Trigger Native OS Push Banner</span>
            <input
              type="checkbox"
              checked={nativePushBannerToggle}
              onChange={(e) => setNativePushBannerToggle(e.target.checked)}
              className="w-4 h-4 accent-pink-500 cursor-pointer"
            />
          </label>

          <div className="p-3 rounded-xl bg-[#1a1a22] border border-white/5 space-y-1.5 text-xs">
            <span className="block text-[10px] font-bold uppercase text-gray-400">
              Target Broadcast Audience
            </span>
            <select
              value={targetSegment}
              onChange={(e) => setTargetSegment(e.target.value as any)}
              className="w-full bg-[#121218] border border-purple-500/30 rounded-lg px-2.5 py-1.5 text-xs font-bold text-purple-300 outline-none"
            >
              <option value="All Users">All Users (Global)</option>
              <option value="VIP Subscribers">VIP Subscribers</option>
              <option value="Mobile App Users">Mobile App Users</option>
            </select>
          </div>
        </div>
      </div>

      {/* Broadcast Push Notification Form + Live History */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-[#121218] p-6 rounded-2xl border border-gray-800">
          <h2 className="text-base font-bold text-white flex items-center gap-2 mb-4">
            <Bell className="w-4 h-4 text-purple-400" />
            Broadcast Live Push Notification ({targetSegment})
          </h2>

          {feedback && (
            <div
              className={`mb-4 p-3 rounded-xl border text-xs flex items-center gap-2 ${
                feedback.type === 'success'
                  ? 'bg-emerald-600/15 border-emerald-500/40 text-emerald-300'
                  : 'bg-red-600/15 border-red-500/40 text-red-300'
              }`}
            >
              {feedback.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}

          <form onSubmit={handleSendNotification} className="space-y-4">
            <div>
              <label className="block text-xs text-gray-400 mb-1.5 font-semibold">
                Notification Title
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Solo Leveling Episode 12 Live!"
                className="w-full bg-[#1a1a22] border border-gray-800 rounded-xl p-3 text-sm text-white focus:outline-none focus:border-purple-500"
                required
              />
            </div>

            <div>
              <label className="block text-xs text-gray-400 mb-1.5 font-semibold">
                Broadcast Message
              </label>
              <textarea
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                rows={4}
                placeholder="Write announcement message for all active viewers..."
                className="w-full bg-[#1a1a22] border border-gray-800 rounded-xl p-3 text-sm text-white focus:outline-none focus:border-purple-500"
                required
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="cms-smooth-btn w-full py-3 bg-gradient-to-r from-purple-600 to-pink-600 hover:from-purple-500 hover:to-pink-500 text-white font-bold text-sm rounded-xl transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <Send className="w-4 h-4" />
              {loading ? 'Broadcasting...' : 'Send Live Broadcast'}
            </button>
          </form>
        </div>

        {/* Notifications Feed */}
        <div className="bg-[#121218] p-6 rounded-2xl border border-gray-800 flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <Users className="w-4 h-4 text-pink-400" />
              Live Notification History
            </h2>
            <span className="text-xs px-2.5 py-1 rounded-full bg-[#1a1a24] border border-gray-800 text-gray-300 font-semibold">
              {notifications.length} Total
            </span>
          </div>

          <div className="space-y-3 overflow-y-auto max-h-[340px] pr-1">
            {notifications.length === 0 ? (
              <div className="p-6 rounded-xl bg-[#1a1a22] border border-gray-800 text-center text-xs text-gray-400">
                No notifications broadcasted yet.
              </div>
            ) : (
              pagedNotifications.map((n) => (
                <div
                  key={n.id}
                  className="cv-row p-3.5 rounded-xl bg-[#1a1a22] border border-gray-800 flex items-start justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-bold text-white">{n.title}</span>
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-purple-600/20 text-purple-300">
                        {n.target || 'All Users'}
                      </span>
                    </div>
                    <p className="text-xs text-gray-300 mt-1">{n.message}</p>
                    <p className="text-[10px] text-gray-500 mt-1.5">{formatNotifDate(n.createdAt)}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteNotification(n.id)}
                    className="p-1.5 text-gray-500 hover:text-red-400 transition cursor-pointer shrink-0"
                    title="Delete notification"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
          <div className="mt-3">
            <PaginationControls
              page={notifsPage}
              totalPages={notifsTotalPages}
              totalItems={notifsTotalItems}
              pageSize={notifsPageSize}
              onPageChange={setNotifsPage}
            />
          </div>
        </div>
      </div>

      {/* Watch Time & Seconds Tracker Analytics */}
      <div className="bg-[#121218] p-6 rounded-2xl border border-gray-800">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <Clock className="w-4 h-4 text-purple-400" />
              Watch Time &amp; Completion Analytics (Click Session to Inspect)
            </h2>
            <p className="text-xs text-gray-400 mt-0.5">
              Live playback seconds and completion rate tracked across movies &amp; anime episodes
            </p>
          </div>
          <span className="text-xs px-2.5 py-1 rounded-full bg-[#1a1a24] border border-gray-800 text-gray-300 font-semibold">
            {filteredWatchSessions.length} Sessions
          </span>
        </div>

        {filteredWatchSessions.length === 0 ? (
          <div className="p-6 rounded-xl bg-[#1a1a22] border border-gray-800 text-center text-xs text-gray-400">
            No watch progress sessions recorded for this filter. Play an episode or movie to track watch time.
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {pagedWatchSessions.map((item) => (
                <div
                  key={item.id}
                  onClick={() => setInspectedWatchSession(item)}
                  className="cv-row cms-smooth-card cursor-pointer p-4 rounded-xl bg-[#1a1a22] border border-gray-800 hover:border-purple-500/50 space-y-2 transition"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-white truncate">{item.mediaTitle}</span>
                    <span className="text-xs font-black text-purple-400 shrink-0">
                      {item.completionPercentage}%
                    </span>
                  </div>
                  <div className="w-full h-1.5 bg-gray-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-purple-500 to-pink-500 rounded-full"
                      style={{ width: `${Math.min(100, Math.max(0, item.completionPercentage))}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[10px] text-gray-400">
                    <span>
                      Watched: {item.watchedSeconds}s / {item.totalDuration}s
                    </span>
                    <span>{formatNotifDate(item.lastUpdated)}</span>
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-3">
              <PaginationControls
                page={watchPage}
                totalPages={watchTotalPages}
                totalItems={watchTotalItems}
                pageSize={watchPageSize}
                onPageChange={setWatchPage}
              />
            </div>
          </>
        )}
      </div>

      {/* Modal 1: Live Firestore Collection Inspector Modal */}
      {inspectedCollectionKey && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4"
          onClick={() => setInspectedCollectionKey(null)}
        >
          <div
            className="w-full max-w-2xl rounded-3xl bg-[#0c0d14] border-2 border-cyan-500/50 shadow-2xl p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-white/10">
              <div>
                <span className="text-[10px] font-black uppercase tracking-widest text-cyan-400">
                  LIVE FIRESTORE COLLECTION INSPECTOR
                </span>
                <h3 className="text-lg font-black text-white font-mono">
                  /{inspectedCollectionKey} ({collectionDocsMap[inspectedCollectionKey]?.length || 0} docs)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setInspectedCollectionKey(null)}
                className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-gray-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="max-h-96 overflow-y-auto divide-y divide-white/5 rounded-2xl bg-black/50 border border-white/10">
              {(collectionDocsMap[inspectedCollectionKey] || []).length === 0 ? (
                <p className="p-6 text-center text-xs text-gray-400">
                  0 documents currently stored in /{inspectedCollectionKey}.
                </p>
              ) : (
                pagedModalColDocs.map((docItem, idx) => (
                  <div key={docItem.id || idx} className="cv-row p-3.5 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <p className="font-bold text-white truncate">
                        {docItem.title || docItem.name || docItem.displayName || docItem.email || docItem.id}
                      </p>
                      <p className="text-[11px] text-gray-400 truncate">
                        {docItem.category || docItem.type || 'Published Entry'}
                        {docItem.releaseYear ? ` · ${docItem.releaseYear}` : ''}
                      </p>
                    </div>
                    <span className="px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-300 font-mono text-[10px] shrink-0">
                      LIVE DOC
                    </span>
                  </div>
                ))
              )}
            </div>
            <PaginationControls
              page={modalColPage}
              totalPages={modalColTotalPages}
              totalItems={modalColTotalItems}
              pageSize={modalColPageSize}
              onPageChange={setModalColPage}
            />
          </div>
        </div>
      )}

      {/* Modal 2: Watch Progress Session Deep-Dive Inspector Modal */}
      {inspectedWatchSession && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4"
          onClick={() => setInspectedWatchSession(null)}
        >
          <div
            className="w-full max-w-md rounded-3xl bg-[#0c0d14] border-2 border-purple-500/60 shadow-2xl p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-white/10">
              <div>
                <span className="text-[10px] font-black uppercase tracking-widest text-purple-400">
                  WATCH TELEMETRY SESSION INSPECTOR
                </span>
                <h3 className="text-base font-black text-white truncate">
                  {inspectedWatchSession.mediaTitle}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setInspectedWatchSession(null)}
                className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-gray-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-black/50 border border-white/10">
                <p className="text-[10px] text-gray-400 uppercase font-bold">Completion</p>
                <p className="text-lg font-black text-purple-400 mt-0.5">
                  {inspectedWatchSession.completionPercentage}%
                </p>
              </div>
              <div className="p-3 rounded-xl bg-black/50 border border-white/10">
                <p className="text-[10px] text-gray-400 uppercase font-bold">Duration Watched</p>
                <p className="text-sm font-black text-white mt-1">
                  {inspectedWatchSession.watchedSeconds}s / {inspectedWatchSession.totalDuration}s
                </p>
              </div>
              <div className="col-span-2 p-3 rounded-xl bg-black/50 border border-white/10 font-mono text-[11px] space-y-1">
                <p className="text-gray-300">Media ID: {inspectedWatchSession.mediaId || 'N/A'}</p>
                <p className="text-gray-400">User ID: {inspectedWatchSession.userId || 'anonymous'}</p>
                <p className="text-gray-500">Updated: {formatNotifDate(inspectedWatchSession.lastUpdated)}</p>
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setInspectedWatchSession(null)}
                className="px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-black uppercase cursor-pointer"
              >
                Close Inspector
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

