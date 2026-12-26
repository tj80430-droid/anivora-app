import React, { useState, useEffect, useMemo, useCallback, useRef, useDeferredValue, startTransition } from 'react';
import {
  Search,
  X,
  Star,
  TrendingUp,
  Play,
  Mic,
  ArrowUpLeft,
} from 'lucide-react';

import {
  VoiceSearchController,
  VoiceSearchLang,
  normalizeExactSpokenTranscript,
} from '../services/voiceSearchService';
import { SiriVoiceOrbModal } from './SiriVoiceOrbModal';
import { Anime, Episode } from '../types';
import {
  searchYoutubeContent,
  deduplicateAnimeList,
  cleanDisplayTitle,
} from '../services/youtubeService';
import { discoverContentMultiSource } from '../services/contentDiscoveryService';
import { getEnabledMetadataSources } from '../services/streamProviders/providerRegistryService';
import { PosterArtwork } from './PosterArtwork';
import { SmoothSpinner } from './SmoothSpinner';
import { AdaptivePosterGridSkeleton } from './NetworkAdaptiveLoader';
import { useWindowedList } from '../hooks/useWindowedList';
import { reportNetworkSample, useNetworkStatus } from '../hooks/useNetworkStatus';
import { useI18n } from '../i18n/I18nContext';
import { isMalformedJsonFragmentTitle } from '../utils/bulkImportParser';
import {
  hasPlayableDirectStream,
  isUnreleasedPlaceholderMovie,
} from '../services/firestoreService';
import { isAnimeMediaItem } from '../services/streamingServerConfig';
import {
  fetchTmdbCategoryShowcase,
  inferIsMovieForCredits,
  prefetchTmdbCreditsBatch,
  prewarmTmdbCredits,
} from '../services/tmdbService';
import { prewarmAnimeCardOnTouch } from '../utils/streamBufferEngine';
import {
  isExcludedBiggBossItem,
  isInternetArchiveAutoPostItem,
  passesPreDisplayValidationGate,
  useBlockedMovieTmdbIds,
} from '../services/blockedMoviesService';
import {
  getCachedExpandedMoviesCatalog,
  loadExpandedMoviesCatalog,
  searchAndExpandTmdbMovies,
  subscribeExpandedCatalogUpdates,
} from '../services/expandedCatalogService';
import {
  cancelWorkerGroup,
  isDataWorkerActive,
  workerSearchCatalog,
  workerSyncCatalogIndex,
} from '../services/workerBridge';

const EXPLICIT_TERM_REGEX =
  /\b(porn|porno|pornography|xxx|nsfw|hentai|erotic|erotica|nude|nudity|naked|sex|sexual|sexy|brazzers|onlyfans|playboy|stripper|striptease|jav|camgirl|camsoda|xvideos|xnxx|pornhub|redtube|youporn|milf|bdsm|fetish|ecchi|uncensored|softcore|hardcore|18\+)\b/i;

function isExplicitOrAdultContent(value?: string | null, item?: any): boolean {
  if (item && (item.adult === true || item.isAdult === true)) return true;
  const text = String(value || '').trim();
  if (!text) return false;
  return EXPLICIT_TERM_REGEX.test(text);
}

const DEFAULT_TRENDING_SEARCH_TITLES: ReadonlyArray<string> = [
  'Spider-Man: Brand New Day',
  'Clayface',
  'The Odyssey',
  'The Hunger Games: Sunrise on the Reaping',
  'The Man with the Bag',
  'Ramayana: Rise of a Legend',
  'Whalefall',
  'Street Fighter',
  'Drishyam: The Conclusion',
  'Supergirl',
];

function isPlayableSearchCandidate(item: any, blockedSet?: ReadonlySet<number>): boolean {
  if (!item || !item.id) return false;
  if (isExcludedBiggBossItem(item)) return false;
  if (isExplicitOrAdultContent(item.title || item.originalTitle, item)) return false;
  if (isInternetArchiveAutoPostItem(item)) return false;
  if (item.isAdminUnverifiedQueue) return false;
  if (isUnreleasedPlaceholderMovie(item)) return false;
  return passesPreDisplayValidationGate(item, hasPlayableDirectStream(item), blockedSet);
}

function hasHindiAudioSupport(anime: Anime): boolean {
  const origLang = String(anime.originalLanguage || (anime as any).original_language || '')
    .trim()
    .toLowerCase();
  if (origLang === 'hi') return true;
  const cat = String(anime.category || '').toLowerCase();
  if (cat.includes('bollywood') || cat.includes('hindi')) return true;
  const titleLower = String(anime.title || '').toLowerCase();
  if (titleLower.includes('hindi')) return true;
  const audioLangs = Array.isArray(anime.audioLanguages)
    ? anime.audioLanguages.map((l) => String(l || '').toLowerCase())
    : [];
  if (audioLangs.some((l) => l.includes('hindi') || l === 'hi')) return true;
  if (isAnimeMediaItem(anime)) return true;
  return Number(anime.tmdbId) > 0;
}

export const TRENDING_QUICK_SUGGESTIONS: ReadonlyArray<{
  label: string;
  query: string;
  isCategory?: boolean;
}> = [
  { label: 'Hindi Dubbed', query: 'Hindi Dubbed', isCategory: true },
  { label: 'Anime', query: 'Anime', isCategory: true },
  { label: 'Bollywood', query: 'Bollywood', isCategory: true },
  { label: 'Hollywood', query: 'Hollywood', isCategory: true },
  { label: 'Korean', query: 'Korean', isCategory: true },
  { label: 'Web Series', query: 'Web Series', isCategory: true },
  { label: 'Frieren', query: 'Frieren' },
  { label: 'Solo Leveling', query: 'Solo Leveling' },
  { label: 'Jawan', query: 'Jawan' },
  { label: 'Kalki 2898 AD', query: 'Kalki 2898 AD' },
];

// Common Hindi Devanagari -> Romanized title aliases so typing in Hindi script also matches local catalog immediately
const HINDI_DEVANAGARI_QUERY_ALIASES: Record<string, string> = {
  'जवान': 'jawan',
  'कल्कि': 'kalki 2898 ad',
  'पठान': 'pathaan',
  'फ्रीरेन': 'frieren',
  'सोलो लेवलिंग': 'solo leveling',
  'नारुतो': 'naruto',
  'डेमन स्लेयर': 'demon slayer',
  'वन पीस': 'one piece',
  'जुजुत्सु कैसेन': 'jujutsu kaisen',
  'ड्रैगन बॉल': 'dragon ball',
  'स्त्री': 'stree',
  'एनिमल': 'animal',
  'गदर': 'gadar',
  'दंगल': 'dangal',
  'बाहुबली': 'baahubali',
  'पुष्पा': 'pushpa',
  'केजीएफ': 'kgf',
  'आरआरआर': 'rrr',
  'मिर्जापुर': 'mirzapur',
  'हिंदी': 'hindi dubbed',
  'एनिमे': 'anime',
  'बॉलीवुड': 'bollywood',
  'हॉलीवुड': 'hollywood',
  'कोरियन': 'korean',
  'वेब सीरीज': 'web series',
};

function expandHindiSearchTerms(rawInput: string): string[] {
  const clean = rawInput.trim().toLowerCase();
  if (!clean) return [];
  const terms = new Set<string>([clean]);
  for (const [devKey, romanVal] of Object.entries(HINDI_DEVANAGARI_QUERY_ALIASES)) {
    if (clean.includes(devKey)) {
      terms.add(romanVal);
      terms.add(clean.replace(devKey, romanVal).trim());
    }
  }
  return Array.from(terms).filter(Boolean);
}

interface SearchViewProps {
  animeList: Anime[];
  onSelectAnime: (anime: Anime) => void;
  onPlayAnimeEpisode?: (anime: Anime, episode: Episode) => void;
  isActive?: boolean;
}

export const RECENT_SEARCHES_KEY = 'anivora_recent_searches_v1';
export const SEARCHED_MOVIES_HISTORY_KEY = 'anivora_searched_movies_history_v1';
const SEARCH_SESSION_STATE_KEY = 'anivora_search_session_state_v1';
const MAX_RECENT_SEARCHES = 20;
const MAX_SEARCHED_MOVIES = 36;

interface SearchSessionState {
  query: string;
  youtubeResults: Anime[];
  ytNextPageToken: string | null;
}

function loadSearchSessionState(): SearchSessionState {
  if (typeof window === 'undefined') {
    return { query: '', youtubeResults: [], ytNextPageToken: null };
  }
  try {
    const raw = sessionStorage.getItem(SEARCH_SESSION_STATE_KEY);
    if (!raw) return { query: '', youtubeResults: [], ytNextPageToken: null };
    const parsed = JSON.parse(raw);
    return {
      query: typeof parsed?.query === 'string' ? parsed.query : '',
      youtubeResults: Array.isArray(parsed?.youtubeResults) ? parsed.youtubeResults : [],
      ytNextPageToken: typeof parsed?.ytNextPageToken === 'string' ? parsed.ytNextPageToken : null,
    };
  } catch {
    return { query: '', youtubeResults: [], ytNextPageToken: null };
  }
}

export interface SearchedMovieHistoryEntry {
  id: string;
  query: string;
  searchedAt: number;
  anime: Anime;
}

export function loadRecentSearchQueries(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(RECENT_SEARCHES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is string =>
          typeof item === 'string' && item.trim().length > 0 && !isExcludedBiggBossItem(item)
      )
      .map((item) => cleanDisplayTitle(item))
      .filter(Boolean)
      .slice(0, MAX_RECENT_SEARCHES);
  } catch {
    return [];
  }
}

export function saveRecentSearchQuery(rawTerm: string): string[] {
  if (typeof window === 'undefined') return [];
  const clean = cleanDisplayTitle(rawTerm.trim());
  if (clean.length < 2 || isExplicitOrAdultContent(clean) || isExcludedBiggBossItem(clean)) {
    return loadRecentSearchQueries();
  }
  try {
    const existing = loadRecentSearchQueries();
    const next = [
      clean,
      ...existing.filter((item) => item.toLowerCase() !== clean.toLowerCase()),
    ].slice(0, MAX_RECENT_SEARCHES);
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent('anivora-search-history-updated'));
    return next;
  } catch {
    return [];
  }
}

export function removeRecentSearchQuery(termToRemove: string): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const existing = loadRecentSearchQueries();
    const next = existing.filter((item) => item.toLowerCase() !== termToRemove.toLowerCase());
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent('anivora-search-history-updated'));
    return next;
  } catch {
    return [];
  }
}

export function loadSearchedMoviesHistory(): SearchedMovieHistoryEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(SEARCHED_MOVIES_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (entry): entry is SearchedMovieHistoryEntry =>
          Boolean(
            entry &&
              entry.anime &&
              entry.anime.id &&
              isPlayableSearchCandidate(entry.anime)
          )
      )
      .map((entry) => ({
        ...entry,
        query: cleanDisplayTitle(entry.query),
        anime: {
          ...entry.anime,
          title: cleanDisplayTitle(entry.anime.title || entry.anime.id),
        },
      }))
      .slice(0, MAX_SEARCHED_MOVIES);
  } catch {
    return [];
  }
}

export function saveSearchedMoviesToHistory(items: Anime[], searchQuery: string): SearchedMovieHistoryEntry[] {
  if (typeof window === 'undefined' || !Array.isArray(items) || items.length === 0) {
    return loadSearchedMoviesHistory();
  }
  try {
    const existing = loadSearchedMoviesHistory();
    const now = Date.now();
    const cleanQuery = cleanDisplayTitle(searchQuery.trim());
    const incomingEntries: SearchedMovieHistoryEntry[] = items
      .filter((a) => Boolean(a && a.id && a.title))
      .map((anime, idx) => {
        const cleanTitle = cleanDisplayTitle(anime.title || anime.id);
        return {
          id: anime.id,
          query: cleanQuery || cleanTitle,
          searchedAt: now - idx,
          anime: {
            ...anime,
            title: cleanTitle,
          },
        };
      });

    const seenIds = new Set<string>();
    const merged: SearchedMovieHistoryEntry[] = [];
    for (const entry of [...incomingEntries, ...existing]) {
      if (!entry?.anime?.id || seenIds.has(entry.anime.id)) continue;
      seenIds.add(entry.anime.id);
      merged.push(entry);
      if (merged.length >= MAX_SEARCHED_MOVIES) break;
    }

    localStorage.setItem(SEARCHED_MOVIES_HISTORY_KEY, JSON.stringify(merged));
    window.dispatchEvent(new CustomEvent('anivora-search-history-updated'));
    return merged;
  } catch {
    return loadSearchedMoviesHistory();
  }
}

export function removeSearchedMovieFromHistory(animeId: string): SearchedMovieHistoryEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const existing = loadSearchedMoviesHistory();
    const next = existing.filter((entry) => entry.anime?.id !== animeId && entry.id !== animeId);
    localStorage.setItem(SEARCHED_MOVIES_HISTORY_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent('anivora-search-history-updated'));
    return next;
  } catch {
    return [];
  }
}

export function clearAllSearchHistory(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(RECENT_SEARCHES_KEY);
    localStorage.removeItem(SEARCHED_MOVIES_HISTORY_KEY);
    window.dispatchEvent(new CustomEvent('anivora-search-history-updated'));
  } catch {
    // ignore
  }
}

export const SearchView: React.FC<SearchViewProps> = React.memo(
  ({ animeList, onSelectAnime, isActive = true }) => {
    const { t } = useI18n();
    const blockedTmdbIds = useBlockedMovieTmdbIds();
    const [initialSession] = useState<SearchSessionState>(() => loadSearchSessionState());
    const [query, setQuery] = useState<string>(initialSession.query);
    const [recentQueries, setRecentQueries] = useState<string[]>(() => loadRecentSearchQueries());
    const [youtubeResults, setYoutubeResults] = useState<Anime[]>(initialSession.youtubeResults);
    const [tmdbResults, setTmdbResults] = useState<Anime[]>([]);
    const [ytNextPageToken, setYtNextPageToken] = useState<string | null>(initialSession.ytNextPageToken);
    const [isLoadingMoreYt, setIsLoadingMoreYt] = useState(false);
    const [isSearching, setIsSearching] = useState(false);
    const [debouncedQuery, setDebouncedQuery] = useState<string>(initialSession.query.trim());
    const [expandedCatalogItems, setExpandedCatalogItems] = useState<Anime[]>(() =>
      getCachedExpandedMoviesCatalog()
    );
    const [liveTrendingShowcase, setLiveTrendingShowcase] = useState<Anime[]>([]);
    const [submittedQuery, setSubmittedQuery] = useState<string>('');
    const [resolvingTitle, setResolvingTitle] = useState<string | null>(null);
    const [isVoiceListening, setIsVoiceListening] = useState(false);
    const [isVoicePopupOpen, setIsVoicePopupOpen] = useState(false);
    const [voiceLang, setVoiceLang] = useState<VoiceSearchLang>(() =>
      typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('hi')
        ? 'hi-IN'
        : 'en-IN'
    );
    const [voiceInterimText, setVoiceInterimText] = useState('');
    const inputRef = useRef<HTMLInputElement>(null);
    const loadMoreSentinelRef = useRef<HTMLDivElement>(null);
    const skipInitialHydratedFetchRef = useRef<boolean>(false);
    const voiceControllerRef = useRef<VoiceSearchController | null>(null);
    const voiceCloseTimerRef = useRef<number | null>(null);
    const voiceInterimRef = useRef<string>('');
    voiceInterimRef.current = voiceInterimText;

    const clearVoiceCloseTimer = useCallback(() => {
      if (voiceCloseTimerRef.current !== null) {
        window.clearTimeout(voiceCloseTimerRef.current);
        voiceCloseTimerRef.current = null;
      }
    }, []);

    const commitRecognizedVoiceText = useCallback(
      (rawSpoken: string) => {
        const clean = normalizeExactSpokenTranscript(rawSpoken);
        if (!clean) return;
        setVoiceInterimText(clean);
        setQuery(clean);
        setDebouncedQuery(clean);
        setSubmittedQuery('');
        if (clean.length >= 2) {
          saveRecentSearchQuery(clean);
        }
        clearVoiceCloseTimer();
        voiceCloseTimerRef.current = window.setTimeout(() => {
          voiceCloseTimerRef.current = null;
          setIsVoicePopupOpen(false);
          setVoiceInterimText('');
        }, 320);
      },
      [clearVoiceCloseTimer]
    );

    const getVoiceController = useCallback((): VoiceSearchController => {
      const callbacks = {
        onListeningChange: (listening: boolean) => {
          setIsVoiceListening(listening);
        },
        onInterimTranscript: (exactTranscript: string) => {
          const clean = normalizeExactSpokenTranscript(exactTranscript);
          if (!clean) return;
          setVoiceInterimText(clean);
        },
        onFinalTranscript: (exactTranscript: string) => {
          commitRecognizedVoiceText(exactTranscript);
        },
        onError: () => {
          setIsVoiceListening(false);
          setVoiceInterimText('');
        },
        onEnd: () => {
          setIsVoiceListening(false);
        },
      };

      if (!voiceControllerRef.current) {
        voiceControllerRef.current = new VoiceSearchController(callbacks);
      } else {
        voiceControllerRef.current.updateCallbacks(callbacks);
      }
      return voiceControllerRef.current;
    }, [commitRecognizedVoiceText]);

    const stopVoiceRecognition = useCallback(() => {
      clearVoiceCloseTimer();
      voiceControllerRef.current?.stop();
      setIsVoiceListening(false);
      setIsVoicePopupOpen(false);
      setVoiceInterimText('');
    }, [clearVoiceCloseTimer]);

    useEffect(() => {
      return () => {
        clearVoiceCloseTimer();
        voiceControllerRef.current?.dispose();
        voiceControllerRef.current = null;
      };
    }, [clearVoiceCloseTimer]);

    const startVoiceRecognition = useCallback(
      (targetLang: VoiceSearchLang) => {
        if (typeof window === 'undefined') return;
        clearVoiceCloseTimer();
        setVoiceInterimText('');
        setIsVoicePopupOpen(true);
        inputRef.current?.blur();
        const controller = getVoiceController();
        controller.start(targetLang);
      },
      [clearVoiceCloseTimer, getVoiceController]
    );

    const handleToggleVoiceSearch = useCallback(() => {
      if (isVoiceListening || isVoicePopupOpen) {
        stopVoiceRecognition();
        return;
      }
      startVoiceRecognition(voiceLang);
    }, [isVoiceListening, isVoicePopupOpen, startVoiceRecognition, stopVoiceRecognition, voiceLang]);

    const handleSwitchVoiceLang = useCallback(
      (nextLang: VoiceSearchLang) => {
        if (nextLang === voiceLang && isVoiceListening) return;
        setVoiceLang(nextLang);
        startVoiceRecognition(nextLang);
      },
      [isVoiceListening, startVoiceRecognition, voiceLang]
    );

    const handleConfirmOrToggleOrb = useCallback(() => {
      const currentSpoken = normalizeExactSpokenTranscript(voiceInterimRef.current);
      if (isVoiceListening) {
        voiceControllerRef.current?.stop();
        setIsVoiceListening(false);
        if (currentSpoken) {
          commitRecognizedVoiceText(currentSpoken);
        } else {
          stopVoiceRecognition();
        }
        return;
      }
      startVoiceRecognition(voiceLang);
    }, [commitRecognizedVoiceText, isVoiceListening, startVoiceRecognition, stopVoiceRecognition, voiceLang]);

    // Ensure expanded catalog and live TMDB trending showcase are always loaded so Search is never empty
    useEffect(() => {
      let mounted = true;
      const unsubscribe = subscribeExpandedCatalogUpdates((items) => {
        if (mounted) {
          setExpandedCatalogItems(items);
        }
      });
      void loadExpandedMoviesCatalog().then((items) => {
        if (mounted && Array.isArray(items) && items.length > 0) {
          setExpandedCatalogItems(items);
        }
      });
      void fetchTmdbCategoryShowcase().then((showcase) => {
        if (mounted && Array.isArray(showcase) && showcase.length > 0) {
          setLiveTrendingShowcase(showcase as Anime[]);
        }
      });
      return () => {
        mounted = false;
        unsubscribe();
      };
    }, []);

    useEffect(() => {
      const timer = window.setTimeout(() => {
        try {
          sessionStorage.setItem(
            SEARCH_SESSION_STATE_KEY,
            JSON.stringify({
              query,
              youtubeResults: youtubeResults.slice(0, 40),
              ytNextPageToken,
            })
          );
        } catch {
          // ignore storage quota errors
        }
      }, 350);
      return () => window.clearTimeout(timer);
    }, [query, youtubeResults, ytNextPageToken]);

    useEffect(() => {
      const syncHistory = () => {
        setRecentQueries(loadRecentSearchQueries());
      };
      window.addEventListener('anivora-search-history-updated', syncHistory);
      return () => window.removeEventListener('anivora-search-history-updated', syncHistory);
    }, []);

    const trimmedQuery = query.trim();

    useEffect(() => {
      if (!trimmedQuery) {
        setDebouncedQuery('');
        return;
      }
      const timer = setTimeout(() => {
        setDebouncedQuery(trimmedQuery);
      }, 120);
      return () => clearTimeout(timer);
    }, [trimmedQuery]);

    const deferredDebouncedQuery = useDeferredValue(debouncedQuery);
    const [catalogIndexReady, setCatalogIndexReady] = useState<boolean>(() => Boolean(isActive));

    useEffect(() => {
      if (!isActive || catalogIndexReady) return;
      const rafId = requestAnimationFrame(() => {
        startTransition(() => {
          setCatalogIndexReady(true);
        });
      });
      return () => cancelAnimationFrame(rafId);
    }, [isActive, catalogIndexReady]);

    // Complete deduplicated pool of all clean, playable Admin Panel, Firestore, Expanded Catalog & Live TMDB Showcase items
    const allPostedItems = useMemo(() => {
      if (!isActive && !trimmedQuery) return [];
      const seenIds = new Set<string>();
      const seenTmdbKeys = new Set<string>();
      const merged = [...animeList, ...expandedCatalogItems, ...liveTrendingShowcase];
      const valid: Anime[] = [];
      for (let i = 0; i < merged.length; i++) {
        const a = merged[i];
        if (!a || !a.id || seenIds.has(a.id)) continue;
        const tid = Number(a.tmdbId) || 0;
        const isTvEntry =
          String(a.type || '').toLowerCase().includes('series') ||
          String(a.type || '').toLowerCase() === 'tv' ||
          String(a.id || '').toLowerCase().startsWith('tmdb-tv-');
        const tmdbKey = tid > 0 ? `${isTvEntry ? 'tv' : 'movie'}:${tid}` : '';
        if (tid > 0 && (blockedTmdbIds.has(tid) || (tmdbKey && seenTmdbKeys.has(tmdbKey)))) continue;
        if (
          !(a.title || a.originalTitle || a.id) ||
          isMalformedJsonFragmentTitle(a.title || a.originalTitle || a.id) ||
          !isPlayableSearchCandidate(a, blockedTmdbIds)
        ) {
          continue;
        }
        seenIds.add(a.id);
        if (tmdbKey) seenTmdbKeys.add(tmdbKey);
        valid.push(a);
      }
      return valid;
    }, [isActive, trimmedQuery, animeList, expandedCatalogItems, liveTrendingShowcase, blockedTmdbIds]);

    // Pre-index catalog metadata once whenever allPostedItems updates so typing & trending lookups do zero per-keystroke regex work
    const indexedCatalog = useMemo(() => {
      const exactCleanTitleMap = new Map<string, Anime>();
      if ((!isActive && !trimmedQuery) || allPostedItems.length === 0) {
        return { entries: [], exactCleanTitleMap };
      }
      const entries = allPostedItems.map((a) => {
        const cleanTitleLower = cleanDisplayTitle(a.title || '').toLowerCase();
        const cleanOrigLower = cleanDisplayTitle(a.originalTitle || '').toLowerCase();
        if (cleanTitleLower && !exactCleanTitleMap.has(cleanTitleLower)) {
          exactCleanTitleMap.set(cleanTitleLower, a);
        }
        if (cleanOrigLower && !exactCleanTitleMap.has(cleanOrigLower)) {
          exactCleanTitleMap.set(cleanOrigLower, a);
        }

        const origLang = String(a.originalLanguage || (a as any).original_language || '')
          .trim()
          .toLowerCase();
        const catStr = String(a.category || '').toLowerCase();
        const bucketStr = String((a as any).catalogBucket || '').toLowerCase();
        const typeStr = String(a.type || '').toLowerCase();
        const platformId = String((a as any).platformId || '').toLowerCase();
        const isTvSeries =
          typeStr.includes('series') ||
          typeStr === 'tv' ||
          String(a.id || '').toLowerCase().startsWith('tmdb-tv-') ||
          Number(a.totalEpisodes || 1) > 1;
        const isAnime = isAnimeMediaItem(a);
        const hasHindi = hasHindiAudioSupport(a);

        const titleStr = (a.title || '').toLowerCase();
        const titleNorm = titleStr
          .replace(/\([^)]*\)/g, ' ')
          .replace(/[^a-z0-9\u0900-\u097f\u3040-\u30ff\u4e00-\u9faf]+/g, ' ')
          .trim();
        const origTitleStr = (a.originalTitle || '').toLowerCase();
        const origTitleNorm = origTitleStr
          .replace(/\([^)]*\)/g, ' ')
          .replace(/[^a-z0-9\u0900-\u097f\u3040-\u30ff\u4e00-\u9faf]+/g, ' ')
          .trim();
        const genresStr = Array.isArray(a.genres) ? a.genres.join(' ').toLowerCase() : '';
        const castStr = Array.isArray(a.cast) ? a.cast.join(' ').toLowerCase() : '';
        const taglineStr = String(a.tagline || '').toLowerCase();

        return {
          anime: a,
          cleanTitleLower,
          origLang,
          catStr,
          bucketStr,
          platformId,
          isTvSeries,
          isAnime,
          hasHindi,
          isPanIndiaHindi: Boolean((a as any).isPanIndiaHindi),
          isSrkCollection: Boolean((a as any)?.isSrkCollection),
          titleStr,
          titleNorm,
          origTitleStr,
          origTitleNorm,
          genresStr,
          castStr,
          taglineStr,
        };
      });
      return { entries, exactCleanTitleMap };
    }, [isActive, trimmedQuery, allPostedItems]);

    // Build the ranked "Trending Searches" rows prioritizing live TMDB trending/viral 2026 movies and exact-title 2026 matches
    const trendingSearchRows = useMemo(() => {
      if (!isActive) return [];
      const { entries } = indexedCatalog;
      const findBestMatchForTitle = (titleQuery: string): Anime | undefined => {
        const lower = titleQuery.toLowerCase().trim();
        let bestAnime: Anime | undefined;
        let bestScore = -1;
        for (let i = 0; i < entries.length; i++) {
          const e = entries[i];
          const isExact = e.cleanTitleLower === lower;
          const isPrefix = !isExact && e.cleanTitleLower.startsWith(lower);
          const isContains = !isExact && !isPrefix && e.cleanTitleLower.includes(lower);
          if (!isExact && !isPrefix && !isContains) continue;
          const yr = Number(e.anime.releaseYear) || 0;
          const isTrending2026 = Boolean((e.anime as any)?.isTrendingNewRelease) || yr >= 2026;
          let score = isExact ? 500 : isPrefix ? 220 : 80;
          if (!e.isTvSeries) score += 60;
          if (isTrending2026) score += 180;
          else if (yr >= 2025) score += 90;
          else if (yr > 0 && yr < 2015) score -= 120;
          if (Number(e.anime.tmdbId) > 0) score += 25;
          if (score > bestScore) {
            bestScore = score;
            bestAnime = e.anime;
          }
        }
        return bestAnime;
      };

      const rows: Array<{
        key: string;
        rank: number;
        title: string;
        anime?: Anime;
      }> = [];
      const seenNorm = new Set<string>();

      for (const seededTitle of DEFAULT_TRENDING_SEARCH_TITLES) {
        if (rows.length >= 10) break;
        const norm = seededTitle.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (!norm || seenNorm.has(norm)) continue;
        seenNorm.add(norm);
        const matched = findBestMatchForTitle(seededTitle);
        rows.push({
          key: `trend-seed-${norm}`,
          rank: rows.length + 1,
          title: seededTitle,
          anime: matched,
        });
      }

      if (rows.length < 10) {
        for (const item of [...liveTrendingShowcase, ...allPostedItems]) {
          if (rows.length >= 10) break;
          const cleanT = cleanDisplayTitle(item.title || item.originalTitle || '');
          if (!cleanT || isExplicitOrAdultContent(cleanT, item)) continue;
          const norm = cleanT.toLowerCase().replace(/[^a-z0-9]/g, '');
          if (!norm || seenNorm.has(norm)) continue;
          seenNorm.add(norm);
          rows.push({
            key: `trend-live-${item.id}`,
            rank: rows.length + 1,
            title: cleanT,
            anime: item,
          });
        }
      }

      return rows;
    }, [isActive, catalogIndexReady, indexedCatalog, allPostedItems, liveTrendingShowcase]);

    // Local search across the entire catalog (supports exact title, Hindi Devanagari aliases, and category chips)
    const localResults = useMemo(() => {
      const rawQ = deferredDebouncedQuery.toLowerCase().trim();
      if (!rawQ) return [];

      const searchTerms = expandHindiSearchTerms(rawQ);
      const primaryQ = searchTerms[searchTerms.length - 1] || rawQ;
      const qNorm = primaryQ.replace(/[^a-z0-9\u0900-\u097f\u3040-\u30ff\u4e00-\u9faf]+/g, ' ').trim();
      const qTokens = qNorm.split(/\s+/).filter(Boolean);
      const isSrkAliasQuery =
        qNorm === 'srk' || qNorm.includes('shah rukh') || qNorm.includes('shahrukh');

      const isHindiCategoryQuery =
        qNorm === 'hindi dubbed' || qNorm === 'hindi dub' || qNorm === 'hindi';
      const isAnimeCategoryQuery = qNorm === 'anime' || qNorm === 'anime series' || qNorm === 'anime movies';
      const isBollywoodCategoryQuery = qNorm === 'bollywood' || qNorm === 'bollywood movies';
      const isHollywoodCategoryQuery = qNorm === 'hollywood' || qNorm === 'hollywood movies';
      const isKoreanCategoryQuery = qNorm === 'korean' || qNorm === 'korean movies' || qNorm === 'k drama';
      const isWebSeriesCategoryQuery =
        qNorm === 'web series' || qNorm === 'tv series' || qNorm === 'series';

      const matches: Anime[] = [];
      const entries = indexedCatalog.entries;

      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];

        if (isHindiCategoryQuery) {
          if (e.hasHindi) matches.push(e.anime);
          continue;
        }
        if (isAnimeCategoryQuery) {
          if (e.isAnime) matches.push(e.anime);
          continue;
        }
        if (isBollywoodCategoryQuery) {
          if (
            !e.isAnime &&
            (e.catStr.includes('bollywood') ||
              e.bucketStr === 'bollywood' ||
              e.origLang === 'hi' ||
              e.isPanIndiaHindi)
          ) {
            matches.push(e.anime);
          }
          continue;
        }
        if (isHollywoodCategoryQuery) {
          if (
            !e.isAnime &&
            !e.isTvSeries &&
            (e.catStr.includes('hollywood') ||
              e.bucketStr === 'hollywood' ||
              e.bucketStr === 'superhero' ||
              e.origLang === 'en')
          ) {
            matches.push(e.anime);
          }
          continue;
        }
        if (isKoreanCategoryQuery) {
          if (
            e.catStr.includes('korean') ||
            e.bucketStr === 'korean' ||
            e.origLang === 'ko' ||
            e.platformId === 'korean'
          ) {
            matches.push(e.anime);
          }
          continue;
        }
        if (isWebSeriesCategoryQuery) {
          if (e.isTvSeries && !e.isAnime) matches.push(e.anime);
          continue;
        }

        const qCompact = qNorm.replace(/\s+/g, '');
        const titleCompact = e.titleNorm.replace(/\s+/g, '');
        const origCompact = e.origTitleNorm.replace(/\s+/g, '');

        const directHit =
          searchTerms.some(
            (term) =>
              e.titleStr.includes(term) ||
              e.origTitleStr.includes(term) ||
              e.titleNorm.includes(term) ||
              e.origTitleNorm.includes(term)
          ) ||
          (qNorm && (e.titleNorm.includes(qNorm) || e.origTitleNorm.includes(qNorm))) ||
          (qCompact.length >= 2 && (titleCompact.includes(qCompact) || origCompact.includes(qCompact))) ||
          (qTokens.length > 1 &&
            qTokens.every(
              (tok) =>
                e.titleNorm.includes(tok) ||
                e.origTitleNorm.includes(tok) ||
                titleCompact.includes(tok) ||
                origCompact.includes(tok)
            ));

        const castHit =
          (isSrkAliasQuery && (e.isSrkCollection || e.castStr.includes('shah rukh'))) ||
          (primaryQ.length >= 3 && (e.castStr.includes(primaryQ) || e.taglineStr.includes(primaryQ)));

        if (
          directHit ||
          castHit ||
          (primaryQ.length >= 3 && (e.catStr.includes(primaryQ) || e.genresStr.includes(primaryQ)))
        ) {
          matches.push(e.anime);
        }
      }
      return matches;
    }, [deferredDebouncedQuery, indexedCatalog]);

    const network = useNetworkStatus();
    const [searchRetryTick, setSearchRetryTick] = useState(0);
    const searchRequestSeqRef = useRef(0);
    const activeSearchAbortRef = useRef<AbortController | null>(null);

    const cancelActiveLiveSearch = useCallback(() => {
      searchRequestSeqRef.current += 1;
      if (activeSearchAbortRef.current) {
        try {
          activeSearchAbortRef.current.abort();
        } catch {
          // ignore abort errors
        }
        activeSearchAbortRef.current = null;
      }
      cancelWorkerGroup('search');
      setIsSearching(false);
    }, []);

    const handleRetrySearch = useCallback(() => {
      setSearchRetryTick((prev) => prev + 1);
    }, []);

    // Live title search across catalog and TMDB metadata (supports English, Hindi, and 2-char partial queries like "if")
    useEffect(() => {
      if (!isActive) {
        cancelActiveLiveSearch();
        setResolvingTitle(null);
        return;
      }
      if (!trimmedQuery || isExplicitOrAdultContent(trimmedQuery) || isExcludedBiggBossItem(trimmedQuery)) {
        skipInitialHydratedFetchRef.current = false;
        cancelActiveLiveSearch();
        setYoutubeResults([]);
        setTmdbResults([]);
        setYtNextPageToken(null);
        return;
      }

      if (network.tier === 'offline') {
        cancelActiveLiveSearch();
        return;
      }

      let isMounted = true;
      const requestId = ++searchRequestSeqRef.current;
      const abortController = new AbortController();
      if (activeSearchAbortRef.current) {
        try {
          activeSearchAbortRef.current.abort();
        } catch {
          // ignore
        }
      }
      activeSearchAbortRef.current = abortController;

      const withBoundedTimeout = <T,>(promise: Promise<T>, fallback: T, ms: number): Promise<T> =>
        new Promise<T>((resolve) => {
          let settled = false;
          const finish = (val: T) => {
            if (settled) return;
            settled = true;
            window.clearTimeout(tid);
            abortController.signal.removeEventListener('abort', onAbort);
            resolve(val);
          };
          const onAbort = () => finish(fallback);
          const tid = window.setTimeout(() => finish(fallback), ms);
          if (abortController.signal.aborted) {
            finish(fallback);
            return;
          }
          abortController.signal.addEventListener('abort', onAbort, { once: true });
          promise.then(finish, () => finish(fallback));
        });

      const debounceDelay = network.tier === 'slow' ? 240 : 160;
      let hardSafetyTimer: number | null = null;
      const timer = window.setTimeout(async () => {
        if (!isMounted || abortController.signal.aborted || searchRequestSeqRef.current !== requestId) {
          return;
        }
        setIsSearching(true);
        hardSafetyTimer = window.setTimeout(() => {
          if (searchRequestSeqRef.current === requestId) {
            try {
              abortController.abort();
            } catch {
              // ignore
            }
            if (isMounted) setIsSearching(false);
          }
        }, 5400);

        const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
        try {
          const enabledSources = getEnabledMetadataSources();
          const expandedTerms = expandHindiSearchTerms(trimmedQuery);
          const effectiveSearchQuery = expandedTerms[expandedTerms.length - 1] || trimmedQuery;

          const [expandedTmdbHits, discoveredRes] = await Promise.all([
            withBoundedTimeout(
              searchAndExpandTmdbMovies(effectiveSearchQuery, 2, abortController.signal).catch(() => [] as Anime[]),
              [] as Anime[],
              4600
            ),
            withBoundedTimeout(
              discoverContentMultiSource(effectiveSearchQuery, { enabledSources }).catch(() => [] as Anime[]),
              [] as Anime[],
              3200
            ),
          ]);
          const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt;
          if (isMounted && !abortController.signal.aborted && searchRequestSeqRef.current === requestId) {
            const combinedHits = [...(expandedTmdbHits || []), ...(discoveredRes || [])];
            reportNetworkSample(elapsed, combinedHits.length > 0 || network.isOnline);
            startTransition(() => {
              setTmdbResults(combinedHits);
              setYoutubeResults([]);
              setYtNextPageToken(null);
            });
          }
        } finally {
          if (hardSafetyTimer !== null) {
            window.clearTimeout(hardSafetyTimer);
            hardSafetyTimer = null;
          }
          if (activeSearchAbortRef.current === abortController) {
            activeSearchAbortRef.current = null;
          }
          if (isMounted && searchRequestSeqRef.current === requestId) {
            setIsSearching(false);
          }
        }
      }, debounceDelay);

      const historyTimer = window.setTimeout(() => {
        if (isMounted && trimmedQuery.length >= 2 && !isExplicitOrAdultContent(trimmedQuery)) {
          saveRecentSearchQuery(trimmedQuery);
        }
      }, 900);

      return () => {
        isMounted = false;
        window.clearTimeout(timer);
        window.clearTimeout(historyTimer);
        if (hardSafetyTimer !== null) {
          window.clearTimeout(hardSafetyTimer);
          hardSafetyTimer = null;
        }
        try {
          abortController.abort();
        } catch {
          // ignore
        }
        if (activeSearchAbortRef.current === abortController) {
          activeSearchAbortRef.current = null;
        }
        cancelWorkerGroup('search');
        setIsSearching(false);
      };
    }, [isActive, trimmedQuery, network.tier, network.onlineEpoch, network.isOnline, searchRetryTick, cancelActiveLiveSearch]);

    // Sync catalog into off-main-thread Web Worker index during idle time (clean unmount cleanup)
    const [workerCatalogReady, setWorkerCatalogReady] = useState(false);
    const [workerRankedState, setWorkerRankedState] = useState<{ query: string; items: Anime[] } | null>(null);

    useEffect(() => {
      if (!isActive || !isDataWorkerActive() || allPostedItems.length === 0) return;
      let cancelled = false;
      const firstId = allPostedItems[0]?.id || '';
      const lastId = allPostedItems[allPostedItems.length - 1]?.id || '';
      const versionKey = `search:${allPostedItems.length}:${firstId}:${lastId}`;

      const syncTask = () => {
        if (cancelled) return;
        void workerSyncCatalogIndex(allPostedItems, versionKey).then((ok) => {
          if (!cancelled && ok) setWorkerCatalogReady(true);
        });
      };

      const win = window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        cancelIdleCallback?: (id: number) => void;
      };
      if (typeof win.requestIdleCallback === 'function') {
        const idleId = win.requestIdleCallback(syncTask, { timeout: 500 });
        return () => {
          cancelled = true;
          win.cancelIdleCallback?.(idleId);
        };
      }
      const timerId = window.setTimeout(syncTask, 60);
      return () => {
        cancelled = true;
        window.clearTimeout(timerId);
      };
    }, [isActive, allPostedItems]);

    useEffect(() => {
      return () => {
        cancelWorkerGroup('search');
        cancelWorkerGroup('search-rank');
      };
    }, []);

    // Off-main-thread search filtering, TMDB+Admin enrichment, deduplication & relevance ranking
    useEffect(() => {
      const rawQ = deferredDebouncedQuery.trim();
      if (!isActive || !rawQ || !workerCatalogReady || !isDataWorkerActive()) {
        setWorkerRankedState(null);
        return;
      }

      const controller = new AbortController();
      let active = true;
      void workerSearchCatalog(
        {
          query: rawQ,
          extraItems: tmdbResults,
          blockedTmdbIds: Array.from(blockedTmdbIds),
          limit: 180,
        },
        { group: 'search-rank', signal: controller.signal }
      ).then((res) => {
        if (!active || controller.signal.aborted || !res) return;
        startTransition(() => {
          setWorkerRankedState({ query: rawQ, items: res.items });
        });
      });

      return () => {
        active = false;
        controller.abort();
        cancelWorkerGroup('search-rank');
      };
    }, [isActive, deferredDebouncedQuery, tmdbResults, blockedTmdbIds, workerCatalogReady]);

    const activeWorkerRankedResults =
      workerRankedState && workerRankedState.query === deferredDebouncedQuery.trim()
        ? workerRankedState.items
        : null;

    const fallbackCombinedResults = useMemo(() => {
      if (!isActive) return [];
      const workerHits = Array.isArray(activeWorkerRankedResults) ? activeWorkerRankedResults : [];
      if (workerHits.length === 0 && localResults.length === 0 && tmdbResults.length === 0) return [];
      const adminByTmdbKey = new Map<string, Anime>();
      const adminByNormTitle = new Map<string, Anime>();
      const makeMediaTmdbKey = (entry: Anime): string => {
        const tid = Number(entry?.tmdbId) || 0;
        if (tid <= 0) return '';
        const isTv =
          String(entry.type || '').toLowerCase().includes('series') ||
          String(entry.type || '').toLowerCase() === 'tv' ||
          String(entry.id || '').toLowerCase().startsWith('tmdb-tv-');
        return `${isTv ? 'tv' : 'movie'}:${tid}`;
      };
      const normTitle = (str?: string) =>
        String(str || '')
          .toLowerCase()
          .replace(/\([^)]*\)/g, ' ')
          .replace(/[^a-z0-9]/g, '');

      for (const item of allPostedItems) {
        const tmdbKey = makeMediaTmdbKey(item);
        if (tmdbKey && !adminByTmdbKey.has(tmdbKey)) {
          adminByTmdbKey.set(tmdbKey, item);
        }
        const nt = normTitle(item.title);
        if (nt && !adminByNormTitle.has(nt)) {
          adminByNormTitle.set(nt, item);
        }
      }

      const enrichedTmdbResults = tmdbResults
        .filter(
          (tmdbItem) =>
            !isExcludedBiggBossItem(tmdbItem) &&
            !isUnreleasedPlaceholderMovie(tmdbItem) &&
            !isMalformedJsonFragmentTitle(tmdbItem?.title || tmdbItem?.id)
        )
        .reduce<Anime[]>((acc, tmdbItem) => {
          const tmdbKey = makeMediaTmdbKey(tmdbItem);
          const matchedAdmin =
            (tmdbKey ? adminByTmdbKey.get(tmdbKey) : undefined) ||
            adminByNormTitle.get(normTitle(tmdbItem.title));
          if (matchedAdmin && isPlayableSearchCandidate(matchedAdmin, blockedTmdbIds)) {
            acc.push({
              ...matchedAdmin,
              title: tmdbItem.title || matchedAdmin.title,
              description: tmdbItem.description || matchedAdmin.description,
              posterUrl: tmdbItem.posterUrl || matchedAdmin.posterUrl,
              bannerUrl: tmdbItem.bannerUrl || matchedAdmin.bannerUrl,
              releaseYear: tmdbItem.releaseYear || matchedAdmin.releaseYear,
              rating: tmdbItem.rating || matchedAdmin.rating,
              type: tmdbItem.type || matchedAdmin.type,
            });
            return acc;
          }
          if (isPlayableSearchCandidate(tmdbItem, blockedTmdbIds)) {
            acc.push(tmdbItem);
          }
          return acc;
        }, []);

      const seenKeys = new Set<string>();
      const dedupedByTmdb = [...localResults, ...enrichedTmdbResults, ...workerHits].filter((item) => {
        if (isExcludedBiggBossItem(item)) return false;
        const tid = Number(item?.tmdbId) || 0;
        if (tid > 0) {
          if (blockedTmdbIds.has(tid)) return false;
          const isTv =
            String(item.type || '').toLowerCase().includes('series') ||
            String(item.type || '').toLowerCase() === 'tv' ||
            String(item.id || '').toLowerCase().startsWith('tmdb-tv-');
          const kindKey = `${isTv ? 'tv' : 'm'}:${tid}`;
          if (seenKeys.has(kindKey)) return false;
          seenKeys.add(kindKey);
        }
        return true;
      });

      const deduped = deduplicateAnimeList(dedupedByTmdb);
      const rawQ = deferredDebouncedQuery.toLowerCase().trim();
      if (!rawQ) return deduped;

      const searchTerms = expandHindiSearchTerms(rawQ);
      const effectiveQ = searchTerms[searchTerms.length - 1] || rawQ;

      const cleanForRank = (str?: string) =>
        String(str || '')
          .toLowerCase()
          .replace(/\([^)]*\)/g, ' ')
          .replace(/[^a-z0-9\u0900-\u097f\u3040-\u30ff\u4e00-\u9faf]+/g, ' ')
          .trim();

      const qClean = cleanForRank(effectiveQ);
      const qCompact = qClean.replace(/\s+/g, '');
      const qWords = qClean.split(/\s+/).filter(Boolean);

      const scoreItem = (item: Anime): number => {
        const rawTitle = cleanDisplayTitle(item.title || '').toLowerCase().trim();
        const titleClean = cleanForRank(rawTitle);
        const titleCompact = titleClean.replace(/\s+/g, '');
        const origClean = cleanForRank(item.originalTitle);
        const catStr = String(item.category || '').toLowerCase();
        const genresStr = Array.isArray(item.genres) ? item.genres.join(' ').toLowerCase() : '';

        const origCompact = origClean ? origClean.replace(/\s+/g, '') : '';
        let tierScore = 0;

        if (
          rawTitle === effectiveQ ||
          titleClean === qClean ||
          (qCompact.length >= 2 && (titleCompact === qCompact || (origCompact && origCompact === qCompact))) ||
          (origClean && origClean === qClean)
        ) {
          tierScore = 10000;
        } else if (
          titleClean.startsWith(qClean) ||
          rawTitle.startsWith(effectiveQ) ||
          (qCompact.length >= 3 && titleCompact.startsWith(qCompact)) ||
          (origClean && origClean.startsWith(qClean))
        ) {
          const extraLen = Math.max(0, titleClean.length - qClean.length);
          tierScore = 8200 - Math.min(400, extraLen * 8);
        } else if (
          qWords.length > 0 &&
          qWords.every((w) =>
            new RegExp(`(^|\\s)${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`).test(titleClean)
          )
        ) {
          tierScore = 6500 - Math.min(300, Math.abs(titleClean.length - qClean.length) * 4);
        } else if (
          titleClean.includes(qClean) ||
          rawTitle.includes(effectiveQ) ||
          (qCompact.length >= 3 && (titleCompact.includes(qCompact) || (origCompact && origCompact.includes(qCompact)))) ||
          (origClean && origClean.includes(qClean))
        ) {
          const idx = titleClean.indexOf(qClean);
          tierScore = 4500 - Math.min(300, Math.max(0, idx >= 0 ? idx : 12) * 10);
        } else if (
          qWords.length > 1 &&
          qWords.every((w) => titleClean.includes(w) || origClean.includes(w))
        ) {
          tierScore = 2600;
        } else if (catStr.includes(effectiveQ) || genresStr.includes(effectiveQ)) {
          tierScore = 1200;
        }

        const ratingBoost = (Number(item.rating) || 6.0) * 14;
        const popBoost = Math.min(180, (Number((item as any).tmdbPopularity) || 0) * 1.4);
        const votesBoost = Math.min(
          120,
          Math.log10(Math.max(10, Number((item as any).tmdbVoteCount) || 10)) * 28
        );
        const directBoost = hasPlayableDirectStream(item) ? 45 : 0;

        return tierScore + ratingBoost + popBoost + votesBoost + directBoost;
      };

      const ranked = deduped
        .filter((item) => !isExplicitOrAdultContent(item.title || item.originalTitle, item))
        .map((item) => ({ item, score: scoreItem(item) }))
        .sort((a, b) => b.score - a.score)
        .map((entry) => entry.item)
        .slice(0, 180);

      return ranked;
    }, [activeWorkerRankedResults, localResults, tmdbResults, allPostedItems, blockedTmdbIds, deferredDebouncedQuery]);

    const combinedResults = (activeWorkerRankedResults ?? fallbackCombinedResults).filter(
      (item) => !isExcludedBiggBossItem(item)
    );

    // Clean live "Suggestions" list shown while typing (with [Hindi] variants & adult-term filtering)
    const liveSuggestions = useMemo(() => {
      const rawQ = trimmedQuery.trim();
      if (!rawQ || isExplicitOrAdultContent(rawQ) || isExcludedBiggBossItem(rawQ)) return [];

      const qLower = rawQ.toLowerCase();
      const rows: Array<{
        key: string;
        label: string;
        searchQuery: string;
        anime?: Anime;
        isHindiVariant?: boolean;
      }> = [];
      const seenLabels = new Set<string>();

      const pushSuggestion = (
        label: string,
        searchQuery: string,
        anime?: Anime,
        isHindiVariant = false
      ) => {
        const cleanLabel = label.trim();
        if (!cleanLabel || isExplicitOrAdultContent(cleanLabel, anime) || isExcludedBiggBossItem(cleanLabel)) return;
        const normKey = cleanLabel.toLowerCase().replace(/\s+/g, ' ');
        if (seenLabels.has(normKey)) return;
        seenLabels.add(normKey);
        rows.push({
          key: `sug-${rows.length}-${normKey}`,
          label: cleanLabel,
          searchQuery,
          anime,
          isHindiVariant,
        });
      };

      // 1. Live matching titles from catalog + TMDB (also fallback to fast local matching on rawQ for 1-char queries)
      const candidatePool =
        combinedResults.length > 0
          ? combinedResults
          : allPostedItems.filter((item) => {
              const t = cleanDisplayTitle(item.title || '').toLowerCase();
              const ot = cleanDisplayTitle(item.originalTitle || '').toLowerCase();
              return t.startsWith(qLower) || t.includes(qLower) || ot.includes(qLower);
            });

      const primaryItems = candidatePool.slice(0, 10);
      for (let i = 0; i < primaryItems.length; i++) {
        if (rows.length >= 12) break;
        const item = primaryItems[i];
        const cleanTitle = cleanDisplayTitle(item.title || item.originalTitle || '');
        if (!cleanTitle || isExplicitOrAdultContent(cleanTitle, item)) continue;

        pushSuggestion(cleanTitle, cleanTitle, item, false);

        // Offer "[Hindi]" dubbed variant cleanly for top matching items supporting Hindi audio
        const alreadyMentionsHindi = /\bhindi\b/i.test(cleanTitle);
        if (rows.length < 12 && i < 4 && !alreadyMentionsHindi && hasHindiAudioSupport(item)) {
          pushSuggestion(`${cleanTitle} [Hindi]`, cleanTitle, item, true);
        }
      }

      // 2. Also surface clean matching curated trending titles if results are still sparse while typing short prefixes
      if (rows.length < 8) {
        for (const seed of DEFAULT_TRENDING_SEARCH_TITLES) {
          if (rows.length >= 10) break;
          if (seed.toLowerCase().includes(qLower)) {
            const matched = allPostedItems.find(
              (a) => cleanDisplayTitle(a.title || '').toLowerCase() === seed.toLowerCase()
            );
            pushSuggestion(seed, seed, matched, false);
          }
        }
      }

      // 3. Matching clean recent search queries (non-explicit)
      if (rows.length < 10) {
        for (const rq of recentQueries) {
          if (rows.length >= 10) break;
          if (rq.toLowerCase().includes(qLower) && !isExplicitOrAdultContent(rq)) {
            pushSuggestion(rq, rq, undefined, false);
          }
        }
      }

      return rows.slice(0, 12);
    }, [trimmedQuery, combinedResults, allPostedItems, recentQueries]);

    const {
      visibleItems: visibleResults,
      hasMore: hasMoreResults,
      sentinelRef: resultsSentinelRef,
    } = useWindowedList(combinedResults, 24, deferredDebouncedQuery);

    const visibleResultChunks = useMemo(() => {
      const chunks: Anime[][] = [];
      for (let i = 0; i < visibleResults.length; i += 12) {
        chunks.push(visibleResults.slice(i, i + 12));
      }
      return chunks;
    }, [visibleResults]);

    useEffect(() => {
      if (trimmedQuery.length < 2 || isSearching || combinedResults.length === 0) return;
      const saveTimer = setTimeout(() => {
        saveRecentSearchQuery(trimmedQuery);
        saveSearchedMoviesToHistory(combinedResults.slice(0, 4), trimmedQuery);
      }, 600);
      return () => clearTimeout(saveTimer);
    }, [trimmedQuery, isSearching, combinedResults]);

    useEffect(() => {
      if (!isActive || !network.isOnline || combinedResults.length === 0) return;
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = window.setTimeout(() => {
        if (controller?.signal.aborted) return;
        void prefetchTmdbCreditsBatch(
          combinedResults.slice(0, 12).map((item) => ({
            id: item.id,
            title: cleanDisplayTitle(item.title || item.id),
            originalTitle: item.originalTitle,
            type: item.type,
            category: item.category,
            tmdbId: item.tmdbId,
            youtubePlaylistId: item.youtubePlaylistId,
            totalSeasons: item.totalSeasons,
            totalEpisodes: item.totalEpisodes,
          })),
          {
            maxCount: 10,
            concurrency: network.tier === 'slow' ? 1 : 2,
            signal: controller?.signal,
          }
        );
      }, 300);

      return () => {
        window.clearTimeout(timer);
        try {
          controller?.abort();
        } catch {
          // ignore
        }
      };
    }, [isActive, network.isOnline, network.tier, combinedResults]);

    const handleLoadMoreYoutube = useCallback(async () => {
      if (!trimmedQuery || !ytNextPageToken || isLoadingMoreYt) return;

      setIsLoadingMoreYt(true);
      try {
        const res = await searchYoutubeContent(trimmedQuery, ytNextPageToken);
        setYoutubeResults((prev) => deduplicateAnimeList([...prev, ...res.items]));
        setYtNextPageToken(res.nextPageToken || null);
      } finally {
        setIsLoadingMoreYt(false);
      }
    }, [trimmedQuery, ytNextPageToken, isLoadingMoreYt]);

    useEffect(() => {
      const sentinel = loadMoreSentinelRef.current;
      if (!sentinel || !ytNextPageToken || isLoadingMoreYt || !trimmedQuery) return;
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries[0]?.isIntersecting) {
            void handleLoadMoreYoutube();
          }
        },
        { rootMargin: '320px' }
      );
      observer.observe(sentinel);
      return () => observer.disconnect();
    }, [ytNextPageToken, isLoadingMoreYt, trimmedQuery, handleLoadMoreYoutube]);

    const handleSelectMovie = useCallback(
      (selected: Anime) => {
        stopVoiceRecognition();
        cancelActiveLiveSearch();
        setResolvingTitle(null);
        const cleanSelected: Anime = {
          ...selected,
          title: cleanDisplayTitle(selected.title || selected.id),
        };
        if (trimmedQuery.length >= 2 && !isExplicitOrAdultContent(trimmedQuery)) {
          saveRecentSearchQuery(trimmedQuery);
        } else if (cleanSelected.title && !isExplicitOrAdultContent(cleanSelected.title)) {
          saveRecentSearchQuery(cleanSelected.title);
        }
        saveSearchedMoviesToHistory([cleanSelected], trimmedQuery || cleanSelected.title);

        // Always open the Detail View / Poster Page first (never launch VideoPlayer directly from Search/Trending)
        onSelectAnime(cleanSelected);
      },
      [trimmedQuery, onSelectAnime, stopVoiceRecognition, cancelActiveLiveSearch]
    );

    const resolveAndOpenTitle = useCallback(
      async (titleToSearch: string, matchedAnime?: Anime, preferHindi = false) => {
        const cleanTitle = cleanDisplayTitle(titleToSearch).replace(/\s*\[hindi\]\s*/gi, '').trim();
        if (!cleanTitle || isExplicitOrAdultContent(cleanTitle, matchedAnime)) return;

        cancelActiveLiveSearch();
        const displayBarValue = preferHindi ? `${cleanTitle} [Hindi]` : cleanTitle;
        setQuery(displayBarValue);
        setDebouncedQuery(cleanTitle);
        setSubmittedQuery(cleanTitle);
        saveRecentSearchQuery(cleanTitle);
        inputRef.current?.blur();

        const pickBestCandidate = (candidates: Anime[]): Anime | undefined => {
          const targetLower = cleanTitle.toLowerCase();
          return (
            candidates.find((item) => cleanDisplayTitle(item.title || '').toLowerCase() === targetLower) ||
            candidates.find((item) => cleanDisplayTitle(item.originalTitle || '').toLowerCase() === targetLower) ||
            candidates.find((item) => cleanDisplayTitle(item.title || '').toLowerCase().startsWith(targetLower)) ||
            candidates.find((item) => cleanDisplayTitle(item.title || '').toLowerCase().includes(targetLower)) ||
            candidates[0]
          );
        };

        if (matchedAnime) {
          handleSelectMovie(matchedAnime);
          return;
        }

        const localLower = cleanTitle.toLowerCase();
        const localCandidates = allPostedItems.filter((item) => {
          const t = cleanDisplayTitle(item.title || '').toLowerCase();
          const ot = cleanDisplayTitle(item.originalTitle || '').toLowerCase();
          return t === localLower || ot === localLower || t.startsWith(localLower) || t.includes(localLower);
        });
        if (localCandidates.length > 0) {
          const bestLocal = pickBestCandidate(localCandidates);
          if (bestLocal) {
            handleSelectMovie(bestLocal);
            return;
          }
        }

        setResolvingTitle(cleanTitle);
        const resolveAbort = new AbortController();
        const resolveTimeout = window.setTimeout(() => resolveAbort.abort(), 3200);
        try {
          const enabledSources = getEnabledMetadataSources();
          const raceWithTimeout = <T,>(p: Promise<T>, fallback: T, ms: number): Promise<T> =>
            new Promise((resolve) => {
              let done = false;
              const finish = (v: T) => {
                if (done) return;
                done = true;
                window.clearTimeout(t);
                resolve(v);
              };
              const t = window.setTimeout(() => finish(fallback), ms);
              p.then(finish, () => finish(fallback));
            });

          const [expandedHits, discoveredRes] = await Promise.all([
            raceWithTimeout(
              searchAndExpandTmdbMovies(cleanTitle, 1, resolveAbort.signal).catch(() => [] as Anime[]),
              [] as Anime[],
              3000
            ),
            raceWithTimeout(
              discoverContentMultiSource(cleanTitle, { enabledSources }).catch(() => [] as Anime[]),
              [] as Anime[],
              2400
            ),
          ]);
          const pool = [...(expandedHits || []), ...(discoveredRes || [])].filter((item) =>
            isPlayableSearchCandidate(item, blockedTmdbIds)
          );
          if (pool.length > 0) {
            setTmdbResults(pool);
            const bestRemote = pickBestCandidate(pool);
            if (bestRemote) {
              handleSelectMovie(bestRemote);
            }
          }
        } finally {
          window.clearTimeout(resolveTimeout);
          setResolvingTitle((cur) => (cur === cleanTitle ? null : cur));
        }
      },
      [allPostedItems, blockedTmdbIds, handleSelectMovie, cancelActiveLiveSearch]
    );

    const handleFormSubmit = (e: React.FormEvent) => {
      e.preventDefault();
      if (!trimmedQuery || isExplicitOrAdultContent(trimmedQuery)) return;
      setSubmittedQuery(trimmedQuery);
      if (trimmedQuery.length >= 2) {
        saveRecentSearchQuery(trimmedQuery);
        if (combinedResults.length > 0) {
          saveSearchedMoviesToHistory(combinedResults.slice(0, 6), trimmedQuery);
        }
      }
      inputRef.current?.blur();
    };

    const browseCategoryTiles = useMemo(() => {
      const pool = deduplicateAnimeList([...liveTrendingShowcase, ...allPostedItems]).filter(
        (item) => Boolean(item && item.id && (item.posterUrl || (item as any).poster_path || (item as any).poster_url))
      );
      const usedIds = new Set<string>();
      const pickArt = (matcher: (item: Anime) => boolean): Anime | undefined => {
        const matched = pool.find((item) => !usedIds.has(item.id) && matcher(item));
        const chosen = matched || pool.find((item) => !usedIds.has(item.id)) || pool[0];
        if (chosen) usedIds.add(chosen.id);
        return chosen;
      };

      const defs: Array<{
        id: string;
        label: string;
        query: string;
        gradient: string;
        match: (item: Anime) => boolean;
      }> = [
        {
          id: 'cat-bollywood',
          label: 'Bollywood',
          query: 'Bollywood',
          gradient: 'linear-gradient(135deg, #e11d74 0%, #9f1239 100%)',
          match: (a) =>
            String(a.category || '').toLowerCase().includes('bollywood') ||
            String(a.originalLanguage || '').toLowerCase() === 'hi',
        },
        {
          id: 'cat-hollywood',
          label: 'Hollywood',
          query: 'Hollywood',
          gradient: 'linear-gradient(135deg, #0d9488 0%, #065f46 100%)',
          match: (a) =>
            String(a.category || '').toLowerCase().includes('hollywood') ||
            String(a.originalLanguage || '').toLowerCase() === 'en',
        },
        {
          id: 'cat-anime',
          label: 'Anime',
          query: 'Anime',
          gradient: 'linear-gradient(135deg, #2563eb 0%, #1e3a8a 100%)',
          match: (a) => isAnimeMediaItem(a),
        },
        {
          id: 'cat-series',
          label: 'Web Series',
          query: 'Web Series',
          gradient: 'linear-gradient(135deg, #9333ea 0%, #581c87 100%)',
          match: (a) =>
            String(a.type || '').toLowerCase().includes('series') ||
            String(a.type || '').toLowerCase() === 'tv' ||
            Number(a.totalEpisodes || 0) > 1,
        },
        {
          id: 'cat-hindi',
          label: 'Hindi Dubbed',
          query: 'Hindi Dubbed',
          gradient: 'linear-gradient(135deg, #1d4ed8 0%, #1e293b 100%)',
          match: (a) => hasHindiAudioSupport(a),
        },
        {
          id: 'cat-korean',
          label: 'Korean Drama',
          query: 'Korean',
          gradient: 'linear-gradient(135deg, #a21caf 0%, #4c1d95 100%)',
          match: (a) =>
            String(a.category || '').toLowerCase().includes('korean') ||
            String(a.originalLanguage || '').toLowerCase() === 'ko',
        },
      ];

      return defs.map((d) => ({
        ...d,
        artworkItem: pickArt(d.match),
      }));
    }, [liveTrendingShowcase, allPostedItems]);

    const handleBrowseCategoryTap = useCallback(
      (catQuery: string) => {
        stopVoiceRecognition();
        cancelActiveLiveSearch();
        setResolvingTitle(null);
        setQuery(catQuery);
        startTransition(() => {
          setDebouncedQuery(catQuery);
          setSubmittedQuery(catQuery);
        });
        saveRecentSearchQuery(catQuery);
        inputRef.current?.blur();
      },
      [stopVoiceRecognition, cancelActiveLiveSearch]
    );

    const isShowingSubmittedResults =
      Boolean(submittedQuery) &&
      trimmedQuery !== '' &&
      submittedQuery.toLowerCase() === trimmedQuery.toLowerCase();

    return (
      <div className="pb-[calc(8.5rem+env(safe-area-inset-bottom,0px))] scroll-pb-[calc(6.5rem+env(safe-area-inset-bottom,0px))] px-3 sm:px-4 pt-3.5 sm:pt-4 w-full max-w-[100vw] overflow-x-clip md:max-w-2xl lg:max-w-5xl xl:max-w-7xl 2xl:max-w-[1600px] mx-auto space-y-5 select-none font-sans touch-pan-y">
        {/* 1. Crisp Search Title + iOS Glassmorphism Search Bar + Voice Search Mic */}
        <div className="space-y-3">
          <div className="flex items-center justify-between px-0.5">
            <h1 className="text-[24px] sm:text-[28px] font-extrabold tracking-tight text-white leading-none">
              Search
            </h1>
          </div>
          <form
            onSubmit={handleFormSubmit}
            className={`relative flex items-center w-full h-12 px-3.5 bg-[#1C1C1E]/90 backdrop-blur-[20px] rounded-[14px] border transition-[border-color] duration-150 shadow-[0_8px_24px_rgba(0,0,0,0.45)] ${
              isVoiceListening
                ? 'border-[#E50914]/80 ring-1 ring-[#E50914]/35'
                : 'border-white/14 focus-within:border-[#e50914]/65'
            }`}
          >
            <Search className="w-4.5 h-4.5 text-[#8E8E93] shrink-0 mr-2.5" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => {
                if (isVoiceListening) {
                  stopVoiceRecognition();
                }
                setQuery(e.target.value);
                if (submittedQuery) setSubmittedQuery('');
              }}
              placeholder="What do you want to watch?"
              className="w-full bg-transparent text-[15px] text-white placeholder-[#8E8E93] outline-none font-normal tracking-tight"
            />
            {(isSearching || resolvingTitle) && (
              <SmoothSpinner size="xs" tone="muted" className="mr-2" label="Searching" />
            )}
            {query && (
              <button
                type="button"
                onClick={() => {
                  stopVoiceRecognition();
                  cancelActiveLiveSearch();
                  setResolvingTitle(null);
                  setQuery('');
                  setDebouncedQuery('');
                  setSubmittedQuery('');
                  inputRef.current?.focus();
                }}
                aria-label={t('search.clear')}
                className="ios-spring-press touch-manipulation w-6 h-6 mr-1.5 flex items-center justify-center rounded-full bg-[#3A3A3C] text-[#EBEBF5] hover:text-white shrink-0 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
            <button
              type="button"
              onClick={handleToggleVoiceSearch}
              aria-label={isVoiceListening ? 'Stop voice search' : 'Voice search'}
              aria-pressed={isVoiceListening || isVoicePopupOpen}
              title={isVoiceListening ? 'Listening… Tap to stop' : 'Voice search (English / Hindi)'}
              className={`ios-spring-press touch-manipulation relative w-9 h-9 rounded-full flex items-center justify-center shrink-0 cursor-pointer border ${
                isVoiceListening || isVoicePopupOpen
                  ? 'bg-[#E50914] border-white/25 text-white'
                  : 'bg-white/[0.08] hover:bg-white/[0.14] border-white/12 text-white/90 hover:text-white'
              }`}
            >
              <Mic className="w-4 h-4 relative z-10" />
            </button>
          </form>
        </div>

        <SiriVoiceOrbModal
          isOpen={isVoicePopupOpen}
          isListening={isVoiceListening}
          transcript={voiceInterimText}
          voiceLang={voiceLang}
          onSwitchLang={handleSwitchVoiceLang}
          onConfirmOrToggle={handleConfirmOrToggleOrb}
          onCancel={stopVoiceRecognition}
        />

        {/* 2. Empty Search Input -> Browse Category Tiles + Numbered Trending Searches */}
        {trimmedQuery === '' && (
          <div className="space-y-6">
            {/* 2A. Vibrant 2-Column Browse Categories Grid with Angled Live Poster Art */}
            <section aria-label="Browse Categories" className="space-y-2.5">
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 sm:gap-3">
                {browseCategoryTiles.map((tile) => {
                  const art = tile.artworkItem;
                  const artMeta = art as any;
                  return (
                    <button
                      key={tile.id}
                      type="button"
                      onClick={() => handleBrowseCategoryTap(tile.query)}
                      style={{ background: tile.gradient }}
                      className="ios-spring-press group relative h-[96px] sm:h-[108px] rounded-[14px] overflow-hidden p-3.5 text-left border border-white/14 shadow-[0_10px_24px_-12px_rgba(0,0,0,0.85)] cursor-pointer touch-manipulation select-none"
                    >
                      <span className="relative z-10 block text-[15px] sm:text-[15.5px] font-extrabold tracking-tight text-white leading-[1.18] max-w-[64%] drop-shadow-[0_2px_8px_rgba(0,0,0,0.45)]">
                        {tile.label}
                      </span>
                      {art && (
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute -right-1.5 -bottom-2 w-[62px] sm:w-[68px] aspect-[2/3] rounded-[8px] overflow-hidden rotate-[22deg] shadow-[0_10px_22px_rgba(0,0,0,0.65)] ring-1 ring-white/22 bg-black/40 transition-transform duration-200 group-hover:scale-105"
                        >
                          <PosterArtwork
                            id={`cat-tile-${tile.id}-${art.id}`}
                            title={cleanDisplayTitle(art.title || tile.label)}
                            posterUrl={art.posterUrl || artMeta?.poster_url || artMeta?.poster}
                            posterPath={artMeta?.poster_path || artMeta?.posterPath}
                            size="w342"
                            loading="eager"
                            decoding="async"
                            compact
                            className="w-full h-full relative"
                            imgClassName="w-full h-full object-cover"
                          />
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </section>

            {/* 2B. Clean Numbered "Trending Searches" List */}
            <section aria-label="Trending Searches" className="space-y-2">
              <div className="flex items-center gap-2 px-1">
                <span className="w-1 h-4 rounded-full bg-amber-400 shrink-0" aria-hidden="true" />
                <h2 className="text-[15px] font-extrabold text-white tracking-tight whitespace-nowrap truncate">
                  Trending Searches
                </h2>
              </div>

              <div className="divide-y divide-white/[0.06] rounded-2xl bg-[#121318]/92 border border-white/[0.08] overflow-hidden cv-auto">
                {trendingSearchRows.map((row) => (
                  <button
                    key={row.key}
                    type="button"
                    onPointerDown={(e) => {
                      if (e.pointerType === 'mouse' && row.anime) prewarmAnimeCardOnTouch(row.anime);
                    }}
                    onClick={() => void resolveAndOpenTitle(row.title, row.anime)}
                    className="ios-spring-press w-full min-h-[48px] px-3.5 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-white/[0.05] active:bg-white/[0.09] cursor-pointer touch-manipulation"
                  >
                    <div className="pointer-events-none flex items-center gap-3.5 min-w-0 flex-1">
                      <span
                        className={`w-5 text-center text-[13px] font-bold tabular-nums shrink-0 ${
                          row.rank <= 3 ? 'text-[#E50914]' : 'text-neutral-400'
                        }`}
                      >
                        {row.rank}
                      </span>
                      <span className="text-[14.5px] font-medium text-white truncate">
                        {row.title}
                      </span>
                    </div>
                    <TrendingUp
                      aria-hidden="true"
                      className="pointer-events-none w-4 h-4 text-neutral-400 shrink-0"
                    />
                  </button>
                ))}
              </div>
            </section>
          </div>
        )}

        {/* 3. Live Typing -> Clean "Suggestions" List + Poster Thumbnails & Results */}
        {trimmedQuery !== '' && !isShowingSubmittedResults && (
          <div className="space-y-5">
            <section aria-label="Suggestions" className="space-y-2">
              <div className="flex items-center justify-between px-1">
                <h2 className="text-[13px] font-semibold text-neutral-400 tracking-tight">
                  Suggestions
                </h2>
                {isSearching && (
                  <span className="text-[11px] font-medium text-neutral-400">Updating…</span>
                )}
              </div>

              {isExplicitOrAdultContent(trimmedQuery) ? (
                <div className="py-10 px-4 rounded-2xl bg-[#121318]/70 border border-white/[0.08] text-center">
                  <p className="text-sm font-medium text-neutral-300">
                    No family-friendly suggestions found.
                  </p>
                </div>
              ) : liveSuggestions.length === 0 ? (
                isSearching ? (
                  <div className="divide-y divide-white/[0.06] rounded-2xl bg-[#121318]/70 border border-white/[0.08] overflow-hidden">
                    {Array.from({ length: 5 }).map((_, idx) => (
                      <div key={`sug-skel-${idx}`} className="h-12 px-3.5 flex items-center gap-3">
                        <div className="w-4 h-4 rounded-full skeleton-shimmer shrink-0" />
                        <div className="h-3.5 w-2/3 rounded-full skeleton-shimmer" />
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="divide-y divide-white/[0.06] rounded-2xl bg-[#121318]/70 border border-white/[0.08] overflow-hidden">
                    <button
                      type="button"
                      onClick={() => void resolveAndOpenTitle(trimmedQuery)}
                      className="ios-spring-press w-full min-h-[48px] px-3.5 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-white/[0.05] cursor-pointer touch-manipulation"
                    >
                      <div className="pointer-events-none flex items-center gap-3 min-w-0 flex-1">
                        <Search className="w-4 h-4 text-neutral-400 shrink-0" />
                        <span className="text-[14.5px] font-medium text-white truncate">
                          Search &ldquo;{trimmedQuery}&rdquo;
                        </span>
                      </div>
                      <ArrowUpLeft className="pointer-events-none w-4 h-4 text-neutral-500 shrink-0" />
                    </button>
                  </div>
                )
              ) : (
                <div className="divide-y divide-white/[0.06] rounded-2xl bg-[#121318]/70 border border-white/[0.08] overflow-hidden">
                  {liveSuggestions.map((sug) => {
                    const sugMeta = sug.anime as any;
                    return (
                      <button
                        key={sug.key}
                        type="button"
                        onPointerDown={(e) => {
                          if (e.pointerType === 'mouse' && sug.anime) prewarmAnimeCardOnTouch(sug.anime);
                        }}
                        onClick={() =>
                          void resolveAndOpenTitle(sug.searchQuery, sug.anime, sug.isHindiVariant)
                        }
                        className="ios-spring-press w-full min-h-[50px] px-3.5 py-2 flex items-center justify-between gap-3 text-left hover:bg-white/[0.05] active:bg-white/[0.09] cursor-pointer touch-manipulation"
                      >
                        <div className="pointer-events-none flex items-center gap-3 min-w-0 flex-1">
                          <Search className="w-4 h-4 text-neutral-400 shrink-0" />
                          <span className="text-[14.5px] font-medium text-white truncate">
                            {sug.label}
                          </span>
                        </div>
                        <div className="pointer-events-none flex items-center gap-2.5 shrink-0">
                          {sug.anime && (
                            <PosterArtwork
                              id={sug.anime.id}
                              title={cleanDisplayTitle(sug.anime.title || sug.label)}
                              posterUrl={sug.anime.posterUrl || sugMeta?.poster_url || sugMeta?.poster}
                              posterPath={sugMeta?.poster_path || sugMeta?.posterPath}
                              size="w342"
                              loading="eager"
                              decoding="async"
                              compact
                              className="w-7 h-10 rounded-md overflow-hidden relative bg-[#1C1C1E] border border-white/10 shrink-0"
                              imgClassName="w-full h-full object-cover"
                            />
                          )}
                          <ArrowUpLeft
                            aria-hidden="true"
                            className="w-4 h-4 text-neutral-500 shrink-0"
                          />
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Matching Results Poster Grid Preview (Tap any poster card to open Detail View) */}
            {!isExplicitOrAdultContent(trimmedQuery) && combinedResults.length > 0 && (
              <section aria-label="Search Results" className="space-y-3">
                <div className="flex items-center justify-between px-1">
                  <h2 className="text-[13px] font-semibold text-neutral-400 tracking-tight">
                    Results
                    <span className="ml-1.5 text-[11px] font-medium text-neutral-500 tabular-nums">
                      ({combinedResults.length})
                    </span>
                  </h2>
                </div>
                <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-5 xl:grid-cols-6 gap-x-2.5 gap-y-4 sm:gap-x-3.5 sm:gap-y-5 items-start tv-widescreen-grid">
                  {visibleResults.slice(0, 18).map((anime, idx) => (
                    <SearchResultCard
                      key={`live-poster-card-${anime.id}`}
                      anime={anime}
                      priority={idx < 12}
                      eager
                      onSelect={handleSelectMovie}
                    />
                  ))}
                </div>
              </section>
            )}
          </div>
        )}

        {/* 4. Submitted Search Results (After pressing Enter / Search on keyboard) */}
        {trimmedQuery !== '' && isShowingSubmittedResults && (
          <div className="space-y-3.5">
            <div className="flex items-center justify-between">
              <p className="text-[13px] font-semibold text-white/90 tracking-tight">
                Results for <span className="text-white font-bold">&ldquo;{trimmedQuery}&rdquo;</span>
                {combinedResults.length > 0 && (
                  <span className="ml-1.5 text-[11px] font-medium text-[#8E8E93] tabular-nums">
                    ({combinedResults.length})
                  </span>
                )}
              </p>
              <button
                type="button"
                onClick={() => setSubmittedQuery('')}
                className="text-[12px] font-medium text-neutral-400 hover:text-white cursor-pointer"
              >
                Suggestions
              </button>
            </div>

            {!isSearching && combinedResults.length === 0 ? (
              network.tier === 'offline' ? (
                <AdaptivePosterGridSkeleton
                  tier="offline"
                  onRetry={handleRetrySearch}
                  offlineTitle="You're offline"
                  offlineDescription="Reconnect to search across all movies, series, and anime."
                />
              ) : (
                <div className="anivora-adaptive-reveal text-center py-14 space-y-2 bg-[#1C1C1E]/60 rounded-2xl border border-white/10 p-6">
                  <p className="text-sm font-semibold text-white">{t('search.noResults')}</p>
                  <p className="text-xs text-[#8E8E93]">
                    {t('search.noResultsDesc')}
                  </p>
                </div>
              )
            ) : isSearching && combinedResults.length === 0 ? (
              <AdaptivePosterGridSkeleton
                count={12}
                columnsClass="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-5 xl:grid-cols-6 gap-3 sm:gap-4 tv-widescreen-grid"
                tier={network.tier}
                onRetry={handleRetrySearch}
                slowHint="Slow connection · Searching titles..."
              />
            ) : (
              <>
                <div className="space-y-4 sm:space-y-5">
                  {visibleResultChunks.map((chunk, chunkIdx) => (
                    <SearchResultGridChunk
                      key={`search-chunk-${deferredDebouncedQuery}-${chunkIdx}`}
                      items={chunk}
                      chunkIndex={chunkIdx}
                      onSelect={handleSelectMovie}
                    />
                  ))}
                </div>

                {hasMoreResults && (
                  <div ref={resultsSentinelRef} className="h-6 w-full" aria-hidden="true" />
                )}

                {!hasMoreResults && ytNextPageToken && (
                  <div ref={loadMoreSentinelRef} className="h-8 flex items-center justify-center">
                    {isLoadingMoreYt && (
                      <SmoothSpinner size="xs" tone="muted" label="Loading more results" />
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    );
  }
);

SearchView.displayName = 'SearchView';

const SearchResultCard: React.FC<{
  anime: Anime;
  priority?: boolean;
  eager?: boolean;
  onSelect: (anime: Anime) => void;
}> = React.memo(
  ({ anime, priority = true, eager = false, onSelect }) => {
    const displayTitle = useMemo(
      () => cleanDisplayTitle(anime.title || anime.id),
      [anime.title, anime.id]
    );
    const rawMeta = anime as any;
    const rawType = String(anime.type || '').trim().toLowerCase();
    const isAnime = useMemo(() => isAnimeMediaItem(anime), [anime]);
    const isTv =
      rawType === 'tv series' ||
      rawType === 'web series' ||
      rawType === 'series' ||
      rawType === 'anime' ||
      rawType === 'tv' ||
      String(anime.id || '').toLowerCase().startsWith('tmdb-tv-') ||
      Number(anime.totalEpisodes || 1) > 1;
    const hasHindi = useMemo(() => hasHindiAudioSupport(anime), [anime]);

    const handlePointerPrewarm = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        if (e.pointerType === 'mouse') {
          prewarmAnimeCardOnTouch(anime);
          prewarmTmdbCredits(displayTitle, inferIsMovieForCredits(anime), anime.tmdbId, {
            background: true,
          });
        }
      },
      [anime, displayTitle]
    );

    const handleMouseEnter = useCallback(() => {
      prewarmTmdbCredits(displayTitle, inferIsMovieForCredits(anime), anime.tmdbId, {
        background: true,
      });
    }, [anime, displayTitle]);

    const handleSelect = useCallback(() => {
      prewarmAnimeCardOnTouch(anime);
      prewarmTmdbCredits(displayTitle, inferIsMovieForCredits(anime), anime.tmdbId);
      onSelect(anime);
    }, [onSelect, anime, displayTitle]);

    const handleKeyDown = useCallback(
      (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(anime);
        }
      },
      [onSelect, anime]
    );

    const mediaBadgeLabel = isAnime ? 'Anime' : isTv ? 'Series' : 'Movie';
    const numericRating = Number(anime.rating || 0);
    const metaRightLabel = hasHindi ? 'Hindi / EN' : mediaBadgeLabel;

    return (
      <div
        role="button"
        tabIndex={0}
        translate="no"
        aria-label={displayTitle}
        onMouseEnter={handleMouseEnter}
        onPointerDown={handlePointerPrewarm}
        onClick={handleSelect}
        onKeyDown={handleKeyDown}
        onContextMenu={(e) => e.preventDefault()}
        className="notranslate cv-card ios-spring-press group relative z-0 cursor-pointer flex flex-col select-none touch-manipulation"
      >
        <div
          style={{ aspectRatio: '2 / 3' }}
          className="pointer-events-none relative w-full aspect-[2/3] shrink-0 rounded-[14px] overflow-hidden bg-[#14151a] border border-white/[0.11] group-hover:border-white/30 shadow-[0_10px_22px_-10px_rgba(0,0,0,0.8)]"
        >
          <PosterArtwork
            id={anime.id}
            title={displayTitle}
            posterUrl={anime.posterUrl || rawMeta.poster_url || rawMeta.poster}
            posterPath={rawMeta.poster_path || rawMeta.posterPath}
            bannerUrl={
              anime.bannerUrl ||
              rawMeta.backdropUrl ||
              rawMeta.backdrop_url ||
              rawMeta.backdrop_path
            }
            size="w342"
            loading={priority || eager ? 'eager' : 'lazy'}
            decoding="async"
            priority={priority}
            releaseYear={anime.releaseYear}
            mediaType={anime.type}
            className="absolute inset-0 w-full h-full"
            imgClassName="w-full h-full object-cover"
          />

          {numericRating > 0 && (
            <span
              aria-label={`Rated ${numericRating.toFixed(1)}`}
              className="pointer-events-none absolute top-1.5 right-1.5 z-10 inline-flex items-center gap-[3px] px-1.5 py-[3px] rounded-[7px] bg-black/78 border border-white/[0.12] text-[10px] sm:text-[10.5px] font-bold text-white leading-none tabular-nums shadow-[0_2px_8px_rgba(0,0,0,0.55)]"
            >
              <Star className="w-2.5 h-2.5 fill-amber-400 text-amber-400 shrink-0" strokeWidth={2} />
              <span>{numericRating.toFixed(1)}</span>
            </span>
          )}
        </div>

        <div className="pointer-events-none mt-1.5 px-0.5 flex flex-col gap-[2px] shrink-0">
          <h3 className="text-[12px] sm:text-[12.5px] font-semibold text-white leading-[16px] h-[16px] truncate tracking-[-0.015em]">
            {displayTitle}
          </h3>
          <div className="flex items-center justify-between gap-1.5 text-[10.5px] sm:text-[11px] font-medium text-neutral-400 tabular-nums leading-[14px] h-[14px]">
            <span className="truncate">{anime.releaseYear || mediaBadgeLabel}</span>
            {anime.releaseYear ? (
              <span className="shrink-0 font-medium text-neutral-400/90 truncate max-w-[58%]">
                {metaRightLabel}
              </span>
            ) : null}
          </div>
        </div>
      </div>
    );
  },
  (prev, next) =>
    prev.anime.id === next.anime.id &&
    prev.anime.posterUrl === next.anime.posterUrl &&
    (prev.anime as any).poster_url === (next.anime as any).poster_url &&
    (prev.anime as any).poster === (next.anime as any).poster &&
    (prev.anime as any).poster_path === (next.anime as any).poster_path &&
    prev.anime.bannerUrl === next.anime.bannerUrl &&
    prev.anime.title === next.anime.title &&
    prev.anime.rating === next.anime.rating &&
    prev.priority === next.priority &&
    prev.onSelect === next.onSelect
);
SearchResultCard.displayName = 'SearchResultCard';

interface SearchResultGridChunkProps {
  items: Anime[];
  chunkIndex: number;
  onSelect: (anime: Anime) => void;
}

const SearchResultGridChunk: React.FC<SearchResultGridChunkProps> = React.memo(
  ({ items, chunkIndex, onSelect }) => (
    <div
      className={`grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-5 xl:grid-cols-6 gap-x-2.5 gap-y-4 sm:gap-x-3.5 sm:gap-y-5 items-start tv-widescreen-grid ${
        chunkIndex >= 2 ? 'cv-grid-chunk' : ''
      }`}
    >
      {items.map((anime) => (
        <SearchResultCard
          key={`search-card-${anime.id}`}
          anime={anime}
          priority={chunkIndex === 0}
          eager={chunkIndex < 2}
          onSelect={onSelect}
        />
      ))}
    </div>
  )
);
SearchResultGridChunk.displayName = 'SearchResultGridChunk';
