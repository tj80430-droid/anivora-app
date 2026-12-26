import React, { useState, useEffect, useMemo, useCallback, startTransition } from 'react';
import { Bookmark, Trash2, Clock, CheckCircle2, Search, History, X, Play, Star } from 'lucide-react';
import { Anime } from '../types';
import { getWatchHistory, isStrictAnimeItem } from '../services/firestoreService';
import { PosterArtwork } from './PosterArtwork';
import { useWindowedList } from '../hooks/useWindowedList';
import {
  loadRecentSearchQueries,
  loadSearchedMoviesHistory,
  removeRecentSearchQuery,
  removeSearchedMovieFromHistory,
  clearAllSearchHistory,
  SearchedMovieHistoryEntry,
} from './SearchView';
import { useI18n } from '../i18n/I18nContext';
import { prewarmAnimeCardOnTouch } from '../utils/streamBufferEngine';
import { isExcludedBiggBossItem } from '../services/blockedMoviesService';

interface WatchlistViewProps {
  animeList: Anime[];
  watchlistIds: string[];
  userId?: string | null;
  onToggleWatchlist: (animeId: string) => void;
  onSelectAnime: (anime: Anime) => void;
  isActive?: boolean;
}

interface WatchLogItem {
  id: string;
  mediaId: string;
  mediaTitle: string;
  watchedSeconds: number;
  totalDuration: number;
  completionPercentage: number;
  matchedAnime?: Anime;
}

export const WatchlistView: React.FC<WatchlistViewProps> = React.memo(({
  animeList,
  watchlistIds,
  userId,
  onToggleWatchlist,
  onSelectAnime,
  isActive = true,
}) => {
  const { t } = useI18n();
  const [recentQueries, setRecentQueries] = useState<string[]>(() => loadRecentSearchQueries());
  const [searchedMovies, setSearchedMovies] = useState<SearchedMovieHistoryEntry[]>(() =>
    loadSearchedMoviesHistory()
  );
  const [activeTab, setActiveTab] = useState<'searched' | 'watchlist' | 'watching' | 'completed'>(() =>
    searchedMovies.length > 0 ? 'searched' : 'watchlist'
  );
  const [historyItems, setHistoryItems] = useState<WatchLogItem[]>([]);

  useEffect(() => {
    const syncSearchHistory = () => {
      setRecentQueries(loadRecentSearchQueries());
      setSearchedMovies(loadSearchedMoviesHistory());
    };
    window.addEventListener('anivora-search-history-updated', syncSearchHistory);
    return () => window.removeEventListener('anivora-search-history-updated', syncSearchHistory);
  }, []);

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

  const watchlistAnime = useMemo(() => {
    if (!isActive || watchlistSet.size === 0) return [];
    const seen = new Set<string>();
    return animeList.filter((a) => {
      if (!watchlistSet.has(a.id) || seen.has(a.id) || isStrictAnimeItem(a) || isExcludedBiggBossItem(a)) {
        return false;
      }
      seen.add(a.id);
      return true;
    });
  }, [animeList, watchlistSet, isActive]);

  useEffect(() => {
    if (!isActive) return;
    let mounted = true;

    const loadHistory = async () => {
      const collected: WatchLogItem[] = [];
      const seenMediaIds = new Set<string>();
      try {
        const raw = localStorage.getItem('anivora_analytics_watch_time');
        if (raw) {
          const parsed = JSON.parse(raw);
          for (const rec of parsed) {
            if (!userId || rec.userId === userId) {
              const directMatch = rec.mediaId ? animeByIdMap.get(rec.mediaId) : undefined;
              const matchedAnime =
                directMatch ||
                animeList.find(
                  (a) => rec.mediaId?.startsWith(a.id) || rec.mediaTitle?.toLowerCase().includes(a.title.toLowerCase())
                );
              if (rec.mediaId) seenMediaIds.add(rec.mediaId);
              collected.push({
                id: rec.id,
                mediaId: rec.mediaId,
                mediaTitle: rec.mediaTitle || matchedAnime?.title || 'Watched Title',
                watchedSeconds: Number(rec.watchedSeconds) || 0,
                totalDuration: Number(rec.totalDuration) || 0,
                completionPercentage: Number(rec.completionPercentage) || 0,
                matchedAnime,
              });
            }
          }
        }
      } catch {
        // ignore local parse issues
      }

      if (userId) {
        try {
          const remote = await getWatchHistory(userId);
          for (const r of remote) {
            if (!seenMediaIds.has(r.episodeId) && !seenMediaIds.has(r.animeId)) {
              const matchedAnime = animeByIdMap.get(r.animeId);
              const pct = r.duration > 0 ? Math.min(100, Math.round((r.progress / r.duration) * 100)) : 0;
              const mediaKey = r.episodeId || r.animeId;
              if (mediaKey) seenMediaIds.add(mediaKey);
              collected.push({
                id: `${r.animeId}_${r.episodeId}`,
                mediaId: mediaKey,
                mediaTitle: r.title || matchedAnime?.title || 'Watched Title',
                watchedSeconds: Number(r.progress) || 0,
                totalDuration: Number(r.duration) || 0,
                completionPercentage: pct,
                matchedAnime,
              });
            }
          }
        } catch {
          // ignore
        }
      }

      if (mounted) {
        const filtered = collected.filter(
          (c) =>
            (!c.matchedAnime ||
              (!isStrictAnimeItem(c.matchedAnime) && !isExcludedBiggBossItem(c.matchedAnime))) &&
            !isExcludedBiggBossItem({ id: c.mediaId, title: c.mediaTitle })
        );
        startTransition(() => {
          setHistoryItems(filtered);
        });
      }
    };

    const rafId = requestAnimationFrame(() => {
      if (mounted) {
        void loadHistory();
      }
    });
    return () => {
      mounted = false;
      cancelAnimationFrame(rafId);
    };
  }, [isActive, userId, animeList, animeByIdMap]);

  const watchingItems = useMemo(
    () => historyItems.filter((h) => h.completionPercentage < 90),
    [historyItems]
  );

  const completedItems = useMemo(
    () => historyItems.filter((h) => h.completionPercentage >= 90),
    [historyItems]
  );

  const searchedWindow = useWindowedList(searchedMovies, 24, `searched-${activeTab}`);
  const watchlistWindow = useWindowedList(watchlistAnime, 24, `watchlist-${activeTab}`);
  const watchingWindow = useWindowedList(watchingItems, 24, `watching-${activeTab}`);
  const completedWindow = useWindowedList(completedItems, 24, `completed-${activeTab}`);

  return (
    <div className="pb-[calc(8.5rem+env(safe-area-inset-bottom,0px))] scroll-pb-[calc(6.5rem+env(safe-area-inset-bottom,0px))] px-3 pt-3.5 sm:pt-4 w-full max-w-[100vw] overflow-x-clip md:max-w-2xl lg:max-w-4xl mx-auto">
      <div className="flex items-center justify-between mb-5">
        <div className="flex items-center gap-2">
          <History className="w-5 h-5 text-[#E50914]" />
          <h1 className="text-lg font-black tracking-wide text-white">{t('watchlist.title')}</h1>
        </div>
        {(recentQueries.length > 0 || searchedMovies.length > 0) && activeTab === 'searched' && (
          <button
            type="button"
            onClick={() => clearAllSearchHistory()}
            className="text-xs font-semibold text-neutral-200 hover:text-red-300 flex items-center gap-1 px-3 py-1.5 rounded-xl iphone-glass-btn cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{t('watchlist.clearSearchHistory')}</span>
          </button>
        )}
      </div>

      <div className="flex gap-2 mb-5 overflow-x-auto no-scrollbar pb-1">
        {[
          { id: 'searched', label: t('watchlist.searchedTab', { count: searchedMovies.length }) },
          { id: 'watchlist', label: t('watchlist.watchlistTab', { count: watchlistAnime.length }) },
          { id: 'watching', label: t('watchlist.watchingTab', { count: watchingItems.length }) },
          { id: 'completed', label: t('watchlist.completedTab', { count: completedItems.length }) },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id as any)}
            className={`rounded-full text-xs font-bold tracking-wide cursor-pointer whitespace-nowrap shrink-0 flex items-center gap-1.5 touch-manipulation transition-[transform,opacity,border-color] duration-150 ${
              activeTab === tab.id
                ? 'prism-glass-capsule text-white pl-1.5 pr-3.5 py-1.5'
                : 'px-3.5 py-2 iphone-glass-btn text-neutral-300 hover:text-white'
            }`}
          >
            {activeTab === tab.id && (
              <span className="prism-ring-badge w-5 h-5 shrink-0">
                <Play className="w-2.5 h-2.5 fill-white text-white ml-0.5" />
              </span>
            )}
            <span>{tab.label}</span>
          </button>
        ))}
      </div>

      {activeTab === 'searched' && (
        searchedMovies.length === 0 && recentQueries.length === 0 ? (
          <div className="text-center py-20 bg-[#141416] rounded-2xl border border-white/10 p-6">
            <Search className="w-10 h-10 text-neutral-600 mx-auto mb-3 stroke-1" />
            <p className="text-sm font-semibold text-neutral-300 mb-1">{t('watchlist.noSearchHistory')}</p>
            <p className="text-xs text-neutral-500">
              {t('watchlist.noSearchHistoryDesc')}
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Recent Search Queries */}
            {recentQueries.length > 0 && (
              <div className="space-y-2.5">
                <h2 className="text-xs font-bold text-neutral-400 tracking-wide">
                  {t('watchlist.recentQueriesTitle', { count: recentQueries.length })}
                </h2>
                <div className="flex flex-wrap gap-2">
                  {recentQueries.map((term, idx) => (
                    <div
                      key={`hist-term-${term}-${idx}`}
                      className="flex items-center gap-1.5 pl-3 pr-2 py-1.5 rounded-xl bg-[#141416] border border-white/10 text-xs font-semibold text-neutral-200"
                    >
                      <Clock className="w-3 h-3 text-neutral-500 shrink-0" />
                      <span className="truncate max-w-[180px]">{term}</span>
                      <button
                        type="button"
                        onClick={() => removeRecentSearchQuery(term)}
                        aria-label={`Remove ${term}`}
                        className="ios-spring-press p-0.5 rounded-md text-neutral-500 hover:text-white hover:bg-white/10 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Searched Movies & Shows Poster Grid */}
            {searchedMovies.length > 0 && (
              <div className="space-y-3">
                <h2 className="text-xs font-bold text-neutral-400 tracking-wide">
                  {t('watchlist.searchedMoviesTitle', { count: searchedMovies.length })}
                </h2>
                <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-x-2.5 gap-y-4 sm:gap-x-3.5 sm:gap-y-5 items-start">
                  {searchedWindow.visibleItems.map((entry, idx) => (
                    <SearchedMovieCard
                      key={`searched-movie-${entry.id}`}
                      entry={entry}
                      priority={idx < 6}
                      onSelect={onSelectAnime}
                      onRemove={removeSearchedMovieFromHistory}
                    />
                  ))}
                </div>
                {searchedWindow.hasMore && (
                  <div ref={searchedWindow.sentinelRef} className="pt-2 flex justify-center">
                    <button
                      type="button"
                      onClick={searchedWindow.loadMore}
                      className="ios-spring-press px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-neutral-300 cursor-pointer"
                    >
                      {t('common.loadMore', { count: searchedMovies.length - searchedWindow.visibleItems.length })}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )
      )}

      {activeTab === 'watchlist' && (
        watchlistAnime.length === 0 ? (
          <div className="text-center py-20">
            <Bookmark className="w-12 h-12 text-neutral-600 mx-auto mb-3 stroke-1" />
            <p className="text-sm font-semibold text-neutral-300 mb-1">{t('watchlist.emptyWatchlist')}</p>
            <p className="text-xs text-neutral-500">{t('watchlist.emptyWatchlistDesc')}</p>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-x-2.5 gap-y-4 sm:gap-x-3.5 sm:gap-y-5 items-start">
              {watchlistWindow.visibleItems.map((anime, idx) => (
                <WatchlistMovieCard
                  key={`watchlist-${anime.id}`}
                  anime={anime}
                  priority={idx < 6}
                  onSelect={onSelectAnime}
                  onToggleWatchlist={onToggleWatchlist}
                />
              ))}
            </div>
            {watchlistWindow.hasMore && (
              <div ref={watchlistWindow.sentinelRef} className="pt-3 flex justify-center">
                <button
                  type="button"
                  onClick={watchlistWindow.loadMore}
                  className="ios-spring-press px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-neutral-300 cursor-pointer"
                >
                  {t('common.loadMore', { count: watchlistAnime.length - watchlistWindow.visibleItems.length })}
                </button>
              </div>
            )}
          </>
        )
      )}

      {activeTab === 'watching' && (
        watchingItems.length === 0 ? (
          <div className="text-center py-20">
            <Clock className="w-10 h-10 text-neutral-600 mx-auto mb-3 stroke-1" />
            <p className="text-sm text-neutral-400">{t('watchlist.noActiveHistory')}</p>
          </div>
        ) : (
          <div className="space-y-3">
            {watchingWindow.visibleItems.map((item, idx) => (
              <WatchHistoryRowCard
                key={`watching-${item.id}-${idx}`}
                item={item}
                mode="watching"
                subtitle={t('watchlist.watchedProgress', {
                  mins: Math.floor(item.watchedSeconds / 60),
                  pct: item.completionPercentage,
                })}
                offscreen={idx >= 8}
                onSelect={onSelectAnime}
              />
            ))}
            {watchingWindow.hasMore && (
              <div ref={watchingWindow.sentinelRef} className="pt-2 flex justify-center">
                <button
                  type="button"
                  onClick={watchingWindow.loadMore}
                  className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-neutral-300 cursor-pointer"
                >
                  {t('common.loadMore', { count: watchingItems.length - watchingWindow.visibleItems.length })}
                </button>
              </div>
            )}
          </div>
        )
      )}

      {activeTab === 'completed' && (
        completedItems.length === 0 ? (
          <div className="text-center py-20">
            <CheckCircle2 className="w-10 h-10 text-neutral-600 mx-auto mb-3 stroke-1" />
            <p className="text-sm text-neutral-400">{t('watchlist.noCompletedYet')}</p>
          </div>
        ) : (
          <div className="space-y-3">
            {completedWindow.visibleItems.map((item, idx) => (
              <WatchHistoryRowCard
                key={`completed-${item.id}-${idx}`}
                item={item}
                mode="completed"
                subtitle={t('watchlist.completed100')}
                offscreen={idx >= 8}
                onSelect={onSelectAnime}
              />
            ))}
            {completedWindow.hasMore && (
              <div ref={completedWindow.sentinelRef} className="pt-2 flex justify-center">
                <button
                  type="button"
                  onClick={completedWindow.loadMore}
                  className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-neutral-300 cursor-pointer"
                >
                  {t('common.loadMore', { count: completedItems.length - completedWindow.visibleItems.length })}
                </button>
              </div>
            )}
          </div>
        )
      )}
    </div>
  );
});

WatchlistView.displayName = 'WatchlistView';

const SearchedMovieCard: React.FC<{
  entry: SearchedMovieHistoryEntry;
  priority: boolean;
  onSelect: (anime: Anime) => void;
  onRemove: (animeId: string) => void;
}> = React.memo(({ entry, priority, onSelect, onRemove }) => {
  const anime = entry.anime;
  const handleSelect = useCallback(() => onSelect(anime), [onSelect, anime]);
  const handleTouchPrewarm = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse') prewarmAnimeCardOnTouch(anime);
  }, [anime]);
  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelect(anime);
    }
  }, [onSelect, anime]);
  const handleRemove = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    onRemove(anime.id);
  }, [onRemove, anime.id]);

  const numericRating = Number(anime.rating || 0);
  const typeMeta = anime.type || 'Title';

  return (
    <div
      onPointerDown={handleTouchPrewarm}
      onClick={handleSelect}
      onKeyDown={handleKeyDown}
      role="button"
      tabIndex={0}
      aria-label={anime.title}
      title={anime.title}
      className="group cv-card ios-spring-press flex flex-col relative cursor-pointer touch-manipulation select-none"
    >
      <div
        style={{ aspectRatio: '2 / 3' }}
        className="relative w-full aspect-[2/3] shrink-0 rounded-[14px] overflow-hidden bg-[#14151a] border border-white/[0.11] group-hover:border-white/30 shadow-[0_10px_22px_-10px_rgba(0,0,0,0.8)]"
      >
        <PosterArtwork
          id={anime.id}
          title={anime.title || anime.id}
          posterUrl={anime.posterUrl || (anime as any).poster_url || (anime as any).poster}
          posterPath={(anime as any).poster_path || (anime as any).posterPath}
          bannerUrl={anime.bannerUrl || (anime as any).backdropUrl || (anime as any).backdrop_url || (anime as any).backdrop_path}
          size="w342"
          loading={priority ? 'eager' : 'lazy'}
          priority={priority}
          decoding="async"
          releaseYear={anime.releaseYear}
          mediaType={anime.type}
          className="absolute inset-0 w-full h-full"
          imgClassName="w-full h-full object-cover"
        />
        {numericRating > 0 && (
          <span
            aria-label={`Rated ${numericRating.toFixed(1)}`}
            className="pointer-events-none absolute top-1.5 right-1.5 z-10 inline-flex items-center gap-[3px] px-1.5 py-[3px] rounded-[7px] bg-black/78 border border-white/[0.12] text-[10px] font-bold text-white leading-none tabular-nums shadow-[0_2px_8px_rgba(0,0,0,0.55)]"
          >
            <Star className="w-2.5 h-2.5 fill-amber-400 text-amber-400 shrink-0" strokeWidth={2} />
            <span>{numericRating.toFixed(1)}</span>
          </span>
        )}
        <button
          type="button"
          onClick={handleRemove}
          aria-label={`Remove ${anime.title} from history`}
          className="pointer-events-auto absolute top-1.5 left-1.5 z-10 w-6 h-6 rounded-full bg-black/78 border border-white/15 text-white/85 hover:text-red-400 flex items-center justify-center cursor-pointer opacity-85 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity active:scale-90 touch-manipulation"
        >
          <X className="w-3 h-3" />
        </button>
      </div>
      <div className="pointer-events-none mt-1.5 px-0.5 flex flex-col gap-[2px] shrink-0">
        <h3 className="text-[12px] sm:text-[12.5px] font-semibold text-white leading-[16px] h-[16px] truncate tracking-[-0.015em]">
          {anime.title}
        </h3>
        <div className="flex items-center justify-between gap-1.5 text-[10.5px] font-medium text-neutral-400 tabular-nums leading-[14px] h-[14px]">
          <span className="truncate">{anime.releaseYear || typeMeta}</span>
          {anime.releaseYear ? <span className="shrink-0 truncate max-w-[58%]">{typeMeta}</span> : null}
        </div>
      </div>
    </div>
  );
});
SearchedMovieCard.displayName = 'SearchedMovieCard';

const WatchlistMovieCard: React.FC<{
  anime: Anime;
  priority: boolean;
  onSelect: (anime: Anime) => void;
  onToggleWatchlist: (animeId: string) => void;
}> = React.memo(({ anime, priority, onSelect, onToggleWatchlist }) => {
  const handleSelect = useCallback(() => onSelect(anime), [onSelect, anime]);
  const handleTouchPrewarm = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse') prewarmAnimeCardOnTouch(anime);
  }, [anime]);
  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelect(anime);
    }
  }, [onSelect, anime]);
  const handleRemove = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    onToggleWatchlist(anime.id);
  }, [onToggleWatchlist, anime.id]);

  const numericRating = Number(anime.rating || 0);
  const typeMeta = anime.type || 'Title';

  return (
    <div
      onPointerDown={handleTouchPrewarm}
      onClick={handleSelect}
      onKeyDown={handleKeyDown}
      role="button"
      tabIndex={0}
      aria-label={anime.title}
      title={anime.title}
      className="group cv-card ios-spring-press flex flex-col relative cursor-pointer touch-manipulation select-none"
    >
      <div
        style={{ aspectRatio: '2 / 3' }}
        className="relative w-full aspect-[2/3] shrink-0 rounded-[14px] overflow-hidden bg-[#14151a] border border-white/[0.11] group-hover:border-white/30 shadow-[0_10px_22px_-10px_rgba(0,0,0,0.8)]"
      >
        <PosterArtwork
          id={anime.id}
          title={anime.title || anime.id}
          posterUrl={anime.posterUrl || (anime as any).poster_url || (anime as any).poster}
          posterPath={(anime as any).poster_path || (anime as any).posterPath}
          bannerUrl={anime.bannerUrl || (anime as any).backdropUrl || (anime as any).backdrop_url || (anime as any).backdrop_path}
          size="w342"
          loading={priority ? 'eager' : 'lazy'}
          priority={priority}
          decoding="async"
          releaseYear={anime.releaseYear}
          mediaType={anime.type}
          className="absolute inset-0 w-full h-full"
          imgClassName="w-full h-full object-cover"
        />
        {numericRating > 0 && (
          <span
            aria-label={`Rated ${numericRating.toFixed(1)}`}
            className="pointer-events-none absolute top-1.5 right-1.5 z-10 inline-flex items-center gap-[3px] px-1.5 py-[3px] rounded-[7px] bg-black/78 border border-white/[0.12] text-[10px] font-bold text-white leading-none tabular-nums shadow-[0_2px_8px_rgba(0,0,0,0.55)]"
          >
            <Star className="w-2.5 h-2.5 fill-amber-400 text-amber-400 shrink-0" strokeWidth={2} />
            <span>{numericRating.toFixed(1)}</span>
          </span>
        )}
        <button
          type="button"
          onClick={handleRemove}
          aria-label={`Remove ${anime.title} from watchlist`}
          className="pointer-events-auto absolute top-1.5 left-1.5 z-10 w-6 h-6 rounded-full bg-black/78 border border-white/15 text-white/85 hover:text-red-400 flex items-center justify-center cursor-pointer opacity-85 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity active:scale-90 touch-manipulation"
        >
          <X className="w-3 h-3" />
        </button>
      </div>
      <div className="pointer-events-none mt-1.5 px-0.5 flex flex-col gap-[2px] shrink-0">
        <h3 className="text-[12px] sm:text-[12.5px] font-semibold text-white leading-[16px] h-[16px] truncate tracking-[-0.015em]">
          {anime.title}
        </h3>
        <div className="flex items-center justify-between gap-1.5 text-[10.5px] font-medium text-neutral-400 tabular-nums leading-[14px] h-[14px]">
          <span className="truncate">{anime.releaseYear || typeMeta}</span>
          {anime.releaseYear ? <span className="shrink-0 truncate max-w-[58%]">{typeMeta}</span> : null}
        </div>
      </div>
    </div>
  );
});
WatchlistMovieCard.displayName = 'WatchlistMovieCard';

const WatchHistoryRowCard: React.FC<{
  item: WatchLogItem;
  mode: 'watching' | 'completed';
  subtitle: string;
  offscreen?: boolean;
  onSelect: (anime: Anime) => void;
}> = React.memo(({ item, mode, subtitle, offscreen = false, onSelect }) => {
  const handlePrewarm = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && item.matchedAnime) prewarmAnimeCardOnTouch(item.matchedAnime);
  }, [item.matchedAnime]);

  const handleClick = useCallback(() => {
    if (item.matchedAnime) onSelect(item.matchedAnime);
  }, [item.matchedAnime, onSelect]);

  return (
    <div
      onPointerDown={handlePrewarm}
      onClick={handleClick}
      className={`p-3 rounded-2xl bg-[#141416] border flex items-center gap-3 cursor-pointer ios-spring-press ${
        offscreen ? 'cv-row-offscreen' : 'cv-row'
      } touch-manipulation ${
        mode === 'completed'
          ? 'border-emerald-500/20 hover:border-emerald-500/40'
          : 'border-white/10 hover:border-white/25'
      }`}
    >
      <PosterArtwork
        id={item.matchedAnime?.id || item.mediaId}
        title={item.mediaTitle}
        posterUrl={
          item.matchedAnime?.posterUrl ||
          (item.matchedAnime as any)?.poster_url ||
          (item.matchedAnime as any)?.poster
        }
        posterPath={(item.matchedAnime as any)?.poster_path || (item.matchedAnime as any)?.posterPath}
        bannerUrl={
          item.matchedAnime?.bannerUrl ||
          (item.matchedAnime as any)?.backdrop_path
        }
        size="w342"
        loading={offscreen ? 'lazy' : 'eager'}
        compact
        className="w-12 h-16 rounded-xl relative overflow-hidden shrink-0 bg-[#1C1C1E]"
        imgClassName="w-full h-full object-cover rounded-xl"
      />
      <div className="pointer-events-none flex-1 min-w-0">
        <h4 className="text-xs font-bold text-white truncate">{item.mediaTitle}</h4>
        <p
          className={`text-[10px] mt-0.5 tabular-nums ${
            mode === 'completed' ? 'text-emerald-400 font-semibold' : 'text-neutral-400'
          }`}
        >
          {subtitle}
        </p>
        {mode === 'watching' && (
          <div className="w-full h-1.5 rounded-full bg-neutral-800 mt-2 overflow-hidden">
            <div
              className="w-full h-full bg-[#E50914] rounded-full origin-left"
              style={{
                transform: `scaleX(${Math.max(0.05, Math.min(1, item.completionPercentage / 100))})`,
              }}
            />
          </div>
        )}
      </div>
      <div className="pointer-events-none shrink-0 flex items-center gap-1.5 pl-1">
        <span className="prism-ring-badge w-8 h-8">
          <Play className="w-3.5 h-3.5 fill-white text-white ml-0.5" />
        </span>
      </div>
    </div>
  );
});
WatchHistoryRowCard.displayName = 'WatchHistoryRowCard';
