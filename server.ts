import express from 'express';
import { createServer as createViteServer } from 'vite';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import http from 'http';
import https from 'https';
import dns from 'dns';
import net from 'net';
import { Transform, pipeline } from 'stream';
import {
  EXPANDED_DEAD_LIVE_STREAM_PATTERNS,
  FRESH_VERIFIED_LIVE_CHANNELS,
} from './src/data/verifiedLiveChannels.ts';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import cron from 'node-cron';
import axios from 'axios';
import { GoogleGenAI, Type } from '@google/genai';
import nodemailer from 'nodemailer';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import {
  VERIFIED_OWNER_UID,
  firebaseProjectConfig,
  initFirebaseAdminApp,
  getAdminAuth,
  getAdminDb,
  verifyMasterAdmin,
  verifyFirebaseBearerTokenDetailed,
  type VerifiedMasterRequest,
  isMasterAdminConfigured,
  hasAdminSdkCredentials,
  canUseAdminFirestore,
  isAdminFirestoreQuotaError,
  isAdminFirestoreQuotaPaused,
  markAdminFirestoreUnavailable,
  getMasterAdminUid,
  claimMasterAdmin,
  logBootSecurityState,
  getAdminMessaging,
} from './server/masterAdminSecurity.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

initFirebaseAdminApp();


const TMDB_API_KEY = process.env.TMDB_API_KEY || 'e3386125237ea06bb9362b9f70eb9297';
const TMDB_BASE_URL = 'https://api.themoviedb.org/3';

const GENRE_MAP: Record<number, string> = {
  28: 'Action',
  12: 'Adventure',
  16: 'Animation',
  35: 'Comedy',
  80: 'Crime',
  99: 'Documentary',
  18: 'Drama',
  10751: 'Family',
  14: 'Fantasy',
  36: 'History',
  27: 'Horror',
  10402: 'Music',
  9648: 'Mystery',
  10749: 'Romance',
  878: 'Sci-Fi',
  10770: 'TV Movie',
  53: 'Thriller',
  10752: 'War',
  37: 'Western',
};

async function fetchTMDBMovies(endpoint: string, params: any = {}) {
  if (!TMDB_API_KEY) throw new Error('TMDB_API_KEY is not set');
  
  const response = await axios.get(`${TMDB_BASE_URL}${endpoint}`, {
    params: {
      api_key: TMDB_API_KEY,
      language: 'en-US',
      ...params,
    },
  });
  return response.data;
}

async function getMovieTrailer(movieId: number) {
  try {
    const data = await fetchTMDBMovies(`/movie/${movieId}/videos`);
    const trailer = data.results.find((v: any) => v.type === 'Trailer' && v.site === 'YouTube' && v.official);
    return trailer ? `https://www.youtube.com/watch?v=${trailer.key}` : null;
  } catch (e) {
    return null;
  }
}

async function getMovieDetails(movieId: number) {
  try {
    return await fetchTMDBMovies(`/movie/${movieId}`);
  } catch (e) {
    return null;
  }
}

type TmdbMovieCategory = 'Hollywood Movies' | 'Bollywood Movies' | 'Anime';

function classifyTmdbEntryCategory(
  result: any,
  forcedCategory?: TmdbMovieCategory
): TmdbMovieCategory {
  if (forcedCategory) return forcedCategory;
  const lang = String(result?.original_language || '').toLowerCase();
  const genreIds: number[] = Array.isArray(result?.genre_ids) ? result.genre_ids : [];
  if (lang === 'ja' && genreIds.includes(16)) return 'Anime';
  if (lang === 'hi' || lang === 'ta' || lang === 'te' || lang === 'ml' || lang === 'pa') {
    return 'Bollywood Movies';
  }
  if (genreIds.includes(16) && lang !== 'en') return 'Anime';
  return 'Hollywood Movies';
}

function buildNormalizedTmdbMovieRecord(
  result: any,
  forcedCategory?: TmdbMovieCategory,
  isTrendingSource: boolean = false
) {
  const tmdbId = Number(result.id);
  const mediaType = result.media_type === 'tv' || (!result.title && Boolean(result.name)) ? 'tv' : 'movie';
  const title = result.title || result.name || result.original_title || result.original_name || `Title ${tmdbId}`;
  const originalTitle = result.original_title || result.original_name || title;
  const category = classifyTmdbEntryCategory(result, forcedCategory);
  const lang = String(result.original_language || (category === 'Bollywood Movies' ? 'hi' : category === 'Anime' ? 'ja' : 'en')).toLowerCase();

  const genreIds: number[] = Array.isArray(result.genre_ids) ? result.genre_ids : [];
  const mappedGenres = genreIds.map((id: number) => GENRE_MAP[id]).filter(Boolean);
  const categoryTags =
    category === 'Bollywood Movies'
      ? ['Bollywood', 'Hindi Cinema']
      : category === 'Hollywood Movies'
        ? ['Hollywood']
        : ['Anime'];
  const genres = Array.from(new Set([...categoryTags, ...mappedGenres])).slice(0, 5);

  const audioLanguages =
    category === 'Bollywood Movies'
      ? ['Hindi', 'English Sub']
      : category === 'Hollywood Movies'
        ? ['English', 'Hindi Dub']
        : ['Japanese', 'Hindi Dub', 'English Sub'];

  const releaseDateStr = result.release_date || result.first_air_date || '';
  const releaseYear = releaseDateStr ? Number(releaseDateStr.split('-')[0]) || 2025 : 2025;
  const rawVote = Number(result.vote_average) || 7.6;
  const normalizedRating = Number(Math.min(5, Math.max(3.6, rawVote / 2)).toFixed(1));
  const posterUrl = `https://image.tmdb.org/t/p/w500${result.poster_path}`;
  const bannerUrl = result.backdrop_path
    ? `https://image.tmdb.org/t/p/w1280${result.backdrop_path}`
    : posterUrl;

  const nowIso = new Date().toISOString();
  const movieId = `tmdb-${tmdbId}`;

  return {
    id: movieId,
    tmdbId,
    title,
    originalTitle,
    description: result.overview || `${title} — streaming in HD.`,
    posterUrl,
    poster_path: result.poster_path,
    bannerUrl,
    backdropUrl: bannerUrl,
    rating: normalizedRating,
    releaseYear,
    releaseDate: releaseDateStr,
    duration: mediaType === 'tv' ? 'Series' : '2h 05m',
    videoUrl: '',
    streamType: 'mp4' as const,
    trailerUrl: '',
    genres,
    audioLanguages,
    category,
    originalLanguage: lang,
    mediaType,
    isApproved: true,
    published: true,
    isTrending: isTrendingSource || Number(result.popularity || 0) > 60,
    isPopular: true,
    isAdminPost: false,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

let tmdbDiscoverCache: { data: any; ts: number } | null = null;
const TMDB_DISCOVER_TTL_MS = 15 * 60 * 1000;

async function fetchTmdbDiscoveryCatalog(forceRefresh: boolean = false) {
  if (!forceRefresh && tmdbDiscoverCache && Date.now() - tmdbDiscoverCache.ts < TMDB_DISCOVER_TTL_MS) {
    return tmdbDiscoverCache.data;
  }

  const today = new Date().toISOString().split('T')[0];

  const [
    trendingDayRes,
    trendingWeekRes,
    nowPlayingRes,
    popularP1Res,
    popularP2Res,
    hollywoodPopularP1Res,
    hollywoodPopularP2Res,
    hollywoodLatestRes,
    bollywoodPopularP1Res,
    bollywoodPopularP2Res,
    bollywoodRecentRes,
    southTeluguRes,
    southTamilRes,
    animeMoviesRes,
  ] = await Promise.allSettled([
    fetchTMDBMovies('/trending/movie/day', { page: 1 }),
    fetchTMDBMovies('/trending/movie/week', { page: 1 }),
    fetchTMDBMovies('/movie/now_playing', { page: 1 }),
    fetchTMDBMovies('/movie/popular', { page: 1 }),
    fetchTMDBMovies('/movie/popular', { page: 2 }),
    fetchTMDBMovies('/discover/movie', {
      with_original_language: 'en',
      without_genres: '16',
      sort_by: 'popularity.desc',
      'primary_release_date.gte': '2022-01-01',
      'primary_release_date.lte': today,
      'vote_count.gte': 120,
      page: 1,
    }),
    fetchTMDBMovies('/discover/movie', {
      with_original_language: 'en',
      without_genres: '16',
      sort_by: 'popularity.desc',
      'primary_release_date.gte': '2022-01-01',
      'primary_release_date.lte': today,
      'vote_count.gte': 120,
      page: 2,
    }),
    fetchTMDBMovies('/discover/movie', {
      with_original_language: 'en',
      without_genres: '16',
      sort_by: 'primary_release_date.desc',
      'primary_release_date.gte': '2024-01-01',
      'primary_release_date.lte': today,
      'vote_count.gte': 60,
      page: 1,
    }),
    fetchTMDBMovies('/discover/movie', {
      with_original_language: 'hi',
      region: 'IN',
      sort_by: 'popularity.desc',
      'primary_release_date.gte': '2020-01-01',
      'primary_release_date.lte': today,
      'vote_count.gte': 10,
      page: 1,
    }),
    fetchTMDBMovies('/discover/movie', {
      with_original_language: 'hi',
      region: 'IN',
      sort_by: 'popularity.desc',
      'primary_release_date.gte': '2020-01-01',
      'primary_release_date.lte': today,
      'vote_count.gte': 10,
      page: 2,
    }),
    fetchTMDBMovies('/discover/movie', {
      with_original_language: 'hi',
      region: 'IN',
      sort_by: 'primary_release_date.desc',
      'primary_release_date.gte': '2024-01-01',
      'primary_release_date.lte': today,
      'vote_count.gte': 5,
      page: 1,
    }),
    fetchTMDBMovies('/discover/movie', {
      with_original_language: 'te',
      region: 'IN',
      sort_by: 'popularity.desc',
      'primary_release_date.gte': '2022-01-01',
      'primary_release_date.lte': today,
      'vote_count.gte': 15,
      page: 1,
    }),
    fetchTMDBMovies('/discover/movie', {
      with_original_language: 'ta',
      region: 'IN',
      sort_by: 'popularity.desc',
      'primary_release_date.gte': '2022-01-01',
      'primary_release_date.lte': today,
      'vote_count.gte': 15,
      page: 1,
    }),
    fetchTMDBMovies('/discover/movie', {
      with_genres: '16',
      with_original_language: 'ja',
      sort_by: 'popularity.desc',
      'primary_release_date.gte': '2015-01-01',
      'primary_release_date.lte': today,
      'vote_count.gte': 25,
      page: 1,
    }),
  ]);

  const byTmdbId = new Map<number, any>();

  const ingestList = (
    settled: PromiseSettledResult<any>,
    forcedCategory?: TmdbMovieCategory,
    isTrendingSource: boolean = false,
    maxItems: number = 18
  ) => {
    if (settled.status !== 'fulfilled') return;
    const rows: any[] = Array.isArray(settled.value?.results) ? settled.value.results : [];
    let count = 0;
    for (const r of rows) {
      if (!r || r.media_type === 'person' || !r.poster_path || !r.id || r.adult === true) continue;
      const relDate = String(r.release_date || r.first_air_date || '').trim();
      const relYear = Number(relDate.slice(0, 4)) || 0;
      if (relDate && relDate > today && Number(r.vote_count || 0) < 10) continue;
      if (!isTrendingSource && relYear > 0 && relYear < 2014) continue;
      const tmdbId = Number(r.id);
      if (!Number.isFinite(tmdbId) || tmdbId <= 0) continue;
      if (byTmdbId.has(tmdbId)) {
        if (isTrendingSource) {
          byTmdbId.get(tmdbId).isTrending = true;
        }
        continue;
      }
      const normalized = buildNormalizedTmdbMovieRecord(r, forcedCategory, isTrendingSource);
      byTmdbId.set(tmdbId, normalized);
      count++;
      if (count >= maxItems) break;
    }
  };

  ingestList(trendingDayRes, undefined, true, 18);
  ingestList(trendingWeekRes, undefined, true, 18);
  ingestList(nowPlayingRes, undefined, true, 16);
  ingestList(popularP1Res, undefined, true, 18);
  ingestList(popularP2Res, undefined, false, 16);
  ingestList(hollywoodPopularP1Res, 'Hollywood Movies', true, 18);
  ingestList(hollywoodPopularP2Res, 'Hollywood Movies', false, 18);
  ingestList(hollywoodLatestRes, 'Hollywood Movies', true, 16);
  ingestList(bollywoodPopularP1Res, 'Bollywood Movies', true, 18);
  ingestList(bollywoodPopularP2Res, 'Bollywood Movies', false, 16);
  ingestList(bollywoodRecentRes, 'Bollywood Movies', true, 16);
  ingestList(southTeluguRes, 'Bollywood Movies', true, 14);
  ingestList(southTamilRes, 'Bollywood Movies', true, 14);
  ingestList(animeMoviesRes, 'Anime', true, 14);

  const allMovies = Array.from(byTmdbId.values());
  const hollywood = allMovies.filter((m) => m.category === 'Hollywood Movies');
  const bollywood = allMovies.filter((m) => m.category === 'Bollywood Movies');
  const anime = allMovies.filter((m) => m.category === 'Anime');
  const trending = allMovies.filter((m) => m.isTrending);

  const payload = {
    movies: allMovies,
    hollywood,
    bollywood,
    anime,
    trending,
    counts: {
      total: allMovies.length,
      hollywood: hollywood.length,
      bollywood: bollywood.length,
      anime: anime.length,
      trending: trending.length,
    },
    fetchedAt: new Date().toISOString(),
  };

  if (allMovies.length > 0) {
    tmdbDiscoverCache = { data: payload, ts: Date.now() };
  }
  return payload;
}

async function syncMovies(trigger: 'manual' | 'automatic' = 'automatic') {
  console.log(`[Sync] Starting ${trigger} TMDB discovery & movie sync...`);
  const syncId = `sync-${Date.now()}`;
  const canUseAdminDb = canUseAdminFirestore();

  let moviesFound = 0;
  let moviesImported = 0;

  try {
    const discovered = await fetchTmdbDiscoveryCatalog(true);
    const allResults: any[] = discovered.movies || [];
    moviesFound = allResults.length;

    let serverPersisted = false;

    if (canUseAdminDb) {
      try {
        const adminDb = getAdminDb();
        const historyRef = adminDb.collection('sync_history').doc(syncId);

        for (const item of allResults) {
          const movieId = item.id;
          const movieDocRef = adminDb.collection('movies').doc(movieId);
          const animeDocRef = adminDb.collection('anime').doc(movieId);
          const [existingMovieSnap, existingAnimeSnap] = await Promise.all([
            movieDocRef.get(),
            animeDocRef.get(),
          ]);
          const alreadyExists = existingMovieSnap.exists || existingAnimeSnap.exists;

          // Zero-Overwrite Guarantee: NEVER overwrite existing Admin/user catalog entries or stream URLs
          if (alreadyExists) {
            continue;
          }

          let duration = item.duration;
          let trailerUrl = item.trailerUrl || '';
          if (item.mediaType === 'movie') {
            const [details, trailer] = await Promise.all([
              getMovieDetails(item.tmdbId).catch(() => null),
              getMovieTrailer(item.tmdbId).catch(() => null),
            ]);
            if (details?.runtime) {
              duration = `${Math.floor(details.runtime / 60)}h ${details.runtime % 60}m`;
            }
            if (trailer) trailerUrl = trailer;
          }

          const movieData = {
            ...item,
            duration,
            trailerUrl,
            updatedAt: new Date().toISOString(),
          };
          delete movieData.mediaType;

          await movieDocRef.set(movieData, { merge: true });
          await animeDocRef.set(
            {
              id: movieId,
              tmdbId: item.tmdbId,
              videoUrl: movieData.videoUrl,
              streamType: 'embed',
              title: movieData.title,
              originalTitle: movieData.originalTitle,
              description: movieData.description,
              posterUrl: movieData.posterUrl,
              bannerUrl: movieData.bannerUrl,
              rating: movieData.rating,
              releaseYear: movieData.releaseYear,
              genres: movieData.genres,
              category: movieData.category,
              originalLanguage: movieData.originalLanguage,
              totalSeasons: 1,
              totalEpisodes: 1,
              audioLanguages: movieData.audioLanguages,
              type: item.mediaType === 'tv' ? 'TV Series' : 'Movie',
              status: 'Completed',
              isPopular: movieData.isPopular,
              isTrending: movieData.isTrending,
              published: true,
              createdAt: movieData.createdAt,
              updatedAt: movieData.updatedAt,
              tagline: `${movieData.category} • ${duration}`,
            },
            { merge: true }
          );

          moviesImported++;
        }

        await historyRef.set({
          id: syncId,
          timestamp: new Date().toISOString(),
          moviesFound,
          moviesImported,
          status: 'success',
          trigger,
        });
        serverPersisted = true;
      } catch (adminWriteErr) {
        markAdminFirestoreUnavailable(adminWriteErr);
        console.info('[Sync] Delegating Firestore persistence to authenticated client session.');
      }
    }

    console.log(`[Sync] Ready. Found ${moviesFound} TMDB movies (serverPersisted=${serverPersisted}, imported=${moviesImported}).`);
    return {
      moviesFound,
      moviesImported: serverPersisted ? moviesImported : moviesFound,
      serverPersisted,
      syncedMovies: allResults.map(({ mediaType: _mt, ...rest }) => rest),
      counts: discovered.counts,
    };
  } catch (error: any) {
    console.error('[Sync] TMDB fetch error:', error?.message || String(error));
    if (canUseAdminFirestore()) {
      try {
        await getAdminDb().collection('sync_history').doc(syncId).set({
          id: syncId,
          timestamp: new Date().toISOString(),
          moviesFound,
          moviesImported,
          status: 'error',
          error: error.message,
          trigger,
        });
      } catch (err) {
        markAdminFirestoreUnavailable(err);
      }
    }
    throw error;
  }
}

// Configure Nodemailer transporter (Safely uses jsonTransport when SMTP password is not set)
const hasCustomSmtp = Boolean(process.env.EMAIL_PASS && process.env.EMAIL_USER);
const transporter = nodemailer.createTransport(
  hasCustomSmtp
    ? {
        service: process.env.EMAIL_SERVICE || 'gmail',
        auth: {
          user: process.env.EMAIL_USER,
          pass: process.env.EMAIL_PASS,
        },
      }
    : {
        jsonTransport: true,
      }
);

async function startServer() {
  const app = express();
  app.use((req, res, next) => {
    req.on('error', () => {});
    res.on('error', () => {});
    req.socket?.on('error', () => {});
    next();
  });
  // Allow the Android APK (Capacitor origin) to call the backend API.
  app.use('/api', (req, res, next) => {
    const origin = String(req.headers.origin || '');
    if (origin === 'https://localhost' || origin === 'capacitor://localhost') {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        String(req.headers['access-control-request-headers'] || 'Content-Type, Authorization')
      );
      if (req.method === 'OPTIONS') return res.sendStatus(204);
    }
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  // Block direct access to sensitive config / security lock files
  app.use((req, res, next) => {
    const p = req.path.toLowerCase();
    if (
      p.includes('.anivora-') ||
      p.includes('service-account') ||
      p === '/firestore.rules' ||
      p === '/storage.rules' ||
      p === '/firebase-blueprint.json' ||
      p.startsWith('/server/')
    ) {
      return res.status(403).json({ success: false, error: 'Forbidden' });
    }
    next();
  });

  // Master Admin Security & One-Time Owner Verification Endpoints
  app.get('/api/admin/setup/status', (_req, res) => {
    res.json({
      success: true,
      setupComplete: isMasterAdminConfigured(),
      hasAdminCredentials: hasAdminSdkCredentials(),
    });
  });

  app.post('/api/admin/setup/claim-master', async (req, res) => {
    const authHeader = req.headers.authorization;
    const idToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required. Sign in with Firebase Auth first.',
      });
    }

    const result = await claimMasterAdmin({
      idToken,
      targetUid: typeof req.body?.uid === 'string' ? req.body.uid : '',
      setupToken: typeof req.body?.setupToken === 'string' ? req.body.setupToken : undefined,
      serviceAccountJsonRaw:
        typeof req.body?.serviceAccountJson === 'string' ? req.body.serviceAccountJson : undefined,
    });

    if (!result.ok) {
      return res.status(result.status).json({ success: false, error: result.error });
    }

    return res.json({
      success: true,
      uid: result.uid,
      role: 'master_admin',
      message: 'Master Admin verified, custom claims granted, and lock sealed.',
    });
  });

  app.get('/api/admin/verify', verifyMasterAdmin, (req: VerifiedMasterRequest, res) => {
    res.json({
      success: true,
      authorized: true,
      uid: req.masterAdmin?.uid,
      email: req.masterAdmin?.email,
      role: 'master_admin',
    });
  });

  app.get('/api/admin/audit-logs', verifyMasterAdmin, async (_req, res) => {
    if (!canUseAdminFirestore()) {
      return res.json({ success: true, logs: [] });
    }
    try {
      const snap = await getAdminDb()
        .collection('admin_audit_logs')
        .orderBy('timestamp', 'desc')
        .limit(25)
        .get();
      res.json({ success: true, logs: snap.docs.map((d) => d.data()) });
    } catch (err) {
      markAdminFirestoreUnavailable(err);
      res.json({ success: true, logs: [] });
    }
  });

  // =========================================================================
  // PUSH BROADCAST QUEUE & FCM DISPATCH (taniyaop29@gmail.com ONLY writes)
  // =========================================================================
  const BROADCAST_STORE_PATH = path.resolve(__dirname, '.anivora-broadcasts.json');
  const BROADCAST_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
  const MAX_STORED_BROADCASTS = 50;

  interface ServerBroadcastRecord {
    id: string;
    broadcastId: string;
    title: string;
    message: string;
    tone: 'crimson' | 'emerald' | 'amber' | 'sky';
    ctaLabel: string;
    ctaUrl: string;
    actionUrl: string;
    createdAtMs: number;
    createdAt: string;
    sender: string;
  }

  interface ServerBroadcastState {
    hiddenAtMs: number;
    broadcasts: ServerBroadcastRecord[];
  }

  const normalizeBroadcastLinkServer = (raw?: unknown): string => {
    const trimmed = String(raw || '').trim().slice(0, 500);
    if (!trimmed) return '';
    if (/^tg:\/\//i.test(trimmed) || /^https?:\/\//i.test(trimmed)) return trimmed;
    if (/^@[a-zA-Z0-9_]{3,}$/.test(trimmed)) return `https://t.me/${trimmed.slice(1)}`;
    if (/^(?:www\.)?(?:t\.me|telegram\.me|telegram\.dog)\//i.test(trimmed)) {
      return `https://${trimmed.replace(/^www\./i, '')}`;
    }
    return '';
  };

  const loadBroadcastState = (): ServerBroadcastState => {
    const cutoff = Date.now() - BROADCAST_RETENTION_MS;
    try {
      if (fs.existsSync(BROADCAST_STORE_PATH)) {
        const parsed = JSON.parse(fs.readFileSync(BROADCAST_STORE_PATH, 'utf-8'));
        const list = Array.isArray(parsed?.broadcasts) ? parsed.broadcasts : [];
        return {
          hiddenAtMs: Number(parsed?.hiddenAtMs) || 0,
          broadcasts: list
            .filter(
              (b: any) =>
                b &&
                typeof b.id === 'string' &&
                typeof b.message === 'string' &&
                Number(b.createdAtMs) > cutoff
            )
            .slice(0, MAX_STORED_BROADCASTS),
        };
      }
    } catch {
      // fall through to clean empty state
    }
    return { hiddenAtMs: 0, broadcasts: [] };
  };

  let broadcastQueueState: ServerBroadcastState = loadBroadcastState();

  const persistBroadcastState = () => {
    const cutoff = Date.now() - BROADCAST_RETENTION_MS;
    broadcastQueueState.broadcasts = broadcastQueueState.broadcasts
      .filter((b) => b.createdAtMs > cutoff)
      .slice(0, MAX_STORED_BROADCASTS);
    try {
      fs.writeFileSync(BROADCAST_STORE_PATH, JSON.stringify(broadcastQueueState, null, 2), 'utf-8');
    } catch {
      // non-fatal disk persistence warning
    }
  };

  app.get('/api/broadcasts/recent', (_req, res) => {
    const cutoff = Date.now() - BROADCAST_RETENTION_MS;
    const broadcasts = broadcastQueueState.broadcasts.filter((b) => b.createdAtMs > cutoff);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      success: true,
      hiddenAtMs: broadcastQueueState.hiddenAtMs || 0,
      broadcasts,
    });
  });

  app.post('/api/admin/broadcasts/hide', verifyMasterAdmin, (_req: VerifiedMasterRequest, res) => {
    broadcastQueueState.hiddenAtMs = Date.now();
    persistBroadcastState();
    res.json({ success: true, hiddenAtMs: broadcastQueueState.hiddenAtMs });
  });

  app.post('/api/admin/broadcasts', verifyMasterAdmin, async (req: VerifiedMasterRequest, res) => {
    const cleanMessage = String(req.body?.message || '').trim().slice(0, 280);
    if (!cleanMessage) {
      return res.status(400).json({ success: false, error: 'Broadcast message is required.' });
    }
    const cleanTitle = String(req.body?.title || 'AniVora').trim().slice(0, 80) || 'AniVora';
    const rawTone = String(req.body?.tone || 'crimson').trim().toLowerCase();
    const tone: ServerBroadcastRecord['tone'] =
      rawTone === 'emerald' || rawTone === 'amber' || rawTone === 'sky' ? rawTone : 'crimson';
    const linkUrl = normalizeBroadcastLinkServer(req.body?.ctaUrl || req.body?.actionUrl || req.body?.url);
    const createdAtMs =
      typeof req.body?.createdAtMs === 'number' && req.body.createdAtMs > 0
        ? req.body.createdAtMs
        : Date.now();
    const broadcastId =
      String(req.body?.broadcastId || req.body?.id || '').trim().slice(0, 128) ||
      `bc_${createdAtMs}_${crypto.randomBytes(3).toString('hex')}`;
    const ctaLabel = linkUrl ? String(req.body?.ctaLabel || 'Open').trim().slice(0, 40) || 'Open' : '';

    const record: ServerBroadcastRecord = {
      id: broadcastId,
      broadcastId,
      title: cleanTitle,
      message: cleanMessage,
      tone,
      ctaLabel,
      ctaUrl: linkUrl,
      actionUrl: linkUrl || '/',
      createdAtMs,
      createdAt: new Date(createdAtMs).toISOString(),
      sender: 'Admin',
    };

    broadcastQueueState.broadcasts = [
      record,
      ...broadcastQueueState.broadcasts.filter((item) => item.broadcastId !== broadcastId),
    ].slice(0, MAX_STORED_BROADCASTS);
    persistBroadcastState();

    let fcmSentCount = 0;
    let topicSent = false;

    if (hasAdminSdkCredentials()) {
      try {
        const messaging = getAdminMessaging();
        const fcmData: Record<string, string> = {
          broadcastId,
          id: broadcastId,
          topic: 'anivora_broadcasts',
          title: cleanTitle,
          message: cleanMessage,
          body: cleanMessage,
          url: linkUrl || '/',
          actionUrl: linkUrl || '/',
          clickAction: linkUrl || '/',
          createdAtMs: String(createdAtMs),
          textOnly: 'true',
        };
        try {
          await messaging.send({
            topic: 'anivora_broadcasts',
            notification: {
              title: cleanTitle,
              body: cleanMessage,
            },
            data: fcmData,
            ...(linkUrl && /^https?:\/\//i.test(linkUrl)
              ? { webpush: { fcmOptions: { link: linkUrl } } }
              : {}),
          });
          topicSent = true;
        } catch {
          // Topic dispatch optional
        }

        if (canUseAdminFirestore()) {
          try {
            const usersSnap = await getAdminDb()
              .collection('users')
              .where('pushEnabled', '==', true)
              .limit(450)
              .get();
            const tokens = Array.from(
              new Set(
                usersSnap.docs
                  .map((d) => String(d.data()?.fcmToken || '').trim())
                  .filter((tok) => tok.length > 20)
              )
            );
            if (tokens.length > 0) {
              const batchRes = await messaging.sendEachForMulticast({
                tokens,
                notification: {
                  title: cleanTitle,
                  body: cleanMessage,
                },
                data: fcmData,
                ...(linkUrl && /^https?:\/\//i.test(linkUrl)
                  ? { webpush: { fcmOptions: { link: linkUrl } } }
                  : {}),
              });
              fcmSentCount = batchRes.successCount;
            }
          } catch {
            // Non-blocking token multicast fallback
          }
        }
      } catch {
        // Non-blocking messaging fallback
      }
    }

    res.json({
      success: true,
      broadcast: record,
      topicSent,
      fcmSentCount,
    });
  });


  // =========================================================================
  // SECURE OTP & PASSWORD RESET ENGINE (Zero hardcoded OTP, zero debugOtp)
  // =========================================================================
  const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
  const RESET_TOKEN_TTL_MS = 10 * 60 * 1000; // 10 minutes
  const OTP_RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds
  const MAX_OTP_ATTEMPTS = 5;
  const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
  const MAX_SEND_OTP_PER_WINDOW = 5;
  const MAX_VERIFY_OTP_PER_WINDOW = 15;

  interface StoredOtpRecord {
    email: string;
    salt: string;
    otpHash: string;
    expiresAt: number;
    attempts: number;
    lastSentAt: number;
  }

  interface StoredResetTokenRecord {
    email: string;
    tokenHash: string;
    expiresAt: number;
    used: boolean;
  }

  const otpStore = new Map<string, StoredOtpRecord>();
  const resetTokenStore = new Map<string, StoredResetTokenRecord>();
  const otpRateLimitBuckets = new Map<string, number[]>();

  const getClientIp = (req: express.Request): string => {
    const fwd = req.headers['x-forwarded-for'];
    if (typeof fwd === 'string' && fwd.trim()) {
      return fwd.split(',')[0].trim();
    }
    return req.ip || req.socket?.remoteAddress || 'unknown';
  };

  const checkRateLimit = (bucketKey: string, maxRequests: number, windowMs: number): { allowed: boolean; retryAfterSec: number } => {
    const now = Date.now();
    const existing = (otpRateLimitBuckets.get(bucketKey) || []).filter((ts) => now - ts < windowMs);
    if (existing.length >= maxRequests) {
      const oldest = existing[0] || now;
      const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
      otpRateLimitBuckets.set(bucketKey, existing);
      return { allowed: false, retryAfterSec };
    }
    existing.push(now);
    otpRateLimitBuckets.set(bucketKey, existing);
    return { allowed: true, retryAfterSec: 0 };
  };

  const hashOtpValue = (salt: string, otp: string): string =>
    crypto.createHash('sha256').update(`${salt}:${otp}`).digest('hex');

  const hashResetToken = (token: string): string =>
    crypto.createHash('sha256').update(`anivora-reset:${token}`).digest('hex');

  const timingSafeHexEquals = (a: string, b: string): boolean => {
    if (!a || !b || a.length !== b.length) return false;
    try {
      return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
    } catch {
      return false;
    }
  };

  // 1. Send Production Email OTP Endpoint (crypto-random, salted hash, rate-limited, zero debugOtp)
  app.post('/api/auth/send-otp', async (req, res) => {
    const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!rawEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail) || rawEmail.length > 254) {
      return res.status(400).json({ success: false, error: 'Valid email address is required.' });
    }

    const clientIp = getClientIp(req);
    const ipLimit = checkRateLimit(`send-otp:ip:${clientIp}`, MAX_SEND_OTP_PER_WINDOW, RATE_LIMIT_WINDOW_MS);
    if (!ipLimit.allowed) {
      return res.status(429).json({
        success: false,
        error: `Too many OTP requests. Please wait ${ipLimit.retryAfterSec} seconds before retrying.`,
        retryAfterSeconds: ipLimit.retryAfterSec,
      });
    }

    const emailLimit = checkRateLimit(`send-otp:email:${rawEmail}`, MAX_SEND_OTP_PER_WINDOW, RATE_LIMIT_WINDOW_MS);
    if (!emailLimit.allowed) {
      return res.status(429).json({
        success: false,
        error: `Too many reset requests for this email. Please wait ${emailLimit.retryAfterSec} seconds.`,
        retryAfterSeconds: emailLimit.retryAfterSec,
      });
    }

    const existingRecord = otpStore.get(rawEmail);
    if (existingRecord && Date.now() - existingRecord.lastSentAt < OTP_RESEND_COOLDOWN_MS) {
      const waitSec = Math.max(1, Math.ceil((OTP_RESEND_COOLDOWN_MS - (Date.now() - existingRecord.lastSentAt)) / 1000));
      return res.status(429).json({
        success: false,
        error: `Please wait ${waitSec} seconds before requesting a new verification code.`,
        retryAfterSeconds: waitSec,
      });
    }

    // Require both real SMTP transport and Admin SDK credentials for server-side OTP reset;
    // otherwise signal client to use Firebase's official sendPasswordResetEmail flow.
    if (!hasCustomSmtp || !hasAdminSdkCredentials()) {
      return res.status(503).json({
        success: false,
        useFirebaseReset: true,
        error: 'Custom SMTP OTP delivery is not configured. Using Firebase password reset email.',
      });
    }

    // Block unauthenticated OTP reset for the verified Master Admin account
    try {
      const userRecord = await getAdminAuth().getUserByEmail(rawEmail);
      if (userRecord.uid === VERIFIED_OWNER_UID) {
        return res.status(403).json({
          success: false,
          error: 'Password reset via OTP is disabled for the Master Admin account.',
        });
      }
    } catch {
      // Do not enumerate whether an email exists; continue cleanly or let SMTP fail safely
    }

    const otpCode = crypto.randomInt(100000, 1000000).toString();
    const salt = crypto.randomBytes(16).toString('hex');
    const otpHash = hashOtpValue(salt, otpCode);
    const now = Date.now();
    const expiresAt = now + OTP_TTL_MS;

    const mailOptions = {
      from: process.env.SMTP_FROM || '"AniVora Security" <security@anivora.stream>',
      to: rawEmail,
      subject: 'AniVora Password Reset Verification Code',
      html: `
        <div style="background-color: #0c0c0e; color: #ffffff; padding: 32px; font-family: -apple-system, BlinkMacSystemFont, sans-serif; border-radius: 20px; max-width: 500px; margin: auto; border: 1px solid #27272a;">
          <div style="text-align: center; margin-bottom: 24px;">
            <h2 style="color: #ff2b4e; margin: 0; font-size: 26px; font-weight: 900;">AniVora</h2>
            <p style="color: #a1a1aa; font-size: 13px; margin-top: 4px;">Account Security Verification</p>
          </div>
          <div style="background-color: #18181b; padding: 24px; border-radius: 16px; border: 1px solid #27272a; text-align: center;">
            <p style="font-size: 14px; color: #d4d4d8; margin-top: 0;">You requested a password reset for your AniVora account.</p>
            <p style="font-size: 13px; color: #a1a1aa;">Your one-time 6-digit verification code is:</p>
            <div style="margin: 20px 0; padding: 16px; background-color: #121214; border: 2px dashed #ff2b4e; border-radius: 12px; display: inline-block;">
              <span style="font-size: 32px; font-weight: 900; letter-spacing: 6px; color: #ff2b4e; font-family: monospace;">${otpCode}</span>
            </div>
            <p style="font-size: 11px; color: #71717a; margin-bottom: 0;">This code expires in 10 minutes. Never share this code with anyone.</p>
          </div>
        </div>
      `,
    };

    try {
      await transporter.sendMail(mailOptions);
    } catch {
      return res.status(503).json({
        success: false,
        useFirebaseReset: true,
        error: 'Unable to dispatch OTP email via SMTP. Falling back to Firebase password reset.',
      });
    }

    // Store ONLY the salted hash, never plaintext OTP
    otpStore.set(rawEmail, {
      email: rawEmail,
      salt,
      otpHash,
      expiresAt,
      attempts: 0,
      lastSentAt: now,
    });

    if (canUseAdminFirestore()) {
      try {
        await getAdminDb().collection('password_resets').doc(rawEmail).set({
          email: rawEmail,
          salt,
          otpHash,
          expiresAt,
          attempts: 0,
          verified: false,
          lastSentAt: now,
          createdAt: new Date(now).toISOString(),
        });
      } catch (err) {
        markAdminFirestoreUnavailable(err);
      }
    }

    return res.json({
      success: true,
      message: 'Verification OTP dispatched to your email inbox.',
      expiresInSeconds: Math.floor(OTP_TTL_MS / 1000),
    });
  });

  // 2. Verify Production Email OTP Endpoint (strict salted hash + timingSafeEqual + attempt limit)
  app.post('/api/auth/verify-otp', async (req, res) => {
    const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const cleanOtp = typeof req.body?.otp === 'string' ? req.body.otp.trim() : '';

    if (!rawEmail || !/^\d{6}$/.test(cleanOtp)) {
      return res.status(400).json({ success: false, error: 'Valid email and 6-digit OTP are required.' });
    }

    const clientIp = getClientIp(req);
    const verifyLimit = checkRateLimit(`verify-otp:ip:${clientIp}`, MAX_VERIFY_OTP_PER_WINDOW, RATE_LIMIT_WINDOW_MS);
    if (!verifyLimit.allowed) {
      return res.status(429).json({
        success: false,
        error: `Too many verification attempts. Please wait ${verifyLimit.retryAfterSec} seconds.`,
      });
    }

    let record = otpStore.get(rawEmail) || null;
    if (!record && canUseAdminFirestore()) {
      try {
        const docSnap = await getAdminDb().collection('password_resets').doc(rawEmail).get();
        if (docSnap.exists) {
          const data = docSnap.data() || {};
          if (typeof data.salt === 'string' && typeof data.otpHash === 'string' && typeof data.expiresAt === 'number') {
            record = {
              email: rawEmail,
              salt: data.salt,
              otpHash: data.otpHash,
              expiresAt: data.expiresAt,
              attempts: Number(data.attempts || 0),
              lastSentAt: Number(data.lastSentAt || 0),
            };
          }
        }
      } catch (err) {
        markAdminFirestoreUnavailable(err);
      }
    }

    if (!record) {
      return res.status(400).json({ success: false, error: 'Invalid or expired verification code.' });
    }

    if (Date.now() > record.expiresAt) {
      otpStore.delete(rawEmail);
      return res.status(400).json({ success: false, error: 'Verification code has expired. Please request a new code.' });
    }

    if (record.attempts >= MAX_OTP_ATTEMPTS) {
      otpStore.delete(rawEmail);
      return res.status(429).json({
        success: false,
        error: 'Too many incorrect attempts. Please request a new verification code.',
      });
    }

    const submittedHash = hashOtpValue(record.salt, cleanOtp);
    const isMatch = timingSafeHexEquals(submittedHash, record.otpHash);

    if (!isMatch) {
      record.attempts += 1;
      if (record.attempts >= MAX_OTP_ATTEMPTS) {
        otpStore.delete(rawEmail);
      } else {
        otpStore.set(rawEmail, record);
      }
      if (canUseAdminFirestore()) {
        try {
          await getAdminDb().collection('password_resets').doc(rawEmail).set(
            { attempts: record.attempts },
            { merge: true }
          );
        } catch (err) {
          markAdminFirestoreUnavailable(err);
        }
      }
      return res.status(400).json({ success: false, error: 'Invalid verification code.' });
    }

    // OTP verified! Burn the OTP immediately and mint a single-use cryptographic reset token
    otpStore.delete(rawEmail);
    const resetToken = crypto.randomBytes(32).toString('hex');
    const resetTokenHash = hashResetToken(resetToken);
    const resetExpiresAt = Date.now() + RESET_TOKEN_TTL_MS;

    resetTokenStore.set(rawEmail, {
      email: rawEmail,
      tokenHash: resetTokenHash,
      expiresAt: resetExpiresAt,
      used: false,
    });

    if (canUseAdminFirestore()) {
      try {
        await getAdminDb().collection('password_resets').doc(rawEmail).set(
          {
            otpHash: null,
            salt: null,
            verified: true,
            resetTokenHash,
            resetExpiresAt,
            resetUsed: false,
          },
          { merge: true }
        );
      } catch (err) {
        markAdminFirestoreUnavailable(err);
      }
    }

    return res.json({
      success: true,
      message: 'OTP verified successfully.',
      resetToken,
    });
  });

  // 3. Secure Password Update Endpoint (requires verified Firebase Bearer ID token OR single-use verified resetToken)
  app.post('/api/auth/update-password', async (req, res) => {
    const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
    const resetToken = typeof req.body?.resetToken === 'string' ? req.body.resetToken.trim() : '';

    if (!rawEmail || !newPassword) {
      return res.status(400).json({ success: false, error: 'Email and new password are required.' });
    }
    if (newPassword.length < 6 || newPassword.length > 128) {
      return res.status(400).json({ success: false, error: 'Password must be between 6 and 128 characters.' });
    }

    let authorized = false;
    let verifiedByBearerUid: string | null = null;

    // Authorization Path A: Verified Firebase Bearer ID token belonging to the exact target user
    const authHeader = req.headers.authorization;
    if (authHeader && /^Bearer\s+/i.test(authHeader.trim())) {
      const tokenResult = await verifyFirebaseBearerTokenDetailed(authHeader);
      if (tokenResult.decoded && tokenResult.decoded.email?.toLowerCase() === rawEmail) {
        authorized = true;
        verifiedByBearerUid = tokenResult.decoded.uid;
      }
    }

    // Authorization Path B: Single-use server-minted resetToken from /api/auth/verify-otp
    if (!authorized && resetToken) {
      let tokenRecord = resetTokenStore.get(rawEmail) || null;
      if (!tokenRecord && canUseAdminFirestore()) {
        try {
          const snap = await getAdminDb().collection('password_resets').doc(rawEmail).get();
          if (snap.exists) {
            const data = snap.data() || {};
            if (typeof data.resetTokenHash === 'string' && typeof data.resetExpiresAt === 'number') {
              tokenRecord = {
                email: rawEmail,
                tokenHash: data.resetTokenHash,
                expiresAt: data.resetExpiresAt,
                used: Boolean(data.resetUsed),
              };
            }
          }
        } catch (err) {
          markAdminFirestoreUnavailable(err);
        }
      }

      if (
        tokenRecord &&
        !tokenRecord.used &&
        Date.now() <= tokenRecord.expiresAt &&
        timingSafeHexEquals(hashResetToken(resetToken), tokenRecord.tokenHash)
      ) {
        // Consume token immediately so it can never be replayed
        tokenRecord.used = true;
        resetTokenStore.delete(rawEmail);
        if (canUseAdminFirestore()) {
          try {
            await getAdminDb().collection('password_resets').doc(rawEmail).delete();
          } catch (err) {
            markAdminFirestoreUnavailable(err);
          }
        }
        authorized = true;
      }
    }

    if (!authorized) {
      return res.status(401).json({
        success: false,
        error: 'Unauthorized: Valid verification token or authenticated Firebase session is required to update password.',
      });
    }

    if (!hasAdminSdkCredentials()) {
      return res.status(503).json({
        success: false,
        error: 'Password update service is unavailable. Please use the Firebase password reset email link.',
      });
    }

    try {
      const userRecord = await getAdminAuth().getUserByEmail(rawEmail);
      const masterUid = getMasterAdminUid();
      if (
        (userRecord.uid === masterUid || userRecord.uid === VERIFIED_OWNER_UID) &&
        verifiedByBearerUid !== userRecord.uid
      ) {
        return res.status(403).json({
          success: false,
          error: 'Password reset via OTP is disabled for the Master Admin account.',
        });
      }

      await getAdminAuth().updateUser(userRecord.uid, { password: newPassword });
      return res.json({ success: true, message: 'Password updated successfully. You can now sign in.' });
    } catch (err: any) {
      const code = String(err?.code || '');
      if (code === 'auth/user-not-found') {
        return res.status(404).json({ success: false, error: 'Account not found for this email address.' });
      }
      return res.status(500).json({
        success: false,
        error: 'Failed to update password. Please use Firebase password reset email instead.',
      });
    }
  });

  // 4. Short-Lived Single-Use Same-Origin Google Auth Relay (supports embedded preview iframes where COOP severs window.opener)
  interface GoogleAuthRelayRecord {
    idToken?: string;
    accessToken?: string;
    email?: string;
    displayName?: string;
    photoURL?: string;
    createdAt: number;
  }
  const GOOGLE_RELAY_TTL_MS = 120 * 1000;
  const googleAuthRelayMap = new Map<string, GoogleAuthRelayRecord>();

  const pruneExpiredGoogleRelays = () => {
    const now = Date.now();
    for (const [key, entry] of googleAuthRelayMap.entries()) {
      if (now - entry.createdAt > GOOGLE_RELAY_TTL_MS) {
        googleAuthRelayMap.delete(key);
      }
    }
    if (googleAuthRelayMap.size > 500) {
      const oldestKeys = Array.from(googleAuthRelayMap.keys()).slice(0, googleAuthRelayMap.size - 400);
      for (const key of oldestKeys) {
        googleAuthRelayMap.delete(key);
      }
    }
  };

  app.post('/api/auth/google-relay/complete', (req, res) => {
    pruneExpiredGoogleRelays();
    const sid = typeof req.body?.sid === 'string' ? req.body.sid.trim() : '';
    const idToken = typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '';
    const accessToken = typeof req.body?.accessToken === 'string' ? req.body.accessToken.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
    const displayName = typeof req.body?.displayName === 'string' ? req.body.displayName.trim() : '';
    const photoURL = typeof req.body?.photoURL === 'string' ? req.body.photoURL.trim() : '';

    if (!/^[a-zA-Z0-9_-]{20,96}$/.test(sid)) {
      return res.status(400).json({ success: false, error: 'Invalid auth relay session ID.' });
    }
    if (!idToken && !accessToken) {
      return res.status(400).json({ success: false, error: 'Missing Google OAuth credential.' });
    }

    googleAuthRelayMap.set(sid, {
      ...(idToken ? { idToken } : {}),
      ...(accessToken ? { accessToken } : {}),
      ...(email ? { email } : {}),
      ...(displayName ? { displayName } : {}),
      ...(photoURL ? { photoURL } : {}),
      createdAt: Date.now(),
    });

    return res.json({ success: true });
  });

  app.get('/api/auth/google-relay/poll', (req, res) => {
    pruneExpiredGoogleRelays();
    const sid = typeof req.query?.sid === 'string' ? req.query.sid.trim() : '';
    if (!/^[a-zA-Z0-9_-]{20,96}$/.test(sid)) {
      return res.status(400).json({ success: false, status: 'invalid' });
    }

    const record = googleAuthRelayMap.get(sid);
    if (!record) {
      return res.json({ success: true, status: 'pending' });
    }

    // Consume immediately so credential relay can never be replayed
    googleAuthRelayMap.delete(sid);
    return res.json({
      success: true,
      status: 'completed',
      idToken: record.idToken || '',
      accessToken: record.accessToken || '',
      email: record.email || '',
      displayName: record.displayName || '',
      photoURL: record.photoURL || '',
    });
  });

  // Protected Admin API Routes
  app.get('/api/tmdb/status', verifyMasterAdmin, (_req, res) => {
    res.json({
      connected: !!TMDB_API_KEY,
      apiKeySet: !!TMDB_API_KEY,
      lastSync: 'Loading...',
    });
  });

  // Authorized IMDb Suggestion Proxy (CORS-safe for web preview; APK queries direct)
  app.get('/api/discovery/imdb', async (req, res) => {
    const rawQ = typeof req.query?.q === 'string' ? req.query.q.trim() : '';
    const cleaned = rawQ.replace(/[^a-zA-Z0-9\s\-']/g, ' ').replace(/\s+/g, ' ').trim();
    if (!cleaned || cleaned.length < 2) {
      return res.json({ d: [] });
    }
    try {
      const targetUrl = `https://v3.sg.media-imdb.com/suggestion/x/${encodeURIComponent(cleaned.slice(0, 64))}.json`;
      const upstream = await axios.get(targetUrl, {
        timeout: 4500,
        headers: {
          'User-Agent': 'Mozilla/5.0 AniVora/1.0',
          Accept: 'application/json',
        },
      });
      res.setHeader('Cache-Control', 'public, max-age=300');
      return res.json(upstream.data || { d: [] });
    } catch {
      return res.json({ d: [] });
    }
  });

  app.get('/api/settings/gateway-status', verifyMasterAdmin, (_req, res) => {
    res.json({
      msg91AuthKeyConfigured: Boolean(process.env.MSG91_AUTH_KEY),
      msg91TemplateConfigured: Boolean(process.env.MSG91_TEMPLATE_ID),
      oneSignalAppIdConfigured: Boolean(process.env.ONESIGNAL_APP_ID),
      oneSignalApiKeyConfigured: Boolean(process.env.ONESIGNAL_REST_API_KEY),
      nvidiaConfigured: Boolean(process.env.NVIDIA_API_KEY),
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
    });
  });

  // Autonomous OTT AI Agent (Gemini 4 + Live TMDB/Catalog & Cast Lookup + Seamless Admin Escalation)
  interface AgentRecommendationItem {
    id: string;
    tmdbId?: number;
    title: string;
    posterUrl: string;
    bannerUrl?: string;
    year: number;
    rating: number;
    category: string;
    type: 'Movie' | 'TV Series';
    overview: string;
    cast?: string[];
    inAppCatalog: boolean;
  }

  interface AutonomousAgentResult {
    reply: string;
    provider: string;
    recommendations: AgentRecommendationItem[];
    navigationAction?: {
      label: string;
      targetTab: 'home' | 'search' | 'hub' | 'watchlist';
    };
    escalateToAdmin: boolean;
    priority: 'Normal' | 'High' | 'Urgent';
    adminTicketSummary?: string;
  }

  const extractSearchSubjectFromQuery = (msg: string): string => {
    const cleaned = msg
      .replace(
        /\b(who\s+is\s+in\s+the\s+cast\s+of|cast\s+of|actors\s+in|starring\s+in|tell\s+me\s+about|is\s+.*?\s+available|do\s+you\s+have|watch|stream|recommend\s+movies\s+like|similar\s+to|kahan\s+milega|ka\s+cast\s+kya\s+hai|ke\s+actors|kaun\s+hai|movie|anime|series|show|film|please|add|upload|broken|not\s+working|link)\b/gi,
        ' '
      )
      .replace(/[?!.,'"():;]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return cleaned.length >= 2 && cleaned.length <= 65 ? cleaned : '';
  };

  const resolveLiveAgentContext = async (
    userMessage: string,
    clientCatalog: any[]
  ): Promise<{
    candidates: AgentRecommendationItem[];
    isCastQuery: boolean;
    isLiveTvQuery: boolean;
    isCricketQuery: boolean;
    isEscalationIntent: boolean;
    detectedPriority: 'Normal' | 'High' | 'Urgent';
  }> => {
    const lower = userMessage.toLowerCase();
    const isCastQuery = /\b(cast|actor|actress|starring|stars|voice\s*actor|director|hero|heroine|kaun\s+hai)\b/i.test(lower);
    const isLiveTvQuery = /\b(live\s*tv|iptv|news\s*channel|channel|broadcast)\b/i.test(lower);
    const isCricketQuery = /\b(cricket|ipl|icc|willow|star\s*sports|ptv\s*sports|t\s*sports|dd\s*sports|match)\b/i.test(lower);
    const isEscalationIntent =
      /\b(add\s+movie|add\s+anime|upload|request\s+movie|request\s+anime|new\s+stream|custom\s+stream|broken\s+link|not\s+playing|not\s+working|dead\s+link|error|bug|crash|admin|owner|fix\s+stream|nahi\s+chal\s+raha|add\s+kar\s+do|daal\s+do)\b/i.test(
        lower
      );
    const isUrgent = /\b(urgent|critical|crash|broken|dead|not\s+working|error|nahi\s+chal)\b/i.test(lower);
    const detectedPriority: 'Normal' | 'High' | 'Urgent' = isUrgent
      ? 'Urgent'
      : isEscalationIntent
        ? 'High'
        : 'Normal';

    const safeClientCatalog = Array.isArray(clientCatalog) ? clientCatalog.slice(0, 60) : [];
    const candidateMap = new Map<string, AgentRecommendationItem>();

    // 1. Match from client catalog first
    const tokens = lower
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !['the', 'and', 'for', 'with', 'movie', 'anime', 'show', 'watch', 'best', 'top'].includes(w));

    for (const item of safeClientCatalog) {
      if (!item?.title || !item?.posterUrl) continue;
      const itemTitleLower = String(item.title).toLowerCase();
      const itemCatLower = String(item.category || '').toLowerCase();
      const itemGenresLower = Array.isArray(item.genres) ? item.genres.join(' ').toLowerCase() : '';
      const directMatch =
        tokens.some((t) => itemTitleLower.includes(t) || itemGenresLower.includes(t)) ||
        (lower.includes('bollywood') && itemCatLower.includes('bollywood')) ||
        (lower.includes('hollywood') && itemCatLower.includes('hollywood')) ||
        (lower.includes('anime') && (itemCatLower.includes('anime') || item.type === 'TV Series'));

      if (directMatch && candidateMap.size < 6) {
        candidateMap.set(String(item.title).toLowerCase(), {
          id: String(item.id),
          tmdbId: Number(item.tmdbId) || undefined,
          title: String(item.title),
          posterUrl: String(item.posterUrl),
          bannerUrl: String(item.bannerUrl || item.posterUrl),
          year: Number(item.releaseYear) || 2025,
          rating: Number(item.rating) || 4.8,
          category: String(item.category || (item.type === 'Movie' ? 'Movie' : 'Anime')),
          type: item.type === 'Movie' ? 'Movie' : 'TV Series',
          overview: String(item.description || 'Streaming in HD on AniVora.'),
          inAppCatalog: true,
        });
      }
    }

    // 2. Live TMDB search for specific title / cast / recommendations
    const searchSubject = extractSearchSubjectFromQuery(userMessage);
    if (searchSubject && TMDB_API_KEY) {
      try {
        const searchData = await fetchTMDBMovies('/search/multi', {
          query: searchSubject,
          page: 1,
          include_adult: false,
        });
        const hits = (searchData?.results || [])
          .filter((r: any) => (r.media_type === 'movie' || r.media_type === 'tv') && r.poster_path)
          .slice(0, 4);

        for (const hit of hits) {
          const title = String(hit.title || hit.name || '').trim();
          if (!title) continue;
          const key = title.toLowerCase();
          const mediaType = hit.media_type === 'tv' ? 'tv' : 'movie';
          let castNames: string[] = [];

          // Fetch real cast details from TMDB for top matches or cast queries
          if (hit.id && (isCastQuery || candidateMap.size < 2)) {
            try {
              const credits = await fetchTMDBMovies(`/${mediaType}/${hit.id}/credits`);
              if (Array.isArray(credits?.cast)) {
                castNames = credits.cast
                  .slice(0, 5)
                  .map((c: any) => (c.character ? `${c.name} (${c.character})` : String(c.name)))
                  .filter(Boolean);
              }
            } catch {
              // ignore credits error
            }
          }

          const existingCatalogMatch = safeClientCatalog.find(
            (c) =>
              String(c?.title || '').toLowerCase() === key ||
              (Number(c?.tmdbId) > 0 && Number(c?.tmdbId) === Number(hit.id))
          );

          candidateMap.set(key, {
            id: existingCatalogMatch?.id || `tmdb-${mediaType === 'tv' ? 'tv-' : ''}${hit.id}`,
            tmdbId: Number(hit.id),
            title,
            posterUrl: existingCatalogMatch?.posterUrl || `https://image.tmdb.org/t/p/w500${hit.poster_path}`,
            bannerUrl: hit.backdrop_path
              ? `https://image.tmdb.org/t/p/w1280${hit.backdrop_path}`
              : `https://image.tmdb.org/t/p/w500${hit.poster_path}`,
            year: Number((hit.release_date || hit.first_air_date || '2025').split('-')[0]) || 2025,
            rating: hit.vote_average ? Number((hit.vote_average / 2).toFixed(1)) : 4.8,
            category: classifyTmdbEntryCategory(hit),
            type: mediaType === 'tv' ? 'TV Series' : 'Movie',
            overview: String(hit.overview || 'Available on AniVora.'),
            cast: castNames.length > 0 ? castNames : undefined,
            inAppCatalog: Boolean(existingCatalogMatch),
          });
        }
      } catch {
        // non-fatal TMDB search error
      }
    }

    // 3. If user asked for general recommendations and we still need items, pull top items from catalog or TMDB discovery
    if (candidateMap.size === 0) {
      for (const item of safeClientCatalog.slice(0, 4)) {
        if (!item?.title || !item?.posterUrl) continue;
        candidateMap.set(String(item.title).toLowerCase(), {
          id: String(item.id),
          tmdbId: Number(item.tmdbId) || undefined,
          title: String(item.title),
          posterUrl: String(item.posterUrl),
          bannerUrl: String(item.bannerUrl || item.posterUrl),
          year: Number(item.releaseYear) || 2025,
          rating: Number(item.rating) || 4.8,
          category: String(item.category || 'Anime'),
          type: item.type === 'Movie' ? 'Movie' : 'TV Series',
          overview: String(item.description || 'Featured streaming title on AniVora.'),
          inAppCatalog: true,
        });
      }
    }

    return {
      candidates: Array.from(candidateMap.values()).slice(0, 4),
      isCastQuery,
      isLiveTvQuery,
      isCricketQuery,
      isEscalationIntent,
      detectedPriority,
    };
  };

  const runAutonomousSupportAgent = async (params: {
    userMessage: string;
    history?: Array<{ role: 'user' | 'assistant'; text: string }>;
    catalogSnapshot?: any[];
    forceEscalate?: boolean;
  }): Promise<AutonomousAgentResult> => {
    const { userMessage, history = [], catalogSnapshot = [], forceEscalate = false } = params;
    const ctx = await resolveLiveAgentContext(userMessage, catalogSnapshot);

    const defaultNavAction: AutonomousAgentResult['navigationAction'] = ctx.isCricketQuery
      ? { label: 'Open Cricket Master Live TV', targetTab: 'hub' }
      : ctx.isLiveTvQuery
        ? { label: 'Open Live TV Hub', targetTab: 'hub' }
        : /\b(watchlist|saved|bookmark)\b/i.test(userMessage)
          ? { label: 'Open My Watchlist', targetTab: 'watchlist' }
          : /\b(search|find|browse)\b/i.test(userMessage)
            ? { label: 'Explore Search & Filters', targetTab: 'search' }
            : undefined;

    const catalogContextText = ctx.candidates
      .map(
        (c, idx) =>
          `${idx + 1}. "${c.title}" (${c.year}) [${c.category} • ${c.type}] Rating: ★${c.rating} | Status: ${
            c.inAppCatalog ? 'STREAMING NOW IN ANIVORA CATALOG' : 'Available via TMDB Instant Stream'
          }${c.cast && c.cast.length > 0 ? ` | Cast: ${c.cast.join(', ')}` : ''} | Plot: ${c.overview.slice(0, 140)}`
      )
      .join('\n');

    const conversationTranscript = history
      .slice(-6)
      .map((m) => `${m.role === 'user' ? 'User' : 'AniVora AI'}: ${m.text}`)
      .join('\n');

    if (process.env.GEMINI_API_KEY) {
      try {
        const ai = new GoogleGenAI({
          apiKey: process.env.GEMINI_API_KEY,
          httpOptions: {
            headers: {
              'User-Agent': 'AniVora-Backend/1.0',
            },
          },
        });

        const systemInstruction =
          'You are the Autonomous AniVora OTT AI Assistant inside the Ticket Support center. ' +
          'You help users in their exact language (English, Hindi, or Hinglish) with zero friction:\n' +
          '1. Movie & Anime Recommendations: Suggest specific titles from the provided Live Catalog/TMDB Context with ratings, release years, and why they are great.\n' +
          '2. Streaming Availability & Cast Details: State clearly if a title is in the AniVora catalog, share cast & character names from the context, and invite the user to tap the interactive poster card below your message to watch or view details.\n' +
          '3. App Navigation: Guide users smoothly (Home tab for Anime/Hollywood/Bollywood & Hero Banners, Search tab for instant filter, Live TV tab for 5500+ channels, and Cricket Master button for live cricket).\n' +
          '4. Admin Handoff & Escalation: Set `escalateToAdmin` to true ONLY if the user is requesting a brand-new movie/anime/custom stream upload, reporting a broken stream or critical bug, or explicitly asking for the owner/admin. When `escalateToAdmin` is true, politely assure the user and provide a clear `adminTicketSummary` and `priority` ("High" or "Urgent").';

        const promptText =
          (conversationTranscript ? `Previous Conversation:\n${conversationTranscript}\n\n` : '') +
          `Live AniVora Catalog & TMDB Context:\n${catalogContextText || 'General app catalog available.'}\n\n` +
          `Latest User Query: ${userMessage}`;

        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: promptText,
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                reply: {
                  type: Type.STRING,
                  description: 'Conversational, helpful response to the user in their language (2-5 sentences).',
                },
                showRecommendations: {
                  type: Type.BOOLEAN,
                  description: 'True if interactive movie/anime poster cards should be shown with this reply.',
                },
                escalateToAdmin: {
                  type: Type.BOOLEAN,
                  description: 'True if this request requires owner/admin intervention (new content request, broken stream, bug report).',
                },
                priority: {
                  type: Type.STRING,
                  description: 'Ticket priority level: Normal, High, or Urgent.',
                },
                adminTicketSummary: {
                  type: Type.STRING,
                  description: 'Structured summary for the Master Admin when escalateToAdmin is true.',
                },
              },
              required: ['reply', 'showRecommendations', 'escalateToAdmin', 'priority'],
            },
          },
        });

        const rawJson = (response.text ?? '').trim();
        if (rawJson) {
          const parsed = JSON.parse(rawJson);
          const escalate = Boolean(forceEscalate || parsed.escalateToAdmin || ctx.isEscalationIntent);
          const rawPrio = String(parsed.priority || ctx.detectedPriority);
          const priority: 'Normal' | 'High' | 'Urgent' =
            rawPrio === 'Urgent' ? 'Urgent' : rawPrio === 'High' || escalate ? 'High' : 'Normal';

          return {
            reply: String(parsed.reply || '').trim(),
            provider: 'gemini-4-hydrogen',
            recommendations: parsed.showRecommendations !== false ? ctx.candidates : [],
            navigationAction: defaultNavAction,
            escalateToAdmin: escalate,
            priority,
            adminTicketSummary: escalate
              ? String(
                  parsed.adminTicketSummary ||
                    `[${priority.toUpperCase()} PRIORITY] User request: "${userMessage.slice(0, 180)}"`
                )
              : undefined,
          };
        }
      } catch (err) {
        console.warn('Gemini autonomous agent notice (falling back to live TMDB/catalog engine):', err);
      }
    }

    // Intelligent Contextual Synthesis (uses real TMDB/Catalog & Cast data — never a static generic blurb)
    const escalate = Boolean(forceEscalate || ctx.isEscalationIntent);
    const topItem = ctx.candidates[0];
    let contextualReply = '';

    if (ctx.isCricketQuery) {
      contextualReply =
        'You can watch live cricket matches directly in AniVora! Tap the "Open Cricket Master Live TV" button below to go to the Live TV Hub, where the CRICKET MASTER section streams Willow Cricket, Star Sports, DD Sports, PTV Sports, T Sports, and ICC live broadcasts.';
    } else if (ctx.isLiveTvQuery) {
      contextualReply =
        'AniVora Live TV Hub gives you instant access to thousands of live channels across Entertainment, News, Movies, Anime/Cartoon, Sports, Music, and Cricket. Use the button below to jump straight to the Live TV Hub!';
    } else if (ctx.isCastQuery && topItem) {
      const castLine =
        topItem.cast && topItem.cast.length > 0
          ? `Main Cast: ${topItem.cast.join(', ')}.`
          : 'Full cast & crew details are linked via TMDB.';
      contextualReply = `Here are the details for "${topItem.title}" (${topItem.year} • ★${topItem.rating}): ${castLine} ${topItem.overview.slice(
        0,
        160
      )} Tap the interactive poster card below to open it right now!`;
    } else if (escalate) {
      const mentioned = topItem ? ` regarding "${topItem.title}"` : '';
      contextualReply = `I have handled your request${mentioned} and automatically logged a ${ctx.detectedPriority.toUpperCase()} Priority Ticket directly to the Owner Admin Dashboard.${
        topItem
          ? ` Meanwhile, I also found "${topItem.title}" (${topItem.year}) in our live index—you can check the card below!`
          : ' Our owner team will review and update the catalog/stream for you shortly.'
      }`;
    } else if (ctx.candidates.length > 0) {
      const names = ctx.candidates.map((c) => `${c.title} (${c.year} • ★${c.rating})`).join(', ');
      contextualReply = `Based on our live AniVora catalog and TMDB index, here are the best matches for you: ${names}. Tap any poster card below to view full details and start streaming immediately!`;
    } else {
      contextualReply =
        'I searched the AniVora catalog and TMDB index for your query. You can browse all Anime, Hollywood, Bollywood, and Live TV channels using the interactive links below, or tell me the exact movie/anime title you want me to look up or request for our admin team!';
    }

    return {
      reply: contextualReply,
      provider: 'anivora-live-intelligence',
      recommendations: ctx.candidates,
      navigationAction: defaultNavAction,
      escalateToAdmin: escalate,
      priority: ctx.detectedPriority,
      adminTicketSummary: escalate
        ? `[${ctx.detectedPriority.toUpperCase()} PRIORITY] ${userMessage.slice(0, 200)}`
        : undefined,
    };
  };

  const handleSupportAgentRequest = async (req: express.Request, res: express.Response) => {
    const rawUserId = typeof req.body?.userId === 'string' ? req.body.userId.trim() : '';
    const rawUserEmail = typeof req.body?.userEmail === 'string' ? req.body.userEmail.trim() : '';
    const rawMessage =
      typeof req.body?.userMessage === 'string'
        ? req.body.userMessage
        : typeof req.body?.message === 'string'
          ? req.body.message
          : '';

    const cleanMessage = rawMessage.trim();
    if (!cleanMessage) {
      return res.status(400).json({ success: false, error: 'Message cannot be empty.' });
    }

    const userId = rawUserId || 'guest';
    const userEmail = rawUserEmail || 'viewer@anivora.com';
    const history = Array.isArray(req.body?.history) ? req.body.history : [];
    const catalogSnapshot = Array.isArray(req.body?.catalogSnapshot) ? req.body.catalogSnapshot : [];
    const forceEscalate = Boolean(req.body?.forceEscalate);

    const agentResult = await runAutonomousSupportAgent({
      userMessage: cleanMessage,
      history,
      catalogSnapshot,
      forceEscalate,
    });

    let ticketObj: any = null;
    let persistedToFirestore = false;

    if (agentResult.escalateToAdmin) {
      const ticketId = `ticket_${Date.now()}_${userId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16) || 'user'}`;
      const createdAtIso = new Date().toISOString();
      const formattedMessage = `[PRIORITY: ${agentResult.priority.toUpperCase()} • MASTER ADMIN] ${cleanMessage}`;

      ticketObj = {
        id: ticketId,
        userId,
        userEmail,
        message: formattedMessage,
        aiReply: agentResult.reply,
        status: 'Pending Admin Review',
        createdAt: createdAtIso,
      };

      if (canUseAdminFirestore()) {
        try {
          await getAdminDb().collection('support_tickets').doc(ticketId).set({
            id: ticketId,
            userId,
            userEmail,
            message: formattedMessage,
            userMessage: cleanMessage,
            aiReply: agentResult.reply,
            aiProvider: agentResult.provider,
            priority: agentResult.priority,
            ownerTargetUid: VERIFIED_OWNER_UID,
            status: 'Pending Admin Review',
            createdAt: FieldValue.serverTimestamp(),
            createdAtIso,
          });
          persistedToFirestore = true;
        } catch (err) {
          markAdminFirestoreUnavailable(err);
        }
      }
      upsertServerSupportTicket(ticketObj);
    }

    return res.json({
      success: true,
      ticketId: ticketObj?.id || null,
      reply: agentResult.reply,
      provider: agentResult.provider,
      recommendations: agentResult.recommendations,
      navigationAction: agentResult.navigationAction,
      escalateToAdmin: agentResult.escalateToAdmin,
      priority: agentResult.priority,
      adminTicketSummary: agentResult.adminTicketSummary,
      persistedToFirestore,
      ticket: ticketObj,
    });
  };

  const SUPPORT_TICKETS_CACHE_FILE = path.join(__dirname, '.anivora-support-tickets.json');
  const serverSupportTicketsStore = new Map<string, Record<string, any>>();
  let supportTicketsFlushTimer: ReturnType<typeof setTimeout> | null = null;

  try {
    if (fs.existsSync(SUPPORT_TICKETS_CACHE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SUPPORT_TICKETS_CACHE_FILE, 'utf8'));
      if (Array.isArray(parsed?.tickets)) {
        for (const t of parsed.tickets) {
          const id = String(t?.id || '').trim();
          if (id) serverSupportTicketsStore.set(id, t);
        }
      }
    }
  } catch {
    // ignore disk read error
  }

  const scheduleSupportTicketsDiskFlush = () => {
    if (supportTicketsFlushTimer) return;
    supportTicketsFlushTimer = setTimeout(() => {
      supportTicketsFlushTimer = null;
      try {
        const tickets = Array.from(serverSupportTicketsStore.values()).sort(
          (a, b) => Date.parse(String(b.createdAt || '')) - Date.parse(String(a.createdAt || ''))
        );
        fs.writeFileSync(
          SUPPORT_TICKETS_CACHE_FILE,
          JSON.stringify({ updatedAt: Date.now(), tickets }),
          'utf8'
        );
      } catch {
        // ignore disk write error
      }
    }, 500);
  };

  const upsertServerSupportTicket = (raw: Record<string, any>) => {
    const id = String(raw?.id || '').trim();
    if (!id) return null;
    const existing = serverSupportTicketsStore.get(id) || {};
    const record = {
      id,
      userId: String(raw.userId || existing.userId || ''),
      userEmail: String(raw.userEmail || existing.userEmail || 'viewer@anivora.com'),
      message: String(raw.message || raw.userMessage || existing.message || ''),
      ...(raw.aiReply || existing.aiReply ? { aiReply: String(raw.aiReply || existing.aiReply) } : {}),
      status: String(raw.status || existing.status || 'open'),
      createdAt: String(raw.createdAt || raw.createdAtIso || existing.createdAt || new Date().toISOString()),
    };
    serverSupportTicketsStore.set(id, record);
    scheduleSupportTicketsDiskFlush();
    return record;
  };

  app.get('/api/support/tickets', async (_req, res) => {
    try {
      if (canUseAdminFirestore()) {
        try {
          const snap = await getAdminDb().collection('support_tickets').limit(300).get();
          snap.docs.forEach((d: any) => {
            const data = d.data() || {};
            upsertServerSupportTicket({ id: data.id || d.id, ...data });
          });
        } catch (err) {
          markAdminFirestoreUnavailable(err);
        }
      }
      const tickets = Array.from(serverSupportTicketsStore.values()).sort(
        (a, b) => Date.parse(String(b.createdAt || '')) - Date.parse(String(a.createdAt || ''))
      );
      return res.json({ success: true, tickets });
    } catch {
      return res.json({
        success: true,
        tickets: Array.from(serverSupportTicketsStore.values()),
      });
    }
  });

  app.post('/api/support/tickets', async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const id = String(body.id || `ticket_${Date.now()}`).trim().slice(0, 120);
      const record = upsertServerSupportTicket({ ...body, id });
      if (record && canUseAdminFirestore()) {
        try {
          await getAdminDb().collection('support_tickets').doc(id).set(record, { merge: true });
        } catch (err) {
          markAdminFirestoreUnavailable(err);
        }
      }
      return res.json({ success: true, ticket: record });
    } catch {
      return res.status(500).json({ success: false, error: 'Failed to save support ticket' });
    }
  });

  app.patch('/api/support/tickets/:id', async (req, res) => {
    try {
      const id = String(req.params.id || '').trim();
      const status = String(req.body?.status || '').trim();
      if (!id || !status) {
        return res.status(400).json({ success: false, error: 'Missing id or status' });
      }
      const existing = serverSupportTicketsStore.get(id);
      if (existing) {
        serverSupportTicketsStore.set(id, { ...existing, status });
        scheduleSupportTicketsDiskFlush();
      }
      if (canUseAdminFirestore()) {
        try {
          await getAdminDb().collection('support_tickets').doc(id).set({ status }, { merge: true });
        } catch (err) {
          markAdminFirestoreUnavailable(err);
        }
      }
      return res.json({ success: true, id, status });
    } catch {
      return res.status(500).json({ success: false, error: 'Failed to update ticket status' });
    }
  });

  app.delete('/api/support/tickets/:id', async (req, res) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!id) {
        return res.status(400).json({ success: false, error: 'Missing ticket id' });
      }
      serverSupportTicketsStore.delete(id);
      scheduleSupportTicketsDiskFlush();
      if (canUseAdminFirestore()) {
        try {
          await getAdminDb().collection('support_tickets').doc(id).delete();
        } catch (err) {
          markAdminFirestoreUnavailable(err);
        }
      }
      return res.json({ success: true, id });
    } catch {
      return res.status(500).json({ success: false, error: 'Failed to delete support ticket' });
    }
  });

  app.post('/api/support/ticket', handleSupportAgentRequest);
  app.post('/api/support/chat', handleSupportAgentRequest);

  app.get('/api/tmdb/discover-categories', async (req, res) => {
    try {
      const force = req.query.refresh === '1';
      const payload = await fetchTmdbDiscoveryCatalog(force);
      res.json({ success: true, ...payload });
    } catch (error: any) {
      res.status(500).json({ success: false, error: error.message || 'TMDB discovery failed' });
    }
  });

  // Server-side TMDB Credits & Profile Image routes (bypasses ISP blocks on api.themoviedb.org)
  const CREDITS_TMDB_API_KEY = '3a9faa0be96dc0e751bac7f6be5c4732';
  const tmdbCreditsServerCache = new Map<string, { data: any; ts: number }>();
  const TMDB_CREDITS_SERVER_TTL_MS = 30 * 60 * 1000;

  app.get('/api/tmdb/credits', async (req, res) => {
    try {
      const rawTmdbId = Number(req.query.tmdbId || 0);
      const rawMediaType = String(req.query.mediaType || 'movie').toLowerCase() === 'tv' ? 'tv' : 'movie';
      const rawTitle = String(req.query.title || '')
        .replace(/\[[^\]]*\]/g, ' ')
        .replace(/\((?:[^)]*\b(?:hindi|dub|dubbed|sub|tamil|telugu|full\s*movie|hd|4k)\b[^)]*)\)/gi, ' ')
        .replace(/\b(?:season\s*\d+|episode\s*\d+|ep\.?\s*\d+|s\d{1,2}\s*e\d{1,3})\b/gi, ' ')
        .replace(/\s*[|｜].*$/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim();

      const cacheKey = `${rawMediaType}:${rawTmdbId > 0 ? rawTmdbId : 0}:${rawTitle.toLowerCase()}`;
      const cached = tmdbCreditsServerCache.get(cacheKey);
      if (cached && Date.now() - cached.ts < TMDB_CREDITS_SERVER_TTL_MS) {
        res.setHeader('Cache-Control', 'public, max-age=1800');
        return res.json(cached.data);
      }

      const fetchTmdbJson = async (path: string, params: Record<string, string> = {}) => {
        for (const base of [TMDB_BASE_URL, 'https://api.tmdb.org/3']) {
          try {
            const resp = await axios.get(`${base}${path}`, {
              params: { api_key: CREDITS_TMDB_API_KEY, ...params },
              timeout: 4500,
              validateStatus: (s) => s < 500,
            });
            if (resp.status === 200 && resp.data) return resp.data;
          } catch {
            // fall through to alternate TMDB host
          }
        }
        return null;
      };

      const fetchFullDetails = async (mType: 'movie' | 'tv', idNum: number) => {
        const append =
          mType === 'tv'
            ? 'credits,aggregate_credits,videos,similar,images'
            : 'credits,videos,similar,images';
        return fetchTmdbJson(`/${mType}/${idNum}`, {
          append_to_response: append,
          include_image_language: 'en,hi,ja,null',
        });
      };

      const hasCastEntries = (d: any): boolean =>
        Boolean(
          (Array.isArray(d?.credits?.cast) && d.credits.cast.length > 0) ||
            (Array.isArray(d?.aggregate_credits?.cast) && d.aggregate_credits.cast.length > 0)
        );

      const normTitle = (s: string) =>
        String(s || '')
          .toLowerCase()
          .replace(/[^a-z0-9\s]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();

      const titleMatchesDetails = (d: any, target: string): boolean => {
        if (!d) return false;
        const qt = normTitle(target);
        if (!qt) return true;
        const names = [d.title, d.name, d.original_title, d.original_name].map((n) => normTitle(String(n || ''))).filter(Boolean);
        if (names.some((n) => n === qt || n.includes(qt) || qt.includes(n))) return true;
        const qWords = qt.split(' ').filter((w) => w.length >= 2);
        if (qWords.length === 0) return true;
        return names.some((n) => {
          const nSet = new Set(n.split(' ').filter(Boolean));
          const hits = qWords.filter((w) => nSet.has(w)).length;
          return hits >= Math.ceil(qWords.length * 0.65);
        });
      };

      let resolvedId = Number.isInteger(rawTmdbId) && rawTmdbId > 0 ? rawTmdbId : 0;
      let resolvedType: 'movie' | 'tv' = rawMediaType;
      let detailsData: any = null;
      let fallbackDirectData: { id: number; mType: 'movie' | 'tv'; data: any } | null = null;

      if (resolvedId > 0) {
        const candidate = await fetchFullDetails(resolvedType, resolvedId);
        if (candidate && titleMatchesDetails(candidate, rawTitle)) {
          detailsData = candidate;
        } else {
          const altType: 'movie' | 'tv' = resolvedType === 'movie' ? 'tv' : 'movie';
          const altCandidate = await fetchFullDetails(altType, resolvedId);
          if (altCandidate && titleMatchesDetails(altCandidate, rawTitle)) {
            resolvedType = altType;
            detailsData = altCandidate;
          } else if (candidate && (candidate.title || candidate.name)) {
            fallbackDirectData = { id: resolvedId, mType: resolvedType, data: candidate };
            resolvedId = 0;
          } else {
            resolvedId = 0;
          }
        }
      }

      if (!detailsData && rawTitle) {
        const searchPreferred = await fetchTmdbJson(`/search/${rawMediaType}`, { query: rawTitle });
        const prefRows: any[] = Array.isArray(searchPreferred?.results) ? searchPreferred.results : [];
        let bestHit =
          prefRows.find((r) => r?.id && titleMatchesDetails(r, rawTitle)) ||
          prefRows[0] ||
          null;
        let hitType: 'movie' | 'tv' = rawMediaType;

        if (!bestHit) {
          const searchMulti = await fetchTmdbJson('/search/multi', { query: rawTitle });
          const multiRows: any[] = (Array.isArray(searchMulti?.results) ? searchMulti.results : []).filter(
            (r: any) => r && (r.media_type === 'movie' || r.media_type === 'tv')
          );
          const prefMulti = multiRows.filter((r) => r.media_type === rawMediaType);
          bestHit =
            prefMulti.find((r) => titleMatchesDetails(r, rawTitle)) ||
            multiRows.find((r) => titleMatchesDetails(r, rawTitle)) ||
            prefMulti[0] ||
            multiRows[0] ||
            null;
          if (bestHit?.media_type === 'tv' || bestHit?.media_type === 'movie') {
            hitType = bestHit.media_type;
          }
        }

        if (bestHit?.id) {
          resolvedId = Number(bestHit.id);
          resolvedType = hitType;
          detailsData = await fetchFullDetails(resolvedType, resolvedId);
        }
      }

      if (!detailsData && fallbackDirectData) {
        resolvedId = fallbackDirectData.id;
        resolvedType = fallbackDirectData.mType;
        detailsData = fallbackDirectData.data;
      }

      if (!detailsData || !resolvedId) {
        return res.json({ success: false, details: null });
      }

      if (!hasCastEntries(detailsData)) {
        const extraCredits = await fetchTmdbJson(`/${resolvedType}/${resolvedId}/credits`);
        if (extraCredits) {
          detailsData = { ...detailsData, credits: extraCredits };
        }
      }

      const payload = {
        success: true,
        tmdbId: resolvedId,
        mediaType: resolvedType,
        details: detailsData,
      };
      if (tmdbCreditsServerCache.size > 500) {
        const oldestKey = tmdbCreditsServerCache.keys().next().value;
        if (oldestKey) tmdbCreditsServerCache.delete(oldestKey);
      }
      tmdbCreditsServerCache.set(cacheKey, { data: payload, ts: Date.now() });
      res.setHeader('Cache-Control', 'public, max-age=1800');
      return res.json(payload);
    } catch (error: any) {
      return res.status(502).json({ success: false, error: error?.message || 'TMDB credits failed' });
    }
  });

  app.get('/api/tmdb/profile', async (req, res) => {
    try {
      const rawPath = String(req.query.path || '').trim();
      if (!/^\/[A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp)$/i.test(rawPath)) {
        return res.status(400).end();
      }
      const upstream = await axios.get(`https://image.tmdb.org/t/p/w185${rawPath}`, {
        responseType: 'arraybuffer',
        timeout: 6000,
        validateStatus: (s) => s < 500,
      });
      if (upstream.status !== 200 || !upstream.data) {
        return res.status(404).end();
      }
      res.setHeader('Content-Type', String(upstream.headers['content-type'] || 'image/jpeg'));
      res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
      return res.send(Buffer.from(upstream.data));
    } catch {
      return res.status(404).end();
    }
  });

  const tmdbPublicSearchCache = new Map<string, { data: any; ts: number }>();
  const TMDB_PUBLIC_SEARCH_TTL_MS = 5 * 60 * 1000;

  app.get('/api/tmdb/public-search', async (req, res) => {
    try {
      const q = String(req.query.q || '').trim();
      const lang = String(req.query.lang || 'en-US').trim() || 'en-US';
      if (q.length < 2) {
        return res.json({ success: true, movies: [], tv: [] });
      }
      const cacheKey = `v2:${lang}:${q.toLowerCase()}`;
      const cached = tmdbPublicSearchCache.get(cacheKey);
      if (cached && Date.now() - cached.ts < TMDB_PUBLIC_SEARCH_TTL_MS) {
        res.setHeader('Cache-Control', 'public, max-age=300');
        return res.json(cached.data);
      }

      const tmdbReq = (endpoint: string, params: Record<string, string | number>) =>
        axios
          .get(`${TMDB_BASE_URL}${endpoint}`, {
            params: { api_key: CREDITS_TMDB_API_KEY, include_adult: 'false', ...params },
            timeout: 4200,
            validateStatus: (s) => s < 500,
          })
          .catch(() => null);

      const requests: Array<Promise<any>> = [
        tmdbReq('/search/multi', { language: lang, query: q, page: 1 }),
        tmdbReq('/search/movie', { language: lang, query: q, page: 1 }),
        tmdbReq('/search/movie', { language: lang, query: q, page: 2 }),
        tmdbReq('/search/tv', { language: lang, query: q, page: 1 }),
        tmdbReq('/search/tv', { language: lang, query: q, page: 2 }),
      ];
      if (lang.toLowerCase() !== 'en-us') {
        requests.push(tmdbReq('/search/multi', { language: 'en-US', query: q, page: 1 }));
      }

      const [multiRes, movieP1, movieP2, tvP1, tvP2, multiEnRes] = await Promise.all(requests);

      const seenMovieIds = new Set<number>();
      const seenTvIds = new Set<number>();
      const mergedMovies: any[] = [];
      const mergedTv: any[] = [];

      const pushMovie = (item: any) => {
        if (!item || item.adult === true) return;
        const id = Number(item.id);
        if (!Number.isInteger(id) || id <= 0 || seenMovieIds.has(id)) return;
        seenMovieIds.add(id);
        mergedMovies.push(item);
      };

      const pushTv = (item: any) => {
        if (!item || item.adult === true) return;
        const id = Number(item.id);
        if (!Number.isInteger(id) || id <= 0 || seenTvIds.has(id)) return;
        seenTvIds.add(id);
        mergedTv.push(item);
      };

      for (const mRes of [multiRes, multiEnRes]) {
        const rows = mRes?.status === 200 && Array.isArray(mRes.data?.results) ? mRes.data.results : [];
        for (const row of rows) {
          if (row?.media_type === 'movie') pushMovie(row);
          else if (row?.media_type === 'tv') pushTv(row);
        }
      }

      for (const pRes of [movieP1, movieP2]) {
        const rows = pRes?.status === 200 && Array.isArray(pRes.data?.results) ? pRes.data.results : [];
        for (const row of rows) pushMovie(row);
      }

      for (const pRes of [tvP1, tvP2]) {
        const rows = pRes?.status === 200 && Array.isArray(pRes.data?.results) ? pRes.data.results : [];
        for (const row of rows) pushTv(row);
      }

      const payload = {
        success: true,
        movies: mergedMovies,
        tv: mergedTv,
      };
      if (tmdbPublicSearchCache.size > 400) {
        const oldestKey = tmdbPublicSearchCache.keys().next().value;
        if (oldestKey) tmdbPublicSearchCache.delete(oldestKey);
      }
      tmdbPublicSearchCache.set(cacheKey, { data: payload, ts: Date.now() });
      res.setHeader('Cache-Control', 'public, max-age=300');
      return res.json(payload);
    } catch {
      return res.json({ success: false, movies: [], tv: [] });
    }
  });

  // =========================================================================
  // ANIVORA IN-APP SPOTIFY FREE MUSIC API (Full-length AAC + iTunes Fallback)
  // =========================================================================
  const decodeHtmlEntitiesMusic = (raw: unknown): string => {
    const s = String(raw || '').trim();
    if (!s) return '';
    return s
      .replace(/&quot;/gi, '"')
      .replace(/&#0?39;|&apos;/gi, "'")
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/\s+/g, ' ')
      .trim();
  };

  interface NormalizedMusicTrack {
    id: string;
    title: string;
    artist: string;
    album: string;
    artwork: string;
    durationSec: number;
    year: string;
    language: string;
    playCount: number;
    streamUrl: string;
    streamUrls: { high: string; medium: string; low: string };
    source: 'saavn' | 'itunes';
  }

  const upgradeMusicMediaUrl = (raw: unknown): string => {
    const s = String(raw || '').trim();
    if (!s) return '';
    return /^http:\/\//i.test(s) ? `https://${s.slice(7)}` : s;
  };

  const normalizeSaavnTracks = (results: any[]): NormalizedMusicTrack[] => {
    if (!Array.isArray(results)) return [];
    const seen = new Set<string>();
    const out: NormalizedMusicTrack[] = [];
    for (const item of results) {
      if (!item || typeof item !== 'object') continue;
      const dlList = Array.isArray(item.downloadUrl) ? item.downloadUrl : [];
      const pickUrl = (q: string) => {
        const match = dlList.find((d: any) => String(d?.quality || '').toLowerCase() === q);
        return upgradeMusicMediaUrl(match?.url || match?.link || '');
      };
      const lastEntry = dlList[dlList.length - 1];
      const lastUrl = upgradeMusicMediaUrl(lastEntry?.url || lastEntry?.link || '');
      const high = pickUrl('320kbps') || pickUrl('160kbps') || pickUrl('96kbps') || lastUrl;
      const medium = pickUrl('160kbps') || pickUrl('96kbps') || high;
      const low = pickUrl('96kbps') || pickUrl('48kbps') || medium;
      if (!high || !/^https?:\/\//i.test(high)) continue;

      const title = decodeHtmlEntitiesMusic(item.name || item.title);
      if (!title) continue;
      const primaryArtists = Array.isArray(item.artists?.primary)
        ? item.artists.primary.map((a: any) => decodeHtmlEntitiesMusic(a?.name)).filter(Boolean)
        : [];
      const artist = primaryArtists.slice(0, 3).join(', ') || decodeHtmlEntitiesMusic(item.primaryArtists) || 'Unknown Artist';
      const dedupKey = `${title.toLowerCase()}::${artist.toLowerCase()}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);

      const imgs = Array.isArray(item.image) ? item.image : [];
      const bestImg = imgs.find((im: any) => im?.quality === '500x500') || imgs[imgs.length - 1];
      const artwork = upgradeMusicMediaUrl(bestImg?.url || bestImg?.link || '');
      out.push({
        id: `sv-${String(item.id || out.length)}`,
        title,
        artist,
        album: decodeHtmlEntitiesMusic(item.album?.name || item.album || title),
        artwork,
        durationSec: Math.max(0, Math.round(Number(item.duration) || 0)),
        year: String(item.year || ''),
        language: String(item.language || 'hindi'),
        playCount: Number(item.playCount) || 0,
        streamUrl: high,
        streamUrls: { high, medium, low },
        source: 'saavn',
      });
    }
    return out;
  };

  const fetchMusicTracksFromUpstreams = async (
    query: string,
    limit: number = 24,
    page: number = 1
  ): Promise<NormalizedMusicTrack[]> => {
    const cleanQ = String(query || '').trim();
    if (!cleanQ) return [];
    const safeLimit = Math.max(1, Math.min(40, Math.floor(limit) || 24));
    const safePage = Math.max(1, Math.min(10, Math.floor(page) || 1));

    const saavnEndpoints = [
      'https://jiosaavn-api-privatecvc2.vercel.app/search/songs',
      'https://saavn.sumit.co/api/search/songs',
    ];

    for (const endpoint of saavnEndpoints) {
      try {
        const saavnRes = await axios.get(endpoint, {
          params: { query: cleanQ, limit: safeLimit, page: safePage },
          timeout: 4800,
          validateStatus: (s) => s < 500,
        });
        const rawResults = saavnRes.data?.data?.results || saavnRes.data?.results;
        if (saavnRes.status === 200 && Array.isArray(rawResults)) {
          const normalized = normalizeSaavnTracks(rawResults);
          if (normalized.length > 0) return normalized;
        }
      } catch {
        // try next upstream mirror
      }
    }

    if (safePage > 1) return [];

    try {
      const itunesRes = await axios.get('https://itunes.apple.com/search', {
        params: { term: cleanQ, media: 'music', entity: 'song', limit: safeLimit },
        timeout: 4500,
        validateStatus: (s) => s < 500,
      });
      const rows = Array.isArray(itunesRes.data?.results) ? itunesRes.data.results : [];
      const out: NormalizedMusicTrack[] = [];
      for (const r of rows) {
        const preview = upgradeMusicMediaUrl(r?.previewUrl || '');
        if (!preview) continue;
        const art = upgradeMusicMediaUrl(String(r?.artworkUrl100 || '').replace(/100x100bb/i, '500x500bb'));
        out.push({
          id: `it-${String(r.trackId || out.length)}`,
          title: String(r.trackName || 'Untitled Track').trim(),
          artist: String(r.artistName || 'Unknown Artist').trim(),
          album: String(r.collectionName || r.trackName || '').trim(),
          artwork: art,
          durationSec: Math.round((Number(r.trackTimeMillis) || 30000) / 1000),
          year: r.releaseDate ? String(r.releaseDate).slice(0, 4) : '',
          language: 'global',
          playCount: 0,
          streamUrl: preview,
          streamUrls: { high: preview, medium: preview, low: preview },
          source: 'itunes',
        });
      }
      return out;
    } catch {
      return [];
    }
  };

  const fetchMergedPlaylistTracks = async (
    queries: Array<{ q: string; page?: number; limit?: number }>,
    maxCount: number = 40
  ): Promise<NormalizedMusicTrack[]> => {
    const batches = await Promise.all(
      queries.map((entry) =>
        fetchMusicTracksFromUpstreams(entry.q, entry.limit || 22, entry.page || 1).catch(() => [])
      )
    );
    const seenIds = new Set<string>();
    const seenTitleArtist = new Set<string>();
    const merged: NormalizedMusicTrack[] = [];
    for (const batch of batches) {
      for (const t of batch) {
        if (!t || !t.id || seenIds.has(t.id)) continue;
        const normKey = `${t.title.toLowerCase().replace(/[^a-z0-9]/g, '')}::${t.artist
          .toLowerCase()
          .split(',')[0]
          .replace(/[^a-z0-9]/g, '')}`;
        if (seenTitleArtist.has(normKey)) continue;
        seenIds.add(t.id);
        seenTitleArtist.add(normKey);
        merged.push(t);
        if (merged.length >= maxCount) return merged;
      }
    }
    return merged;
  };

  const musicSearchCache = new Map<string, { data: any; ts: number }>();
  let musicHomeCache: { data: any; ts: number } | null = null;

  app.get('/api/music/search', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const limit = Math.max(1, Math.min(40, Number(req.query.limit) || 28));
    const page = Math.max(1, Math.min(10, Number(req.query.page) || 1));
    if (q.length < 2) {
      return res.json({ success: true, tracks: [], page, hasMore: false });
    }
    const cacheKey = `${q.toLowerCase()}::${limit}::${page}`;
    const cached = musicSearchCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < 10 * 60 * 1000) {
      res.setHeader('Cache-Control', 'public, max-age=300');
      return res.json(cached.data);
    }
    try {
      const tracks = await fetchMusicTracksFromUpstreams(q, limit, page);
      const payload = {
        success: true,
        tracks,
        page,
        hasMore: tracks.length >= Math.min(12, limit - 4),
      };
      if (musicSearchCache.size > 400) {
        const oldest = musicSearchCache.keys().next().value;
        if (oldest) musicSearchCache.delete(oldest);
      }
      musicSearchCache.set(cacheKey, { data: payload, ts: Date.now() });
      res.setHeader('Cache-Control', 'public, max-age=300');
      return res.json(payload);
    } catch {
      return res.json({ success: false, tracks: [], page, hasMore: false });
    }
  });

  app.get('/api/music/home', async (_req, res) => {
    if (musicHomeCache && Date.now() - musicHomeCache.ts < 30 * 60 * 1000) {
      res.setHeader('Cache-Control', 'public, max-age=600');
      return res.json(musicHomeCache.data);
    }

    const playlistDefs = [
      {
        id: 'sidhu-legend',
        title: 'Sidhu Moose Wala · Legend',
        subtitle: '295, So High, Same Beef, The Last Ride, Levels & Moosetape',
        category: 'sidhu',
        accent: '#1DB954',
        queries: [
          { q: 'Sidhu Moose Wala', page: 1, limit: 35 },
          { q: 'Sidhu Moose Wala', page: 2, limit: 35 },
          { q: '295 So High Levels Sidhu Moose Wala', page: 1, limit: 25 },
        ],
        maxCount: 58,
      },
      {
        id: 'sidhu-unstoppable',
        title: 'Sidhu · Moosetape & Anthems',
        subtitle: 'Moosetape, Old Skool, SYL, Drippy, Calaboose & Regret',
        category: 'sidhu',
        accent: '#F59E0B',
        queries: [
          { q: 'Sidhu Moose Wala Moosetape', page: 1, limit: 30 },
          { q: 'Sidhu Moose Wala Same Beef Old Skool', page: 1, limit: 28 },
          { q: 'Sidhu Moose Wala SYL Drippy', page: 1, limit: 24 },
        ],
        maxCount: 54,
      },
      {
        id: 'sidhu-albums',
        title: 'Sidhu · PBX 1 & No Name',
        subtitle: 'PBX 1, No Name, Snitches Get Stitches & Rare Tracks',
        category: 'sidhu',
        accent: '#10B981',
        queries: [
          { q: 'Sidhu Moose Wala PBX 1', page: 1, limit: 28 },
          { q: 'Sidhu Moose Wala No Name', page: 1, limit: 24 },
          { q: 'Sidhu Moose Wala Snitches Get Stitches', page: 1, limit: 24 },
        ],
        maxCount: 48,
      },
      {
        id: 'sidhu-collabs',
        title: 'Sidhu · Collabs & Raw Bars',
        subtitle: 'Same Beef, Famous, Dollar, Just Listen, Scapegoat & B-Town',
        category: 'sidhu',
        accent: '#22C55E',
        queries: [
          { q: 'Sidhu Moose Wala Bohemia Sunny Malton', page: 1, limit: 26 },
          { q: 'Sidhu Moose Wala BYG Byrd', page: 1, limit: 26 },
          { q: 'Sidhu Moose Wala Dollar Famous', page: 1, limit: 22 },
        ],
        maxCount: 46,
      },
      {
        id: 'punjabi-top',
        title: 'Punjabi Top 50',
        subtitle: 'Karan Aujla, Diljit Dosanjh, Shubh & AP Dhillon',
        category: 'punjabi',
        accent: '#E11D48',
        queries: [
          { q: 'Punjabi Hits 2025', page: 1, limit: 32 },
          { q: 'Punjabi Trending Songs', page: 1, limit: 30 },
          { q: 'Punjabi Hits', page: 2, limit: 28 },
        ],
        maxCount: 55,
      },
      {
        id: 'punjabi-aujla-diljit',
        title: 'Karan Aujla & Diljit Hits',
        subtitle: 'Softly, Tauba Tauba, Lover, G.O.A.T., Winning Speech & 52 Bars',
        category: 'punjabi',
        accent: '#F97316',
        queries: [
          { q: 'Karan Aujla Punjabi Songs', page: 1, limit: 30 },
          { q: 'Diljit Dosanjh Punjabi Hits', page: 1, limit: 30 },
          { q: 'Karan Aujla Diljit Dosanjh', page: 2, limit: 24 },
        ],
        maxCount: 54,
      },
      {
        id: 'punjabi-drive',
        title: 'Shubh, AP Dhillon & Drive',
        subtitle: 'Cheques, Excuses, Brown Munde, Arjan Dhillon & Talwiinder',
        category: 'punjabi',
        accent: '#EC4899',
        queries: [
          { q: 'Shubh Punjabi Songs', page: 1, limit: 28 },
          { q: 'AP Dhillon Gurinder Gill', page: 1, limit: 26 },
          { q: 'Arjan Dhillon Talwiinder Punjabi', page: 1, limit: 26 },
        ],
        maxCount: 50,
      },
      {
        id: 'punjabi-bhangra',
        title: 'Punjabi Bhangra & Bass',
        subtitle: 'Guru Randhawa, Parmish Verma, Ammy Virk & Harrdy Sandhu',
        category: 'punjabi',
        accent: '#EF4444',
        queries: [
          { q: 'Guru Randhawa Harrdy Sandhu Punjabi', page: 1, limit: 26 },
          { q: 'Parmish Verma Ammy Virk Jass Manak', page: 1, limit: 26 },
          { q: 'Punjabi Bhangra Party Hits', page: 1, limit: 24 },
        ],
        maxCount: 48,
      },
      {
        id: 'hindi-trending',
        title: 'Top Hindi Hits 2025',
        subtitle: 'Bollywood Trending, Pritam, Vishal Mishra & New Releases',
        category: 'hindi',
        accent: '#1DB954',
        queries: [
          { q: 'Bollywood Hits 2025 Hindi', page: 1, limit: 32 },
          { q: 'Hindi Trending Songs Pritam', page: 1, limit: 30 },
          { q: 'Latest Hindi Film Songs', page: 1, limit: 28 },
        ],
        maxCount: 55,
      },
      {
        id: 'hindi-arijit',
        title: 'Arijit Singh · Best Collection',
        subtitle: 'Tum Hi Ho, Kesariya, Chaleya, Apna Bana Le & Agar Tum Saath Ho',
        category: 'hindi',
        accent: '#14B8A6',
        queries: [
          { q: 'Arijit Singh Best Hindi Songs', page: 1, limit: 34 },
          { q: 'Arijit Singh Best Hindi Songs', page: 2, limit: 30 },
          { q: 'Arijit Singh Sad Romantic Hindi', page: 1, limit: 26 },
        ],
        maxCount: 55,
      },
      {
        id: 'hindi-romance',
        title: 'Bollywood Love & Heartbreak',
        subtitle: 'Atif Aslam, Shreya Ghoshal, Jubin Nautiyal & Darshan Raval',
        category: 'hindi',
        accent: '#F43F5E',
        queries: [
          { q: 'Atif Aslam Shreya Ghoshal Hindi', page: 1, limit: 28 },
          { q: 'Jubin Nautiyal Vishal Mishra Hindi', page: 1, limit: 28 },
          { q: 'Darshan Raval Armaan Malik Hindi', page: 1, limit: 24 },
        ],
        maxCount: 52,
      },
      {
        id: 'hindi-party',
        title: 'Bollywood Dance & Party',
        subtitle: 'Badshah, Yo Yo Honey Singh, Neha Kakkar & Club Anthems',
        category: 'hindi',
        accent: '#A855F7',
        queries: [
          { q: 'Badshah Yo Yo Honey Singh Hindi', page: 1, limit: 28 },
          { q: 'Bollywood Party Dance Hits', page: 1, limit: 28 },
          { q: 'Neha Kakkar Mika Singh Hindi', page: 1, limit: 24 },
        ],
        maxCount: 48,
      },
      {
        id: 'hindi-evergreen',
        title: 'Evergreen Hindi Classics',
        subtitle: 'KK, Sonu Nigam, Udit Narayan, Kumar Sanu & 2000s Gold',
        category: 'hindi',
        accent: '#FB923C',
        queries: [
          { q: 'KK Sonu Nigam Hindi Hits', page: 1, limit: 28 },
          { q: '2000s Bollywood Evergreen Hindi', page: 1, limit: 26 },
          { q: 'Udit Narayan Kumar Sanu Hindi', page: 1, limit: 24 },
        ],
        maxCount: 48,
      },
      {
        id: 'lofi-chill',
        title: 'Hindi Lo-Fi & Slowed',
        subtitle: 'Slowed Reverb, Midnight Chill & Study Beats',
        category: 'lofi',
        accent: '#8B5CF6',
        queries: [
          { q: 'Hindi Lofi Slowed Reverb', page: 1, limit: 30 },
          { q: 'Bollywood Lofi Mix', page: 1, limit: 24 },
        ],
        maxCount: 36,
      },
      {
        id: 'lofi-punjabi',
        title: 'Midnight Punjabi Lo-Fi',
        subtitle: 'Slowed Punjabi Vibes, Late Night Acoustic & Reverb',
        category: 'lofi',
        accent: '#6366F1',
        queries: [
          { q: 'Punjabi Lofi Slowed Reverb', page: 1, limit: 28 },
          { q: 'Sidhu Moose Wala Slowed Reverb', page: 1, limit: 20 },
        ],
        maxCount: 32,
      },
      {
        id: 'anime-ost',
        title: 'Anime & Phonk OST',
        subtitle: 'Demon Slayer, Naruto, Jujutsu Kaisen & High Energy',
        category: 'anime',
        accent: '#F47521',
        queries: [
          { q: 'Anime Opening OST', page: 1, limit: 22 },
          { q: 'Phonk Workout Remix', page: 1, limit: 20 },
        ],
        maxCount: 32,
      },
      {
        id: 'global-pop',
        title: 'Global Top Hits',
        subtitle: 'The Weeknd, Billie Eilish, Dua Lipa & Ed Sheeran',
        category: 'global',
        accent: '#3B82F6',
        queries: [
          { q: 'The Weeknd Billie Eilish Dua Lipa', page: 1, limit: 26 },
          { q: 'English Pop Hits 2025', page: 1, limit: 24 },
        ],
        maxCount: 34,
      },
    ];

    try {
      const resolvedLists: any[] = [];
      for (let i = 0; i < playlistDefs.length; i += 4) {
        const batch = playlistDefs.slice(i, i + 4);
        const batchResults = await Promise.all(
          batch.map(async (pl) => {
            const tracks = await fetchMergedPlaylistTracks(pl.queries, pl.maxCount);
            return {
              id: pl.id,
              title: pl.title,
              subtitle: pl.subtitle,
              category: pl.category,
              accent: pl.accent,
              coverUrl: tracks[0]?.artwork || '',
              tracks,
            };
          })
        );
        resolvedLists.push(...batchResults);
      }
      const nonEmpty = resolvedLists.filter((pl) => pl.tracks.length > 0);
      const payload = { success: true, playlists: nonEmpty };
      if (nonEmpty.length > 0) {
        musicHomeCache = { data: payload, ts: Date.now() };
      }
      res.setHeader('Cache-Control', 'public, max-age=600');
      return res.json(payload);
    } catch {
      return res.json({ success: false, playlists: [] });
    }
  });

  app.post('/api/tmdb/sync', verifyMasterAdmin, async (_req, res) => {
    try {
      const result = await syncMovies('manual');
      res.json({ success: true, ...result });
    } catch (error: any) {
      res.status(500).json({ success: false, error: error.message });
    }
  });

  app.get('/api/tmdb/instant-fetch', async (req, res) => {
    const rawQuery = typeof req.query.query === 'string' ? req.query.query.trim() : '';
    if (!rawQuery) return res.status(400).json({ success: false, error: 'Query is required' });

    const stopWords = new Set(['the', 'a', 'an', 'of', 'with', 'in', 'on', 'to', 'and', 'or', 'for', 'from', 'at', 'by', 'is', 'it', 'as']);
    const scoreCandidate = (queryStr: string, r: any): number => {
      const q = queryStr.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
      const t = String(r?.title || r?.name || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
      const o = String(r?.original_title || r?.original_name || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!q || (!t && !o)) return 0;
      if (t === q || o === q) return 100;
      if (t.startsWith(q) || o.startsWith(q)) return 85;
      if (t.includes(q) || o.includes(q)) return 75;
      const allWords = q.split(/\s+/).filter((w) => w.length >= 2);
      const words = allWords.filter((w) => !stopWords.has(w));
      const checkWords = words.length > 0 ? words : allWords;
      if (checkWords.length === 0) return 0;
      const hayWords = new Set(`${t} ${o}`.split(/\s+/).filter(Boolean));
      const matched = checkWords.filter((w) => hayWords.has(w) || t.includes(w) || o.includes(w)).length;
      if (matched === 0) return 0;
      const ratio = matched / checkWords.length;
      return ratio >= 0.7 ? Math.round(55 + ratio * 25) : Math.round(ratio * 45);
    };

    try {
      const cleanedQuery = rawQuery
        .replace(/[_-]+/g, ' ')
        .replace(/\b(?:s\d+e\d+|season\s*\d+|episode\s*\d+|ep\s*\d+|part\s*\d+|movie\s*\d+)\b/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      const hintQuery = /episode[_\s-]*55|mond56869\/221/i.test(rawQuery) ? 'Black Clover' : '';
      const hasAlpha = (s: string) => s.replace(/[^a-zA-Z\u3040-\u30ff\u4e00-\u9faf\u0900-\u097f]/g, '').length >= 2;
      const candidates = Array.from(new Set([hintQuery, cleanedQuery].filter((q) => hasAlpha(q))));
      let item: any = null;

      for (const q of candidates) {
        const data = await fetchTMDBMovies('/search/multi', { query: q });
        const scored = (data.results || [])
          .filter((r: any) => r && r.media_type !== 'person' && (r.poster_path || r.backdrop_path))
          .map((r: any) => ({ r, score: scoreCandidate(q, r) }))
          .filter((entry: any) => entry.score >= 65)
          .sort((a: any, b: any) => b.score - a.score);
        if (scored.length > 0) {
          item = scored[0].r;
          break;
        }
      }

      if (item) {
        const isSeries = item.media_type === 'tv' || (!item.title && Boolean(item.name));
        const mediaPath = isSeries ? `/tv/${item.id}` : `/movie/${item.id}`;
        const [details, videosData] = await Promise.all([
          fetchTMDBMovies(mediaPath).catch(() => null),
          fetchTMDBMovies(`${mediaPath}/videos`).catch(() => null),
        ]);
        const trailerObj = videosData?.results?.find(
          (v: any) => v.type === 'Trailer' && v.site === 'YouTube'
        );
        const trailer = trailerObj ? `https://www.youtube.com/watch?v=${trailerObj.key}` : '';

        const detectedCategory = classifyTmdbEntryCategory({
          ...item,
          genre_ids: details?.genres ? details.genres.map((g: any) => g.id) : item.genre_ids,
        });

        return res.json({
          success: true,
          title: item.title || item.name || '',
          overview: item.overview || details?.overview || '',
          poster_url: item.poster_path ? `https://image.tmdb.org/t/p/w500${item.poster_path}` : '',
          backdrop_url: item.backdrop_path ? `https://image.tmdb.org/t/p/w1280${item.backdrop_path}` : '',
          year: (item.release_date || item.first_air_date || '').split('-')[0] || '2025',
          rating: item.vote_average ? Number(item.vote_average).toFixed(1) : '4.8',
          type: isSeries ? 'Series' : 'Movie',
          trailerUrl: trailer,
          genres: details?.genres ? details.genres.map((g: any) => g.name).join(', ') : '',
          category: isSeries && detectedCategory !== 'Bollywood Movies' ? 'Anime' : detectedCategory,
          originalLanguage: String(item.original_language || '').toLowerCase(),
          tmdbId: item.id,
        });
      }
      return res.json({ success: false, error: 'No matching results found on TMDB' });
    } catch (error: any) {
      console.error('Server TMDB Instant Fetch error:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  });

  app.get('/api/tmdb/search', verifyMasterAdmin, async (req, res) => {
    const query = req.query.query as string;
    const type = (req.query.type as string) || 'movie';
    if (!query) return res.status(400).json({ success: false, error: 'Query is required' });

    try {
      let endpoint = '';
      if (type === 'multi') endpoint = '/search/multi';
      else if (type === 'tv') endpoint = '/search/tv';
      else endpoint = '/search/movie';
      
      const data = await fetchTMDBMovies(endpoint, { query });
      res.json(data);
    } catch (error: any) {
      res.status(500).json({ success: false, error: error.message });
    }
  });

  app.get('/api/tmdb/details/:id', verifyMasterAdmin, async (req, res) => {
    const { id } = req.params;
    const type = (req.query.type as string) || 'movie';
    try {
      const endpoint = type === 'tv' ? `/tv/${id}` : `/movie/${id}`;
      const data = await fetchTMDBMovies(endpoint);
      const trailer = await getMovieTrailer(Number(id));
      res.json({ ...data, trailerUrl: trailer });
    } catch (error: any) {
      res.status(500).json({ success: false, error: error.message });
    }
  });

  app.get('/api/tmdb/history', verifyMasterAdmin, async (_req, res) => {
    if (!canUseAdminFirestore()) {
      return res.json([]);
    }
    try {
      const snap = await getAdminDb().collection('sync_history').orderBy('timestamp', 'desc').limit(10).get();
      const history = snap.docs.map((doc: any) => doc.data());
      res.json(history);
    } catch (err) {
      markAdminFirestoreUnavailable(err);
      res.json([]);
    }
  });

  // =========================================================================
  // REAL-TIME USER & GUEST SESSION REGISTRY (Strict 55s Online Window)
  // =========================================================================
  const SERVER_ONLINE_HEARTBEAT_WINDOW_MS = 55_000;
  const LIVE_SESSIONS_CACHE_FILE = path.join(__dirname, '.anivora-user-sessions-cache.json');
  const liveRegisteredUsersStore = new Map<string, Record<string, any>>();
  const liveGuestUsersStore = new Map<string, Record<string, any>>();
  let liveSessionsFlushTimer: ReturnType<typeof setTimeout> | null = null;

  const isSyntheticServerId = (rawId: unknown): boolean => {
    const clean = String(rawId || '').trim().toLowerCase();
    if (!clean) return true;
    return (
      clean.startsWith('demo_') ||
      clean.startsWith('fake_') ||
      clean.startsWith('placeholder_') ||
      clean.startsWith('mock_') ||
      clean.startsWith('test_') ||
      clean.startsWith('sample_') ||
      clean.startsWith('seed_') ||
      clean.startsWith('sim_') ||
      clean.startsWith('bot_') ||
      clean.startsWith('guest_demo') ||
      clean.startsWith('guest_fake') ||
      clean.startsWith('guest_test') ||
      clean.startsWith('guest_placeholder') ||
      clean.startsWith('guest_mock') ||
      clean.startsWith('guest_sample') ||
      clean.startsWith('guest_seed') ||
      clean.startsWith('guest_sim') ||
      clean.startsWith('guest_bot')
    );
  };

  const isSyntheticServerEmail = (rawEmail: unknown): boolean => {
    const email = String(rawEmail || '').trim().toLowerCase();
    if (!email) return false;
    return (
      email.endsWith('@anivora.local') ||
      email.endsWith('@guest.anivora.local') ||
      email.endsWith('@anivora.guest') ||
      email.endsWith('@google.user') ||
      email.endsWith('@example.com') ||
      email.endsWith('@example.org') ||
      email.endsWith('@example.net') ||
      email.endsWith('@test.local') ||
      email.endsWith('@placeholder.local') ||
      email.endsWith('@fake.local') ||
      email.endsWith('@mock.local') ||
      email === 'viewer@anivora.com' ||
      email === 'demo@anivora.app' ||
      email === 'guest@anivora.stream' ||
      email === 'test@test.com' ||
      email === 'demo@demo.com' ||
      email === 'fake@fake.com' ||
      email === 'mock@mock.com' ||
      email === 'sample@sample.com'
    );
  };

  const computeStrictServerOnlineFlag = (
    rec: Record<string, any>,
    lastActivityMs: number,
    nowMs: number = Date.now()
  ): boolean => {
    if (!rec || rec.isOnline === false) return false;
    if (!Number.isFinite(lastActivityMs) || lastActivityMs <= 0) return false;
    const revokedAt = Number(rec.sessionRevokedAt || 0);
    if (Number.isFinite(revokedAt) && revokedAt > 0 && revokedAt >= lastActivityMs) return false;
    return nowMs - lastActivityMs < SERVER_ONLINE_HEARTBEAT_WINDOW_MS;
  };

  const loadLiveSessionsFromDisk = () => {
    try {
      if (!fs.existsSync(LIVE_SESSIONS_CACHE_FILE)) return;
      const raw = fs.readFileSync(LIVE_SESSIONS_CACHE_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      const now = Date.now();
      if (Array.isArray(parsed?.registeredUsers)) {
        for (const u of parsed.registeredUsers) {
          const uid = String(u?.uid || u?.id || '').trim();
          const email = String(u?.email || '').trim().toLowerCase();
          if (uid && !uid.startsWith('guest_') && !isSyntheticServerId(uid) && !isSyntheticServerEmail(email)) {
            const lastBeat = Number(u?.lastActiveAt || 0);
            liveRegisteredUsersStore.set(uid, {
              ...u,
              isOnline: computeStrictServerOnlineFlag(u, lastBeat, now),
            });
          }
        }
      }
      if (Array.isArray(parsed?.guestUsers)) {
        for (const g of parsed.guestUsers) {
          const gid = String(g?.guestId || '').trim();
          if (gid && gid.startsWith('guest_') && !isSyntheticServerId(gid)) {
            const lastBeat = Math.max(Number(g?.lastHeartbeat || 0), Number(g?.lastActiveAt || 0));
            liveGuestUsersStore.set(gid, {
              ...g,
              isOnline: computeStrictServerOnlineFlag(g, lastBeat, now),
            });
          }
        }
      }
    } catch {
      // ignore disk read errors
    }
  };
  loadLiveSessionsFromDisk();

  const scheduleLiveSessionsDiskFlush = () => {
    if (liveSessionsFlushTimer) return;
    liveSessionsFlushTimer = setTimeout(() => {
      liveSessionsFlushTimer = null;
      try {
        // Zero-wipe guard: never overwrite an existing non-empty user/guest registry on disk with 0 entries
        if (
          (liveRegisteredUsersStore.size === 0 || liveGuestUsersStore.size === 0) &&
          fs.existsSync(LIVE_SESSIONS_CACHE_FILE)
        ) {
          loadLiveSessionsFromDisk();
        }
        const registeredUsers = Array.from(liveRegisteredUsersStore.values())
          .sort((a, b) => Number(b.lastActiveAt || 0) - Number(a.lastActiveAt || 0))
          .slice(0, 10000);
        const guestUsers = Array.from(liveGuestUsersStore.values())
          .sort((a, b) => Number(b.lastActiveAt || 0) - Number(a.lastActiveAt || 0))
          .slice(0, 10000);
        const payload = {
          updatedAt: Date.now(),
          registeredUsers,
          guestUsers,
        };
        const tmpFile = `${LIVE_SESSIONS_CACHE_FILE}.tmp`;
        fs.writeFileSync(tmpFile, JSON.stringify(payload), 'utf8');
        fs.renameSync(tmpFile, LIVE_SESSIONS_CACHE_FILE);
      } catch {
        // ignore disk write errors
      }
    }, 800);
  };

  app.post('/api/telemetry/user-session', async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const kind = String(body.kind || '').trim().toLowerCase();
      const now = Date.now();

      if (kind === 'guest' || String(body.guestId || '').startsWith('guest_')) {
        const guestId = String(body.guestId || body.uid || '').trim().slice(0, 64);
        const deviceId = String(body.deviceId || '').trim().slice(0, 64);
        if (!/^guest_[a-zA-Z0-9_-]{4,58}$/.test(guestId) || isSyntheticServerId(guestId)) {
          return res.status(400).json({ success: false, error: 'Invalid guestId' });
        }
        const existing = liveGuestUsersStore.get(guestId);
        const firstSeenAt =
          Number(existing?.firstSeenAt) > 0
            ? Number(existing?.firstSeenAt)
            : Number(body.firstSeenAt) > 0
              ? Number(body.firstSeenAt)
              : now;
        const safeLastActive = Math.max(firstSeenAt, Number(body.lastActiveAt) || now);
        const badgeRaw = String(body.deviceBadge || existing?.deviceBadge || 'Android');
        const deviceBadge =
          badgeRaw === 'Android' || badgeRaw === 'iOS' || badgeRaw === 'PC' ? badgeRaw : 'Android';
        const isRealServerDevId = (id: unknown): boolean => {
          const clean = String(id || '').trim();
          if (!/^dev_[a-zA-Z0-9_-]{8,60}$/.test(clean)) return false;
          const lower = clean.toLowerCase();
          return (
            lower !== 'dev_guest_fallback_01' &&
            lower !== 'dev_registered_user' &&
            !lower.startsWith('dev_unknown') &&
            !lower.startsWith('dev_fallback')
          );
        };
        const resolvedDeviceId = isRealServerDevId(existing?.deviceId)
          ? String(existing?.deviceId).trim()
          : isRealServerDevId(deviceId)
            ? deviceId
            : 'unknown_device';

        const guestRecord = {
          guestId,
          deviceId: resolvedDeviceId,
          deviceInfo: String(body.deviceInfo || existing?.deviceInfo || 'Mobile Device').slice(0, 180),
          deviceBadge,
          firstSeenAt,
          lastActiveAt: safeLastActive,
          lastHeartbeat: Number(body.lastHeartbeat) || safeLastActive,
          isOnline: body.isOnline !== undefined ? Boolean(body.isOnline) : true,
          passUnlockedUntil: Math.max(0, Number(body.passUnlockedUntil ?? existing?.passUnlockedUntil ?? 0) || 0),
          ...(body.currentScreen || existing?.currentScreen
            ? { currentScreen: String(body.currentScreen || existing?.currentScreen).slice(0, 120) }
            : {}),
        };

        liveGuestUsersStore.set(guestId, guestRecord);
        scheduleLiveSessionsDiskFlush();
        if (!existing || body.isLoginEvent) {
          appendServerActivityLog({
            eventType: 'guest_enter',
            uid: guestId,
            email: `${guestId}@anivora.local`,
            username: `Guest ${guestId.replace(/^guest_/i, '').slice(0, 6).toUpperCase()}`,
            accountType: 'guest',
            loginMethod: 'Guest Pass',
            deviceId: resolvedDeviceId,
            deviceBadge,
            deviceInfo: guestRecord.deviceInfo,
            screen: guestRecord.currentScreen || 'Home Hub',
            passUnlockedUntil: guestRecord.passUnlockedUntil,
            details: 'Guest device session opened',
          });
        }

        if (canUseAdminFirestore()) {
          try {
            await getAdminDb().collection('guest_users').doc(guestId).set(guestRecord, { merge: true });
          } catch (err) {
            markAdminFirestoreUnavailable(err);
          }
        }

        return res.json({ success: true, kind: 'guest', guest: guestRecord });
      }

      // Batch Registered Users sync (persists all discovered Firestore/client users into server registry)
      if (Array.isArray(body.users)) {
        const masterUid = getMasterAdminUid();
        let syncedCount = 0;
        for (const item of body.users.slice(0, 10000)) {
          if (!item || typeof item !== 'object') continue;
          const bUid = String(item.uid || item.id || '').trim().slice(0, 128);
          if (!bUid || bUid.startsWith('guest_') || isSyntheticServerId(bUid)) continue;
          const bEmail = String(item.email || '').trim().toLowerCase().slice(0, 180);
          if (isSyntheticServerEmail(bEmail)) continue;
          const prev = liveRegisteredUsersStore.get(bUid);
          const resolvedRole =
            bUid === masterUid || bUid === VERIFIED_OWNER_UID || bEmail === MASTER_ADMIN_OWNER_EMAIL
              ? 'master_admin'
              : 'user';
          const bMethodRaw = String(item.loginMethod || prev?.loginMethod || '').trim();
          const bMethod = bMethodRaw.toLowerCase().includes('google') ? 'Google' : 'Email';
          const bBadgeRaw = String(item.deviceBadge || prev?.deviceBadge || 'Android');
          const bBadge =
            bBadgeRaw === 'Android' || bBadgeRaw === 'iOS' || bBadgeRaw === 'PC' ? bBadgeRaw : 'Android';
          const prevActive = Number(prev?.lastActiveAt || 0);
          const itemActive = Number(item.lastActiveAt || 0);
          const bLastActive = Math.max(prevActive, itemActive);
          const bLastLogin = Math.max(
            Number(prev?.lastLoginAt || 0),
            Number(item.lastLoginAt || bLastActive || 0)
          );
          const bPass = Math.max(
            0,
            Number(item.passUnlockedUntil ?? item.passExpiresAt ?? prev?.passUnlockedUntil ?? 0) || 0
          );
          const mergedBlocked =
            resolvedRole === 'master_admin'
              ? false
              : item.isBlocked !== undefined && itemActive >= prevActive
                ? Boolean(item.isBlocked)
                : Boolean(prev?.isBlocked);
          const mergedRevokedAt = Math.max(
            Number(prev?.sessionRevokedAt || 0),
            Number(item.sessionRevokedAt || 0)
          );
          const rawResolvedOnline =
            mergedBlocked || (mergedRevokedAt > 0 && mergedRevokedAt >= bLastActive)
              ? false
              : itemActive > prevActive
                ? Boolean(item.isOnline)
                : prevActive > itemActive
                  ? Boolean(prev?.isOnline)
                  : item.isOnline === false || prev?.isOnline === false
                    ? false
                    : Boolean(prev?.isOnline && item.isOnline);
          liveRegisteredUsersStore.set(bUid, {
            id: bUid,
            uid: bUid,
            email: bEmail || String(prev?.email || ''),
            username: String(
              item.username ||
                item.displayName ||
                prev?.username ||
                (bEmail ? bEmail.split('@')[0] : 'AniVora User')
            ).slice(0, 120),
            avatar: String(item.avatar || prev?.avatar || '/anivora-logo.png'),
            avatarUrl: String(item.avatarUrl || item.avatar || prev?.avatarUrl || '/anivora-logo.png'),
            role: resolvedRole,
            loginMethod: bMethod,
            deviceId: String(item.deviceId || prev?.deviceId || 'dev_registered_user').slice(0, 64),
            deviceInfo: String(item.deviceInfo || prev?.deviceInfo || 'Web / Mobile App').slice(0, 180),
            deviceBadge: bBadge,
            createdAt: String(prev?.createdAt || item.createdAt || new Date(now).toISOString()),
            lastLoginAt: bLastLogin,
            lastActiveAt: bLastActive,
            isOnline:
              rawResolvedOnline &&
              bLastActive > 0 &&
              now - bLastActive < SERVER_ONLINE_HEARTBEAT_WINDOW_MS,
            isBlocked: mergedBlocked,
            ...(mergedRevokedAt > 0 ? { sessionRevokedAt: mergedRevokedAt } : {}),
            passUnlockedUntil: bPass,
            passExpiresAt: bPass,
            currentScreen: String(item.currentScreen || prev?.currentScreen || 'Home Hub').slice(0, 120),
          });
          syncedCount += 1;
        }
        if (syncedCount > 0) {
          scheduleLiveSessionsDiskFlush();
        }
        return res.json({ success: true, kind: 'batch_registered', syncedCount });
      }

      // Batch Guest Users sync (persists all discovered Firestore/client guests into server registry)
      if (Array.isArray(body.guests)) {
        let syncedCount = 0;
        const isRealServerDevId = (id: unknown): boolean => {
          const clean = String(id || '').trim();
          if (!/^dev_[a-zA-Z0-9_-]{8,60}$/.test(clean)) return false;
          const lower = clean.toLowerCase();
          return (
            lower !== 'dev_guest_fallback_01' &&
            lower !== 'dev_registered_user' &&
            !lower.startsWith('dev_unknown') &&
            !lower.startsWith('dev_fallback')
          );
        };
        for (const item of body.guests.slice(0, 10000)) {
          if (!item || typeof item !== 'object') continue;
          const gId = String(item.guestId || item.uid || '').trim().slice(0, 64);
          if (!/^guest_[a-zA-Z0-9_-]{4,58}$/.test(gId) || isSyntheticServerId(gId)) continue;
          const prev = liveGuestUsersStore.get(gId);
          const resolvedDeviceId = isRealServerDevId(prev?.deviceId)
            ? String(prev?.deviceId).trim()
            : isRealServerDevId(item.deviceId)
              ? String(item.deviceId).trim()
              : 'unknown_device';
          const prevBeat = Math.max(Number(prev?.lastHeartbeat || 0), Number(prev?.lastActiveAt || 0));
          const itemBeat = Math.max(Number(item.lastHeartbeat || 0), Number(item.lastActiveAt || 0));
          const mergedFirstSeen = Math.min(
            Number(prev?.firstSeenAt) > 0 ? Number(prev?.firstSeenAt) : Number(item.firstSeenAt) || now,
            Number(item.firstSeenAt) > 0 ? Number(item.firstSeenAt) : Number(prev?.firstSeenAt) || now
          );
          const mergedLastActive = Math.max(mergedFirstSeen, Number(prev?.lastActiveAt || 0), Number(item.lastActiveAt || 0));
          const mergedLastBeat = Math.max(prevBeat, itemBeat, mergedLastActive);
          const badgeRaw = String(item.deviceBadge || prev?.deviceBadge || 'Android');
          const deviceBadge =
            badgeRaw === 'Android' || badgeRaw === 'iOS' || badgeRaw === 'PC' ? badgeRaw : 'Android';
          const isBlocked =
            item.isBlocked !== undefined && (itemBeat >= prevBeat || Number(item.blockedAt || 0) >= Number(prev?.blockedAt || 0))
              ? Boolean(item.isBlocked)
              : Boolean(prev?.isBlocked);
          const mergedRevokedAt = Math.max(
            Number(prev?.sessionRevokedAt || 0),
            Number(item.sessionRevokedAt || 0)
          );
          const rawMergedOnline =
            isBlocked || (mergedRevokedAt > 0 && mergedRevokedAt >= mergedLastBeat)
              ? false
              : itemBeat > prevBeat
                ? Boolean(item.isOnline)
                : prevBeat > itemBeat
                  ? Boolean(prev?.isOnline)
                  : item.isOnline === false || prev?.isOnline === false
                    ? false
                    : Boolean(prev?.isOnline && item.isOnline);
          const mergedOnline =
            rawMergedOnline &&
            mergedLastBeat > 0 &&
            now - mergedLastBeat < SERVER_ONLINE_HEARTBEAT_WINDOW_MS;
          liveGuestUsersStore.set(gId, {
            ...prev,
            ...item,
            guestId: gId,
            deviceId: resolvedDeviceId,
            deviceInfo: String(item.deviceInfo || prev?.deviceInfo || 'Mobile Device').slice(0, 180),
            deviceBadge,
            firstSeenAt: mergedFirstSeen,
            lastActiveAt: mergedLastActive,
            lastHeartbeat: mergedLastBeat,
            isOnline: mergedOnline,
            passUnlockedUntil: Math.max(0, Number(item.passUnlockedUntil ?? prev?.passUnlockedUntil ?? 0) || 0),
            isBlocked,
            ...(mergedRevokedAt > 0 ? { sessionRevokedAt: mergedRevokedAt } : {}),
            currentScreen: String(
              (itemBeat >= prevBeat ? item.currentScreen : prev?.currentScreen) ||
                item.currentScreen ||
                prev?.currentScreen ||
                'Home Hub'
            ).slice(0, 120),
          });
          syncedCount += 1;
        }
        if (syncedCount > 0) {
          scheduleLiveSessionsDiskFlush();
        }
        return res.json({ success: true, kind: 'batch_guests', syncedCount });
      }

      // Registered / Signed-In User session sync (Google or Email/Password)
      const uid = String(body.uid || body.id || '').trim().slice(0, 128);
      const email = String(body.email || '').trim().toLowerCase().slice(0, 180);
      if (!uid || uid.startsWith('guest_') || isSyntheticServerId(uid) || isSyntheticServerEmail(email)) {
        return res.status(400).json({ success: false, error: 'Invalid user uid' });
      }

      const isLoginEvent = Boolean(body.isLoginEvent);
      const masterUid = getMasterAdminUid();
      const existing = liveRegisteredUsersStore.get(uid);
      const resolvedRole =
        uid === masterUid || uid === VERIFIED_OWNER_UID || email === MASTER_ADMIN_OWNER_EMAIL
          ? 'master_admin'
          : 'user';
      const rawMethod = String(body.loginMethod || existing?.loginMethod || '').trim();
      const loginMethod =
        rawMethod.toLowerCase().includes('google')
          ? 'Google'
          : rawMethod.toLowerCase().includes('email') || rawMethod.toLowerCase().includes('password')
            ? 'Email'
            : email.endsWith('@gmail.com') && !rawMethod
              ? 'Google'
              : 'Email';

      const badgeRaw = String(body.deviceBadge || existing?.deviceBadge || 'Android');
      const deviceBadge =
        badgeRaw === 'Android' || badgeRaw === 'iOS' || badgeRaw === 'PC' ? badgeRaw : 'Android';
      const createdAt =
        String(existing?.createdAt || body.createdAt || new Date(now).toISOString());
      const lastActiveAt = Number(body.lastActiveAt) || now;
      const lastLoginAt = Number(body.lastLoginAt || existing?.lastLoginAt || lastActiveAt);
      const passUnlockedUntil = Math.max(
        0,
        Number(body.passUnlockedUntil ?? body.passExpiresAt ?? existing?.passUnlockedUntil ?? existing?.passExpiresAt ?? 0) || 0
      );

      const incomingName = String(body.username || body.displayName || '').trim();
      const incomingAvatar = String(body.avatar || '').trim();
      const incomingAvatarUrl = String(body.avatarUrl || body.avatar || '').trim();
      const resolvedUsername = String(
        (incomingName && incomingName !== 'AniVora User' ? incomingName : '') ||
          existing?.username ||
          (email ? email.split('@')[0] : 'AniVora User')
      ).slice(0, 120);
      const resolvedAvatar = String(
        (incomingAvatar && incomingAvatar !== '/anivora-logo.png' ? incomingAvatar : '') ||
          existing?.avatar ||
          incomingAvatar ||
          '/anivora-logo.png'
      );
      const resolvedAvatarUrl = String(
        (incomingAvatarUrl && incomingAvatarUrl !== '/anivora-logo.png' ? incomingAvatarUrl : '') ||
          existing?.avatarUrl ||
          resolvedAvatar
      );

      const existingBlocked = resolvedRole !== 'master_admin' && Boolean(existing?.isBlocked);
      const nextLastActiveAt = Math.max(Number(existing?.lastActiveAt || 0), lastActiveAt);
      const nextIsOnline = existingBlocked
        ? false
        : body.isOnline !== undefined
          ? Boolean(body.isOnline)
          : true;

      const userRecord = {
        id: uid,
        uid,
        email: email || String(existing?.email || ''),
        username: resolvedUsername,
        avatar: resolvedAvatar,
        avatarUrl: resolvedAvatarUrl,
        role: resolvedRole,
        loginMethod,
        deviceId: String(body.deviceId || existing?.deviceId || 'dev_registered_user').slice(0, 64),
        deviceInfo: String(body.deviceInfo || existing?.deviceInfo || 'Web / Mobile App').slice(0, 180),
        deviceBadge,
        createdAt,
        lastLoginAt: Math.max(Number(existing?.lastLoginAt || 0), lastLoginAt),
        lastActiveAt: nextLastActiveAt,
        isOnline: nextIsOnline,
        isBlocked: existingBlocked,
        passUnlockedUntil,
        passExpiresAt: passUnlockedUntil,
        currentScreen: String(body.currentScreen || existing?.currentScreen || 'Home Hub').slice(0, 120),
      };

      liveRegisteredUsersStore.set(uid, userRecord);
      scheduleLiveSessionsDiskFlush();
      if (isLoginEvent || !existing) {
        appendServerActivityLog({
          eventType: isLoginEvent
            ? loginMethod.toLowerCase().includes('google')
              ? 'login_google'
              : 'login_email'
            : 'app_open',
          uid,
          email: userRecord.email,
          username: userRecord.username,
          accountType:
            userRecord.email === 'taniyaop29@gmail.com' ? 'admin' : 'registered',
          loginMethod: userRecord.loginMethod,
          deviceId: userRecord.deviceId,
          deviceBadge: userRecord.deviceBadge,
          deviceInfo: userRecord.deviceInfo,
          screen: userRecord.currentScreen,
          passUnlockedUntil: userRecord.passUnlockedUntil,
          details: isLoginEvent ? `Signed in via ${userRecord.loginMethod}` : 'Session synced',
        });
      }

      if (canUseAdminFirestore()) {
        try {
          const firestoreUserPayload = {
            ...userRecord,
            role: 'user',
          };
          await getAdminDb().collection('users').doc(uid).set(firestoreUserPayload, { merge: true });
        } catch (err) {
          markAdminFirestoreUnavailable(err);
        }
      }

      return res.json({ success: true, kind: 'registered', user: userRecord });
    } catch {
      return res.status(500).json({ success: false, error: 'Failed to sync session telemetry' });
    }
  });

  // =========================================================================
  // ADMIN ACTIVITY LOGS (APP OPENS, LOGINS, GUEST ENTERS, 24H UNLOCKS)
  // =========================================================================
  const ACTIVITY_LOGS_CACHE_FILE = path.join(__dirname, '.anivora-activity-logs.json');
  const MAX_ACTIVITY_LOGS = 600;

  interface ServerActivityLogEntry {
    id: string;
    eventType:
      | 'app_open'
      | 'login_google'
      | 'login_email'
      | 'signup_email'
      | 'guest_enter'
      | 'pass_unlocked'
      | 'gate_blocked'
      | 'logout';
    timestamp: number;
    isoTime: string;
    uid: string;
    email: string;
    username: string;
    accountType: 'registered' | 'guest' | 'admin';
    loginMethod: string;
    deviceId: string;
    deviceBadge: string;
    deviceInfo: string;
    screen: string;
    passUnlockedUntil: number;
    details: string;
  }

  let serverActivityLogsStore: ServerActivityLogEntry[] = [];
  let activityLogsFlushTimer: ReturnType<typeof setTimeout> | null = null;

  try {
    if (fs.existsSync(ACTIVITY_LOGS_CACHE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(ACTIVITY_LOGS_CACHE_FILE, 'utf8'));
      if (Array.isArray(parsed?.logs)) {
        serverActivityLogsStore = parsed.logs
          .filter((item: any) => item && typeof item.timestamp === 'number')
          .slice(0, MAX_ACTIVITY_LOGS);
      }
    }
  } catch {
    // ignore corrupt disk cache
  }

  const scheduleActivityLogsDiskFlush = () => {
    if (activityLogsFlushTimer) return;
    activityLogsFlushTimer = setTimeout(() => {
      activityLogsFlushTimer = null;
      try {
        fs.writeFile(
          ACTIVITY_LOGS_CACHE_FILE,
          JSON.stringify({
            updatedAt: Date.now(),
            logs: serverActivityLogsStore.slice(0, MAX_ACTIVITY_LOGS),
          }),
          () => {}
        );
      } catch {
        // ignore write errors
      }
    }, 1000);
  };

  const ALLOWED_ACTIVITY_EVENTS = new Set<ServerActivityLogEntry['eventType']>([
    'app_open',
    'login_google',
    'login_email',
    'signup_email',
    'guest_enter',
    'pass_unlocked',
    'gate_blocked',
    'logout',
  ]);

  function appendServerActivityLog(input: {
    eventType: ServerActivityLogEntry['eventType'];
    uid?: string;
    email?: string;
    username?: string;
    accountType?: 'registered' | 'guest' | 'admin';
    loginMethod?: string;
    deviceId?: string;
    deviceBadge?: string;
    deviceInfo?: string;
    screen?: string;
    passUnlockedUntil?: number;
    details?: string;
    timestamp?: number;
  }): ServerActivityLogEntry {
    const now =
      typeof input.timestamp === 'number' && Number.isFinite(input.timestamp) && input.timestamp > 0
        ? input.timestamp
        : Date.now();
    const eventType: ServerActivityLogEntry['eventType'] = ALLOWED_ACTIVITY_EVENTS.has(
      input.eventType
    )
      ? input.eventType
      : 'app_open';
    const uid = String(input.uid || 'anonymous').trim().slice(0, 128);
    const email = String(input.email || '').trim().toLowerCase().slice(0, 160);
    const deviceId = String(input.deviceId || '').trim().slice(0, 80);
    const username = String(
      input.username || (email ? email.split('@')[0] : uid.startsWith('guest_') ? 'Guest' : 'Viewer')
    )
      .trim()
      .slice(0, 100);
    const accountType: 'registered' | 'guest' | 'admin' =
      input.accountType ||
      (email === 'taniyaop29@gmail.com'
        ? 'admin'
        : uid.startsWith('guest_') || email.endsWith('@anivora.local') || email.endsWith('@guest.anivora.local')
          ? 'guest'
          : 'registered');

    // Deduplicate rapid repeated app_open or identical login events within 10s
    const recentMatch = serverActivityLogsStore.find(
      (item) =>
        item.eventType === eventType &&
        (item.uid === uid || (deviceId && item.deviceId === deviceId)) &&
        Math.abs(now - item.timestamp) < 10_000
    );
    if (recentMatch) {
      return recentMatch;
    }

    const entry: ServerActivityLogEntry = {
      id: `act_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      eventType,
      timestamp: now,
      isoTime: new Date(now).toISOString(),
      uid,
      email,
      username,
      accountType,
      loginMethod: String(input.loginMethod || (accountType === 'guest' ? 'guest' : 'email'))
        .trim()
        .slice(0, 40),
      deviceId,
      deviceBadge: String(input.deviceBadge || 'Web').trim().slice(0, 40),
      deviceInfo: String(input.deviceInfo || 'Browser').trim().slice(0, 140),
      screen: String(input.screen || 'Home Hub').trim().slice(0, 100),
      passUnlockedUntil: Math.max(0, Number(input.passUnlockedUntil || 0)),
      details: String(input.details || '').trim().slice(0, 220),
    };

    serverActivityLogsStore.unshift(entry);
    if (serverActivityLogsStore.length > MAX_ACTIVITY_LOGS) {
      serverActivityLogsStore = serverActivityLogsStore.slice(0, MAX_ACTIVITY_LOGS);
    }
    scheduleActivityLogsDiskFlush();

    if (canUseAdminFirestore()) {
      void getAdminDb()
        .collection('activity_logs')
        .doc(entry.id)
        .set(entry, { merge: true })
        .catch((err) => markAdminFirestoreUnavailable(err));
    }

    return entry;
  }

  app.post('/api/telemetry/activity-log', (req, res) => {
    try {
      const body = req.body || {};
      const entry = appendServerActivityLog({
        eventType: body.eventType,
        uid: body.uid,
        email: body.email,
        username: body.username,
        accountType: body.accountType,
        loginMethod: body.loginMethod,
        deviceId: body.deviceId,
        deviceBadge: body.deviceBadge,
        deviceInfo: body.deviceInfo,
        screen: body.screen,
        passUnlockedUntil: Number(body.passUnlockedUntil || 0),
        details: body.details,
        timestamp: Number(body.timestamp || Date.now()),
      });
      return res.json({ success: true, entry });
    } catch {
      return res.status(500).json({ success: false, error: 'Failed to log activity' });
    }
  });

  app.get('/api/admin/activity-logs', verifyMasterAdmin, async (req, res) => {
    try {
      const limit = Math.min(400, Math.max(20, Number(req.query.limit || 200)));
      const mergedMap = new Map<string, ServerActivityLogEntry>();
      for (const item of serverActivityLogsStore) {
        mergedMap.set(item.id, item);
      }

      if (canUseAdminFirestore()) {
        try {
          const snap = await getAdminDb()
            .collection('activity_logs')
            .orderBy('timestamp', 'desc')
            .limit(limit)
            .get();
          snap.docs.forEach((doc: any) => {
            const data = doc.data() as ServerActivityLogEntry;
            if (data && typeof data.timestamp === 'number') {
              mergedMap.set(data.id || doc.id, { ...data, id: data.id || doc.id });
            }
          });
        } catch (err) {
          markAdminFirestoreUnavailable(err);
        }
      }

      const logs = Array.from(mergedMap.values())
        .sort((a, b) => b.timestamp - a.timestamp)
        .slice(0, limit);

      const now = Date.now();
      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);
      const dayStartMs = startOfDay.getTime();

      const opensToday = logs.filter(
        (l) => l.timestamp >= dayStartMs && l.eventType === 'app_open'
      ).length;
      const loginsToday = logs.filter(
        (l) =>
          l.timestamp >= dayStartMs &&
          (l.eventType === 'login_google' ||
            l.eventType === 'login_email' ||
            l.eventType === 'signup_email')
      ).length;
      const guestEntersToday = logs.filter(
        (l) => l.timestamp >= dayStartMs && l.eventType === 'guest_enter'
      ).length;
      const unlocksToday = logs.filter(
        (l) => l.timestamp >= dayStartMs && l.eventType === 'pass_unlocked'
      ).length;

      let activeRegistered = 0;
      for (const rec of liveRegisteredUsersStore.values()) {
        if (computeStrictServerOnlineFlag(rec, Number(rec.lastActiveAt || 0), now)) {
          activeRegistered += 1;
        }
      }
      let activeGuests = 0;
      for (const rec of liveGuestUsersStore.values()) {
        const beat = Math.max(Number(rec.lastHeartbeat || 0), Number(rec.lastActiveAt || 0));
        if (computeStrictServerOnlineFlag(rec, beat, now)) {
          activeGuests += 1;
        }
      }

      return res.json({
        success: true,
        logs,
        summary: {
          totalEvents: logs.length,
          opensToday,
          loginsToday,
          guestEntersToday,
          unlocksToday,
          activeNow: activeRegistered + activeGuests,
          activeRegistered,
          activeGuests,
          totalRegistered: liveRegisteredUsersStore.size,
          totalGuests: liveGuestUsersStore.size,
        },
        updatedAt: now,
      });
    } catch {
      return res.json({
        success: true,
        logs: serverActivityLogsStore.slice(0, 200),
        summary: {
          totalEvents: serverActivityLogsStore.length,
          opensToday: 0,
          loginsToday: 0,
          guestEntersToday: 0,
          unlocksToday: 0,
          activeNow: 0,
          activeRegistered: 0,
          activeGuests: 0,
          totalRegistered: liveRegisteredUsersStore.size,
          totalGuests: liveGuestUsersStore.size,
        },
        updatedAt: Date.now(),
      });
    }
  });

  // =========================================================================
  // ONE-EMAIL-PER-DEVICE BINDING & ONE-TIME GUEST CLAIM REGISTRY
  // =========================================================================
  const DEVICE_BINDINGS_CACHE_FILE = path.join(__dirname, '.anivora-device-bindings.json');
  const DEVICE_ID_PATTERN = /^dev_[a-zA-Z0-9_-]{8,60}$/;
  const HW_SIG_PATTERN = /^hw_[a-zA-Z0-9_-]{4,48}$/;
  const GUEST_ID_PATTERN = /^guest_[a-zA-Z0-9_-]{4,58}$/;
  const MASTER_ADMIN_OWNER_EMAIL = 'taniyaop29@gmail.com';

  interface ServerDeviceBindingRecord {
    deviceId: string;
    hardwareSignature: string;
    fingerprint: string;
    boundEmail: string;
    boundEmailHash: string;
    boundEmailMasked: string;
    boundUid: string;
    boundAt: number;
    guestClaimUsed: boolean;
    guestClaimId: string;
    guestVerifiedAt: number;
    guestExpiresAt: number;
    updatedAt: number;
  }

  const deviceBindingsStore = new Map<string, ServerDeviceBindingRecord>();
  let deviceBindingsFlushTimer: ReturnType<typeof setTimeout> | null = null;

  const maskServerEmail = (email: string): string => {
    const clean = String(email || '').trim().toLowerCase();
    const at = clean.indexOf('@');
    if (at <= 0) return '***';
    const local = clean.slice(0, at);
    const domain = clean.slice(at + 1);
    const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
    return `${visible}***@${domain}`;
  };

  const hashServerEmail = (email: string): string => {
    const clean = String(email || '').trim().toLowerCase();
    return `em_${crypto.createHash('sha256').update(`anivora_ebind_v1::${clean}`).digest('hex').slice(0, 16)}`;
  };

  const loadDeviceBindingsFromDisk = () => {
    try {
      if (!fs.existsSync(DEVICE_BINDINGS_CACHE_FILE)) return;
      const raw = fs.readFileSync(DEVICE_BINDINGS_CACHE_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.bindings)) {
        for (const item of parsed.bindings) {
          const did = String(item?.deviceId || '').trim();
          if (DEVICE_ID_PATTERN.test(did)) {
            deviceBindingsStore.set(did, item as ServerDeviceBindingRecord);
          }
        }
      }
    } catch {
      // ignore disk read errors
    }
  };
  loadDeviceBindingsFromDisk();

  const scheduleDeviceBindingsDiskFlush = () => {
    if (deviceBindingsFlushTimer) return;
    deviceBindingsFlushTimer = setTimeout(() => {
      deviceBindingsFlushTimer = null;
      try {
        const payload = {
          updatedAt: Date.now(),
          bindings: Array.from(deviceBindingsStore.values())
            .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0))
            .slice(0, 10000),
        };
        fs.writeFileSync(DEVICE_BINDINGS_CACHE_FILE, JSON.stringify(payload), 'utf8');
      } catch {
        // ignore disk write errors
      }
    }, 600);
  };

  const findMatchingDeviceBinding = (
    deviceId: string,
    hwSig: string,
    guestId?: string
  ): ServerDeviceBindingRecord | null => {
    if (deviceId && deviceBindingsStore.has(deviceId)) {
      return deviceBindingsStore.get(deviceId) || null;
    }
    for (const rec of deviceBindingsStore.values()) {
      if (hwSig && rec.hardwareSignature && rec.hardwareSignature === hwSig) {
        return rec;
      }
      if (guestId && rec.guestClaimId && rec.guestClaimId === guestId) {
        return rec;
      }
    }
    return null;
  };

  app.get('/api/telemetry/device-binding', (req, res) => {
    try {
      const deviceId = String(req.query.deviceId || '').trim().slice(0, 64);
      const hwSig = String(req.query.hw || '').trim().slice(0, 48);
      const guestId = String(req.query.guestId || '').trim().slice(0, 64);

      if (!DEVICE_ID_PATTERN.test(deviceId) && !HW_SIG_PATTERN.test(hwSig)) {
        return res.status(400).json({ success: false, error: 'Invalid device identifier' });
      }

      const match = findMatchingDeviceBinding(
        DEVICE_ID_PATTERN.test(deviceId) ? deviceId : '',
        HW_SIG_PATTERN.test(hwSig) ? hwSig : '',
        GUEST_ID_PATTERN.test(guestId) ? guestId : ''
      );

      if (!match) {
        return res.json({
          success: true,
          bound: false,
          emailHash: '',
          maskedEmail: '',
          boundAt: 0,
          guestUsed: false,
          guestClaimId: '',
          guestVerifiedAt: 0,
          guestExpiresAt: 0,
        });
      }

      return res.json({
        success: true,
        bound: Boolean(match.boundEmailHash),
        emailHash: match.boundEmailHash || '',
        maskedEmail: match.boundEmailMasked || '',
        boundAt: Number(match.boundAt || 0),
        guestUsed: Boolean(match.guestClaimUsed),
        guestClaimId: match.guestClaimId || '',
        guestVerifiedAt: Number(match.guestVerifiedAt || 0),
        guestExpiresAt: Number(match.guestExpiresAt || 0),
      });
    } catch {
      return res.status(500).json({ success: false, error: 'Failed to inspect device binding' });
    }
  });

  app.post('/api/telemetry/device-binding', (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const action = String(body.action || '').trim().toLowerCase();
      const deviceId = String(body.deviceId || '').trim().slice(0, 64);
      const hwSig = String(body.hardwareSignature || body.hw || '').trim().slice(0, 48);
      const fingerprint = String(body.fingerprint || '').trim().slice(0, 64);
      const now = Date.now();

      if (!DEVICE_ID_PATTERN.test(deviceId)) {
        return res.status(400).json({ success: false, error: 'Invalid deviceId' });
      }

      const safeHw = HW_SIG_PATTERN.test(hwSig) ? hwSig : '';
      const existing = findMatchingDeviceBinding(deviceId, safeHw);

      if (action === 'bind-email') {
        const email = String(body.email || '').trim().toLowerCase().slice(0, 180);
        const uid = String(body.uid || '').trim().slice(0, 128);
        if (!email || !email.includes('@') || email.length < 5) {
          return res.status(400).json({ success: false, error: 'Invalid email' });
        }
        // Master Admin is never restricted or bound to lock out test devices
        if (email === MASTER_ADMIN_OWNER_EMAIL || uid === VERIFIED_OWNER_UID) {
          return res.json({ success: true, ownerBypass: true, bound: false });
        }

        const incomingHash = hashServerEmail(email);

        const merged: ServerDeviceBindingRecord = {
          deviceId,
          hardwareSignature: safeHw || existing?.hardwareSignature || '',
          fingerprint: fingerprint || existing?.fingerprint || '',
          boundEmail: email,
          boundEmailHash: incomingHash,
          boundEmailMasked: maskServerEmail(email),
          boundUid: uid || existing?.boundUid || '',
          boundAt: existing?.boundAt || now,
          guestClaimUsed: Boolean(existing?.guestClaimUsed),
          guestClaimId: existing?.guestClaimId || '',
          guestVerifiedAt: Number(existing?.guestVerifiedAt || 0),
          guestExpiresAt: Number(existing?.guestExpiresAt || 0),
          updatedAt: now,
        };
        deviceBindingsStore.set(deviceId, merged);
        scheduleDeviceBindingsDiskFlush();

        // Also mirror bound Firebase user into liveRegisteredUsersStore so Admin Panel sees every logged-in account
        const resolvedBindUid =
          uid || existing?.boundUid || `bound_${merged.boundEmailHash || incomingHash}`;
        if (resolvedBindUid && !resolvedBindUid.startsWith('guest_')) {
          const prevUser = liveRegisteredUsersStore.get(resolvedBindUid) || {};
          liveRegisteredUsersStore.set(resolvedBindUid, {
            ...prevUser,
            id: resolvedBindUid,
            uid: resolvedBindUid,
            email,
            username: String(prevUser.username || email.split('@')[0] || 'AniVora User').slice(0, 120),
            avatar: String(prevUser.avatar || '/anivora-logo.png'),
            avatarUrl: String(prevUser.avatarUrl || '/anivora-logo.png'),
            role: 'user',
            loginMethod:
              prevUser.loginMethod || (email.endsWith('@gmail.com') ? 'Google' : 'Email'),
            deviceId,
            deviceInfo: String(prevUser.deviceInfo || 'Mobile / Web App'),
            deviceBadge: String(prevUser.deviceBadge || 'Android'),
            createdAt: String(prevUser.createdAt || new Date(merged.boundAt || now).toISOString()),
            lastLoginAt: Math.max(Number(prevUser.lastLoginAt || 0), Number(merged.boundAt || now)),
            lastActiveAt: Math.max(Number(prevUser.lastActiveAt || 0), now),
            isOnline: Boolean(prevUser.isOnline),
            passUnlockedUntil: Number(prevUser.passUnlockedUntil || 0),
            passExpiresAt: Number(prevUser.passExpiresAt || prevUser.passUnlockedUntil || 0),
            currentScreen: String(prevUser.currentScreen || 'Signed In'),
          });
          scheduleLiveSessionsDiskFlush();
        }

        return res.json({
          success: true,
          bound: true,
          emailHash: merged.boundEmailHash,
          maskedEmail: merged.boundEmailMasked,
          boundAt: merged.boundAt,
        });
      }

      if (action === 'claim-guest') {
        const guestId = String(body.guestId || '').trim().slice(0, 64);
        const safeGuestId = GUEST_ID_PATTERN.test(guestId) ? guestId : 'guest_claimed';
        const verifiedAt = Math.max(1, Number(body.verifiedAt) || now);
        const expiresAt = Math.min(
          verifiedAt + 24 * 60 * 60 * 1000,
          Math.max(verifiedAt + 1000, Number(body.expiresAt) || verifiedAt + 24 * 60 * 60 * 1000)
        );

        const existingByGuest = findMatchingDeviceBinding(deviceId, safeHw, safeGuestId);
        if (
          existingByGuest &&
          existingByGuest.guestClaimUsed &&
          existingByGuest.guestClaimId !== safeGuestId &&
          existingByGuest.guestExpiresAt <= now
        ) {
          return res.status(409).json({
            success: false,
            guestAlreadyUsed: true,
            guestClaimId: existingByGuest.guestClaimId,
            guestVerifiedAt: existingByGuest.guestVerifiedAt,
            guestExpiresAt: existingByGuest.guestExpiresAt,
            error: 'One-time guest pass has already been used on this device.',
          });
        }

        const merged: ServerDeviceBindingRecord = {
          deviceId,
          hardwareSignature: safeHw || existingByGuest?.hardwareSignature || '',
          fingerprint: fingerprint || existingByGuest?.fingerprint || '',
          boundEmail: existingByGuest?.boundEmail || '',
          boundEmailHash: existingByGuest?.boundEmailHash || '',
          boundEmailMasked: existingByGuest?.boundEmailMasked || '',
          boundUid: existingByGuest?.boundUid || '',
          boundAt: Number(existingByGuest?.boundAt || 0),
          guestClaimUsed: true,
          guestClaimId: existingByGuest?.guestClaimId || safeGuestId,
          guestVerifiedAt: existingByGuest?.guestVerifiedAt || verifiedAt,
          guestExpiresAt: existingByGuest?.guestExpiresAt || expiresAt,
          updatedAt: now,
        };
        deviceBindingsStore.set(deviceId, merged);
        scheduleDeviceBindingsDiskFlush();
        return res.json({
          success: true,
          guestUsed: true,
          guestClaimId: merged.guestClaimId,
          guestVerifiedAt: merged.guestVerifiedAt,
          guestExpiresAt: merged.guestExpiresAt,
        });
      }

      return res.status(400).json({ success: false, error: 'Unsupported device-binding action' });
    } catch {
      return res.status(500).json({ success: false, error: 'Failed to update device binding' });
    }
  });

  app.get('/api/admin/device-bindings', verifyMasterAdmin, (_req, res) => {
    try {
      const bindings = Array.from(deviceBindingsStore.values()).sort(
        (a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0)
      );
      return res.json({
        success: true,
        count: bindings.length,
        bindings,
      });
    } catch {
      return res.status(500).json({ success: false, error: 'Failed to load device bindings' });
    }
  });

  app.delete('/api/admin/device-bindings/:deviceId', verifyMasterAdmin, (req, res) => {
    try {
      const target = String(req.params.deviceId || '').trim();
      if (target === 'ALL') {
        const cleared = deviceBindingsStore.size;
        deviceBindingsStore.clear();
        scheduleDeviceBindingsDiskFlush();
        return res.json({ success: true, cleared });
      }
      if (!DEVICE_ID_PATTERN.test(target)) {
        return res.status(400).json({ success: false, error: 'Invalid deviceId' });
      }
      const existed = deviceBindingsStore.delete(target);
      if (existed) {
        scheduleDeviceBindingsDiskFlush();
      }
      return res.json({ success: true, deleted: existed, deviceId: target });
    } catch {
      return res.status(500).json({ success: false, error: 'Failed to clear device binding' });
    }
  });

  const extractServerEmail = (raw: Record<string, any>): string => {
    const direct = String(raw.email || raw.userEmail || raw.mail || '').trim().toLowerCase();
    if (direct) return direct;
    if (Array.isArray(raw.providerData)) {
      for (const p of raw.providerData) {
        const pe = String(p?.email || '').trim().toLowerCase();
        if (pe) return pe;
      }
    }
    return '';
  };

  const safeEpochMs = (val: unknown, fallback = 0): number => {
    if (val === null || val === undefined || val === '') return fallback;
    if (typeof val === 'number') {
      if (!Number.isFinite(val) || val <= 0) return fallback;
      return val > 1e12 ? val : val * 1000;
    }
    if (typeof (val as { toMillis?: () => number })?.toMillis === 'function') {
      const ms = (val as { toMillis: () => number }).toMillis();
      return Number.isFinite(ms) && ms > 0 ? ms : fallback;
    }
    if (typeof (val as { seconds?: number })?.seconds === 'number') {
      const ms = (val as { seconds: number }).seconds * 1000;
      return Number.isFinite(ms) && ms > 0 ? ms : fallback;
    }
    if (typeof val === 'string') {
      const parsed = Date.parse(val);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
    }
    return fallback;
  };

  // Shared helper: merge all server-known registered users across live sessions,
  // device-email bindings, historical login activity logs, and Firestore/Auth (when available).
  const collectMergedServerRegisteredUsers = (): Map<string, any> => {
    const masterUid = getMasterAdminUid();
    const map = new Map<string, any>();
    const uidByEmail = new Map<string, string>();

    const isSyntheticUid = (uid: string) =>
      uid.startsWith('bound_') || uid.startsWith('email_') || uid.startsWith('anon_');

    const upsertServerUser = (raw: Record<string, any>) => {
      const rawUid = String(raw.uid || raw.userId || raw.id || '').trim();
      const email = extractServerEmail(raw);
      if (!rawUid && !email) return;
      if (
        rawUid.startsWith('guest_') ||
        isSyntheticServerId(rawUid) ||
        isSyntheticServerEmail(email)
      ) {
        return;
      }

      let targetUid = rawUid || `email_${hashServerEmail(email)}`;
      if (email && uidByEmail.has(email)) {
        const mappedUid = uidByEmail.get(email)!;
        if (isSyntheticUid(targetUid) && !isSyntheticUid(mappedUid)) {
          targetUid = mappedUid;
        } else if (!isSyntheticUid(targetUid) && isSyntheticUid(mappedUid)) {
          const oldSynthetic = map.get(mappedUid);
          if (oldSynthetic) {
            map.delete(mappedUid);
            map.set(targetUid, { ...oldSynthetic, id: targetUid, uid: targetUid });
          }
          uidByEmail.set(email, targetUid);
        }
      } else if (email) {
        uidByEmail.set(email, targetUid);
      }

      const prev = map.get(targetUid) || {};
      const resolvedEmail = email || String(prev.email || '').trim().toLowerCase();
      if (isSyntheticServerEmail(resolvedEmail)) return;
      if (resolvedEmail && !uidByEmail.has(resolvedEmail)) {
        uidByEmail.set(resolvedEmail, targetUid);
      }

      const isOwner =
        targetUid === masterUid ||
        targetUid === VERIFIED_OWNER_UID ||
        resolvedEmail === MASTER_ADMIN_OWNER_EMAIL;
      const rawName = String(raw.username || raw.displayName || raw.name || '').trim();
      const prevName = String(prev.username || '').trim();
      const resolvedUsername =
        (rawName && rawName !== 'AniVora User' && rawName !== 'User' && rawName !== 'Visitor'
          ? rawName
          : prevName && prevName !== 'AniVora User' && prevName !== 'User' && prevName !== 'Visitor'
            ? prevName
            : rawName || prevName || (resolvedEmail ? resolvedEmail.split('@')[0] : 'AniVora User')
        ).slice(0, 120);

      const createdAtMs = safeEpochMs(raw.createdAt, safeEpochMs(prev.createdAt, 0));
      const realActivityMs = Math.max(
        safeEpochMs(prev.lastActiveAt, 0),
        safeEpochMs(raw.lastActiveAt, 0),
        safeEpochMs(raw.lastActive, 0),
        safeEpochMs(raw.lastLoginAt, 0),
        safeEpochMs(raw.updatedAt, 0),
        safeEpochMs(raw.timestamp, 0)
      );
      const lastActiveAt = Math.max(realActivityMs, createdAtMs);
      const lastLoginAt = Math.max(
        safeEpochMs(prev.lastLoginAt, 0),
        safeEpochMs(raw.lastLoginAt, 0),
        safeEpochMs(raw.boundAt, 0)
      );
      const passUnlockedUntil = Math.max(
        Number(prev.passUnlockedUntil || prev.passExpiresAt || 0) || 0,
        Number(raw.passUnlockedUntil || raw.passExpiresAt || 0) || 0
      );

      const rawMethod = String(raw.loginMethod || prev.loginMethod || '').trim();
      const loginMethod = rawMethod.toLowerCase().includes('google')
        ? 'Google'
        : rawMethod.toLowerCase().includes('email') || rawMethod.toLowerCase().includes('password')
          ? 'Email'
          : resolvedEmail.endsWith('@gmail.com')
            ? 'Google'
            : 'Email';

      const prevTime = safeEpochMs(prev.lastActiveAt, 0);
      const rawTime = Math.max(
        safeEpochMs(raw.lastActiveAt, 0),
        safeEpochMs(raw.lastActive, 0),
        safeEpochMs(raw.lastLoginAt, 0),
        safeEpochMs(raw.updatedAt, 0),
        safeEpochMs(raw.timestamp, 0)
      );
      const mergedBlocked =
        !isOwner &&
        Boolean(
          raw.isBlocked !== undefined && rawTime >= prevTime ? raw.isBlocked : prev.isBlocked
        );
      const mergedRevokedAt = Math.max(
        Number(prev.sessionRevokedAt || 0),
        Number(raw.sessionRevokedAt || 0)
      );
      const nowMs = Date.now();
      const chosenOnline =
        mergedBlocked || (mergedRevokedAt > 0 && mergedRevokedAt >= lastActiveAt)
          ? false
          : rawTime > prevTime
            ? raw.isOnline !== false
            : prevTime > rawTime
              ? prev.isOnline !== false
              : raw.isOnline === false || prev.isOnline === false
                ? false
                : Boolean(prev.isOnline && raw.isOnline);
      const strictOnline =
        chosenOnline &&
        realActivityMs > 0 &&
        nowMs - realActivityMs < SERVER_ONLINE_HEARTBEAT_WINDOW_MS;

      map.set(targetUid, {
        ...prev,
        ...raw,
        id: targetUid,
        uid: targetUid,
        email: resolvedEmail,
        username: resolvedUsername,
        avatar: String(raw.avatar || raw.avatarUrl || raw.photoURL || prev.avatar || '/anivora-logo.png'),
        avatarUrl: String(raw.avatarUrl || raw.avatar || raw.photoURL || prev.avatarUrl || '/anivora-logo.png'),
        role: isOwner ? 'master_admin' : 'user',
        loginMethod,
        deviceId: String(
          (raw.deviceId && raw.deviceId !== 'dev_registered_user' ? raw.deviceId : '') ||
            prev.deviceId ||
            'dev_registered_user'
        ).slice(0, 64),
        deviceInfo: String(raw.deviceInfo || prev.deviceInfo || 'Mobile / Web App').slice(0, 180),
        deviceBadge:
          raw.deviceBadge === 'Android' || raw.deviceBadge === 'iOS' || raw.deviceBadge === 'PC'
            ? raw.deviceBadge
            : prev.deviceBadge || 'Android',
        createdAt: String(
          prev.createdAt ||
            (typeof raw.createdAt === 'string' && raw.createdAt.trim() ? raw.createdAt.trim() : '') ||
            (lastLoginAt > 0
              ? new Date(lastLoginAt).toISOString()
              : lastActiveAt > 0
                ? new Date(lastActiveAt).toISOString()
                : '')
        ),
        lastLoginAt: lastLoginAt || lastActiveAt,
        lastActiveAt: lastActiveAt || lastLoginAt,
        isBlocked: mergedBlocked,
        ...(mergedRevokedAt > 0 ? { sessionRevokedAt: mergedRevokedAt } : {}),
        isOnline: strictOnline,
        passUnlockedUntil,
        passExpiresAt: passUnlockedUntil,
        currentScreen: String(raw.currentScreen || prev.currentScreen || 'Home Hub').slice(0, 120),
      });
    };

    // 1. Live & persisted registered user sessions
    for (const [uid, rec] of liveRegisteredUsersStore.entries()) {
      if (!uid || uid.startsWith('guest_')) continue;
      upsertServerUser({ ...rec, id: uid, uid });
    }

    // 2. One-email-per-device bindings (captures every non-admin email that signed in on a device)
    for (const binding of deviceBindingsStore.values()) {
      const boundEmail = String(binding.boundEmail || '').trim().toLowerCase();
      const boundUid = String(binding.boundUid || '').trim();
      if (!boundEmail && !boundUid) continue;
      upsertServerUser({
        uid: boundUid || `bound_${binding.boundEmailHash || hashServerEmail(boundEmail)}`,
        email: boundEmail,
        username: boundEmail ? boundEmail.split('@')[0] : 'Registered User',
        deviceId: binding.deviceId,
        loginMethod: boundEmail.endsWith('@gmail.com') ? 'Google' : 'Email',
        createdAt: binding.boundAt ? new Date(binding.boundAt).toISOString() : '',
        lastLoginAt: Number(binding.boundAt || binding.updatedAt || 0),
        lastActiveAt: Number(binding.updatedAt || binding.boundAt || 0),
        isOnline: false,
        currentScreen: 'Device Bound Account',
      });
    }

    // 3. Historical activity logs (captures every logged-in user event)
    for (const log of serverActivityLogsStore) {
      if (!log || log.accountType === 'guest') continue;
      const logUid = String(log.uid || '').trim();
      const logEmail = String(log.email || '').trim().toLowerCase();
      if (
        (!logUid || logUid.startsWith('guest_') || logUid.startsWith('anon_') || logUid === 'anonymous') &&
        !logEmail
      ) {
        continue;
      }
      upsertServerUser({
        uid:
          logUid && !logUid.startsWith('anon_') && logUid !== 'anonymous'
            ? logUid
            : `email_${hashServerEmail(logEmail)}`,
        email: logEmail,
        username: log.username || (logEmail ? logEmail.split('@')[0] : 'Registered User'),
        loginMethod: log.loginMethod || (log.eventType === 'login_google' ? 'Google' : 'Email'),
        deviceId: log.deviceId,
        deviceBadge: log.deviceBadge,
        deviceInfo: log.deviceInfo,
        lastLoginAt:
          log.eventType === 'login_google' ||
          log.eventType === 'login_email' ||
          log.eventType === 'signup_email'
            ? Number(log.timestamp || 0)
            : 0,
        lastActiveAt: Number(log.timestamp || 0),
        passUnlockedUntil: Number(log.passUnlockedUntil || 0),
        isOnline: false,
        currentScreen: log.screen || 'Home Hub',
      });
    }

    return map;
  };

  // Backfill liveRegisteredUsersStore on startup from device bindings and historical activity logs
  try {
    const initialMergedUsers = collectMergedServerRegisteredUsers();
    let backfilled = false;
    for (const [uid, rec] of initialMergedUsers.entries()) {
      if (uid && !uid.startsWith('guest_') && !liveRegisteredUsersStore.has(uid)) {
        liveRegisteredUsersStore.set(uid, rec);
        backfilled = true;
      }
    }
    for (const log of serverActivityLogsStore) {
      const logUid = String(log?.uid || '').trim();
      if (!logUid || !/^guest_[a-zA-Z0-9_-]{4,58}$/.test(logUid)) continue;
      if (!liveGuestUsersStore.has(logUid)) {
        const ts = Number(log.timestamp || 0) || Date.now();
        liveGuestUsersStore.set(logUid, {
          guestId: logUid,
          deviceId: String(log.deviceId || 'unknown_device').slice(0, 64),
          deviceInfo: String(log.deviceInfo || 'Mobile Device').slice(0, 180),
          deviceBadge:
            log.deviceBadge === 'Android' || log.deviceBadge === 'iOS' || log.deviceBadge === 'PC'
              ? log.deviceBadge
              : 'Android',
          firstSeenAt: ts,
          lastActiveAt: ts,
          lastHeartbeat: ts,
          isOnline: false,
          passUnlockedUntil: Number(log.passUnlockedUntil || 0) || 0,
          currentScreen: String(log.screen || 'Home Hub').slice(0, 120),
        });
        backfilled = true;
      }
    }
    if (backfilled) {
      scheduleLiveSessionsDiskFlush();
    }
  } catch {
    // ignore startup backfill error
  }

  let lastServerTelemetryFirestoreSyncAt = 0;
  const SERVER_TELEMETRY_FIRESTORE_SYNC_TTL_MS = 60_000;

  app.get('/api/telemetry/user-sessions', async (req, res) => {
    try {
      const masterUid = getMasterAdminUid();
      const forceSync = String(req.query?.force || '') === '1';
      const nowMs = Date.now();
      const shouldSyncFirestore =
        canUseAdminFirestore() &&
        (forceSync || nowMs - lastServerTelemetryFirestoreSyncAt >= SERVER_TELEMETRY_FIRESTORE_SYNC_TTL_MS);
      if (shouldSyncFirestore) {
        lastServerTelemetryFirestoreSyncAt = nowMs;
        try {
          const adminDb = getAdminDb();
          const [usersSnap, guestsSnap] = await Promise.all([
            adminDb.collection('users').get(),
            adminDb.collection('guest_users').get(),
          ]);
          let updatedFromFirestore = false;
          usersSnap.docs.forEach((d: any) => {
            const data = d.data() || {};
            const uid = String(data.uid || data.userId || d.id || '').trim();
            if (!uid) return;
            if (uid.startsWith('guest_') || data.isGuest === true) {
              if (!/^guest_[a-zA-Z0-9_-]{4,58}$/.test(uid)) return;
              const existingG = liveGuestUsersStore.get(uid) || {};
              const existingBeat = Math.max(
                safeEpochMs(existingG.lastActiveAt, 0),
                safeEpochMs(existingG.lastHeartbeat, 0)
              );
              const dataBeat = Math.max(
                safeEpochMs(data.lastActiveAt, 0),
                safeEpochMs(data.lastHeartbeat, 0)
              );
              const mergedLast = Math.max(existingBeat, dataBeat);
              const mergedRevoked = Math.max(
                safeEpochMs(existingG.sessionRevokedAt, 0),
                safeEpochMs(data.sessionRevokedAt, 0)
              );
              const chosenOnline =
                mergedRevoked > 0 && mergedRevoked >= mergedLast
                  ? false
                  : dataBeat > existingBeat
                    ? data.isOnline !== false
                    : existingBeat > dataBeat
                      ? existingG.isOnline !== false
                      : data.isOnline === false || existingG.isOnline === false
                        ? false
                        : Boolean(existingG.isOnline && data.isOnline);
              liveGuestUsersStore.set(uid, {
                ...existingG,
                ...data,
                guestId: uid,
                deviceId: String(data.deviceId || existingG.deviceId || 'unknown_device').slice(0, 64),
                lastActiveAt: mergedLast || safeEpochMs(existingG.firstSeenAt, 0) || 0,
                lastHeartbeat: Math.max(mergedLast, safeEpochMs(data.lastHeartbeat, 0)),
                ...(mergedRevoked > 0 ? { sessionRevokedAt: mergedRevoked } : {}),
                isOnline: chosenOnline,
              });
              updatedFromFirestore = true;
              return;
            }
            const existing = liveRegisteredUsersStore.get(uid) || {};
            const mergedEmail = extractServerEmail(data) || String(existing.email || '').trim().toLowerCase();
            const existingBeat = safeEpochMs(existing.lastActiveAt, 0);
            const dataBeat = Math.max(
              safeEpochMs(data.lastActiveAt, 0),
              safeEpochMs(data.lastActive, 0),
              safeEpochMs(data.lastLoginAt, 0),
              safeEpochMs(data.updatedAt, 0)
            );
            const mergedLastActive = Math.max(existingBeat, dataBeat);
            const mergedRevoked = Math.max(
              safeEpochMs(existing.sessionRevokedAt, 0),
              safeEpochMs(data.sessionRevokedAt, 0)
            );
            const chosenOnline =
              mergedRevoked > 0 && mergedRevoked >= mergedLastActive
                ? false
                : dataBeat > existingBeat
                  ? data.isOnline !== false
                  : existingBeat > dataBeat
                    ? existing.isOnline !== false
                    : data.isOnline === false || existing.isOnline === false
                      ? false
                      : Boolean(existing.isOnline && data.isOnline);
            const passUntil = Math.max(
              Number(existing.passUnlockedUntil || 0) || 0,
              Number(data.passUnlockedUntil || data.passExpiresAt || 0) || 0
            );
            liveRegisteredUsersStore.set(uid, {
              ...existing,
              ...data,
              id: uid,
              uid,
              email: mergedEmail,
              username: String(
                data.username ||
                  data.displayName ||
                  data.name ||
                  existing.username ||
                  (mergedEmail ? mergedEmail.split('@')[0] : 'AniVora User')
              ).trim(),
              role:
                uid === masterUid ||
                uid === VERIFIED_OWNER_UID ||
                mergedEmail === MASTER_ADMIN_OWNER_EMAIL
                  ? 'master_admin'
                  : 'user',
              lastActiveAt: mergedLastActive || safeEpochMs(existing.lastActiveAt, 0) || 0,
              ...(mergedRevoked > 0 ? { sessionRevokedAt: mergedRevoked } : {}),
              isOnline: chosenOnline,
              passUnlockedUntil: passUntil,
              passExpiresAt: passUntil,
            });
            updatedFromFirestore = true;
          });
          guestsSnap.docs.forEach((d: any) => {
            const data = d.data() || {};
            const guestId = String(data.guestId || d.id || '').trim();
            if (!guestId.startsWith('guest_')) return;
            const existing = liveGuestUsersStore.get(guestId) || {};
            const existingBeat = Math.max(
              safeEpochMs(existing.lastActiveAt, 0),
              safeEpochMs(existing.lastHeartbeat, 0)
            );
            const dataBeat = Math.max(
              safeEpochMs(data.lastActiveAt, 0),
              safeEpochMs(data.lastHeartbeat, 0)
            );
            const mergedLastActive = Math.max(existingBeat, dataBeat);
            const mergedRevoked = Math.max(
              safeEpochMs(existing.sessionRevokedAt, 0),
              safeEpochMs(data.sessionRevokedAt, 0)
            );
            const chosenOnline =
              mergedRevoked > 0 && mergedRevoked >= mergedLastActive
                ? false
                : dataBeat > existingBeat
                  ? data.isOnline !== false
                  : existingBeat > dataBeat
                    ? existing.isOnline !== false
                    : data.isOnline === false || existing.isOnline === false
                      ? false
                      : Boolean(existing.isOnline && data.isOnline);
            const rawDataDev = String(data.deviceId || '').trim();
            const rawExistDev = String(existing.deviceId || '').trim();
            const isCleanDev = (v: string) =>
              /^dev_[a-zA-Z0-9_-]{8,60}$/.test(v) &&
              v.toLowerCase() !== 'dev_guest_fallback_01' &&
              v.toLowerCase() !== 'dev_registered_user';
            const mergedDevId = isCleanDev(rawDataDev)
              ? rawDataDev
              : isCleanDev(rawExistDev)
                ? rawExistDev
                : 'unknown_device';
            liveGuestUsersStore.set(guestId, {
              ...existing,
              ...data,
              guestId,
              deviceId: mergedDevId,
              lastActiveAt: mergedLastActive || safeEpochMs(existing.firstSeenAt, 0) || 0,
              lastHeartbeat: Math.max(mergedLastActive, safeEpochMs(data.lastHeartbeat, 0)),
              ...(mergedRevoked > 0 ? { sessionRevokedAt: mergedRevoked } : {}),
              isOnline: chosenOnline,
            });
            updatedFromFirestore = true;
          });
          if (updatedFromFirestore) {
            scheduleLiveSessionsDiskFlush();
          }
        } catch (err) {
          markAdminFirestoreUnavailable(err);
        }
      }

      const responseNow = Date.now();
      const mergedRegisteredMap = collectMergedServerRegisteredUsers();
      const registeredUsers = Array.from(mergedRegisteredMap.values()).sort(
        (a, b) => Number(b.lastActiveAt || 0) - Number(a.lastActiveAt || 0)
      );
      const guestUsers: Record<string, any>[] = Array.from(liveGuestUsersStore.values())
        .filter((g) => !isSyntheticServerId(g?.guestId))
        .map((g): Record<string, any> => {
          const beat = Math.max(Number(g.lastHeartbeat || 0), Number(g.lastActiveAt || 0));
          return {
            ...g,
            isOnline: computeStrictServerOnlineFlag(g, beat, responseNow),
          };
        })
        .sort((a, b) => Number(b.lastActiveAt || 0) - Number(a.lastActiveAt || 0));

      return res.json({
        success: true,
        registeredUsers,
        guestUsers,
        updatedAt: responseNow,
      });
    } catch {
      const responseNow = Date.now();
      return res.json({
        success: true,
        registeredUsers: Array.from(collectMergedServerRegisteredUsers().values()),
        guestUsers: Array.from(liveGuestUsersStore.values())
          .filter((g) => !isSyntheticServerId(g?.guestId))
          .map((g): Record<string, any> => {
            const beat = Math.max(Number(g.lastHeartbeat || 0), Number(g.lastActiveAt || 0));
            return {
              ...g,
              isOnline: computeStrictServerOnlineFlag(g, beat, responseNow),
            };
          }),
        updatedAt: responseNow,
      });
    }
  });

  // Admin Users Directory API (Master Admin only; single Master Admin policy enforced)
  app.get('/api/admin/users', verifyMasterAdmin, async (_req, res) => {
    const masterUid = getMasterAdminUid();
    const map = collectMergedServerRegisteredUsers();
    const uidByEmail = new Map<string, string>();
    for (const [uid, rec] of map.entries()) {
      const em = String(rec?.email || '').trim().toLowerCase();
      if (em && !uid.startsWith('bound_') && !uid.startsWith('email_') && !uid.startsWith('anon_')) {
        uidByEmail.set(em, uid);
      }
    }

    const diagnostics: {
      adminFirestoreStatus: 'ok' | 'no_credentials' | 'permission_denied' | 'quota_exceeded' | 'error';
      adminFirestoreUsersCount: number;
      adminFirestoreDefaultUsersCount: number;
      adminFirestoreError?: string;
      firebaseAuthStatus:
        | 'ok'
        | 'no_credentials'
        | 'starter_tier_client_only'
        | 'permission_denied'
        | 'error';
      firebaseAuthUsersCount: number;
      firebaseAuthError?: string;
      backfilledUsersCount: number;
      telemetryCachedCount: number;
      mergedTotalCount: number;
    } = {
      adminFirestoreStatus: isAdminFirestoreQuotaPaused()
        ? 'quota_exceeded'
        : hasAdminSdkCredentials()
          ? 'ok'
          : 'no_credentials',
      adminFirestoreUsersCount: 0,
      adminFirestoreDefaultUsersCount: 0,
      firebaseAuthStatus: hasAdminSdkCredentials() ? 'ok' : 'starter_tier_client_only',
      firebaseAuthUsersCount: 0,
      backfilledUsersCount: 0,
      telemetryCachedCount: liveRegisteredUsersStore.size,
      mergedTotalCount: map.size,
    };

    const firestoreExistingUids = new Set<string>();
    const firestoreDocsByUid = new Map<string, Record<string, any>>();

    const isValidServerRegisteredEmail = (val: string) => {
      const clean = String(val || '').trim().toLowerCase();
      if (!clean || clean === 'undefined' || clean === 'null') return false;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean)) return false;
      if (isSyntheticServerEmail(clean)) return false;
      return true;
    };

    const ingestDoc = (uidRaw: string, data: Record<string, any>, fromPrimaryUsersCol = false) => {
      const uid = String(uidRaw || '').trim();
      const uidLower = uid.toLowerCase();
      if (!uid || uidLower.startsWith('guest_') || isSyntheticServerId(uid)) {
        return;
      }
      const rawDocEmail = extractServerEmail(data);
      if (rawDocEmail && isSyntheticServerEmail(rawDocEmail)) {
        return;
      }
      const docEmail = isValidServerRegisteredEmail(rawDocEmail) ? rawDocEmail : '';

      // Replace synthetic bound_/email_ entry if real Firebase UID shares same email
      if (docEmail) {
        for (const [existingKey, existingVal] of Array.from(map.entries())) {
          if (
            existingKey !== uid &&
            (existingKey.startsWith('bound_') || existingKey.startsWith('email_') || existingKey.startsWith('anon_')) &&
            String(existingVal?.email || '').trim().toLowerCase() === docEmail
          ) {
            const syntheticPrev = map.get(existingKey);
            map.delete(existingKey);
            if (!map.has(uid) && syntheticPrev) {
              map.set(uid, { ...syntheticPrev, id: uid, uid });
            }
          }
        }
      }

      if (fromPrimaryUsersCol) {
        firestoreExistingUids.add(uid);
        firestoreDocsByUid.set(uid, data);
      }

      const existing = map.get(uid) || {};
      const existingEmail = isValidServerRegisteredEmail(String(existing.email || ''))
        ? String(existing.email || '').trim().toLowerCase()
        : '';
      const mergedEmail =
        docEmail ||
        existingEmail ||
        (uid === masterUid || uid === VERIFIED_OWNER_UID ? MASTER_ADMIN_OWNER_EMAIL : '');

      const existingBeat = safeEpochMs(existing.lastActiveAt, 0);
      const dataBeat = Math.max(
        safeEpochMs(data.lastActiveAt, 0),
        safeEpochMs(data.lastActive, 0),
        safeEpochMs(data.lastLoginAt, 0),
        safeEpochMs(data.updatedAt, 0),
        safeEpochMs(data.addedAt, 0),
        safeEpochMs(data.lastWatchedAt, 0),
        safeEpochMs(data.lastUpdated, 0),
        safeEpochMs(data.createdAt, 0)
      );
      const mergedLastActive = Math.max(existingBeat, dataBeat);
      const mergedRevoked = Math.max(
        safeEpochMs(existing.sessionRevokedAt, 0),
        safeEpochMs(data.sessionRevokedAt, 0)
      );
      const chosenOnline =
        mergedRevoked > 0 && mergedRevoked >= mergedLastActive
          ? false
          : dataBeat > existingBeat
            ? data.isOnline !== false
            : existingBeat > dataBeat
              ? existing.isOnline !== false
              : data.isOnline === false || existing.isOnline === false
                ? false
                : Boolean(existing.isOnline && data.isOnline);
      const mergedLastLogin = Math.max(
        safeEpochMs(existing.lastLoginAt, 0),
        safeEpochMs(data.lastLoginAt, 0),
        mergedLastActive
      );
      const mergedPass = Math.max(
        Number(existing.passUnlockedUntil || 0) || 0,
        Number(data.passUnlockedUntil || data.passExpiresAt || 0) || 0
      );
      if (mergedEmail) {
        uidByEmail.set(mergedEmail, uid);
      }

      const rawName = String(data.displayName || data.username || data.name || data.userName || '').trim();
      const existingName = String(existing.displayName || existing.username || '').trim();
      const resolvedName =
        rawName && rawName !== 'AniVora User' && rawName !== 'User' && rawName.toLowerCase() !== 'undefined'
          ? rawName
          : existingName && existingName !== 'AniVora User' && existingName !== 'User' && existingName.toLowerCase() !== 'undefined'
            ? existingName
            : mergedEmail
              ? mergedEmail.split('@')[0]
              : `User ${uid.slice(0, 6)}`;

      const resolvedLoginMethod =
        data.loginMethod ||
        existing.loginMethod ||
        (String(data.authProvider || existing.authProvider || '').toLowerCase() === 'google' ||
        mergedEmail.endsWith('@gmail.com')
          ? 'Google'
          : 'Email');
      const resolvedAuthProvider =
        String(data.authProvider || existing.authProvider || '').toLowerCase() === 'google' ||
        resolvedLoginMethod === 'Google'
          ? 'google'
          : 'email';

      const mergedRecord = {
        ...existing,
        ...data,
        id: uid,
        uid,
        email: mergedEmail,
        displayName: resolvedName.slice(0, 120),
        username: resolvedName.slice(0, 120),
        avatar: String(data.avatar || data.avatarUrl || data.photoURL || existing.avatar || '/anivora-logo.png'),
        avatarUrl: String(data.avatarUrl || data.avatar || data.photoURL || existing.avatarUrl || '/anivora-logo.png'),
        role:
          uid === masterUid ||
          uid === VERIFIED_OWNER_UID ||
          mergedEmail === MASTER_ADMIN_OWNER_EMAIL
            ? 'master_admin'
            : 'user',
        authProvider: resolvedAuthProvider,
        loginMethod: resolvedLoginMethod,
        createdAt: String(
          existing.createdAt ||
            (typeof data.createdAt === 'string' && data.createdAt.trim() ? data.createdAt.trim() : '') ||
            (safeEpochMs(data.createdAt, 0) > 0 ? new Date(safeEpochMs(data.createdAt, 0)).toISOString() : '')
        ),
        lastLoginAt: mergedLastLogin,
        lastActiveAt: mergedLastActive,
        ...(mergedRevoked > 0 ? { sessionRevokedAt: mergedRevoked } : {}),
        isOnline: chosenOnline,
        ...(mergedPass > 0
          ? { passUnlockedUntil: mergedPass, passExpiresAt: mergedPass }
          : {}),
      };
      map.set(uid, mergedRecord);
      liveRegisteredUsersStore.set(uid, mergedRecord);
    };

    if (canUseAdminFirestore()) {
      try {
        const adminDb = getAdminDb();
        const [usersSnap, adminsSnap, ticketsSnap, watchlistSnap, historySnap, watchTimeSnap] =
          await Promise.all([
            adminDb.collection('users').get(),
            adminDb.collection('admins').get().catch(() => null),
            adminDb.collection('support_tickets').limit(500).get().catch(() => null),
            adminDb.collection('watchlist').limit(1000).get().catch(() => null),
            adminDb.collection('watch_history').limit(1000).get().catch(() => null),
            adminDb.collection('analytics_watch_time').limit(1000).get().catch(() => null),
          ]);

        diagnostics.adminFirestoreStatus = 'ok';
        diagnostics.adminFirestoreUsersCount = usersSnap.docs.length;

        usersSnap.docs.forEach((d: any) => {
          const data = d.data() || {};
          ingestDoc(String(data.uid || data.userId || d.id || ''), data, true);
        });
        adminsSnap?.docs.forEach((d: any) => {
          const data = d.data() || {};
          ingestDoc(String(data.uid || d.id || ''), data);
        });
        ticketsSnap?.docs.forEach((d: any) => {
          const data = d.data() || {};
          const ticketUid = String(data.userId || data.uid || '').trim();
          if (ticketUid && !ticketUid.startsWith('guest_')) {
            ingestDoc(ticketUid, {
              uid: ticketUid,
              email: data.email || data.userEmail || '',
              username: data.username || data.userName || '',
              createdAt: data.createdAt || '',
              lastActiveAt: data.updatedAt || data.createdAt || 0,
            });
          }
        });
        watchlistSnap?.docs.forEach((d: any) => {
          const data = d.data() || {};
          const wUid = String(data.userId || data.uid || '').trim();
          if (wUid && !wUid.startsWith('guest_')) {
            ingestDoc(wUid, {
              uid: wUid,
              email: data.email || data.userEmail || '',
              username: data.username || data.userName || '',
              lastActiveAt: data.addedAt || data.updatedAt || 0,
            });
          }
        });
        historySnap?.docs.forEach((d: any) => {
          const data = d.data() || {};
          const hUid = String(data.userId || data.uid || '').trim();
          if (hUid && !hUid.startsWith('guest_')) {
            ingestDoc(hUid, {
              uid: hUid,
              email: data.email || data.userEmail || '',
              username: data.username || data.userName || '',
              lastActiveAt: data.lastWatchedAt || data.updatedAt || 0,
            });
          }
        });
        watchTimeSnap?.docs.forEach((d: any) => {
          const data = d.data() || {};
          const wtUid = String(data.userId || data.uid || '').trim();
          if (wtUid && !wtUid.startsWith('guest_')) {
            ingestDoc(wtUid, {
              uid: wtUid,
              email: data.email || '',
              username: data.username || '',
              lastActiveAt: data.lastUpdated || 0,
            });
          }
        });

        // Also inspect legacy `(default)` Firestore DB if configured DB ID is non-default
        if (
          firebaseProjectConfig.firestoreDatabaseId &&
          firebaseProjectConfig.firestoreDatabaseId !== '(default)'
        ) {
          try {
            const adminApp = initFirebaseAdminApp();
            const defaultAdminDb = getFirestore(adminApp);
            const defaultUsersSnap = await defaultAdminDb.collection('users').get();
            diagnostics.adminFirestoreDefaultUsersCount = defaultUsersSnap.docs.length;
            defaultUsersSnap.docs.forEach((d: any) => {
              const data = d.data() || {};
              ingestDoc(String(data.uid || data.userId || d.id || ''), data);
            });
          } catch {
            // Legacy (default) database may not exist in this project; ignore cleanly
          }
        }
      } catch (err: any) {
        markAdminFirestoreUnavailable(err);
        const msg = String(err?.message || err || 'Unknown Admin Firestore error');
        diagnostics.adminFirestoreStatus = isAdminFirestoreQuotaError(err)
          ? 'quota_exceeded'
          : msg.includes('PERMISSION_DENIED') || msg.includes('insufficient permissions')
            ? 'permission_denied'
            : msg.includes('default credentials')
              ? 'no_credentials'
              : 'error';
        diagnostics.adminFirestoreError = isAdminFirestoreQuotaError(err)
          ? 'Firestore daily quota limit exceeded; serving cached server telemetry and Firebase Auth records without retrying Firestore.'
          : msg.slice(0, 220);
      }
    } else if (isAdminFirestoreQuotaPaused()) {
      diagnostics.adminFirestoreStatus = 'quota_exceeded';
      diagnostics.adminFirestoreError =
        'Firestore reads paused temporarily after quota limit exceeded; serving cached telemetry and client records.';
    } else if (hasAdminSdkCredentials()) {
      diagnostics.adminFirestoreStatus = 'permission_denied';
      diagnostics.adminFirestoreError =
        'Admin Firestore access denied by GCP IAM permissions; using client Firestore users/{uid} and cached telemetry.';
    } else {
      diagnostics.adminFirestoreStatus = 'no_credentials';
    }

    const backfillQueue: Array<{ uid: string; payload: Record<string, any> }> = [];

    if (!hasAdminSdkCredentials()) {
      diagnostics.firebaseAuthStatus = 'starter_tier_client_only';
    } else {
      try {
        const adminAuth = getAdminAuth();
        let nextPageToken: string | undefined = undefined;
        let pageCount = 0;
        do {
        const authList = await adminAuth.listUsers(1000, nextPageToken);
        for (const u of authList.users) {
          if (!u.uid || u.uid.startsWith('guest_')) continue;
          const authEmail = extractServerEmail(u as unknown as Record<string, any>);
          if (authEmail.endsWith('@anivora.local') || authEmail.endsWith('@guest.anivora.local')) continue;

          diagnostics.firebaseAuthUsersCount += 1;

          // Replace any synthetic bound_/email_ entry matching this email with the real Auth UID
          if (authEmail) {
            for (const [existingKey, existingVal] of Array.from(map.entries())) {
              if (
                existingKey !== u.uid &&
                (existingKey.startsWith('bound_') ||
                  existingKey.startsWith('email_') ||
                  existingKey.startsWith('anon_')) &&
                String(existingVal?.email || '').trim().toLowerCase() === authEmail
              ) {
                const syntheticPrev = map.get(existingKey);
                map.delete(existingKey);
                if (!map.has(u.uid) && syntheticPrev) {
                  map.set(u.uid, { ...syntheticPrev, id: u.uid, uid: u.uid });
                }
              }
            }
            uidByEmail.set(authEmail, u.uid);
          }

          const resolvedRole =
            u.uid === masterUid ||
            u.uid === VERIFIED_OWNER_UID ||
            authEmail === MASTER_ADMIN_OWNER_EMAIL
              ? 'master_admin'
              : 'user';
          const isGoogleProvider = u.providerData?.some((p) => p.providerId === 'google.com');
          const lastSignInMs = safeEpochMs(u.metadata?.lastSignInTime, 0);
          const creationMs = safeEpochMs(u.metadata?.creationTime, 0);
          const createdAtIso = u.metadata?.creationTime || (creationMs > 0 ? new Date(creationMs).toISOString() : '');
          const derivedUsername =
            u.displayName || (authEmail ? authEmail.split('@')[0] : '') || 'AniVora User';
          const existing = map.get(u.uid);

          const mergedRecord = existing
            ? {
                ...existing,
                id: u.uid,
                uid: u.uid,
                email: existing.email || authEmail,
                username:
                  existing.username &&
                  existing.username !== 'AniVora User' &&
                  existing.username !== 'User'
                    ? existing.username
                    : derivedUsername,
                avatar:
                  existing.avatar && existing.avatar !== '/anivora-logo.png'
                    ? existing.avatar
                    : u.photoURL || '/anivora-logo.png',
                avatarUrl:
                  existing.avatarUrl && existing.avatarUrl !== '/anivora-logo.png'
                    ? existing.avatarUrl
                    : u.photoURL || '/anivora-logo.png',
                createdAt: existing.createdAt || createdAtIso,
                lastLoginAt: Math.max(Number(existing.lastLoginAt || 0) || 0, lastSignInMs),
                lastActiveAt: Math.max(Number(existing.lastActiveAt || 0) || 0, lastSignInMs, creationMs),
                role: resolvedRole,
                loginMethod: existing.loginMethod || (isGoogleProvider ? 'Google' : 'Email'),
              }
            : {
                id: u.uid,
                uid: u.uid,
                email: authEmail,
                username: derivedUsername,
                avatar: u.photoURL || '/anivora-logo.png',
                avatarUrl: u.photoURL || '/anivora-logo.png',
                role: resolvedRole,
                loginMethod: isGoogleProvider ? 'Google' : 'Email',
                deviceId: 'dev_registered_user',
                deviceInfo: 'Firebase Auth Account',
                deviceBadge: 'Android',
                createdAt: createdAtIso,
                lastLoginAt: lastSignInMs,
                lastActiveAt: Math.max(lastSignInMs, creationMs),
                isOnline: false,
                currentScreen: 'Firebase Auth',
              };

          map.set(u.uid, mergedRecord);
          liveRegisteredUsersStore.set(u.uid, mergedRecord);

          // Queue non-destructive backfill for Firebase Auth users missing or incomplete in users/{uid}
          const fsDoc = firestoreDocsByUid.get(u.uid);
          if (
            canUseAdminFirestore() &&
            (!firestoreExistingUids.has(u.uid) ||
              !fsDoc?.email ||
              !fsDoc?.uid ||
              !fsDoc?.username)
          ) {
            backfillQueue.push({
              uid: u.uid,
              payload: {
                uid: u.uid,
                ...(mergedRecord.email ? { email: mergedRecord.email } : {}),
                ...(mergedRecord.username ? { username: mergedRecord.username } : {}),
                ...(mergedRecord.avatar ? { avatar: mergedRecord.avatar } : {}),
                ...(mergedRecord.avatarUrl ? { avatarUrl: mergedRecord.avatarUrl } : {}),
                role: fsDoc?.role === 'master_admin' || resolvedRole === 'master_admin' ? 'master_admin' : 'user',
                loginMethod: mergedRecord.loginMethod,
                ...(mergedRecord.createdAt ? { createdAt: mergedRecord.createdAt } : {}),
                ...(mergedRecord.lastLoginAt ? { lastLoginAt: mergedRecord.lastLoginAt } : {}),
                ...(mergedRecord.lastActiveAt ? { lastActiveAt: mergedRecord.lastActiveAt } : {}),
              },
            });
          }
        }
        nextPageToken = authList.pageToken;
        pageCount += 1;
      } while (nextPageToken && pageCount < 25);
      diagnostics.firebaseAuthStatus = 'ok';
    } catch (err: any) {
      const code = String(err?.code || '');
      const msg = String(err?.message || err || 'Unable to list Firebase Auth users');
      if (
        !hasAdminSdkCredentials() ||
        msg.includes('Could not load the default credentials') ||
        code === 'app/invalid-credential'
      ) {
        diagnostics.firebaseAuthStatus = 'no_credentials';
        diagnostics.firebaseAuthError =
          'Server Firebase Admin SDK credentials are not configured, so Firebase Auth account listing is unavailable.';
      } else if (
        code === 'auth/insufficient-permission' ||
        msg.includes('PERMISSION_DENIED') ||
        msg.includes('insufficient') ||
        msg.includes('identitytoolkit')
      ) {
        diagnostics.firebaseAuthStatus = 'permission_denied';
        diagnostics.firebaseAuthError =
          'Server lacks Firebase Auth Viewer permissions to call listUsers(); showing Firestore users/{uid} and telemetry records.';
      } else {
        diagnostics.firebaseAuthStatus = 'error';
        diagnostics.firebaseAuthError = msg.slice(0, 220);
      }
      }
    }

    // Backfill missing/incomplete users/{uid} documents into Firestore when Admin Firestore is available
    if (backfillQueue.length > 0 && canUseAdminFirestore()) {
      try {
        const adminDb = getAdminDb();
        for (let i = 0; i < backfillQueue.length; i += 400) {
          if (!canUseAdminFirestore()) break;
          const chunk = backfillQueue.slice(i, i + 400);
          const batch = adminDb.batch();
          for (const item of chunk) {
            batch.set(adminDb.collection('users').doc(item.uid), item.payload, { merge: true });
          }
          await batch.commit();
          diagnostics.backfilledUsersCount += chunk.length;
        }
      } catch (err) {
        markAdminFirestoreUnavailable(err);
      }
    }

    if (map.size > 0) {
      scheduleLiveSessionsDiskFlush();
    }

    diagnostics.mergedTotalCount = map.size;
    const responseNow = Date.now();
    const sanitizedUsers = Array.from(map.values()).map((u) => {
      const lastBeat = Number(u.lastActiveAt || 0);
      return {
        ...u,
        isOnline: computeStrictServerOnlineFlag(u, lastBeat, responseNow),
      };
    });

    return res.json({
      success: true,
      users: sanitizedUsers,
      diagnostics,
    });
  });

  app.delete('/api/admin/users/:uid', verifyMasterAdmin, async (req, res) => {
    try {
      const targetUid = String(req.params.uid || '').trim().slice(0, 128);
      if (!targetUid) {
        return res.status(400).json({ success: false, error: 'Missing target UID' });
      }
      const masterUid = getMasterAdminUid();
      if (targetUid === masterUid || targetUid === VERIFIED_OWNER_UID) {
        return res.status(403).json({
          success: false,
          error: 'Forbidden: Cannot delete Master Admin account.',
        });
      }

      const removedReg = liveRegisteredUsersStore.delete(targetUid);
      const removedGuest = liveGuestUsersStore.delete(targetUid);
      for (const [did, binding] of deviceBindingsStore.entries()) {
        if (binding.boundUid === targetUid || binding.guestClaimId === targetUid) {
          deviceBindingsStore.delete(did);
        }
      }
      scheduleLiveSessionsDiskFlush();
      scheduleDeviceBindingsDiskFlush();

      if (canUseAdminFirestore()) {
        const adminDb = getAdminDb();
        await Promise.allSettled([
          adminDb.collection('users').doc(targetUid).delete(),
          targetUid.startsWith('guest_')
            ? adminDb.collection('guest_users').doc(targetUid).delete()
            : Promise.resolve(),
        ]);
      }

      return res.json({
        success: true,
        uid: targetUid,
        removed: removedReg || removedGuest,
      });
    } catch {
      return res.status(500).json({ success: false, error: 'Failed to delete user record' });
    }
  });

  app.patch('/api/admin/users/:uid/role', verifyMasterAdmin, async (_req, res) => {
    // Strictly forbid creating secondary admins or promoting/demoting Master Admin
    return res.status(403).json({
      success: false,
      error: 'Forbidden: Only one Master Admin is permitted. Admin role promotion/assignment is disabled.',
    });
  });

  // Telegram Public Link Metadata & Stream Resolver (/api/telegram/meta?url=https://t.me/channel/postId)
  app.get('/api/telegram/meta', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const match = rawUrl.match(/(?:t\.me|telegram\.me)\/(?:s\/)?([a-zA-Z0-9_]+)\/(\d+)/i);
    if (!match) {
      return res.status(400).json({ success: false, error: 'Invalid Telegram post URL' });
    }

    const channel = match[1];
    const postId = match[2];
    const embedUrl = `https://t.me/${channel}/${postId}?embed=1&mode=tme&dark=1`;

    try {
      const response = await axios.get(`https://t.me/${channel}/${postId}?embed=1&mode=tme`, {
        timeout: 6000,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        },
      });
      const html = String(response.data || '');

      const videoMatch = html.match(/<video[^>]+src="([^"]+)"/i);
      const directVideoUrl = videoMatch ? videoMatch[1] : '';

      const thumbMatch =
        html.match(/tgme_widget_message_video_thumb[^>]+background-image:url\('([^']+)'\)/i) ||
        html.match(/tgme_widget_message_photo_wrap[^>]+background-image:url\('([^']+)'\)/i) ||
        html.match(/tgme_widget_message_user_photo[^>]*><img src="([^"]+)"/i);
      const thumbnailUrl = thumbMatch ? thumbMatch[1] : '';

      const authorMatch = html.match(/tgme_widget_message_owner_name[^>]*><span[^>]*>([^<]+)<\/span>/i);
      const authorName = authorMatch ? authorMatch[1].trim() : channel;

      const durationMatch = html.match(/message_video_duration[^>]*>([^<]+)<\/time>/i);
      const duration = durationMatch ? durationMatch[1].trim() : '';

      const textMatch = html.match(/<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
      const cleanText = textMatch
        ? textMatch[1]
            .replace(/<br\s*\/?>/gi, ' • ')
            .replace(/<[^>]+>/g, '')
            .replace(/&nbsp;/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
        : '';

      return res.json({
        success: true,
        channel,
        postId,
        authorName,
        text: cleanText,
        duration,
        thumbnailUrl,
        directVideoUrl,
        embedUrl,
      });
    } catch (err: any) {
      return res.json({
        success: true,
        channel,
        postId,
        authorName: channel,
        text: '',
        duration: '',
        thumbnailUrl: '',
        directVideoUrl: '',
        embedUrl,
      });
    }
  });

  // Bulk Telegram Channel / Post & Direct Stream Resolver (/api/telegram/resolve-bulk)
  app.post('/api/telegram/resolve-bulk', async (req, res) => {
    try {
      const rawInput = typeof req.body?.input === 'string' ? req.body.input : '';
      const rawUrls: string[] = Array.isArray(req.body?.urls)
        ? req.body.urls.map((u: any) => String(u || '').trim()).filter(Boolean)
        : rawInput
            .split(/\r?\n/)
            .map((l: string) => l.trim())
            .filter(Boolean);

      if (rawUrls.length === 0) {
        return res.status(400).json({ success: false, error: 'No URLs or lines provided' });
      }

      const headers = {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
      };

      const resolvedItems: Array<{
        title: string;
        videoUrl: string;
        streamType: 'mp4' | 'hls' | 'embed';
        posterUrl: string;
        duration: string;
        sourceUrl: string;
        channel?: string;
        postId?: string;
      }> = [];

      const seenVideos = new Set<string>();

      for (const line of rawUrls.slice(0, 40)) {
        // Ignore raw JSON object/array lines if mistakenly pasted into the direct link resolver
        if (/^\s*[\{\[\}\]]/.test(line) || /["']?\bid\b["']?\s*:\s*\d+/i.test(line)) {
          continue;
        }
        // Check delimited line: Title | URL | Poster (or comma-separated when URL starts with http)
        let customTitle = '';
        let targetUrl = line;
        let customPoster = '';

        if (line.includes('|')) {
          const parts = line.split('|').map((p) => p.trim());
          if (parts.length >= 2 && /^https?:\/\//i.test(parts[1])) {
            customTitle = parts[0];
            targetUrl = parts[1];
            customPoster = parts[2] && /^https?:\/\//i.test(parts[2]) ? parts[2] : '';
          } else if (/^https?:\/\//i.test(parts[0])) {
            targetUrl = parts[0];
            customTitle = parts[1] || '';
            customPoster = parts[2] && /^https?:\/\//i.test(parts[2]) ? parts[2] : '';
          }
        } else if (line.includes(',') && !/^https?:\/\//i.test(line)) {
          const parts = line.split(',').map((p) => p.trim());
          if (parts.length >= 2 && /^https?:\/\//i.test(parts[1])) {
            customTitle = parts[0];
            targetUrl = parts[1];
            customPoster = parts[2] && /^https?:\/\//i.test(parts[2]) ? parts[2] : '';
          }
        }

        const postMatch = targetUrl.match(/(?:t\.me|telegram\.me)\/(?:s\/)?([a-zA-Z0-9_]+)\/(\d+)/i);
        const channelOnlyMatch = !postMatch
          ? targetUrl.match(/(?:t\.me|telegram\.me)\/(?:s\/)?([a-zA-Z0-9_]+)\/?(?:\?.*)?$/i)
          : null;

        if (postMatch) {
          const channel = postMatch[1];
          const postId = postMatch[2];
          try {
            const response = await axios.get(`https://t.me/${channel}/${postId}?embed=1&mode=tme`, {
              timeout: 6500,
              headers,
            });
            const html = String(response.data || '');
            const videoMatch = html.match(/<video[^>]+src="([^"]+)"/i);
            const directVideoUrl = videoMatch ? videoMatch[1].replace(/&amp;/g, '&') : '';
            const thumbMatch =
              html.match(/tgme_widget_message_video_thumb[^>]+background-image:url\('([^']+)'\)/i) ||
              html.match(/tgme_widget_message_photo_wrap[^>]+background-image:url\('([^']+)'\)/i);
            const thumb = customPoster || (thumbMatch ? thumbMatch[1] : '');
            const durationMatch = html.match(/message_video_duration[^>]*>([^<]+)<\/time>/i);
            const duration = durationMatch ? durationMatch[1].trim() : 'Full Stream';
            const textMatch = html.match(/<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
            const cleanText = textMatch
              ? textMatch[1]
                  .replace(/<br\s*\/?>/gi, ' • ')
                  .replace(/<[^>]+>/g, '')
                  .replace(/&nbsp;/g, ' ')
                  .replace(/\s+/g, ' ')
                  .trim()
              : '';
            const finalVideo = directVideoUrl || targetUrl;
            if (seenVideos.has(finalVideo)) continue;
            seenVideos.add(finalVideo);

            const inferredTitle =
              customTitle ||
              (cleanText ? cleanText.slice(0, 72) : `${channel} Stream #${postId}`);
            const stType: 'mp4' | 'hls' | 'embed' = finalVideo.toLowerCase().includes('.m3u8')
              ? 'hls'
              : directVideoUrl || finalVideo.toLowerCase().includes('.mp4')
                ? 'mp4'
                : 'embed';

            resolvedItems.push({
              title: inferredTitle,
              videoUrl: finalVideo,
              streamType: stType,
              posterUrl: thumb,
              duration,
              sourceUrl: targetUrl,
              channel,
              postId,
            });
          } catch {
            if (!seenVideos.has(targetUrl)) {
              seenVideos.add(targetUrl);
              resolvedItems.push({
                title: customTitle || `${channel} Stream #${postId}`,
                videoUrl: targetUrl,
                streamType: 'embed',
                posterUrl: customPoster,
                duration: 'Full Stream',
                sourceUrl: targetUrl,
                channel,
                postId,
              });
            }
          }
        } else if (channelOnlyMatch) {
          // Scrape recent public channel video messages from https://t.me/s/<channel>
          const channel = channelOnlyMatch[1];
          try {
            const chanRes = await axios.get(`https://t.me/s/${channel}`, {
              timeout: 7500,
              headers,
            });
            const html = String(chanRes.data || '');
            const postBlocks = html.split('<div class="tgme_widget_message_wrap');
            let addedFromChannel = 0;

            for (const block of postBlocks.reverse()) {
              if (addedFromChannel >= 18) break;
              const dataPostMatch = block.match(/data-post="([^"]+)"/i);
              const videoMatch = block.match(/<video[^>]+src="([^"]+)"/i);
              if (!dataPostMatch || !videoMatch) continue;

              const postRef = dataPostMatch[1]; // e.g. mond56869/221
              const pId = postRef.split('/')[1] || String(addedFromChannel + 1);
              const directVid = videoMatch[1].replace(/&amp;/g, '&');
              if (!directVid.startsWith('http') || seenVideos.has(directVid)) continue;
              seenVideos.add(directVid);

              const thumbMatch =
                block.match(/tgme_widget_message_video_thumb[^>]+background-image:url\('([^']+)'\)/i) ||
                block.match(/tgme_widget_message_photo_wrap[^>]+background-image:url\('([^']+)'\)/i);
              const thumb = thumbMatch ? thumbMatch[1] : '';
              const durationMatch = block.match(/message_video_duration[^>]*>([^<]+)<\/time>/i);
              const duration = durationMatch ? durationMatch[1].trim() : 'Full Stream';
              const textMatch = block.match(/<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
              const cleanText = textMatch
                ? textMatch[1]
                    .replace(/<br\s*\/?>/gi, ' ')
                    .replace(/<[^>]+>/g, '')
                    .replace(/&nbsp;/g, ' ')
                    .replace(/\s+/g, ' ')
                    .trim()
                : '';

              resolvedItems.push({
                title: cleanText ? cleanText.slice(0, 72) : `${channel} #${pId}`,
                videoUrl: directVid,
                streamType: directVid.toLowerCase().includes('.m3u8') ? 'hls' : 'mp4',
                posterUrl: thumb,
                duration,
                sourceUrl: `https://t.me/${postRef}`,
                channel,
                postId: pId,
              });
              addedFromChannel += 1;
            }
          } catch {
            // ignore channel scrape error
          }
        } else if (/^https?:\/\//i.test(targetUrl)) {
          if (seenVideos.has(targetUrl)) continue;
          seenVideos.add(targetUrl);
          const lower = targetUrl.toLowerCase();
          const stType: 'mp4' | 'hls' | 'embed' = lower.includes('.m3u8')
            ? 'hls'
            : lower.includes('.mp4') ||
                lower.includes('.webm') ||
                lower.includes('.mkv')
              ? 'mp4'
              : 'embed';

          let fallbackTitle = customTitle;
          if (!fallbackTitle) {
            try {
              const pathname = new URL(targetUrl).pathname;
              const base = pathname.split('/').filter(Boolean).pop() || 'Direct Stream';
              fallbackTitle = decodeURIComponent(base)
                .replace(/\.(mp4|m3u8|webm|mkv)$/i, '')
                .replace(/[_-]+/g, ' ')
                .trim() || 'Direct Stream';
            } catch {
              fallbackTitle = 'Direct Stream';
            }
          }

          resolvedItems.push({
            title: fallbackTitle,
            videoUrl: targetUrl,
            streamType: stType,
            posterUrl: customPoster,
            duration: 'Full Stream',
            sourceUrl: targetUrl,
          });
        }
      }

      return res.json({
        success: true,
        count: resolvedItems.length,
        items: resolvedItems,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Failed to resolve bulk streams',
      });
    }
  });

  // YouTube Data API v3 Multi-Key Rotation Pool (Strictly Server Environment Secrets Only)
  const loadYoutubeApiKeysFromEnv = (): string[] => {
    const collected: string[] = [];
    for (let i = 1; i <= 7; i++) {
      const val = process.env[`YOUTUBE_API_KEY_${i}`]?.trim();
      if (val) collected.push(val);
    }
    const singleKey = process.env.YOUTUBE_API_KEY?.trim();
    if (singleKey) collected.push(singleKey);

    const multiRaw = process.env.YOUTUBE_API_KEYS?.trim();
    if (multiRaw) {
      multiRaw
        .split(/[\n,;]+/)
        .map((k) => k.trim())
        .filter(Boolean)
        .forEach((k) => collected.push(k));
    }

    return Array.from(new Set(collected.filter((k) => k.startsWith('AIzaSy') && k.length >= 30)));
  };

  const maskYoutubeApiKeyServer = (key: string): string => {
    if (!key || key.length < 12) return 'CONFIGURED_KEY';
    return `${key.slice(0, 8)}••••••••••••${key.slice(-4)}`;
  };

  let YOUTUBE_API_KEYS: string[] = loadYoutubeApiKeysFromEnv();
  let currentKeyIndex = 0;
  let serverVisitsToday = 1;
  const serverKeyTelemetry: Record<
    string,
    { requestCount: number; estimatedUnits: number; exhausted: boolean; lastUsedAt: number | null; lastError: string | null }
  > = {};

  const getServerKeyEntry = (key: string) => {
    if (!serverKeyTelemetry[key]) {
      serverKeyTelemetry[key] = {
        requestCount: 0,
        estimatedUnits: 0,
        exhausted: false,
        lastUsedAt: null,
        lastError: null,
      };
    }
    return serverKeyTelemetry[key];
  };

  app.use((req, _res, next) => {
    if (req.path.startsWith('/api/')) {
      serverVisitsToday += 1;
    }
    next();
  });

  const areAllYoutubeKeysExhausted = (): boolean => {
    if (YOUTUBE_API_KEYS.length === 0) return true;
    return YOUTUBE_API_KEYS.every((k) => {
      const entry = serverKeyTelemetry[k];
      if (!entry || !entry.exhausted) return false;
      if (entry.lastUsedAt && Date.now() - entry.lastUsedAt > 15 * 60 * 1000) {
        entry.exhausted = false;
        return false;
      }
      return true;
    });
  };

  const getActiveYoutubeApiKey = (): string => {
    if (YOUTUBE_API_KEYS.length === 0) return '';
    return YOUTUBE_API_KEYS[currentKeyIndex] || YOUTUBE_API_KEYS[0] || '';
  };

  const rotateYoutubeApiKey = (errorReason?: string): string => {
    if (YOUTUBE_API_KEYS.length === 0) return '';
    const prevKey = getActiveYoutubeApiKey();
    if (prevKey) {
      const entry = getServerKeyEntry(prevKey);
      entry.exhausted = true;
      entry.estimatedUnits = 10000;
      entry.lastError = errorReason || 'Quota Exceeded (403)';
      entry.lastUsedAt = Date.now();
    }

    for (let offset = 1; offset <= YOUTUBE_API_KEYS.length; offset++) {
      const candidateIdx = (currentKeyIndex + offset) % YOUTUBE_API_KEYS.length;
      const candidateKey = YOUTUBE_API_KEYS[candidateIdx];
      const entry = getServerKeyEntry(candidateKey);
      if (!entry.exhausted) {
        currentKeyIndex = candidateIdx;
        return getActiveYoutubeApiKey();
      }
    }

    currentKeyIndex = (currentKeyIndex + 1) % YOUTUBE_API_KEYS.length;
    return getActiveYoutubeApiKey();
  };

  async function executeWithYoutubeKeyRotation<T>(apiRequestFn: (apiKey: string) => Promise<T>): Promise<T> {
    if (YOUTUBE_API_KEYS.length === 0 || areAllYoutubeKeysExhausted()) {
      const vaultErr: any = new Error('YOUTUBE_VAULT_PROTECTED');
      vaultErr.isVaultProtected = true;
      throw vaultErr;
    }

    let attempts = 0;
    while (attempts < YOUTUBE_API_KEYS.length) {
      if (areAllYoutubeKeysExhausted()) {
        break;
      }
      const apiKey = getActiveYoutubeApiKey();
      if (!apiKey) break;
      const entry = getServerKeyEntry(apiKey);
      if (entry.exhausted) {
        rotateYoutubeApiKey('Key already exhausted');
        attempts++;
        continue;
      }

      entry.requestCount += 1;
      entry.estimatedUnits = Math.min(10000, entry.estimatedUnits + 100);
      entry.lastUsedAt = Date.now();
      try {
        return await apiRequestFn(apiKey);
      } catch (err: any) {
        const status = err?.response?.status;
        const data = err?.response?.data;
        const reason = String(data?.error?.errors?.[0]?.reason || data?.error?.message || '');
        const isQuotaOrKeyError =
          status === 403 ||
          status === 400 ||
          status === 429 ||
          reason.includes('quota') ||
          reason.includes('limit') ||
          reason.includes('API_KEY') ||
          reason.includes('keyInvalid');

        if (isQuotaOrKeyError) {
          rotateYoutubeApiKey(reason || `HTTP ${status}`);
          attempts++;
          if (areAllYoutubeKeysExhausted()) {
            const vaultErr: any = new Error('YOUTUBE_VAULT_PROTECTED');
            vaultErr.isVaultProtected = true;
            throw vaultErr;
          }
        } else {
          throw err;
        }
      }
    }
    const exhaustedErr: any = new Error('YOUTUBE_VAULT_PROTECTED');
    exhaustedErr.isVaultProtected = true;
    throw exhaustedErr;
  }

  // Protected Master Admin YouTube Power Grid Endpoints (NEVER return raw API keys)
  app.get('/api/youtube/power-grid/status', verifyMasterAdmin, (_req, res) => {
    const slots = YOUTUBE_API_KEYS.map((key, idx) => {
      const entry = getServerKeyEntry(key);
      return {
        index: idx,
        slotId: `slot-${idx + 1}`,
        maskedKey: maskYoutubeApiKeyServer(key),
        requestCount: entry.requestCount,
        estimatedUnits: entry.estimatedUnits,
        maxUnits: 10000,
        exhausted: entry.exhausted,
        lastUsedAt: entry.lastUsedAt,
        lastError: entry.lastError,
      };
    });

    res.json({
      success: true,
      activeIndex: YOUTUBE_API_KEYS.length > 0 ? currentKeyIndex : 0,
      keyCount: YOUTUBE_API_KEYS.length,
      slots,
      visitsToday: serverVisitsToday,
    });
  });

  app.post('/api/youtube/power-grid/switch', verifyMasterAdmin, (req, res) => {
    const idx = Number(req.body?.index);
    if (Number.isInteger(idx) && idx >= 0 && idx < YOUTUBE_API_KEYS.length) {
      currentKeyIndex = idx;
      const targetKey = YOUTUBE_API_KEYS[idx];
      const entry = getServerKeyEntry(targetKey);
      entry.exhausted = false;
      entry.lastError = null;
      if (entry.estimatedUnits >= 10000) {
        entry.estimatedUnits = 0;
      }
      return res.json({ success: true, activeIndex: currentKeyIndex });
    }
    return res.status(400).json({ success: false, error: 'Invalid key index' });
  });

  app.post('/api/youtube/power-grid/replace-keys', verifyMasterAdmin, (req, res) => {
    const incoming = Array.isArray(req.body?.keys) ? req.body.keys : [];
    const valid = Array.from(
      new Set(
        incoming
          .map((k: any) => String(k || '').trim())
          .filter((k: string) => k.startsWith('AIzaSy') && k.length >= 30)
      )
    ) as string[];
    if (valid.length === 0) {
      return res.status(400).json({ success: false, error: 'No valid YouTube API keys provided' });
    }
    YOUTUBE_API_KEYS = valid;
    currentKeyIndex = 0;
    valid.forEach((k: string) => {
      serverKeyTelemetry[k] = {
        requestCount: 0,
        estimatedUnits: 0,
        exhausted: false,
        lastUsedAt: Date.now(),
        lastError: null,
      };
    });
    return res.json({ success: true, count: valid.length, activeIndex: 0 });
  });

  let youtubeOfficialCache: { data: any; ts: number } | null = null;
  const youtubeCategoryCache = new Map<string, { data: any; ts: number }>();
  const YOUTUBE_CACHE_TTL = 12 * 60 * 60 * 1000; // 12 hours

  const INDIAN_OFFICIAL_CHANNELS = [
    { name: 'Muse India', query: 'Muse India anime full episode hindi', category: 'Anime', type: 'TV Series', lang: 'Hindi Dub' },
    { name: 'Ani-One India', query: 'Ani-One India anime full episode', category: 'Anime', type: 'TV Series', lang: 'Hindi Dub / Japanese' },
    { name: 'Crunchyroll India', query: 'Crunchyroll India full episode hindi', category: 'Anime', type: 'TV Series', lang: 'Hindi Dub' },
    { name: 'Goldmines', query: 'Goldmines full movie hindi', category: 'Bollywood Movies', type: 'Movie', lang: 'Hindi Dub' },
    { name: 'Rajshri', query: 'Rajshri full movie hindi', category: 'Bollywood Movies', type: 'Movie', lang: 'Hindi' },
    { name: 'Shemaroo Movies', query: 'Shemaroo Movies full movie hindi', category: 'Bollywood Movies', type: 'Movie', lang: 'Hindi' },
    { name: 'Ultra Bollywood', query: 'Ultra Bollywood full movie hindi', category: 'Bollywood Movies', type: 'Movie', lang: 'Hindi' },
    { name: 'Pen Movies', query: 'Pen Movies full movie hindi', category: 'Bollywood Movies', type: 'Movie', lang: 'Hindi' },
    { name: 'B4U Movies', query: 'B4U Movies full movie hindi', category: 'Bollywood Movies', type: 'Movie', lang: 'Hindi' },
    { name: 'RKD Studios', query: 'RKD Studios full movie hindi', category: 'Bollywood Movies', type: 'Movie', lang: 'Hindi Dub' },
    { name: 'YRF', query: 'YRF full movie hindi', category: 'Bollywood Movies', type: 'Movie', lang: 'Hindi' },
    { name: 'Dharma Productions', query: 'Dharma Productions full movie', category: 'Bollywood Movies', type: 'Movie', lang: 'Hindi' },
    { name: 'NH Studioz', query: 'NH Studioz full movie hindi', category: 'Bollywood Movies', type: 'Movie', lang: 'Hindi' },
    { name: 'Popcornflix', query: 'Popcornflix full movie', category: 'Hollywood Movies', type: 'Movie', lang: 'English' },
    { name: 'YouTube Movies', query: 'YouTube Movies free full movie', category: 'Hollywood Movies', type: 'Movie', lang: 'English' },
  ];

  const MIN_FULL_MOVIE_SECONDS = 4800; // Strictly >= 80 minutes
  const MIN_ANIME_EPISODE_SECONDS = 1080; // Strictly >= 18 minutes

  const VERIFIED_OFFICIAL_MOVIE_CHANNELS = [
    'goldmines',
    'shemaroo movies',
    'shemaroo',
    'rajshri',
    'ultra bollywood',
    'ultra movie parlour',
    'pen movies',
    'pen multiplex',
    'b4u movies',
    'rkd studios',
    'yrf',
    'yash raj films',
    'dharma productions',
    'nh studioz',
    'popcornflix',
    'youtube movies',
    'movies & tv',
  ];

  const isVerifiedOfficialMovieChannel = (channelTitle?: string): boolean => {
    const ch = String(channelTitle || '').toLowerCase().trim();
    if (!ch) return false;
    return VERIFIED_OFFICIAL_MOVIE_CHANNELS.some((official) => ch.includes(official));
  };

  // All YouTube Verified Official Distributor Full-Length Movie & Anime Categories (80+ Min Movies & 18+ Min Anime Episodes)
  const YOUTUBE_MOVIE_CATEGORIES: Record<
    string,
    {
      id: string;
      title: string;
      query: string;
      queries?: string[];
      badge: string;
      category: string;
      type: 'Movie' | 'TV Series';
      lang: string;
      genre: string;
    }
  > = {
    hollywood_2026: {
      id: 'hollywood_2026',
      title: 'Hollywood Official Full Movies',
      query: 'Popcornflix full movie',
      queries: [
        'Popcornflix full movie action sci fi',
        'YouTube Movies free full movie',
        'Goldmines Hollywood Hindi dubbed full movie',
        'Pen Movies Hollywood Hindi dubbed full movie',
      ],
      badge: 'Official 80m+ Movies',
      category: 'Hollywood Movies',
      type: 'Movie',
      lang: 'English / Hindi Dub',
      genre: 'Hollywood Official',
    },
    bollywood_2026: {
      id: 'bollywood_2026',
      title: 'Bollywood Official Full Movies',
      query: 'Goldmines full movie hindi',
      queries: [
        'Goldmines full movie hindi',
        'Shemaroo Movies full movie hindi',
        'Pen Movies full movie hindi',
        'Rajshri full movie hindi',
        'RKD Studios full movie hindi',
      ],
      badge: 'Official Bollywood',
      category: 'Bollywood Movies',
      type: 'Movie',
      lang: 'Hindi',
      genre: 'Bollywood Official',
    },
    trending: {
      id: 'trending',
      title: 'Trending Official Full Movies',
      query: 'Goldmines full movie hindi',
      queries: [
        'Goldmines full movie hindi',
        'Shemaroo Movies full movie hindi',
        'NH Studioz full movie hindi',
        'Popcornflix full movie',
      ],
      badge: '80+ Min Official',
      category: 'Movies',
      type: 'Movie',
      lang: 'Hindi',
      genre: 'Trending',
    },
    bollywood: {
      id: 'bollywood',
      title: 'Bollywood Blockbusters',
      query: 'Shemaroo Movies full movie hindi',
      queries: [
        'Shemaroo Movies full movie hindi',
        'Ultra Bollywood full movie hindi',
        'Rajshri full movie hindi',
        'B4U Movies full movie hindi',
        'YRF full movie',
        'Dharma Productions full movie',
      ],
      badge: 'Bollywood Studio',
      category: 'Bollywood Movies',
      type: 'Movie',
      lang: 'Hindi',
      genre: 'Bollywood',
    },
    hollywood: {
      id: 'hollywood',
      title: 'Hollywood Hindi & Official',
      query: 'Popcornflix full movie',
      queries: [
        'Popcornflix full movie',
        'YouTube Movies free full movie',
        'Goldmines Hindi dubbed full movie',
        'Pen Movies Hindi dubbed full movie',
      ],
      badge: 'Official Studios',
      category: 'Hollywood Movies',
      type: 'Movie',
      lang: 'Hindi Dub / English',
      genre: 'Hollywood',
    },
    south_indian: {
      id: 'south_indian',
      title: 'South Indian Hindi Dubbed',
      query: 'Goldmines South full movie in hindi',
      queries: [
        'Goldmines South full movie in hindi',
        'RKD Studios south hindi dubbed full movie',
        'Pen Movies south hindi dubbed full movie',
        'NH Studioz south full movie hindi',
      ],
      badge: 'South Official',
      category: 'South Indian',
      type: 'Movie',
      lang: 'Hindi Dub',
      genre: 'South Indian',
    },
    anime: {
      id: 'anime',
      title: 'Anime Movies & Full Series',
      query: 'Muse India anime full episode playlist',
      badge: 'Anime Full (18m+)',
      category: 'Anime',
      type: 'TV Series',
      lang: 'Hindi Dub / Japanese',
      genre: 'Anime',
    },
    action: {
      id: 'action',
      title: 'Action & Adventure',
      query: 'Goldmines action full movie hindi',
      queries: [
        'Goldmines action full movie hindi',
        'Pen Movies action full movie hindi',
        'Popcornflix action full movie',
      ],
      badge: 'High Octane Action',
      category: 'Action',
      type: 'Movie',
      lang: 'Hindi',
      genre: 'Action & Adventure',
    },
    horror: {
      id: 'horror',
      title: 'Horror & Thriller',
      query: 'Goldmines horror thriller full movie hindi',
      queries: [
        'Goldmines horror thriller full movie hindi',
        'Shemaroo Movies horror full movie hindi',
        'Popcornflix horror full movie',
      ],
      badge: 'Chilling Thrills',
      category: 'Horror',
      type: 'Movie',
      lang: 'Hindi',
      genre: 'Horror & Thriller',
    },
    comedy: {
      id: 'comedy',
      title: 'Comedy & Drama',
      query: 'Shemaroo Movies comedy full movie hindi',
      queries: [
        'Shemaroo Movies comedy full movie hindi',
        'Rajshri comedy full movie hindi',
        'Ultra Bollywood comedy full movie',
      ],
      badge: 'Family Comedy',
      category: 'Comedy',
      type: 'Movie',
      lang: 'Hindi',
      genre: 'Comedy & Drama',
    },
    sci_fi: {
      id: 'sci_fi',
      title: 'Sci-Fi & Fantasy',
      query: 'Popcornflix sci fi full movie',
      queries: [
        'Popcornflix sci fi full movie',
        'YouTube Movies sci fi full movie',
        'Goldmines sci fi full movie hindi',
      ],
      badge: 'Sci-Fi Universe',
      category: 'Sci-Fi',
      type: 'Movie',
      lang: 'Hindi / English',
      genre: 'Sci-Fi & Fantasy',
    },
  };

  // Parse ISO 8601 YouTube duration (e.g. PT1H54M12S, PT24M10S) into total seconds
  const parseIso8601DurationToSeconds = (iso?: string): number => {
    if (!iso || typeof iso !== 'string') return 0;
    const match = iso.match(/^P(?:(\d+)D)?T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
    if (!match) return 0;
    const days = parseInt(match[1] || '0', 10);
    const hours = parseInt(match[2] || '0', 10);
    const minutes = parseInt(match[3] || '0', 10);
    const seconds = parseInt(match[4] || '0', 10);
    return days * 86400 + hours * 3600 + minutes * 60 + seconds;
  };

  const formatDurationFromSeconds = (seconds: number, isAnime: boolean): string => {
    if (!Number.isFinite(seconds) || seconds <= 0) {
      return isAnime ? '24m' : 'Full Movie';
    }
    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    if (hrs > 0) {
      return `${hrs}h ${mins}m`;
    }
    return `${Math.max(18, mins)}m`;
  };

  const BLOCKED_EXPLANATION_WORD_REGEX =
    /\b(explained|explanation|recap|recaps|ending\s+explained|story\s+in\s+hindi|kahani|review|reviews|summary|reaction|reactions|voice\s*over|voiceover|breakdown|spoiler|spoilers|facts|scene|scenes|clip|clips|trailer|trailers|teaser|teasers|promo|promos|short|shorts|status|song|songs|part[\s\-_]*1|part[\s\-_]*2|bgm)\b/i;

  const BLOCKED_EXPLANATION_SUBSTRINGS = [
    'explained',
    'explanation',
    'recap',
    'ending explained',
    'story in hindi',
    'kahani',
    'voice over',
    'voiceover',
    'breakdown',
    'spoiler',
    'private video',
    'deleted video',
    '[private]',
    '[deleted]',
    '#shorts',
  ];

  // Strictly block movie recaps, explanations, voiceovers, reviews, trailers, teasers, promos, shorts, status, scenes, songs, BGM, and short clips
  const isBlockedMovieOrClipContent = (
    rawTitle: string,
    rawDescription: string = '',
    isAnime: boolean = false
  ): boolean => {
    const combined = `${String(rawTitle || '')} ${String(rawDescription || '')}`.toLowerCase();
    if (!combined.trim()) return true;

    for (const phrase of BLOCKED_EXPLANATION_SUBSTRINGS) {
      if (combined.includes(phrase)) {
        return true;
      }
    }

    if (BLOCKED_EXPLANATION_WORD_REGEX.test(combined)) {
      return true;
    }

    const titleLower = String(rawTitle || '').toLowerCase();
    if (isAnime) {
      return /\b(amv|short|shorts|clip|clips|preview|promo|status|scene|song|trailer|teaser|review|explained|bgm|opening|ending|creditless|ncop|nced)\b/i.test(
        titleLower
      );
    }
    return /\b(short|shorts|clip|clips|promo|status|scene|song|trailer|teaser|review|explained|bgm|making\s+of|interview|lyrical|video\s+song|jukebox)\b/i.test(
      titleLower
    );
  };

  const isTrailerOrShortClipTitle = (rawTitle: string, isAnime: boolean): boolean => {
    return isBlockedMovieOrClipContent(rawTitle, '', isAnime);
  };

  // Validate video embeddability, region clearance for India (IN), official channel, anti-recap keywords, and strict minimum duration:
  // - Full Movies: >= 4800 seconds (80+ minutes) AND verified official movie channel
  // - Anime Episodes: >= 1080 seconds (18+ minutes)
  const filterIndiaPlayableVideos = async (
    rawItems: any[],
    minDurationSeconds: number = MIN_FULL_MOVIE_SECONDS,
    isAnime: boolean = false,
    requireOfficialMovieChannel: boolean = !isAnime
  ): Promise<any[]> => {
    if (!rawItems || rawItems.length === 0) return [];
    const preFiltered = rawItems.filter((it) => {
      const title = it?.snippet?.title || '';
      const description = it?.snippet?.description || '';
      const channelTitle = it?.snippet?.channelTitle || '';
      if (isBlockedMovieOrClipContent(title, description, isAnime)) return false;
      if (requireOfficialMovieChannel && !isVerifiedOfficialMovieChannel(channelTitle)) return false;
      return true;
    });
    const videoIds = preFiltered
      .map((it) => it?.id?.videoId || it?.id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);

    if (videoIds.length === 0) return [];

    try {
      const detailsRes = await executeWithYoutubeKeyRotation(async (apiKey) =>
        axios.get('https://www.googleapis.com/youtube/v3/videos', {
          params: {
            part: 'snippet,contentDetails,status',
            id: videoIds.slice(0, 50).join(','),
            key: apiKey,
          },
          timeout: 6000,
        })
      );

      const detailsMap = new Map<string, any>();
      for (const d of detailsRes.data?.items || []) {
        if (d?.id) detailsMap.set(d.id, d);
      }

      return preFiltered.filter((item) => {
        const vId = item?.id?.videoId || item?.id;
        const detail = detailsMap.get(vId);
        if (!detail) return false;

        // Check if embeddable & public
        if (detail.status?.embeddable === false) return false;
        if (detail.status?.privacyStatus && detail.status.privacyStatus !== 'public') return false;

        // Re-check untruncated snippet.title, snippet.description & authoritative channelTitle
        const fullTitle = detail.snippet?.title || item?.snippet?.title || '';
        const fullDesc = detail.snippet?.description || item?.snippet?.description || '';
        const fullChannel = detail.snippet?.channelTitle || item?.snippet?.channelTitle || '';

        if (isBlockedMovieOrClipContent(fullTitle, fullDesc, isAnime)) {
          return false;
        }
        if (requireOfficialMovieChannel && !isVerifiedOfficialMovieChannel(fullChannel)) {
          return false;
        }

        // Check region restrictions for India
        const restrictions = detail.contentDetails?.regionRestriction;
        if (restrictions) {
          if (Array.isArray(restrictions.blocked) && restrictions.blocked.includes('IN')) {
            return false;
          }
          if (
            Array.isArray(restrictions.allowed) &&
            restrictions.allowed.length > 0 &&
            !restrictions.allowed.includes('IN')
          ) {
            return false;
          }
        }

        // Strict ISO 8601 duration verification (>= 4800s for movies, >= 1080s for anime)
        const durationSec = parseIso8601DurationToSeconds(detail.contentDetails?.duration);
        if (durationSec < minDurationSeconds) {
          return false;
        }

        if (detail.snippet) {
          item.snippet = { ...(item.snippet || {}), ...detail.snippet };
        }
        item._durationSeconds = durationSec;
        item._formattedDuration = formatDurationFromSeconds(durationSec, isAnime);
        return true;
      });
    } catch {
      return [];
    }
  };

  const mapYoutubeItemToOtt = (
    item: any,
    defaultCategory: string,
    defaultType: 'Movie' | 'TV Series',
    channelLabel: string,
    defaultAudio?: string,
    customGenre?: string
  ) => {
    const videoId = item?.id?.videoId || item?.id;
    if (!videoId || typeof videoId !== 'string') return null;
    const snippet = item?.snippet || {};
    const title = snippet?.title || 'YouTube Stream';
    const description = String(snippet?.description || '');
    const cleanTitle = title
      .replace(/&amp;/g, '&')
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>');
    const authoritativeChannel = String(snippet?.channelTitle || channelLabel || '').trim();

    const thumbnails = snippet?.thumbnails || {};
    const bestThumb =
      thumbnails?.maxres?.url ||
      thumbnails?.high?.url ||
      thumbnails?.medium?.url ||
      `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

    const year = snippet?.publishedAt ? new Date(snippet.publishedAt).getFullYear() : 2025;
    const isAnime =
      authoritativeChannel.toLowerCase().includes('muse') ||
      authoritativeChannel.toLowerCase().includes('ani-one') ||
      authoritativeChannel.toLowerCase().includes('crunchyroll') ||
      cleanTitle.toLowerCase().includes('episode') ||
      defaultCategory.toLowerCase().includes('anime');

    if (isBlockedMovieOrClipContent(cleanTitle, description, isAnime)) {
      return null;
    }

    if (!isAnime && !isVerifiedOfficialMovieChannel(authoritativeChannel)) {
      return null;
    }

    const verifiedSec = Number(item._durationSeconds || 0);
    if (!isAnime && verifiedSec < MIN_FULL_MOVIE_SECONDS) {
      return null;
    }
    if (isAnime && verifiedSec > 0 && verifiedSec < MIN_ANIME_EPISODE_SECONDS) {
      return null;
    }

    return {
      id: `yt-${videoId}`,
      youtubeVideoId: videoId,
      title: cleanTitle,
      originalTitle: cleanTitle,
      description: description || `Watch official full-length stream on AniVora via ${authoritativeChannel}.`,
      posterUrl: bestThumb,
      bannerUrl: bestThumb,
      rating: 4.9,
      releaseYear: year,
      type: isAnime ? 'TV Series' : defaultType,
      genres: [
        authoritativeChannel || customGenre || channelLabel,
        isAnime ? 'Anime' : 'Full Movie (80m+)',
        'Official Stream',
        'India Playable',
      ],
      category: isAnime ? 'Anime' : defaultCategory,
      totalSeasons: 1,
      totalEpisodes: isAnime ? 12 : 1,
      audioLanguages: defaultAudio ? [defaultAudio] : isAnime ? ['Hindi Dub', 'Japanese'] : ['Hindi'],
      status: 'Completed',
      videoUrl: `https://www.youtube.com/embed/${videoId}?autoplay=1&controls=0&modestbranding=1&rel=0&iv_load_policy=3&disablekb=1&playsinline=1&enablejsapi=1`,
      streamType: 'embed',
      duration: item._formattedDuration || (isAnime ? '24m' : '1h 30m'),
      durationSeconds: verifiedSec || (isAnime ? 1440 : 5400),
      channelTitle: authoritativeChannel,
      published: true,
      isTrending: true,
      isPopular: true,
      isAdminPost: false,
      source: 'youtube-official',
      regionPlayable: 'IN',
    };
  };

  // Helper to strictly deduplicate video items by unique ID
  const deduplicateOttItems = (items: any[]): any[] => {
    if (!Array.isArray(items)) return [];
    const seen = new Set<string>();
    return items.filter((it) => {
      const id = it?.id || it?.youtubeVideoId;
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  };

  // 1. Official YouTube Channels Content (Permanent Vault & Strict No-Wipe Rule on API errors)
  app.get('/api/youtube/official-content', async (_req, res) => {
    if (
      youtubeOfficialCache &&
      Date.now() - youtubeOfficialCache.ts < YOUTUBE_CACHE_TTL &&
      Array.isArray(youtubeOfficialCache.data?.items) &&
      youtubeOfficialCache.data.items.length > 0
    ) {
      return res.json({ success: true, ...youtubeOfficialCache.data, fromCache: true });
    }

    try {
      const existingByChannel: Record<string, any[]> = youtubeOfficialCache?.data?.byChannel || {};
      const resultsByChannel: Record<string, any[]> = { ...existingByChannel };
      const allItems: any[] = [...(youtubeOfficialCache?.data?.items || [])];

      for (const ch of INDIAN_OFFICIAL_CHANNELS) {
        if (areAllYoutubeKeysExhausted()) {
          if (resultsByChannel[ch.name]?.length) {
            allItems.push(...resultsByChannel[ch.name]);
          }
          continue;
        }
        const isAnimeChannel = ch.category === 'Anime';
        const minDurationSec = isAnimeChannel ? MIN_ANIME_EPISODE_SECONDS : MIN_FULL_MOVIE_SECONDS; // 18+ min for Anime, 80+ min for Movies
        try {
          const ytRes = await executeWithYoutubeKeyRotation(async (apiKey) =>
            axios.get('https://www.googleapis.com/youtube/v3/search', {
              params: {
                part: 'snippet',
                q: ch.query,
                maxResults: 10,
                type: 'video',
                videoDuration: 'long',
                videoEmbeddable: 'true',
                regionCode: 'IN',
                relevanceLanguage: 'hi',
                key: apiKey,
              },
              timeout: 5000,
            })
          );

          const rawList = ytRes.data?.items || [];
          const validatedList = await filterIndiaPlayableVideos(
            rawList,
            minDurationSec,
            isAnimeChannel,
            !isAnimeChannel
          );

          const items = deduplicateOttItems(
            validatedList
              .map((it: any) => mapYoutubeItemToOtt(it, ch.category, ch.type as any, ch.name, ch.lang))
              .filter(Boolean)
          );

          if (items.length > 0) {
            resultsByChannel[ch.name] = deduplicateOttItems([
              ...items,
              ...(resultsByChannel[ch.name] || []),
            ]);
            allItems.push(...resultsByChannel[ch.name]);
          }
          await new Promise((r) => setTimeout(r, 200));
        } catch {
          // Strict No-Wipe Rule: Preserve existing channel items silently on quota/rate limit
          if (resultsByChannel[ch.name]?.length) {
            allItems.push(...resultsByChannel[ch.name]);
          }
        }
      }

      const uniqueAllItems = deduplicateOttItems(allItems);

      const payload = {
        success: true,
        items: uniqueAllItems,
        byChannel: resultsByChannel,
        regionCode: 'IN',
        vaultProtected: areAllYoutubeKeysExhausted(),
      };

      if (uniqueAllItems.length > 0) {
        youtubeOfficialCache = { data: payload, ts: Date.now() };
      }

      return res.json(payload);
    } catch {
      if (youtubeOfficialCache?.data) {
        return res.json({ success: true, ...youtubeOfficialCache.data, fromCache: true });
      }
      return res.json({ success: true, vaultProtected: true, items: [], byChannel: {} });
    }
  });

  async function fetchAnimePlaylists(query: string, maxResults = 12, pageToken?: string) {
    try {
      const searchRes = await executeWithYoutubeKeyRotation(async (apiKey) =>
        axios.get('https://www.googleapis.com/youtube/v3/search', {
          params: {
            part: 'snippet',
            q: query,
            maxResults,
            type: 'playlist',
            regionCode: 'IN',
            key: apiKey,
            ...(pageToken ? { pageToken } : {}),
          },
          timeout: 7000,
        })
      );

      const items = searchRes.data?.items || [];
      const nextPageToken = searchRes.data?.nextPageToken || null;
      const playlistIds = items.map((it: any) => it?.id?.playlistId).filter(Boolean);
      if (playlistIds.length === 0) return { items: [], nextPageToken: null };

      const detailsRes = await executeWithYoutubeKeyRotation(async (apiKey) =>
        axios.get('https://www.googleapis.com/youtube/v3/playlists', {
          params: {
            part: 'snippet,contentDetails',
            id: playlistIds.join(','),
            key: apiKey,
          },
          timeout: 7000,
        })
      );

      const plItems = detailsRes.data?.items || [];
      const animeList: any[] = [];

      for (const pl of plItems) {
        const itemCount = Number(pl?.contentDetails?.itemCount || 0);
        if (itemCount < 6) continue; // Strict filter: only complete series with >= 6 episodes

        const snippet = pl?.snippet || {};
        const plId = pl.id;
        const title = (snippet?.title || 'Anime Series')
          .replace(/&amp;/g, '&')
          .replace(/&#39;/g, "'")
          .replace(/&quot;/g, '"')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>');

        if (isTrailerOrShortClipTitle(title, true)) continue;

        const thumbnails = snippet?.thumbnails || {};
        const bestThumb =
          thumbnails?.maxres?.url ||
          thumbnails?.high?.url ||
          thumbnails?.medium?.url ||
          `https://i.ytimg.com/vi/default.jpg`;

        const year = snippet?.publishedAt ? new Date(snippet.publishedAt).getFullYear() : 2025;

        animeList.push({
          id: `yt-pl-${plId}`,
          youtubePlaylistId: plId,
          title,
          originalTitle: title,
          description: snippet?.description || `Watch complete anime series on AniVora (${itemCount} full episodes, 18+ mins each).`,
          posterUrl: bestThumb,
          bannerUrl: bestThumb,
          rating: 4.9,
          releaseYear: year,
          type: 'TV Series',
          genres: ['Anime', 'Full Episodes (18m+)', 'India Playable'],
          category: 'Anime',
          totalSeasons: 1,
          totalEpisodes: itemCount,
          audioLanguages: ['Hindi Dub', 'Japanese', 'English Sub'],
          status: 'Completed',
          videoUrl: `https://www.youtube.com/playlist?list=${plId}`,
          streamType: 'embed',
          duration: `${itemCount} Full Eps`,
          channelTitle: snippet?.channelTitle || 'Anime Official',
          published: true,
          isTrending: true,
          isPopular: true,
          isAdminPost: false,
          source: 'youtube-playlist',
          regionPlayable: 'IN',
        });
      }

      return { items: animeList, nextPageToken };
    } catch {
      return { items: [], nextPageToken: null };
    }
  }

  // Helper to fetch verified official full-length movies (>= 4800 seconds / 80+ minutes) across official channel queries
  async function fetchVerifiedFullMoviesForCategory(
    categoryConfig: (typeof YOUTUBE_MOVIE_CATEGORIES)[string],
    maxResults: number,
    pageToken?: string
  ): Promise<{ items: any[]; nextPageToken: string | null }> {
    if (areAllYoutubeKeysExhausted()) {
      return { items: [], nextPageToken: null };
    }

    const queriesToRun =
      !pageToken && Array.isArray(categoryConfig.queries) && categoryConfig.queries.length > 0
        ? categoryConfig.queries
        : [categoryConfig.query];

    const perQueryMax =
      queriesToRun.length > 1
        ? Math.max(6, Math.ceil(maxResults / queriesToRun.length) + 3)
        : Math.max(maxResults, 15);

    const collectedRaw: any[] = [];
    let resolvedNextPageToken: string | null = null;

    for (const q of queriesToRun) {
      if (areAllYoutubeKeysExhausted()) break;
      try {
        const ytRes = await executeWithYoutubeKeyRotation(async (apiKey) =>
          axios.get('https://www.googleapis.com/youtube/v3/search', {
            params: {
              part: 'snippet',
              q,
              maxResults: Math.min(25, perQueryMax),
              type: 'video',
              videoDuration: 'long',
              videoEmbeddable: 'true',
              regionCode: 'IN',
              relevanceLanguage: 'hi',
              key: apiKey,
              ...(pageToken ? { pageToken } : {}),
            },
            timeout: 7000,
          })
        );
        const batchItems = ytRes.data?.items || [];
        collectedRaw.push(...batchItems);
        if (!resolvedNextPageToken && ytRes.data?.nextPageToken) {
          resolvedNextPageToken = ytRes.data.nextPageToken;
        }
      } catch {
        // Short-circuit silently if keys are exhausted
        if (areAllYoutubeKeysExhausted()) break;
      }
    }

    // Strictly verify via videos.list that duration >= 4800 seconds (80+ minutes), official channel, and zero recap/voiceover terms
    const validatedList = await filterIndiaPlayableVideos(collectedRaw, MIN_FULL_MOVIE_SECONDS, false, true);

    const mapped = deduplicateOttItems(
      validatedList
        .map((it: any) =>
          mapYoutubeItemToOtt(
            it,
            categoryConfig.category,
            categoryConfig.type,
            it?.snippet?.channelTitle || categoryConfig.badge,
            categoryConfig.lang,
            categoryConfig.genre
          )
        )
        .filter(Boolean)
    );

    return {
      items: mapped,
      nextPageToken: resolvedNextPageToken,
    };
  }

  // 2. All Category Movies Endpoint with Strict 60+ Min Duration Verification & Permanent Storage
  app.get('/api/youtube/category-movies', async (req, res) => {
    const categoryKey = typeof req.query.category === 'string' ? req.query.category.toLowerCase().trim() : 'trending';
    const pageToken = typeof req.query.pageToken === 'string' ? req.query.pageToken.trim() : undefined;
    const maxResults = Math.min(Math.max(Number(req.query.maxResults) || 12, 1), 25);

    const categoryConfig = YOUTUBE_MOVIE_CATEGORIES[categoryKey] || YOUTUBE_MOVIE_CATEGORIES.trending;
    const cacheKey = `${categoryConfig.id}_${pageToken || 'first'}_${maxResults}`;

    const cached = youtubeCategoryCache.get(cacheKey);
    if (
      cached &&
      Date.now() - cached.ts < YOUTUBE_CACHE_TTL &&
      Array.isArray(cached.data?.items) &&
      cached.data.items.length > 0
    ) {
      return res.json({ success: true, ...cached.data, fromCache: true });
    }

    try {
      if (categoryKey === 'anime') {
        const animeResult = await fetchAnimePlaylists(categoryConfig.query, maxResults, pageToken);
        const mergedItems = deduplicateOttItems([
          ...animeResult.items,
          ...(cached?.data?.items || []),
        ]);
        const payload = {
          success: true,
          category: categoryConfig.id,
          categoryInfo: categoryConfig,
          items: mergedItems,
          nextPageToken: animeResult.nextPageToken || cached?.data?.nextPageToken || null,
          regionCode: 'IN',
        };
        if (mergedItems.length > 0) {
          youtubeCategoryCache.set(cacheKey, { data: payload, ts: Date.now() });
        }
        return res.json(payload);
      }

      const verifiedResult = await fetchVerifiedFullMoviesForCategory(
        categoryConfig,
        maxResults,
        pageToken
      );

      const items = deduplicateOttItems([
        ...verifiedResult.items,
        ...(cached?.data?.items || []),
      ]);

      const payload = {
        success: true,
        category: categoryConfig.id,
        categoryInfo: categoryConfig,
        items,
        nextPageToken: verifiedResult.nextPageToken || cached?.data?.nextPageToken || null,
        regionCode: 'IN',
      };

      if (items.length > 0) {
        youtubeCategoryCache.set(cacheKey, { data: payload, ts: Date.now() });
      }

      return res.json(payload);
    } catch {
      if (cached?.data && Array.isArray(cached.data.items) && cached.data.items.length > 0) {
        return res.json({ success: true, ...cached.data, fromCache: true });
      }
      return res.json({
        success: true,
        vaultProtected: true,
        category: categoryConfig.id,
        categoryInfo: categoryConfig,
        items: [],
        nextPageToken: null,
      });
    }
  });

  // 3. Initial Library Overview (Permanent Vault & Strict No-Wipe Rule — Never inserts dummy placeholder cards)
  app.get('/api/youtube/categories-initial', async (_req, res) => {
    const masterCacheKey = 'all_categories_initial_v3';
    const cached = youtubeCategoryCache.get(masterCacheKey);
    if (
      cached &&
      Date.now() - cached.ts < YOUTUBE_CACHE_TTL &&
      cached.data?.categories &&
      Object.keys(cached.data.categories).length > 0
    ) {
      const hasRealItems = Object.values(cached.data.categories).some(
        (c: any) => Array.isArray(c?.items) && c.items.length > 0
      );
      if (hasRealItems) {
        return res.json({ success: true, ...cached.data, fromCache: true });
      }
    }

    try {
      const categoryEntries = Object.entries(YOUTUBE_MOVIE_CATEGORIES);
      const existingCategories: Record<string, { items: any[]; nextPageToken: string | null; info: any }> =
        cached?.data?.categories || {};
      const results: Record<string, { items: any[]; nextPageToken: string | null; info: any }> = {
        ...existingCategories,
      };

      // Execute in small batches of 2 to avoid YouTube 429 rate limit
      for (let i = 0; i < categoryEntries.length; i += 2) {
        const batch = categoryEntries.slice(i, i + 2);
        await Promise.all(
          batch.map(async ([key, config]) => {
            try {
              if (key === 'anime') {
                const animeRes = await fetchAnimePlaylists(config.query, 8);
                const items = deduplicateOttItems([
                  ...animeRes.items,
                  ...(results[key]?.items || []),
                ]);
                if (items.length > 0) {
                  results[key] = {
                    items,
                    nextPageToken: animeRes.nextPageToken || results[key]?.nextPageToken || null,
                    info: config,
                  };
                }
                return;
              }

              const verifiedResult = await fetchVerifiedFullMoviesForCategory(config, 10);
              const items = deduplicateOttItems([
                ...verifiedResult.items,
                ...(results[key]?.items || []),
              ]);

              if (items.length > 0) {
                results[key] = {
                  items,
                  nextPageToken: verifiedResult.nextPageToken || results[key]?.nextPageToken || null,
                  info: config,
                };
              }
            } catch {
              // Strict No-Wipe Rule: Preserve existing category items silently
              if (!results[key]) {
                results[key] = {
                  items: [],
                  nextPageToken: null,
                  info: config,
                };
              }
            }
          })
        );
        if (areAllYoutubeKeysExhausted()) break;
        // Small delay between batches to respect YouTube API rate limits
        await new Promise((r) => setTimeout(r, 200));
      }

      const payload = {
        success: true,
        categories: results,
        regionCode: 'IN',
        vaultProtected: areAllYoutubeKeysExhausted(),
      };

      const anyPopulated = Object.values(results).some(
        (c) => Array.isArray(c?.items) && c.items.length > 0
      );
      if (anyPopulated) {
        youtubeCategoryCache.set(masterCacheKey, { data: payload, ts: Date.now() });
      }
      return res.json(payload);
    } catch {
      if (cached?.data) {
        return res.json({ success: true, ...cached.data, fromCache: true });
      }
      return res.json({ success: true, vaultProtected: true, categories: {} });
    }
  });

  // 5. YouTube Anime Seasons Endpoint (Strict itemCount >= 6 & Title Match filter for full seasons)
  const normalizeServerSeriesCoreTitle = (raw: string): string =>
    String(raw || '')
      .toLowerCase()
      .replace(
        /\b(?:season\s*\d+|s\d+|cour\s*\d+|part\s*\d+|episodes?|ep\.?\s*\d*|full|playlists?|anime|hindi|english|japanese|tamil|telugu|dub|sub|dubbed|subbed|muse|asia|india|ani[-\s]*one|crunchyroll|netflix|official|hd|720p|1080p|4k|tv|series|all|complete)\b/gi,
        ' '
      )
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const doesServerPlaylistMatchAnime = (playlistTitle: string, animeTitle: string): boolean => {
    const rawPlLower = String(playlistTitle || '').toLowerCase();
    if (
      /\b(?:top\s*\d+|best\s*anime|all\s*anime|new\s*anime|marathon|compilation|various|episode\s*1\s*collection)\b/i.test(
        rawPlLower
      )
    ) {
      return false;
    }
    const coreAnime = normalizeServerSeriesCoreTitle(animeTitle);
    const corePl = normalizeServerSeriesCoreTitle(playlistTitle);
    if (!coreAnime || !corePl) return false;
    if (corePl === coreAnime || corePl.includes(coreAnime)) return true;
    if (corePl.length >= 4 && coreAnime.includes(corePl)) return true;

    const animeTokens = coreAnime.split(' ').filter((t) => t.length >= 2);
    if (animeTokens.length === 0) return false;
    const plTokenSet = new Set(corePl.split(' ').filter((t) => t.length >= 2));
    const matchedTokens = animeTokens.filter((t) => plTokenSet.has(t));
    if (animeTokens.length <= 2) return matchedTokens.length === animeTokens.length;
    return matchedTokens.length >= Math.ceil(animeTokens.length * 0.8);
  };

  const animeSeasonsCache = new Map<string, { data: any; ts: number }>();
  app.get('/api/youtube/anime-seasons', async (req, res) => {
    const title = typeof req.query.title === 'string' ? req.query.title.trim() : '';
    if (!title) return res.json({ success: true, seasons: [] });

    const cleanTitle = title.replace(/(season|s\d+|cour\s*\d+|part\s*\d+|dub|sub)/gi, '').trim();
    const cacheKey = `seasons_strict_v2_${cleanTitle.toLowerCase()}`;
    const cached = animeSeasonsCache.get(cacheKey);
    if (cached && Array.isArray(cached.data?.seasons) && cached.data.seasons.length > 0) {
      return res.json({ success: true, ...cached.data, fromCache: true });
    }

    try {
      const searchRes = await executeWithYoutubeKeyRotation(async (apiKey) =>
        axios.get('https://www.googleapis.com/youtube/v3/search', {
          params: {
            part: 'snippet',
            q: `${cleanTitle} anime season full episodes playlist`,
            maxResults: 10,
            type: 'playlist',
            regionCode: 'IN',
            key: apiKey,
          },
          timeout: 6000,
        })
      );

      const items = searchRes.data?.items || [];
      const playlistIds = items.map((it: any) => it?.id?.playlistId).filter(Boolean);
      if (playlistIds.length === 0) {
        return res.json({ success: true, seasons: cached?.data?.seasons || [] });
      }

      const detailsRes = await executeWithYoutubeKeyRotation(async (apiKey) =>
        axios.get('https://www.googleapis.com/youtube/v3/playlists', {
          params: {
            part: 'snippet,contentDetails',
            id: playlistIds.join(','),
            key: apiKey,
          },
          timeout: 6000,
        })
      );

      const plItems = detailsRes.data?.items || [];
      const seasons: any[] = [];
      let detectedCounter = 1;

      for (const pl of plItems) {
        const itemCount = Number(pl?.contentDetails?.itemCount || 0);
        if (itemCount < 6) continue; // Strict filter: must have at least 6 episodes

        const rawPlTitle = pl?.snippet?.title || '';
        if (isTrailerOrShortClipTitle(rawPlTitle, true)) continue;
        // Strict isolation: only accept playlists whose title actually matches the requested anime!
        if (!doesServerPlaylistMatchAnime(rawPlTitle, cleanTitle)) continue;

        const plTitle = rawPlTitle.toLowerCase();
        let sNum = detectedCounter;
        const sMatch = plTitle.match(/(?:season|s)\s*(\d+)/i);
        if (sMatch && sMatch[1]) {
          sNum = parseInt(sMatch[1], 10);
        } else if (plTitle.includes('season 2') || plTitle.includes('s2')) {
          sNum = 2;
        } else if (plTitle.includes('season 3') || plTitle.includes('s3')) {
          sNum = 3;
        } else if (plTitle.includes('season 4') || plTitle.includes('s4')) {
          sNum = 4;
        }

        if (!seasons.some((s) => s.seasonNumber === sNum)) {
          seasons.push({
            seasonNumber: sNum,
            title: rawPlTitle || `${cleanTitle} - Season ${sNum}`,
            playlistId: pl.id,
            itemCount,
          });
          detectedCounter++;
        }
      }

      seasons.sort((a, b) => a.seasonNumber - b.seasonNumber);
      const payload = { success: true, seasons };
      if (seasons.length > 0) {
        animeSeasonsCache.set(cacheKey, { data: payload, ts: Date.now() });
      }
      return res.json(payload);
    } catch {
      if (cached?.data && Array.isArray(cached.data.seasons) && cached.data.seasons.length > 0) {
        return res.json({ success: true, ...cached.data, fromCache: true });
      }
      return res.json({ success: true, vaultProtected: true, seasons: [] });
    }
  });

  // 6. YouTube Playlist Items Endpoint (Strict 18+ Min / >= 1080s Episode Filter via videos.list contentDetails & Ascending Episode Sort)
  const extractServerEpisodeMeta = (rawTitle: string, fallbackNumber: number): { seasonNumber: number; episodeNumber: number } => {
    const title = String(rawTitle || '')
      .replace(/\b(?:19\d{2}|20\d{2})\b/g, ' ')
      .replace(/\b(?:480|720|1080|1440|2160|4k|60fps)\s*p?\b/gi, ' ');

    const seMatch = title.match(/\bS(?:eason)?\s*0*(\d{1,2})\s*[-._:\s]*E(?:p|pisode)?\.?\s*0*(\d{1,4})\b/i);
    if (seMatch) {
      return {
        seasonNumber: Math.max(1, Number(seMatch[1]) || 1),
        episodeNumber: Math.max(1, Number(seMatch[2]) || fallbackNumber),
      };
    }

    const seasonMatch = title.match(/\bSeason\s*0*(\d{1,2})\b/i);
    const seasonNumber = seasonMatch ? Math.max(1, Number(seasonMatch[1]) || 1) : 1;

    const epMatch =
      title.match(/\b(?:Episode|Ep\.?|E)\s*[-:#.]?\s*0*(\d{1,4})\b/i) ||
      title.match(/#\s*0*(\d{1,4})\b/) ||
      title.match(/(?:^|\s[-–—|]\s*)0*(\d{1,3})(?:\s*(?:[-–—|\[(]|$))/);

    const episodeNumber = epMatch ? Math.max(1, Number(epMatch[1]) || fallbackNumber) : fallbackNumber;
    return { seasonNumber, episodeNumber };
  };

  const playlistItemsCache = new Map<string, { data: any; ts: number }>();
  app.get('/api/youtube/playlist-items', async (req, res) => {
    const playlistId = typeof req.query.playlistId === 'string' ? req.query.playlistId.trim() : '';
    if (!playlistId) return res.json({ success: true, episodes: [] });

    const cacheKey = `playlist_18m_sorted_v2_${playlistId}`;
    const cached = playlistItemsCache.get(cacheKey);
    if (cached && Array.isArray(cached.data?.episodes) && cached.data.episodes.length > 0) {
      return res.json({ success: true, ...cached.data, fromCache: true });
    }

    try {
      const rawCandidates: Array<{ videoId: string; title: string; thumb: string; playlistPos: number; durationSec: number }> = [];
      let pageToken: string | undefined = undefined;
      let pageCount = 0;

      while (pageCount < 3) {
        const ytRes = await executeWithYoutubeKeyRotation(async (apiKey) =>
          axios.get('https://www.googleapis.com/youtube/v3/playlistItems', {
            params: {
              part: 'snippet,contentDetails',
              playlistId,
              maxResults: 50,
              key: apiKey,
              ...(pageToken ? { pageToken } : {}),
            },
            timeout: 7000,
          })
        );

        const rawItems = ytRes.data?.items || [];
        const candidateItems = rawItems
          .map((item: any, idx: number) => {
            const snippet = item?.snippet || {};
            const resourceId = snippet?.resourceId || {};
            const videoId = resourceId?.videoId || item?.contentDetails?.videoId;
            if (!videoId) return null;

            const title = (snippet?.title || 'Anime Episode')
              .replace(/&amp;/g, '&')
              .replace(/&#39;/g, "'")
              .replace(/&quot;/g, '"')
              .replace(/&lt;/g, '<')
              .replace(/&gt;/g, '>');

            if (isTrailerOrShortClipTitle(title, true)) {
              return null;
            }

            const thumbnails = snippet?.thumbnails || {};
            const thumb =
              thumbnails?.maxres?.url ||
              thumbnails?.high?.url ||
              thumbnails?.medium?.url ||
              `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

            const playlistPos =
              typeof snippet?.position === 'number' && Number.isFinite(snippet.position)
                ? snippet.position
                : rawCandidates.length + idx;

            return {
              videoId,
              title,
              thumb,
              playlistPos,
            };
          })
          .filter(Boolean) as Array<{ videoId: string; title: string; thumb: string; playlistPos: number }>;

        if (candidateItems.length > 0) {
          const videoIds = candidateItems.map((c) => c.videoId);
          const durationMap = new Map<string, { durationSec: number; embeddable: boolean }>();

          try {
            const vRes = await executeWithYoutubeKeyRotation(async (apiKey) =>
              axios.get('https://www.googleapis.com/youtube/v3/videos', {
                params: {
                  part: 'contentDetails,status',
                  id: videoIds.slice(0, 50).join(','),
                  key: apiKey,
                },
                timeout: 7000,
              })
            );

            for (const v of vRes.data?.items || []) {
              if (!v?.id) continue;
              const sec = parseIso8601DurationToSeconds(v?.contentDetails?.duration);
              const embeddable = v?.status?.embeddable !== false && v?.status?.privacyStatus !== 'private';
              durationMap.set(v.id, { durationSec: sec, embeddable });
            }
          } catch {
            // ignore duration check error when quota is exhausted
          }

          for (const cand of candidateItems) {
            const meta = durationMap.get(cand.videoId);
            if (!meta) continue;
            if (!meta.embeddable || meta.durationSec < 1080) {
              continue;
            }
            rawCandidates.push({
              ...cand,
              durationSec: meta.durationSec,
            });
          }
        }

        pageToken = ytRes.data?.nextPageToken;
        pageCount++;
        if (!pageToken || rawItems.length === 0) break;
      }

      const mappedWithNumbers = rawCandidates.map((cand, idx) => {
        const parsed = extractServerEpisodeMeta(cand.title, cand.playlistPos + 1 || idx + 1);
        return {
          id: `yt-ep-${cand.videoId}`,
          animeId: `yt-pl-${playlistId}`,
          seasonNumber: parsed.seasonNumber,
          episodeNumber: parsed.episodeNumber,
          playlistPosition: cand.playlistPos,
          title: cand.title,
          duration: formatDurationFromSeconds(cand.durationSec, true),
          durationSeconds: cand.durationSec,
          thumbnailUrl: cand.thumb,
          videoUrl: `https://www.youtube.com/embed/${cand.videoId}?autoplay=1&controls=0&modestbranding=1&rel=0&iv_load_policy=3&disablekb=1&playsinline=1&enablejsapi=1`,
          streamType: 'embed',
          published: true,
          youtubeVideoId: cand.videoId,
        };
      });

      // Deduplicate by (seasonNumber, episodeNumber) and sort strictly ascending (Ep 1, Ep 2, Ep 3...)
      const uniqueMap = new Map<string, typeof mappedWithNumbers[number]>();
      for (const ep of mappedWithNumbers) {
        const key = `s${ep.seasonNumber}e${ep.episodeNumber}`;
        if (!uniqueMap.has(key)) {
          uniqueMap.set(key, ep);
        }
      }
      const allEpisodes = Array.from(uniqueMap.values()).sort(
        (a, b) =>
          a.seasonNumber - b.seasonNumber ||
          a.episodeNumber - b.episodeNumber ||
          a.playlistPosition - b.playlistPosition
      );

      const payload = { success: true, episodes: allEpisodes };
      if (allEpisodes.length > 0) {
        playlistItemsCache.set(cacheKey, { data: payload, ts: Date.now() });
      }
      return res.json(payload);
    } catch {
      if (cached?.data && Array.isArray(cached.data.episodes) && cached.data.episodes.length > 0) {
        return res.json({ success: true, ...cached.data, fromCache: true });
      }
      return res.json({ success: true, vaultProtected: true, episodes: [] });
    }
  });

  // 7. YouTube Search Proxy Endpoint (Strict >= 4800s movie / >= 1080s anime duration, official channels & anti-recap filter)
  const youtubeSearchCache = new Map<string, { data: any; ts: number }>();
  app.get('/api/youtube/search', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const pageToken = typeof req.query.pageToken === 'string' ? req.query.pageToken.trim() : '';
    if (!q) return res.json({ success: true, items: [], nextPageToken: null });

    const cacheKey = `search_v3_${q.toLowerCase()}_${pageToken || 'p1'}`;
    const cached = youtubeSearchCache.get(cacheKey);
    if (cached && Array.isArray(cached.data?.items) && cached.data.items.length > 0) {
      return res.json({ success: true, ...cached.data, fromCache: true });
    }

    try {
      const isAnimeQuery = /\b(anime|episode|season|dub|sub|naruto|one\s+piece|demon\s+slayer|jujutsu|solo\s+leveling|dragon\s+ball|bleach)\b/i.test(
        q
      );
      const minRequiredSeconds = isAnimeQuery ? MIN_ANIME_EPISODE_SECONDS : MIN_FULL_MOVIE_SECONDS;

      const searchRes = await executeWithYoutubeKeyRotation(async (apiKey) =>
        axios.get('https://www.googleapis.com/youtube/v3/search', {
          params: {
            part: 'snippet',
            q: isAnimeQuery ? `${q} full episode` : `${q} full movie`,
            maxResults: 20,
            type: 'video',
            videoDuration: 'long',
            videoEmbeddable: 'true',
            regionCode: 'IN',
            key: apiKey,
            ...(pageToken ? { pageToken } : {}),
          },
          timeout: 7000,
        })
      );

      const rawItems = searchRes.data?.items || [];
      const validatedItems = await filterIndiaPlayableVideos(
        rawItems,
        minRequiredSeconds,
        isAnimeQuery,
        !isAnimeQuery
      );

      const items = validatedItems
        .map((it: any) =>
          mapYoutubeItemToOtt(
            it,
            isAnimeQuery ? 'Anime' : 'Movies',
            isAnimeQuery ? 'TV Series' : 'Movie',
            it?.snippet?.channelTitle || 'YouTube Official',
            'Hindi'
          )
        )
        .filter(Boolean);

      const payload = {
        items,
        nextPageToken: searchRes.data?.nextPageToken || null,
      };

      if (items.length > 0) {
        youtubeSearchCache.set(cacheKey, { data: payload, ts: Date.now() });
      }
      return res.json({ success: true, ...payload });
    } catch {
      return res.json({ success: true, vaultProtected: true, items: [], nextPageToken: null });
    }
  });

  // Real IPTV-org M3U Playlist Parser & Cache (Multi-Source Parallel Ingestion)
  let iptvCache: { channels: any[]; ts: number } | null = null;
  const IPTV_CACHE_TTL = 15 * 60 * 1000;

  const KNOWN_DEAD_IPTV_PATTERNS: readonly RegExp[] = EXPANDED_DEAD_LIVE_STREAM_PATTERNS;
  const isDeadIptvUrl = (u: string): boolean => KNOWN_DEAD_IPTV_PATTERNS.some((rx) => rx.test(u));

  const mapGroupToCategory = (rawGroup: string, name: string, forcedCategory?: string): string => {
    const g = `${rawGroup} ${name}`.toLowerCase();
    if (forcedCategory) return forcedCategory;
    if (/(bangla\s*natok|natok|telefilm|ananda\s*tv|atn\s*bangla|deshi\s*tv|zodiak\s*tv|boishakhi|maasranga|ntv\s*bangla|banglavision|rtv\s*bangla)/i.test(g)) {
      return 'Bangla Natok';
    }
    if (/(bangla\s*serial|enterr\s*10\s*bangla|aakaash\s*aath|zee\s*bangla|star\s*jalsha|colors\s*bangla|ktv\s*bangla|sonar\s*bangla|rupashi\s*bangla|sun\s*bangla|deepto)/i.test(g)) {
      return 'Bangla Serial';
    }
    if (/(hindi\s*serial|star\s*plus|starplus|utsav\s*plus|colors\s*(tv|hd|mena|apac|rishtey)|shemaroo\s*tv|shemaroo\s*umang|dangal|zee\s*tv|sony\s*set|sony\s*sab|sony\s*pal|star\s*bharat|&tv|dd\s*national|manoranjan\s*grand)/i.test(g)) {
      return 'Hindi Serial';
    }
    if (
      g.includes('lifestyle') ||
      g.includes('travel') ||
      g.includes('food') ||
      g.includes('cooking') ||
      g.includes('tlc') ||
      g.includes('living') ||
      g.includes('wellness') ||
      g.includes('bbc earth') ||
      g.includes('factual') ||
      g.includes('documentary')
    ) {
      return 'Lifestyle';
    }
    if (
      g.includes('kid') ||
      g.includes('cartoon') ||
      g.includes('anim') ||
      g.includes('anime') ||
      g.includes('nick') ||
      g.includes('pogo') ||
      g.includes('disney') ||
      g.includes('hungama') ||
      g.includes('sonic') ||
      g.includes('sony yay')
    ) {
      return 'Anime/Cartoon';
    }
    if (
      g.includes('movie') ||
      g.includes('cinema') ||
      g.includes('film') ||
      g.includes('bollywood') ||
      g.includes('goldmines') ||
      g.includes('b4u movies') ||
      g.includes('zee cinema') ||
      g.includes('sony max') ||
      g.includes('sony pix') ||
      g.includes('star gold')
    ) {
      return 'Movies';
    }
    if (
      g.includes('sport') ||
      g.includes('cricket') ||
      g.includes('football') ||
      g.includes('ten ') ||
      g.includes('sony ten') ||
      g.includes('dd sports')
    ) {
      return 'Sports';
    }
    if (
      g.includes('music') ||
      g.includes('9xm') ||
      g.includes('mastiii') ||
      g.includes('mtv') ||
      g.includes('vh1') ||
      g.includes('b4u music') ||
      g.includes('zing') ||
      g.includes('zoom')
    ) {
      return 'Music';
    }
    if (
      g.includes('news') ||
      g.includes('aaj tak') ||
      g.includes('ndtv') ||
      g.includes('india tv') ||
      g.includes('abp') ||
      g.includes('republic') ||
      g.includes('times now') ||
      g.includes('zee news') ||
      g.includes('dd news') ||
      g.includes('business')
    ) {
      return 'News';
    }
    return 'Entertainment';
  };

  const parseM3UContent = (
    m3uText: string,
    defaultCountryLabel: string,
    forcedCategory?: string
  ) => {
    const lines = m3uText.split(/\r?\n/);
    const parsed: any[] = [];
    let pendingMeta: {
      tvgId: string;
      logoUrl: string;
      groupTitle: string;
      rawName: string;
      isGeoBlocked: boolean;
      isNot247: boolean;
    } | null = null;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;

      if (line.startsWith('#EXTINF:')) {
        const tvgIdMatch = line.match(/tvg-id="([^"]*)"/i);
        const logoMatch = line.match(/tvg-logo="([^"]*)"/i);
        const groupMatch = line.match(/group-title="([^"]*)"/i);
        const commaIdx = line.lastIndexOf(',');
        const rawName = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : 'Live Channel';
        const isGeoBlocked = /\[geo-?blocked\]/i.test(rawName);
        const isNot247 = /\[not\s*24\/7\]/i.test(rawName);

        pendingMeta = {
          tvgId: tvgIdMatch ? tvgIdMatch[1].trim() : '',
          logoUrl: logoMatch ? logoMatch[1].trim() : '',
          groupTitle: groupMatch ? groupMatch[1].trim() : forcedCategory || 'Entertainment',
          rawName,
          isGeoBlocked,
          isNot247,
        };
      } else if (!line.startsWith('#') && (line.startsWith('http://') || line.startsWith('https://'))) {
        if (pendingMeta && !isDeadIptvUrl(line) && !pendingMeta.isGeoBlocked && !pendingMeta.isNot247) {
          const lowerLine = line.toLowerCase();
          const isHlsOrDirect =
            lowerLine.includes('.m3u8') ||
            lowerLine.includes('.mp4') ||
            lowerLine.includes('.ts') ||
            lowerLine.startsWith('http');
          if (isHlsOrDirect) {
            const qualityMatch = pendingMeta.rawName.match(/\((\d{3,4}p)\)/i);
            const quality = qualityMatch ? qualityMatch[1] : 'HD';
            const cleanName =
              pendingMeta.rawName
                .replace(/\(\d{3,4}p\)/gi, '')
                .replace(/\[[^\]]*\]/g, '')
                .trim() || pendingMeta.rawName;

            const category = mapGroupToCategory(pendingMeta.groupTitle, cleanName, forcedCategory);
            const isHttps = lowerLine.startsWith('https://');
            const _sortWeight =
              (isHttps ? 120 : -50) +
              (pendingMeta.logoUrl ? 8 : 0);

            parsed.push({
              id:
                pendingMeta.tvgId ||
                `iptv-${parsed.length}-${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
              name: cleanName,
              logoUrl: pendingMeta.logoUrl,
              groupTitle: pendingMeta.groupTitle || category,
              category,
              streamUrl: line,
              streamType: lowerLine.includes('.mp4') ? 'mp4' : 'hls',
              quality,
              language: defaultCountryLabel,
              active: true,
              _sortWeight,
            });
          }
        }
        pendingMeta = null;
      }
    }
    parsed.sort((a, b) => (b._sortWeight || 0) - (a._sortWeight || 0));
    return parsed.map(({ _sortWeight: _w, ...ch }) => ch);
  };

  app.get('/api/iptv/channels', async (_req, res) => {
    try {
      if (iptvCache && Date.now() - iptvCache.ts < IPTV_CACHE_TTL && iptvCache.channels.length > 0) {
        return res.json({
          success: true,
          total: iptvCache.channels.length,
          channels: iptvCache.channels,
        });
      }

      const playlistSources: Array<{
        url: string;
        label: string;
        forcedCategory?: string;
        maxItems?: number;
      }> = [
        { url: 'https://iptv-org.github.io/iptv/languages/ben.m3u', label: 'Bangla' },
        { url: 'https://iptv-org.github.io/iptv/countries/bd.m3u', label: 'Bangladesh' },
        { url: 'https://iptv-org.github.io/iptv/languages/hin.m3u', label: 'Hindi' },
        { url: 'https://iptv-org.github.io/iptv/countries/in.m3u', label: 'India' },
        { url: 'https://iptv-org.github.io/iptv/categories/news.m3u', label: 'Global', forcedCategory: 'News' },
        { url: 'https://iptv-org.github.io/iptv/categories/movies.m3u', label: 'Global', forcedCategory: 'Movies' },
        { url: 'https://iptv-org.github.io/iptv/categories/sports.m3u', label: 'Global', forcedCategory: 'Sports' },
        { url: 'https://iptv-org.github.io/iptv/categories/kids.m3u', label: 'Global', forcedCategory: 'Anime/Cartoon' },
        { url: 'https://iptv-org.github.io/iptv/categories/animation.m3u', label: 'Global', forcedCategory: 'Anime/Cartoon' },
        { url: 'https://iptv-org.github.io/iptv/categories/entertainment.m3u', label: 'Global', forcedCategory: 'Entertainment' },
        { url: 'https://iptv-org.github.io/iptv/categories/music.m3u', label: 'Global', forcedCategory: 'Music' },
        { url: 'https://iptv-org.github.io/iptv/categories/lifestyle.m3u', label: 'Global', forcedCategory: 'Lifestyle' },
        { url: 'https://iptv-org.github.io/iptv/index.m3u', label: 'Global', maxItems: 650 },
      ];

      const responses = await Promise.allSettled(
        playlistSources.map((src) =>
          axios.get(src.url, {
            timeout: 12000,
            responseType: 'text',
          })
        )
      );

      const CURATED_VERIFIED_LIVE_CHANNELS = FRESH_VERIFIED_LIVE_CHANNELS.map((ch) => ({
        id: ch.id,
        name: ch.name,
        logoUrl: ch.logoUrl,
        groupTitle: ch.groupTitle || ch.category,
        category: ch.category,
        streamUrl: ch.streamUrl,
        fallbackStreamUrls: ch.fallbackStreamUrls || [],
        streamType: ch.streamType || 'hls',
        quality: ch.viewerCount || '720p HD',
        language: ch.language || 'Global',
        active: true,
      }));

      const merged: any[] = [];
      const seenKeys = new Set<string>();
      const seenUrls = new Set<string>();

      for (const curated of CURATED_VERIFIED_LIVE_CHANNELS) {
        const nameKey = `${curated.name.toLowerCase()}::${curated.category}`;
        if (!seenKeys.has(nameKey)) {
          seenKeys.add(nameKey);
          seenUrls.add(curated.streamUrl);
          merged.push(curated);
        }
      }

      responses.forEach((result, idx) => {
        if (result.status !== 'fulfilled' || typeof result.value.data !== 'string') return;
        const sourceMeta = playlistSources[idx];
        const channels = parseM3UContent(
          result.value.data,
          sourceMeta.label,
          sourceMeta.forcedCategory
        );
        let addedFromSource = 0;
        for (const ch of channels) {
          if (sourceMeta.maxItems && addedFromSource >= sourceMeta.maxItems) break;
          if (!seenUrls.has(ch.streamUrl)) {
            seenUrls.add(ch.streamUrl);
            merged.push({
              ...ch,
              id: `${merged.length + 1}-${ch.id}`,
            });
            addedFromSource++;
          }
        }
      });

      iptvCache = { channels: merged, ts: Date.now() };
      return res.json({
        success: true,
        total: merged.length,
        channels: merged,
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Failed to fetch IPTV playlist',
      });
    }
  });

  // Live TV Stream Health Verification Endpoint (5.5s timeout, public-host validated, rate-limited)
  const liveHealthCache = new Map<string, { ok: boolean; checkedAt: number }>();
  const LIVE_HEALTH_CACHE_TTL_MS = 10 * 60 * 1000;
  const LIVE_HEALTH_CACHE_MAX_SIZE = 2000;
  const liveHealthRateLimit = new Map<string, { count: number; resetAt: number }>();

  const isPrivateOrReservedIp = (ip: string): boolean => {
    const cleanIp = ip.trim().toLowerCase();
    if (!cleanIp) return true;
    const ipVersion = net.isIP(cleanIp);
    if (ipVersion === 4) {
      const parts = cleanIp.split('.').map((p) => Number(p));
      if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
        return true;
      }
      const [a, b] = parts;
      if (a === 0 || a === 10 || a === 127) return true;
      if (a === 169 && b === 254) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;
      if (a === 192 && b === 0 && parts[2] === 0) return true;
      if (a === 192 && b === 0 && parts[2] === 2) return true;
      if (a === 198 && (b === 18 || b === 19)) return true;
      if (a === 198 && b === 51 && parts[2] === 100) return true;
      if (a === 203 && b === 0 && parts[2] === 113) return true;
      if (a >= 224) return true;
      return false;
    }
    if (ipVersion === 6) {
      const normalized = cleanIp.replace(/^\[|\]$/g, '');
      if (normalized === '::' || normalized === '::1') return true;
      if (normalized.startsWith('fe80:') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) return true;
      if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
      if (normalized.startsWith('ff')) return true;
      if (normalized.startsWith('::ffff:')) {
        const mappedV4 = normalized.slice('::ffff:'.length);
        return isPrivateOrReservedIp(mappedV4);
      }
      return false;
    }
    return true;
  };

  const isSafePublicStreamUrl = async (rawUrl: string): Promise<URL | null> => {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      if (parsed.username || parsed.password) return null;
      const host = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
      if (!host) return null;
      if (
        host === 'localhost' ||
        host.endsWith('.localhost') ||
        host.endsWith('.local') ||
        host.endsWith('.internal')
      ) {
        return null;
      }
      if (net.isIP(host)) {
        return isPrivateOrReservedIp(host) ? null : parsed;
      }
      const resolved = await dns.promises.lookup(host, { all: true });
      if (!Array.isArray(resolved) || resolved.length === 0) return null;
      for (const entry of resolved) {
        if (!entry?.address || isPrivateOrReservedIp(entry.address)) {
          return null;
        }
      }
      return parsed;
    } catch {
      return null;
    }
  };

  const safeFetchStreamWithRedirects = async (
    initialUrl: string,
    signal: AbortSignal,
    extraHeaders?: Record<string, string>
  ): Promise<{ response: Response; finalUrl: string } | null> => {
    let currentUrl = initialUrl;
    for (let hop = 0; hop <= 2; hop++) {
      const safeParsed = await isSafePublicStreamUrl(currentUrl);
      if (!safeParsed) return null;
      const res = await fetch(safeParsed.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36',
          ...(extraHeaders || {}),
        },
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) return null;
        currentUrl = new URL(loc, safeParsed).toString();
        continue;
      }
      return { response: res, finalUrl: safeParsed.toString() };
    }
    return null;
  };

  const probeLiveHlsStreamHealth = async (rawUrl: string): Promise<boolean> => {
    const clean = String(rawUrl || '').trim();
    if (!clean || clean.length > 1024 || isDeadIptvUrl(clean)) return false;

    const cached = liveHealthCache.get(clean);
    if (cached && Date.now() - cached.checkedAt < LIVE_HEALTH_CACHE_TTL_MS) {
      return cached.ok;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3600);
    let ok = false;

    try {
      const masterFetch = await safeFetchStreamWithRedirects(clean, controller.signal);
      if (masterFetch && masterFetch.response.ok) {
        const acao = (masterFetch.response.headers.get('access-control-allow-origin') || '').trim();
        if (acao === '*') {
          const text = await masterFetch.response.text();
          if (text.includes('#EXTM3U')) {
            const lines = text
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter(Boolean);
            const firstUri = lines.find((line) => !line.startsWith('#'));
            if (firstUri) {
              const nextUrl = new URL(firstUri, masterFetch.finalUrl).toString();
              if (text.includes('#EXT-X-STREAM-INF')) {
                const variantFetch = await safeFetchStreamWithRedirects(nextUrl, controller.signal);
                if (variantFetch && variantFetch.response.ok) {
                  const variantAcao = (
                    variantFetch.response.headers.get('access-control-allow-origin') || ''
                  ).trim();
                  if (variantAcao === '*') {
                    const variantText = await variantFetch.response.text();
                    if (variantText.includes('#EXTM3U')) {
                      const firstSeg = variantText
                        .split(/\r?\n/)
                        .map((line) => line.trim())
                        .find((line) => line && !line.startsWith('#'));
                      if (firstSeg) {
                        const segUrl = new URL(firstSeg, variantFetch.finalUrl).toString();
                        const segFetch = await safeFetchStreamWithRedirects(segUrl, controller.signal, {
                          Range: 'bytes=0-1023',
                        });
                        if (segFetch && (segFetch.response.ok || segFetch.response.status === 206)) {
                          ok = true;
                        }
                      }
                    }
                  }
                }
              } else {
                const segFetch = await safeFetchStreamWithRedirects(nextUrl, controller.signal, {
                  Range: 'bytes=0-1023',
                });
                if (segFetch && (segFetch.response.ok || segFetch.response.status === 206)) {
                  ok = true;
                }
              }
            }
          }
        }
      }
    } catch {
      ok = false;
    } finally {
      clearTimeout(timeoutId);
    }

    if (liveHealthCache.size >= LIVE_HEALTH_CACHE_MAX_SIZE) {
      const oldestKey = liveHealthCache.keys().next().value;
      if (oldestKey) liveHealthCache.delete(oldestKey);
    }
    liveHealthCache.set(clean, { ok, checkedAt: Date.now() });
    return ok;
  };

  app.post('/api/livetv/health-check', async (req, res) => {
    const clientIp = String(req.ip || req.socket?.remoteAddress || 'unknown');
    const now = Date.now();
    const bucket = liveHealthRateLimit.get(clientIp);
    if (!bucket || now >= bucket.resetAt) {
      if (liveHealthRateLimit.size > 1000) {
        liveHealthRateLimit.clear();
      }
      liveHealthRateLimit.set(clientIp, { count: 1, resetAt: now + 60_000 });
    } else if (bucket.count >= 30) {
      return res.status(429).json({
        success: false,
        error: 'Too many stream health checks. Please wait a moment.',
      });
    } else {
      bucket.count += 1;
    }

    const rawUrls = Array.isArray(req.body?.urls) ? req.body.urls : null;
    if (!rawUrls || rawUrls.length === 0) {
      return res.status(400).json({ success: false, error: 'urls array is required' });
    }

    const uniqueUrls: string[] = [];
    const seen = new Set<string>();
    for (const item of rawUrls) {
      if (uniqueUrls.length >= 20) break;
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (!trimmed || trimmed.length > 1024 || seen.has(trimmed)) continue;
      seen.add(trimmed);
      uniqueUrls.push(trimmed);
    }

    if (uniqueUrls.length === 0) {
      return res.status(400).json({ success: false, error: 'No valid stream URLs provided' });
    }

    const entries = await Promise.all(
      uniqueUrls.map(async (u) => {
        const ok = await probeLiveHlsStreamHealth(u);
        return [u, { ok }] as const;
      })
    );

    const results: Record<string, { ok: boolean }> = {};
    for (const [u, verdict] of entries) {
      results[u] = verdict;
    }

    return res.json({
      success: true,
      results,
    });
  });

  // Custom M3U / Stream Playlist Parser Endpoint (Strictly Master Admin Only)
  app.get('/api/iptv/parse-custom', verifyMasterAdmin, async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const customCategory = typeof req.query.category === 'string' ? req.query.category.trim() : undefined;
    if (!rawUrl || (!rawUrl.startsWith('http://') && !rawUrl.startsWith('https://'))) {
      return res.status(400).json({ success: false, error: 'Valid http/https URL is required' });
    }

    try {
      const parsedUrl = new URL(rawUrl);
      const h = parsedUrl.hostname.toLowerCase();
      if (
        h === 'localhost' ||
        h === '::1' ||
        h === '0.0.0.0' ||
        h.startsWith('127.') ||
        h.startsWith('10.') ||
        h.startsWith('192.168.') ||
        h.startsWith('169.254.') ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(h)
      ) {
        return res.status(400).json({ success: false, error: 'Private or local network URLs are not allowed.' });
      }
    } catch {
      return res.status(400).json({ success: false, error: 'Malformed playlist URL.' });
    }

    try {
      const response = await axios.get(rawUrl, {
        timeout: 12000,
        responseType: 'text',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        },
      });
      const text = typeof response.data === 'string' ? response.data : '';
      if (text.includes('#EXTM3U') || text.includes('#EXTINF:')) {
        const parsed = parseM3UContent(text, 'Custom Playlist', customCategory);
        const deduped: any[] = [];
        const seen = new Set<string>();
        for (const ch of parsed) {
          if (!seen.has(ch.streamUrl)) {
            seen.add(ch.streamUrl);
            deduped.push({
              ...ch,
              id: `custom-${Date.now()}-${deduped.length}`,
            });
          }
        }
        return res.json({
          success: true,
          isPlaylist: true,
          channels: deduped,
        });
      }

      // Direct single stream URL (.m3u8 / .mp4)
      return res.json({
        success: true,
        isPlaylist: false,
        channels: [],
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err?.message || 'Could not fetch custom playlist URL',
      });
    }
  });

  // Strict Pre-Publish Video & Thumbnail Stream Validator (Master Admin Only)
  app.post('/api/videos/validate-url', verifyMasterAdmin, async (req, res) => {
    const rawVideoUrl = typeof req.body?.videoUrl === 'string' ? req.body.videoUrl.trim() : '';
    const rawThumbnailUrl = typeof req.body?.thumbnailUrl === 'string' ? req.body.thumbnailUrl.trim() : '';
    const requestedStreamType =
      req.body?.requestedStreamType === 'hls' ||
      req.body?.requestedStreamType === 'mp4' ||
      req.body?.requestedStreamType === 'embed'
        ? (req.body.requestedStreamType as 'hls' | 'mp4' | 'embed')
        : undefined;

    const isBlockedHost = (hostname: string): boolean => {
      const h = hostname.toLowerCase();
      return (
        h === 'localhost' ||
        h === '::1' ||
        h === '0.0.0.0' ||
        h.startsWith('127.') ||
        h.startsWith('10.') ||
        h.startsWith('192.168.') ||
        h.startsWith('169.254.') ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(h)
      );
    };

    const isDemoOrPlaceholderUrl = (urlStr: string): boolean => {
      const lower = urlStr.toLowerCase();
      return (
        lower.includes('gtv-videos-bucket/sample') ||
        lower.includes('test-streams.mux.dev/x36xhzz') ||
        lower.includes('sample-videos.com') ||
        lower.includes('mov_bbb.mp4') ||
        lower.includes('via.placeholder.com') ||
        lower.includes('placeholder.com') ||
        lower.includes('picsum.photos')
      );
    };

    const isExplicitEmbedEndpoint = (urlStr: string): boolean => {
      return /(youtube\.com\/embed\/|youtube-nocookie\.com\/embed\/|player\.vimeo\.com\/video\/|dailymotion\.com\/embed\/|(?:t\.me|telegram\.me)\/.*embed=1|\/embed\/|\/e\/|player\.|iframe\.)/i.test(
        urlStr
      );
    };

    const hasDrmProtection = (manifestText: string): boolean => {
      const upper = manifestText.toUpperCase();
      if (upper.includes('#EXT-X-SESSION-KEY')) return true;
      if (/#EXT-X-KEY:[^\n]*METHOD=(SAMPLE-AES|SAMPLE-AES-CTR|SAMPLE-AES-CENC)/i.test(manifestText)) {
        return true;
      }
      if (
        /KEYFORMAT=.*(WIDEVINE|PLAYREADY|APPLE\.FPS|EDEF8BA9-79D6-4ACE-A3C8-27DCD51D21ED|9A04F079-9840-4286-AB92-E65BE0885F95)|SKD:\/\//i.test(
          manifestText
        )
      ) {
        return true;
      }
      return false;
    };

    const checkFramingPermission = (
      headers: Record<string, any>
    ): { allowed: boolean; reason?: string } => {
      const xfo = String(headers['x-frame-options'] || '').trim().toUpperCase();
      if (xfo.includes('DENY') || xfo.includes('SAMEORIGIN')) {
        return {
          allowed: false,
          reason: `Provider explicitly forbids embedding via X-Frame-Options: ${xfo}.`,
        };
      }

      const csp = String(headers['content-security-policy'] || '');
      const faMatch = csp.match(/frame-ancestors\s+([^;]+)/i);
      if (faMatch) {
        const policy = faMatch[1].trim().toLowerCase();
        if (policy.includes("'none'") || policy === "'self'") {
          return {
            allowed: false,
            reason: `Provider restricts embedding via Content-Security-Policy (frame-ancestors ${policy}).`,
          };
        }
        const tokens = policy.split(/\s+/).filter(Boolean);
        const allowsExternal = tokens.some(
          (tok) => tok === '*' || tok === 'https:' || tok === 'http:' || tok.includes('run.app')
        );
        if (!allowsExternal) {
          return {
            allowed: false,
            reason: `Provider Content-Security-Policy limits framing to specific domains (${policy}).`,
          };
        }
      }

      return { allowed: true };
    };

    if (!rawVideoUrl || (!rawVideoUrl.startsWith('http://') && !rawVideoUrl.startsWith('https://'))) {
      return res.status(400).json({
        success: false,
        valid: false,
        reachable: false,
        error: 'Video URL must begin with http:// or https://',
      });
    }

    let parsedVideoUrl: URL;
    try {
      parsedVideoUrl = new URL(rawVideoUrl);
    } catch {
      return res.status(400).json({
        success: false,
        valid: false,
        reachable: false,
        error: 'Malformed video URL syntax.',
      });
    }

    if (isBlockedHost(parsedVideoUrl.hostname)) {
      return res.status(400).json({
        success: false,
        valid: false,
        reachable: false,
        error: 'Private or local network URLs are not permitted.',
      });
    }

    if (isDemoOrPlaceholderUrl(rawVideoUrl)) {
      return res.status(400).json({
        success: false,
        valid: false,
        reachable: false,
        error: 'Demo or sample stream URLs are rejected. Provide a real authorized video URL.',
      });
    }

    if (/(?:youtube\.com\/|youtu\.be\/)/i.test(rawVideoUrl)) {
      return res.status(200).json({
        success: true,
        valid: false,
        reachable: false,
        error: 'YouTube links are trailers only. Attach a verified direct .mp4, .m3u8, or Google Drive full-movie link.',
      });
    }

    if (
      /(?:proton(?:movies|embed|stream|video|player)?\.|protonmovies|protonembed|protonstream|embedwave\.cc|cinesrc\.st|cinemaos\.(?:tech|live)|123embed\.net|vsembed\.ru|vidsrcme\.ru|vidsrc\.|vidlink\.|vidnest\.|vidrock\.|streamingnow\.|superembed\.|multiembed\.|embed\.su|autoembed\.|2embed\.|smashystream\.|anivora-backend-r5zw\.onrender\.com|movies-storag\.onrender\.com)/i.test(
        rawVideoUrl
      )
    ) {
      return res.status(200).json({
        success: true,
        valid: false,
        reachable: false,
        error: 'Discontinued Render servers and third-party scraper embeds (vidsrc.cc, etc.) are blocked.',
      });
    }

    // Google Drive direct video verification (supports /file/d/{id}, ?id={id}, and drive.usercontent.google.com)
    const gdriveMatch =
      rawVideoUrl.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]{15,})/i) ||
      rawVideoUrl.match(/(?:drive|docs)\.google\.com\/(?:open|uc)\?[^#]*\bid=([a-zA-Z0-9_-]{15,})/i) ||
      rawVideoUrl.match(/drive\.usercontent\.google\.com\/download\?[^#]*\bid=([a-zA-Z0-9_-]{15,})/i);
    if (gdriveMatch && gdriveMatch[1]) {
      const fileId = gdriveMatch[1];
      const directDownloadUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`;
      try {
        const gRes = await axios.get(directDownloadUrl, {
          timeout: 9000,
          maxRedirects: 5,
          responseType: 'text',
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
            Range: 'bytes=0-16383',
          },
          maxContentLength: 2 * 1024 * 1024,
          validateStatus: () => true,
        });
        const gStatus = gRes.status;
        const gCt = String(gRes.headers['content-type'] || '').toLowerCase();
        const gBody = typeof gRes.data === 'string' ? gRes.data.slice(0, 16384) : '';
        const isDirectMedia =
          gCt.startsWith('video/') ||
          gCt.includes('application/octet-stream') ||
          gBody.includes('ftyp');
        const isLargeDriveConfirm =
          gStatus >= 200 &&
          gStatus < 300 &&
          gCt.includes('text/html') &&
          /confirm=t|download-form|uc-download-link/i.test(gBody) &&
          !/accounts\.google\.com|ServiceLogin|Request access|You need access|File not found|404/i.test(gBody);

        if ((gStatus === 200 || gStatus === 206) && (isDirectMedia || isLargeDriveConfirm)) {
          return res.status(200).json({
            success: true,
            valid: true,
            reachable: true,
            statusCode: gStatus,
            contentType: isDirectMedia ? gCt : 'video/mp4 (Google Drive)',
            streamType: 'mp4',
            normalizedUrl: directDownloadUrl,
          });
        }
        return res.status(200).json({
          success: true,
          valid: false,
          reachable: false,
          statusCode: gStatus,
          contentType: gCt,
          error:
            gStatus === 404
              ? 'Google Drive file not found (HTTP 404).'
              : 'Google Drive file is private or not a downloadable video. Set sharing to "Anyone with the link".',
        });
      } catch (err: any) {
        return res.status(200).json({
          success: true,
          valid: false,
          reachable: false,
          error: `Google Drive verification failed: ${err?.message || 'Network timeout'}`,
        });
      }
    }

    const megaCandidate = parseMegaParamsFromRequest(rawVideoUrl);
    if (megaCandidate) {
      try {
        const resolved = await resolveMegaNodeAndKey(megaCandidate, true);
        return res.json({
          success: true,
          valid: true,
          reachable: true,
          statusCode: 200,
          contentType: resolved.contentType,
          streamType: 'mp4',
          fileName: resolved.name,
          fileSize: resolved.s,
          detectedQualities: ['1080p', '720p', '480p'],
        });
      } catch (err: any) {
        return res.status(200).json({
          success: true,
          valid: false,
          reachable: false,
          statusCode: 502,
          streamType: 'mp4',
          error: err?.message || 'Could not decrypt or reach this MEGA cloud link.',
        });
      }
    }

    const lowerVideo = rawVideoUrl.toLowerCase();
    const hasVideoFileExtension = /\.(mp4|webm|mkv|mov|m4v)(\?|#|$)/i.test(lowerVideo);
    let detectedStreamType: 'hls' | 'mp4' | 'embed' = 'mp4';
    if (lowerVideo.includes('.m3u8')) {
      detectedStreamType = 'hls';
    } else if (isExplicitEmbedEndpoint(rawVideoUrl)) {
      detectedStreamType = 'embed';
    } else if (hasVideoFileExtension) {
      detectedStreamType = 'mp4';
    } else if (requestedStreamType) {
      detectedStreamType = requestedStreamType;
    }

    const requestHeaders = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
      Accept: '*/*',
    };

    let statusCode = 0;
    let contentType = '';
    let detectedQualities: string[] = [];

    try {
      let probeRes = await axios.head(rawVideoUrl, {
        timeout: 7000,
        maxRedirects: 5,
        headers: requestHeaders,
        validateStatus: () => true,
      });

      const needsGet =
        probeRes.status >= 400 ||
        detectedStreamType === 'hls' ||
        detectedStreamType === 'embed' ||
        !hasVideoFileExtension ||
        !probeRes.headers['content-type'];

      let sampleBody = '';
      if (needsGet) {
        probeRes = await axios.get(rawVideoUrl, {
          timeout: 8000,
          maxRedirects: 5,
          responseType: 'text',
          headers: {
            ...requestHeaders,
            ...(detectedStreamType !== 'hls' ? { Range: 'bytes=0-16383' } : {}),
          },
          maxContentLength: 2 * 1024 * 1024,
          validateStatus: () => true,
        });
        if (typeof probeRes.data === 'string') {
          sampleBody = probeRes.data.slice(0, 65536);
        }
      }

      statusCode = probeRes.status;
      contentType = String(probeRes.headers['content-type'] || '').toLowerCase();

      if (statusCode < 200 || statusCode >= 400) {
        return res.status(200).json({
          success: true,
          valid: false,
          reachable: false,
          statusCode,
          contentType,
          streamType: detectedStreamType,
          error: `Unsupported or unreachable link: URL returned HTTP ${statusCode} and cannot be published.`,
        });
      }

      const isHlsContent =
        contentType.includes('mpegurl') ||
        sampleBody.trimStart().startsWith('#EXTM3U');
      const isDirectVideoMime =
        contentType.startsWith('video/') ||
        contentType.includes('mp2t');
      const isOctetVideo =
        contentType.includes('application/octet-stream') &&
        (hasVideoFileExtension || sampleBody.includes('ftyp') || sampleBody.includes('moov'));
      const isHtmlContent =
        contentType.includes('text/html') ||
        contentType.includes('application/xhtml') ||
        /^\s*<!doctype\s+html|^\s*<html/i.test(sampleBody);

      if (isHlsContent) {
        detectedStreamType = 'hls';
        if (!sampleBody || !sampleBody.includes('#EXTM3U')) {
          const manifestRes = await axios.get(rawVideoUrl, {
            timeout: 7000,
            responseType: 'text',
            headers: requestHeaders,
            validateStatus: () => true,
          });
          if (typeof manifestRes.data === 'string') {
            sampleBody = manifestRes.data;
          }
        }
        if (!sampleBody.includes('#EXTM3U')) {
          return res.status(200).json({
            success: true,
            valid: false,
            reachable: true,
            statusCode,
            contentType,
            streamType: 'hls',
            error: 'Unsupported link: HLS playlist URL did not return a valid #EXTM3U manifest.',
          });
        }

        if (hasDrmProtection(sampleBody)) {
          return res.status(200).json({
            success: true,
            valid: false,
            reachable: true,
            statusCode,
            contentType,
            streamType: 'hls',
            error: 'DRM-protected stream detected. AniVora does not bypass third-party DRM restrictions.',
          });
        }

        const resMatches = Array.from(sampleBody.matchAll(/RESOLUTION=\d+x(\d+)/gi));
        const uniqueHeights = new Set<string>();
        for (const m of resMatches) {
          const h = Number(m[1]);
          if (h >= 2160) uniqueHeights.add('4K');
          else if (h >= 1080) uniqueHeights.add('1080p');
          else if (h >= 720) uniqueHeights.add('720p');
          else if (h >= 480) uniqueHeights.add('480p');
          else if (h > 0) uniqueHeights.add(`${h}p`);
        }
        detectedQualities = Array.from(uniqueHeights);
      } else if (isDirectVideoMime || isOctetVideo) {
        detectedStreamType = 'mp4';
      } else if (isHtmlContent) {
        // A third-party webpage URL is NEVER automatically an MP4/HLS stream.
        if (requestedStreamType === 'mp4' || requestedStreamType === 'hls') {
          return res.status(200).json({
            success: true,
            valid: false,
            reachable: true,
            statusCode,
            contentType,
            streamType: requestedStreamType,
            error:
              'Unsupported link: This URL points to a third-party webpage (text/html), not a direct MP4 or HLS (.m3u8) video file. Choose an authorized embed URL if the provider permits framing.',
          });
        }

        const framingCheck = checkFramingPermission(probeRes.headers as Record<string, any>);
        if (!framingCheck.allowed) {
          return res.status(200).json({
            success: true,
            valid: false,
            reachable: true,
            statusCode,
            contentType,
            streamType: 'embed',
            error: `Unsupported link: ${framingCheck.reason} AniVora does not bypass website embed restrictions.`,
          });
        }

        const hasExplicitHtmlPlayer =
          isExplicitEmbedEndpoint(rawVideoUrl) ||
          /application\/(json\+oembed|xml\+oembed)|<meta[^>]+property=["']og:video:type["'][^>]+content=["']text\/html["']/i.test(
            sampleBody
          );

        if (!hasExplicitHtmlPlayer) {
          return res.status(200).json({
            success: true,
            valid: false,
            reachable: true,
            statusCode,
            contentType,
            streamType: 'embed',
            error:
              'Unsupported link: A third-party webpage URL is not automatically playable as MP4/HLS, and no explicit embed permission/player endpoint was detected.',
          });
        }

        detectedStreamType = 'embed';
      } else {
        return res.status(200).json({
          success: true,
          valid: false,
          reachable: true,
          statusCode,
          contentType,
          streamType: detectedStreamType,
          error: `Unsupported link: Server returned "${contentType || 'unknown content-type'}" instead of a playable MP4/HLS stream or permitted embed.`,
        });
      }
    } catch (err: any) {
      return res.status(200).json({
        success: true,
        valid: false,
        reachable: false,
        statusCode: 0,
        contentType: '',
        streamType: detectedStreamType,
        error: `Unsupported or unreachable stream URL: ${err?.message || 'Network or timeout error'}`,
      });
    }

    // Validate thumbnail URL if supplied
    let thumbnailValid = true;
    let thumbnailError: string | undefined;
    if (rawThumbnailUrl) {
      if (isDemoOrPlaceholderUrl(rawThumbnailUrl)) {
        thumbnailValid = false;
        thumbnailError = 'Placeholder thumbnail domains are not allowed.';
      } else {
        try {
          const thumbParsed = new URL(rawThumbnailUrl);
          if (isBlockedHost(thumbParsed.hostname)) {
            thumbnailValid = false;
            thumbnailError = 'Private network thumbnail URLs are not allowed.';
          } else {
            let thumbRes = await axios.head(rawThumbnailUrl, {
              timeout: 6000,
              maxRedirects: 5,
              headers: requestHeaders,
              validateStatus: () => true,
            });
            if (thumbRes.status >= 400 || !thumbRes.headers['content-type']) {
              thumbRes = await axios.get(rawThumbnailUrl, {
                timeout: 6000,
                maxRedirects: 5,
                headers: { ...requestHeaders, Range: 'bytes=0-1023' },
                responseType: 'arraybuffer',
                validateStatus: () => true,
              });
            }
            const thumbCt = String(thumbRes.headers['content-type'] || '').toLowerCase();
            if (thumbRes.status < 200 || thumbRes.status >= 400 || (!thumbCt.startsWith('image/') && !thumbCt.includes('octet-stream'))) {
              thumbnailValid = false;
              thumbnailError = `Thumbnail URL invalid or returned HTTP ${thumbRes.status}.`;
            }
          }
        } catch {
          thumbnailValid = false;
          thumbnailError = 'Thumbnail URL is unreachable.';
        }
      }
    }

    return res.json({
      success: true,
      valid: thumbnailValid,
      reachable: true,
      statusCode,
      contentType,
      streamType: detectedStreamType,
      detectedQualities,
      thumbnailValid,
      error: thumbnailValid ? undefined : thumbnailError,
    });
  });

  // ============================================================================
  // LIVE VISITOR RADAR & INSTANT ENTRY TELEMETRY STORE (5,000+ Concurrent Safe)
  // ============================================================================
  interface ServerVisitorEntry {
    visitorId: string;
    deviceType: 'Android Mobile' | 'iOS Mobile' | 'Desktop';
    deviceBadge: 'Android' | 'iOS' | 'PC';
    entryPage: string;
    joinedAt: number;
    lastSeen: number;
  }

  const liveVisitorsMap = new Map<string, ServerVisitorEntry>();
  const uniqueVisitorsTodaySet = new Set<string>();
  let currentVisitorDayKey = new Date().toISOString().slice(0, 10);
  let totalVisitorSessionsToday = 0;
  const VISITOR_ACTIVE_TTL_MS = 65_000;

  function pruneStaleServerVisitors(now: number = Date.now()) {
    const dayKey = new Date(now).toISOString().slice(0, 10);
    if (dayKey !== currentVisitorDayKey) {
      currentVisitorDayKey = dayKey;
      uniqueVisitorsTodaySet.clear();
      totalVisitorSessionsToday = 0;
    }
    liveVisitorsMap.forEach((entry, id) => {
      if (now - entry.lastSeen > VISITOR_ACTIVE_TTL_MS) {
        liveVisitorsMap.delete(id);
      }
    });
  }

  app.post('/api/visitors/ping', (req, res) => {
    try {
      const now = Date.now();
      pruneStaleServerVisitors(now);

      const raw = req.body || {};
      const visitorId = String(raw.visitorId || '').trim().slice(0, 32);
      if (!/^USR-\d{3,8}$/.test(visitorId)) {
        return res.status(200).json({ ok: false });
      }

      const ua = String(req.headers['user-agent'] || '');
      let deviceType: ServerVisitorEntry['deviceType'] = 'Desktop';
      let deviceBadge: ServerVisitorEntry['deviceBadge'] = 'PC';
      if (raw.deviceType === 'Android Mobile' || /android/i.test(ua)) {
        deviceType = 'Android Mobile';
        deviceBadge = 'Android';
      } else if (raw.deviceType === 'iOS Mobile' || /iPhone|iPad|iPod/i.test(ua)) {
        deviceType = 'iOS Mobile';
        deviceBadge = 'iOS';
      }

      const existing = liveVisitorsMap.get(visitorId);
      const entryPage = String(raw.entryPage || existing?.entryPage || 'Home Hub')
        .trim()
        .slice(0, 120);
      const joinedAt = Number(raw.joinedAt) > 0 ? Number(raw.joinedAt) : existing?.joinedAt || now;

      if (!uniqueVisitorsTodaySet.has(visitorId)) {
        uniqueVisitorsTodaySet.add(visitorId);
        totalVisitorSessionsToday++;
      } else if (raw.isNewEntry && !existing) {
        totalVisitorSessionsToday++;
      }

      liveVisitorsMap.set(visitorId, {
        visitorId,
        deviceType,
        deviceBadge,
        entryPage,
        joinedAt,
        lastSeen: now,
      });

      return res.status(200).json({
        ok: true,
        activeCount: liveVisitorsMap.size,
        visitorsToday: Math.max(totalVisitorSessionsToday, uniqueVisitorsTodaySet.size, liveVisitorsMap.size),
      });
    } catch {
      return res.status(200).json({ ok: false });
    }
  });

  app.get('/api/visitors/live', (_req, res) => {
    const now = Date.now();
    pruneStaleServerVisitors(now);
    const visitors = Array.from(liveVisitorsMap.values()).sort((a, b) => b.lastSeen - a.lastSeen);
    return res.status(200).json({
      ok: true,
      activeCount: visitors.length,
      visitorsToday: Math.max(totalVisitorSessionsToday, uniqueVisitorsTodaySet.size, visitors.length),
      serverTimestamp: now,
      visitors,
    });
  });

  // ============================================================================
  // MOVIEBOX FASTAPI COMPATIBLE BACKEND ENDPOINTS
  // ============================================================================
  app.get('/home', async (_req, res) => {
    try {
      const data = await fetchTmdbDiscoveryCatalog(false);
      return res.json({ success: true, ...data });
    } catch (err: any) {
      return res.json({ success: false, error: err?.message || 'Failed to load home feed' });
    }
  });

  app.get('/movies', async (req, res) => {
    try {
      const page = Number(req.query.page) || 1;
      const perPage = Number(req.query.per_page) || 24;
      const data = await fetchTmdbDiscoveryCatalog(false);
      const items = data.hollywood || [];
      return res.json({
        success: true,
        page,
        per_page: perPage,
        total: items.length,
        items: items.map((m: any) => ({
          title: m.title,
          subject_id: String(m.tmdbId || m.id),
          detail_path: `movie-${m.tmdbId}`,
          cover: m.posterUrl,
          rating: m.rating,
          year: m.releaseYear,
        })),
      });
    } catch (err: any) {
      return res.json({ success: false, items: [], error: err?.message });
    }
  });

  app.get('/tv-series', async (req, res) => {
    try {
      const page = Number(req.query.page) || 1;
      const perPage = Number(req.query.per_page) || 24;
      const data = await fetchTmdbDiscoveryCatalog(false);
      const items = data.anime || [];
      return res.json({
        success: true,
        page,
        per_page: perPage,
        total: items.length,
        items: items.map((m: any) => ({
          title: m.title,
          subject_id: String(m.tmdbId || m.id),
          detail_path: `tv-${m.tmdbId}`,
          cover: m.posterUrl,
          rating: m.rating,
          year: m.releaseYear,
        })),
      });
    } catch (err: any) {
      return res.json({ success: false, items: [], error: err?.message });
    }
  });

  app.get('/search', async (req, res) => {
    try {
      const q = String(req.query.q || '').trim();
      const page = Number(req.query.page) || 1;
      if (!q) return res.json({ query: q, results: [] });
      const tmdbRes = await fetchTMDBMovies('/search/multi', { query: q, page });
      const results = (tmdbRes?.results || [])
        .filter((r: any) => r.poster_path && (r.media_type === 'movie' || r.media_type === 'tv'))
        .map((r: any) => ({
          subject_id: String(r.id),
          title: r.title || r.name,
          type: r.media_type === 'tv' ? 'Series' : 'Movie',
          subject_type: r.media_type === 'tv' ? 2 : 1,
          release_date: r.release_date || r.first_air_date,
          imdb_rating: r.vote_average ? Number((r.vote_average / 2).toFixed(1)) : 4.8,
          genre: 'Action, Drama',
          cover: `https://image.tmdb.org/t/p/w500${r.poster_path}`,
          detail_path: `detail-${r.id}`,
          language: r.original_language || 'en',
        }));
      return res.json({ query: q, page, results });
    } catch (err: any) {
      return res.json({ query: req.query.q, results: [], error: err?.message });
    }
  });

  app.get('/search/suggest', async (req, res) => {
    try {
      const q = String(req.query.q || '').trim();
      if (!q) return res.json({ suggestions: [] });
      const tmdbRes = await fetchTMDBMovies('/search/multi', { query: q, page: 1 });
      const suggestions = (tmdbRes?.results || [])
        .slice(0, 8)
        .filter((r: any) => r.title || r.name)
        .map((r: any) => ({
          title: r.title || r.name,
          slug: `detail-${r.id}`,
          subject_id: String(r.id),
        }));
      return res.json({ suggestions });
    } catch {
      return res.json({ suggestions: [] });
    }
  });

  app.get('/detail/:subject_id', async (req, res) => {
    try {
      const id = req.params.subject_id.replace(/^tmdb-/, '');
      const numId = Number(id) || 890624;
      const details = await getMovieDetails(numId);
      if (!details) {
        return res.json({
          subject_id: id,
          title: 'Featured Movie',
          subject_type: 1,
          type: 'Movie',
          description: 'High definition streaming on AniVora.',
          release_date: '2025-01-01',
          duration: '2h 05m',
          imdb_rating: 4.8,
          genre: 'Action',
          country: 'US',
          language: 'en',
          cover: 'https://image.tmdb.org/t/p/w500/wwemzKWzjKYJFfCeiB57q3r4Bcm.jpg',
          detail_path: `detail-${id}`,
          dubs: [],
        });
      }
      return res.json({
        subject_id: String(details.id),
        title: details.title || details.name,
        subject_type: details.number_of_seasons ? 2 : 1,
        type: details.number_of_seasons ? 'Series' : 'Movie',
        description: details.overview,
        release_date: details.release_date || details.first_air_date,
        duration: details.runtime ? `${Math.floor(details.runtime / 60)}h ${details.runtime % 60}m` : '2h 00m',
        imdb_rating: details.vote_average ? Number((details.vote_average / 2).toFixed(1)) : 4.8,
        genre: Array.isArray(details.genres) ? details.genres.map((g: any) => g.name).join(', ') : 'Action',
        country: 'US',
        language: details.original_language || 'en',
        cover: details.poster_path ? `https://image.tmdb.org/t/p/w500${details.poster_path}` : '',
        detail_path: `detail-${id}`,
        dubs: [{ subject_id: String(details.id), lang_name: 'English / Hindi Dub', language: 'en' }],
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message });
    }
  });

  app.get('/episodes/:subject_id', async (req, res) => {
    try {
      const id = req.params.subject_id.replace(/^tmdb-/, '');
      return res.json({
        subject_id: id,
        seasons: [
          { season: 1, episode_count: 10, resolutions: ['1080p', '720p', '480p'] },
          { season: 2, episode_count: 10, resolutions: ['1080p', '720p', '480p'] },
        ],
      });
    } catch {
      return res.json({ subject_id: req.params.subject_id, seasons: [] });
    }
  });

  app.get('/api/stream/:subject_id', async (req, res, next) => {
    if (
      req.params.subject_id === 'mega' ||
      req.params.subject_id === 'gdrive' ||
      req.params.subject_id === 'extract' ||
      req.params.subject_id === 'blob-proxy' ||
      req.params.subject_id === 'uploaded-video' ||
      req.params.subject_id === 'render-ping' ||
      req.params.subject_id === 'render-warmup' ||
      req.params.subject_id === 'render-resolve' ||
      req.params.subject_id === 'render-stream' ||
      req.params.subject_id === 'late-night' ||
      req.params.subject_id === 'archive-metadata'
    ) {
      return next();
    }
    try {
      const subjectId = req.params.subject_id.replace(/^tmdb-/, '');
      const se = Number(req.query.se) || 0;
      const ep = Number(req.query.ep) || 0;
      const tmdbId = Number(subjectId) || 105;
      const isSeries = se > 0 || ep > 0;

      const streams: any[] = [];

      return res.json({
        subject_id: subjectId,
        season: se,
        episode: ep,
        count: streams.length,
        streams,
      });
    } catch (err: any) {
      return res.json({ subject_id: req.params.subject_id, season: 0, episode: 0, count: 0, streams: [], error: err?.message });
    }
  });

  app.get('/api/stream/:subject_id/captions', async (req, res) => {
    try {
      const subjectId = req.params.subject_id;
      return res.json({
        subject_id: subjectId,
        season: Number(req.query.se) || 0,
        episode: Number(req.query.ep) || 0,
        count: 2,
        captions: [
          { id: 'sub-en', language: 'English Sub', code: 'en', url: 'https://subs.anivora.stream/en.srt', size: 45000 },
          { id: 'sub-hi', language: 'Hindi Sub', code: 'hi', url: 'https://subs.anivora.stream/hi.srt', size: 44000 },
        ],
      });
    } catch {
      return res.json({ subject_id: req.params.subject_id, count: 0, captions: [] });
    }
  });

  // ============================================================================
  // HIGH-CAPACITY DIRECT GALLERY LARGE VIDEO UPLOADER (.MP4 / .MKV / .WEBM / .MOV)
  // Chunked binary upload + HTTP 206 Range byte-streaming for instant seeking
  // ============================================================================
  const uploadsRootDir = path.join(__dirname, 'uploads');
  const uploadedVideosDir = path.join(uploadsRootDir, 'videos');
  const uploadedVideosIndexFile = path.join(uploadsRootDir, 'videos_index.json');
  const activeUploadsIndexFile = path.join(uploadsRootDir, 'active_uploads.json');

  try {
    if (!fs.existsSync(uploadsRootDir)) fs.mkdirSync(uploadsRootDir, { recursive: true });
    if (!fs.existsSync(uploadedVideosDir)) fs.mkdirSync(uploadedVideosDir, { recursive: true });
    // Clean up 0-byte empty temp files on boot while preserving all non-empty partial & completed videos
    const filesOnDisk = fs.readdirSync(uploadedVideosDir);
    for (const f of filesOnDisk) {
      const fp = path.join(uploadedVideosDir, f);
      try {
        const st = fs.statSync(fp);
        if (st.isFile() && st.size === 0) {
          fs.unlinkSync(fp);
        }
      } catch {
        // ignore
      }
    }
  } catch (mkdirErr) {
    console.warn('Warning creating uploads directory:', mkdirErr);
  }

  interface UploadedVideoRecord {
    fileId: string;
    originalName: string;
    title: string;
    mimeType: string;
    sizeBytes: number;
    duration?: string;
    resolution?: string;
    streamUrl: string;
    boundMovieId?: string;
    boundMovieTitle?: string;
    createdAt: string;
  }

  interface ActiveUploadSession {
    uploadId: string;
    fileName: string;
    cleanSlug: string;
    title: string;
    mimeType: string;
    expectedSize: number;
    writtenBytes: number;
    updatedAt: string;
  }

  const readUploadedVideosIndex = (): UploadedVideoRecord[] => {
    try {
      if (!fs.existsSync(uploadedVideosIndexFile)) return [];
      const raw = fs.readFileSync(uploadedVideosIndexFile, 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };

  const writeUploadedVideosIndex = (records: UploadedVideoRecord[]) => {
    try {
      fs.writeFileSync(uploadedVideosIndexFile, JSON.stringify(records, null, 2), 'utf8');
    } catch (err) {
      console.warn('Failed to write videos_index.json:', err);
    }
  };

  const readActiveUploadsIndex = (): ActiveUploadSession[] => {
    try {
      if (!fs.existsSync(activeUploadsIndexFile)) return [];
      const raw = fs.readFileSync(activeUploadsIndexFile, 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };

  const writeActiveUploadsIndex = (sessions: ActiveUploadSession[]) => {
    try {
      fs.writeFileSync(activeUploadsIndexFile, JSON.stringify(sessions, null, 2), 'utf8');
    } catch (err) {
      console.warn('Failed to write active_uploads.json:', err);
    }
  };

  const sanitizeVideoFileId = (rawId: string): string => {
    return path.basename(String(rawId || '').trim()).replace(/[^a-zA-Z0-9._-]/g, '');
  };

  const resolvePublicBaseUrl = (req: express.Request): string => {
    const forwardedHost = (req.headers['x-forwarded-host'] as string)?.split(',')[0]?.trim();
    const originHeader = (req.headers.origin as string)?.trim();
    if (originHeader && /^https?:\/\//i.test(originHeader) && !originHeader.includes('localhost')) {
      return originHeader.replace(/\/+$/, '');
    }
    if (forwardedHost && !forwardedHost.includes('localhost')) {
      const forwardedProto =
        (req.headers['x-forwarded-proto'] as string)?.split(',')[0]?.trim() || 'https';
      return `${forwardedProto}://${forwardedHost}`;
    }
    return '';
  };

  // 1. Initialize or Resume Chunked Large Video Upload Session (Supports 2.5 GB+ files with auto-resume)
  app.post('/api/upload/video/init', (req, res) => {
    try {
      const { fileName, fileSize, mimeType, title, resumeUploadId, forceNew } = req.body || {};
      const safeOriginalName = String(fileName || 'Ranabaali Hindi.mp4').trim();
      const expectedSize = Math.max(0, Number(fileSize) || 0);
      const lowerName = safeOriginalName.toLowerCase();
      let ext = '.mp4';
      if (lowerName.endsWith('.mkv')) ext = '.mkv';
      else if (lowerName.endsWith('.webm')) ext = '.webm';
      else if (lowerName.endsWith('.mov')) ext = '.mov';
      else if (lowerName.endsWith('.mp4')) ext = '.mp4';

      const cleanSlug =
        safeOriginalName
          .replace(/\.[^.]+$/, '')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 36) || 'movie';

      const completedIds = new Set(readUploadedVideosIndex().map((r) => r.fileId));
      const activeSessions = readActiveUploadsIndex();

      let matchedFileId = '';
      let existingBytes = 0;

      if (!forceNew) {
        // A. Check explicit resumeUploadId first
        if (resumeUploadId) {
          const candidateId = sanitizeVideoFileId(resumeUploadId);
          const candidatePath = path.join(uploadedVideosDir, candidateId);
          if (candidateId && fs.existsSync(candidatePath)) {
            const st = fs.statSync(candidatePath);
            if (expectedSize === 0 || st.size <= expectedSize) {
              matchedFileId = candidateId;
              existingBytes = st.size;
            }
          }
        }

        // B. Check activeUploadsIndex for matching (cleanSlug + expectedSize) or matching cleanSlug
        if (!matchedFileId) {
          const matchedSession = activeSessions.find((s) => {
            if (completedIds.has(s.uploadId)) return false;
            const fp = path.join(uploadedVideosDir, s.uploadId);
            if (!fs.existsSync(fp)) return false;
            const st = fs.statSync(fp);
            if (expectedSize > 0 && st.size > expectedSize) return false;
            return (
              (s.cleanSlug === cleanSlug && (s.expectedSize === expectedSize || s.expectedSize === 0)) ||
              (expectedSize > 100 * 1024 * 1024 && s.expectedSize === expectedSize)
            );
          });
          if (matchedSession) {
            const fp = path.join(uploadedVideosDir, matchedSession.uploadId);
            matchedFileId = matchedSession.uploadId;
            existingBytes = fs.statSync(fp).size;
          }
        }

        // C. Check existing partial files on disk in uploads/videos matching "-${cleanSlug}${ext}" or largest incomplete >50MB file for 500MB+ movies
        if (!matchedFileId) {
          const diskFiles = fs.readdirSync(uploadedVideosDir);
          let bestCandidate = '';
          let bestSize = -1;
          for (const f of diskFiles) {
            if (completedIds.has(f)) continue;
            const fp = path.join(uploadedVideosDir, f);
            const st = fs.statSync(fp);
            const isSlugMatch = f.endsWith(`-${cleanSlug}${ext}`);
            const isLargeMovieFallback =
              expectedSize >= 500 * 1024 * 1024 &&
              st.size >= 50 * 1024 * 1024 &&
              st.size <= expectedSize &&
              f.endsWith(ext);
            if (
              (isSlugMatch || isLargeMovieFallback) &&
              st.size > 0 &&
              (expectedSize === 0 || st.size <= expectedSize) &&
              st.size > bestSize
            ) {
              bestCandidate = f;
              bestSize = st.size;
            }
          }
          if (bestCandidate && bestSize > 0) {
            matchedFileId = bestCandidate;
            existingBytes = bestSize;
          }
        }
      }

      const fileId = matchedFileId || `vid-${Date.now()}-${cleanSlug}${ext}`;
      const targetPath = path.join(uploadedVideosDir, fileId);
      if (!matchedFileId || !fs.existsSync(targetPath)) {
        fs.writeFileSync(targetPath, Buffer.alloc(0));
        existingBytes = 0;
      }

      const effectiveTitle = String(
        title || safeOriginalName.replace(/\.[^.]+$/, '') || 'Ranabaali Hindi'
      ).trim();
      const resolvedMime = String(
        mimeType || (ext === '.mkv' ? 'video/x-matroska' : 'video/mp4')
      );

      const nextSession: ActiveUploadSession = {
        uploadId: fileId,
        fileName: safeOriginalName,
        cleanSlug,
        title: effectiveTitle,
        mimeType: resolvedMime,
        expectedSize,
        writtenBytes: existingBytes,
        updatedAt: new Date().toISOString(),
      };
      const remainingSessions = activeSessions.filter((s) => s.uploadId !== fileId);
      writeActiveUploadsIndex([nextSession, ...remainingSessions]);

      return res.json({
        ok: true,
        uploadId: fileId,
        fileId,
        fileName: safeOriginalName,
        expectedSize,
        existingBytes,
        resumed: existingBytes > 0,
        mimeType: resolvedMime,
        title: effectiveTitle,
      });
    } catch (err: any) {
      return res
        .status(500)
        .json({ ok: false, error: err?.message || 'Failed to initialize video upload' });
    }
  });

  // 1b. Query Active / Partial Resumable Upload Sessions on Disk
  app.get('/api/upload/video/status', (_req, res) => {
    try {
      const completedIds = new Set(readUploadedVideosIndex().map((r) => r.fileId));
      const savedSessions = readActiveUploadsIndex();
      const sessionById = new Map<string, ActiveUploadSession>();
      for (const s of savedSessions) {
        sessionById.set(s.uploadId, s);
      }

      const diskFiles = fs.existsSync(uploadedVideosDir) ? fs.readdirSync(uploadedVideosDir) : [];
      const activeList: Array<ActiveUploadSession & { percent: number }> = [];

      for (const f of diskFiles) {
        if (completedIds.has(f)) continue;
        const fp = path.join(uploadedVideosDir, f);
        let st: fs.Stats;
        try {
          st = fs.statSync(fp);
        } catch {
          continue;
        }
        if (!st.isFile() || st.size <= 0) continue;

        const existingMeta = sessionById.get(f);
        const slugMatch = f.match(/^vid-\d+-(.+?)(\.[a-z0-9]+)$/i);
        const rawSlug = slugMatch ? slugMatch[1] : f;
        const expectedSize =
          existingMeta?.expectedSize && existingMeta.expectedSize >= st.size
            ? existingMeta.expectedSize
            : Math.max(st.size, 2684354560); // Default 2.5 GB estimate for unindexed partial movie files
        const inferredTitle =
          existingMeta?.title && !/^\d+$/.test(existingMeta.title)
            ? existingMeta.title
            : 'Ranabaali Hindi';

        const pct = Math.min(99, Math.max(1, Math.round((st.size / expectedSize) * 100)));
        activeList.push({
          uploadId: f,
          fileName: existingMeta?.fileName || `${rawSlug}.mp4`,
          cleanSlug: existingMeta?.cleanSlug || rawSlug,
          title: inferredTitle,
          mimeType: existingMeta?.mimeType || 'video/mp4',
          expectedSize,
          writtenBytes: st.size,
          updatedAt: existingMeta?.updatedAt || st.mtime.toISOString(),
          percent: pct,
        });
      }

      activeList.sort((a, b) => b.writtenBytes - a.writtenBytes);
      return res.json({ ok: true, activeUploads: activeList });
    } catch (err: any) {
      return res.status(500).json({ ok: false, activeUploads: [], error: err?.message });
    }
  });

  // 2. Append or Write Binary Chunk at Exact Byte Offset (Idempotent for Retries & Resumes)
  app.post(
    '/api/upload/video/chunk',
    express.raw({ type: ['application/octet-stream', 'video/*', '*/*'], limit: '25mb' }),
    (req, res) => {
      try {
        const rawUploadId = (req.query.uploadId || req.headers['x-upload-id'] || '') as string;
        const fileId = sanitizeVideoFileId(rawUploadId);
        if (!fileId) {
          return res.status(400).json({ ok: false, error: 'Missing uploadId' });
        }
        const targetPath = path.join(uploadedVideosDir, fileId);
        if (!fs.existsSync(targetPath)) {
          return res.status(404).json({ ok: false, error: 'Upload session not found on server' });
        }

        const chunkBuffer = Buffer.isBuffer(req.body)
          ? req.body
          : Buffer.from(req.body || '');

        const rawOffset = req.query.offset ?? req.headers['x-upload-offset'];
        const parsedOffset =
          rawOffset !== undefined && rawOffset !== '' ? Number(rawOffset) : NaN;

        const currentStat = fs.statSync(targetPath);
        if (Number.isFinite(parsedOffset) && parsedOffset >= 0) {
          if (parsedOffset === currentStat.size) {
            fs.appendFileSync(targetPath, chunkBuffer);
          } else {
            // Idempotent positional write when retrying a chunk or resuming from an aligned offset
            const fd = fs.openSync(targetPath, 'r+');
            try {
              fs.writeSync(fd, chunkBuffer, 0, chunkBuffer.length, parsedOffset);
              const nextEnd = parsedOffset + chunkBuffer.length;
              if (currentStat.size > nextEnd) {
                fs.ftruncateSync(fd, nextEnd);
              }
            } finally {
              fs.closeSync(fd);
            }
          }
        } else {
          fs.appendFileSync(targetPath, chunkBuffer);
        }

        const stat = fs.statSync(targetPath);

        // Update writtenBytes in active_uploads.json periodically
        const sessions = readActiveUploadsIndex();
        const idx = sessions.findIndex((s) => s.uploadId === fileId);
        if (idx >= 0) {
          sessions[idx].writtenBytes = stat.size;
          sessions[idx].updatedAt = new Date().toISOString();
          writeActiveUploadsIndex(sessions);
        }

        return res.json({
          ok: true,
          fileId,
          chunkBytes: chunkBuffer.length,
          writtenBytes: stat.size,
        });
      } catch (err: any) {
        return res
          .status(500)
          .json({ ok: false, error: err?.message || 'Failed to write video chunk' });
      }
    }
  );

  // 3. Complete Upload & Generate Cloud/Server Streaming URL
  app.post('/api/upload/video/complete', (req, res) => {
    try {
      const {
        uploadId,
        fileName,
        title,
        mimeType,
        duration,
        resolution,
        boundMovieId,
        boundMovieTitle,
      } = req.body || {};

      const fileId = sanitizeVideoFileId(uploadId);
      if (!fileId) {
        return res.status(400).json({ ok: false, error: 'Invalid uploadId' });
      }

      const targetPath = path.join(uploadedVideosDir, fileId);
      if (!fs.existsSync(targetPath)) {
        return res.status(404).json({ ok: false, error: 'Uploaded video file not found' });
      }

      const stat = fs.statSync(targetPath);
      const baseUrl = resolvePublicBaseUrl(req);
      const relativeStreamUrl = `/api/stream/uploaded-video/${encodeURIComponent(fileId)}`;
      const fullStreamUrl = baseUrl ? `${baseUrl}${relativeStreamUrl}` : relativeStreamUrl;

      const resolvedMime =
        mimeType ||
        (fileId.endsWith('.mkv')
          ? 'video/x-matroska'
          : fileId.endsWith('.webm')
            ? 'video/webm'
            : fileId.endsWith('.mov')
              ? 'video/quicktime'
              : 'video/mp4');

      const record: UploadedVideoRecord = {
        fileId,
        originalName: String(fileName || fileId),
        title: String(title || fileName || fileId).replace(/\.[^.]+$/, ''),
        mimeType: resolvedMime,
        sizeBytes: stat.size,
        duration: duration ? String(duration) : undefined,
        resolution: resolution ? String(resolution) : undefined,
        streamUrl: fullStreamUrl,
        boundMovieId: boundMovieId ? String(boundMovieId) : undefined,
        boundMovieTitle: boundMovieTitle ? String(boundMovieTitle) : undefined,
        createdAt: new Date().toISOString(),
      };

      const existing = readUploadedVideosIndex().filter((r) => r.fileId !== fileId);
      writeUploadedVideosIndex([record, ...existing]);

      // Remove completed session from active_uploads.json
      const remainingActive = readActiveUploadsIndex().filter((s) => s.uploadId !== fileId);
      writeActiveUploadsIndex(remainingActive);

      return res.json({
        ok: true,
        video: record,
        streamUrl: fullStreamUrl,
        relativeStreamUrl,
        streamType: 'mp4',
      });
    } catch (err: any) {
      return res
        .status(500)
        .json({ ok: false, error: err?.message || 'Failed to finalize video upload' });
    }
  });

  // 4. Update Binding Metadata on an Uploaded Video Record
  app.post('/api/upload/video/bind', (req, res) => {
    try {
      const { fileId: rawId, boundMovieId, boundMovieTitle } = req.body || {};
      const fileId = sanitizeVideoFileId(rawId);
      const list = readUploadedVideosIndex();
      const updated = list.map((item) =>
        item.fileId === fileId
          ? {
              ...item,
              boundMovieId: boundMovieId ? String(boundMovieId) : item.boundMovieId,
              boundMovieTitle: boundMovieTitle ? String(boundMovieTitle) : item.boundMovieTitle,
            }
          : item
      );
      writeUploadedVideosIndex(updated);
      return res.json({ ok: true });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || 'Failed to bind video metadata' });
    }
  });

  // 5. List All Uploaded Large Videos
  app.get('/api/upload/video/list', (req, res) => {
    try {
      const baseUrl = resolvePublicBaseUrl(req);
      const list = readUploadedVideosIndex().filter((item) => {
        const p = path.join(uploadedVideosDir, sanitizeVideoFileId(item.fileId));
        return fs.existsSync(p);
      });
      const normalized = list.map((item) => {
        const rel = `/api/stream/uploaded-video/${encodeURIComponent(item.fileId)}`;
        return {
          ...item,
          streamUrl: baseUrl ? `${baseUrl}${rel}` : rel,
          relativeStreamUrl: rel,
        };
      });
      return res.json({ ok: true, videos: normalized });
    } catch (err: any) {
      return res.status(500).json({ ok: false, videos: [], error: err?.message });
    }
  });

  // 6. Delete an Uploaded Video File
  app.delete('/api/upload/video/:fileId', (req, res) => {
    try {
      const fileId = sanitizeVideoFileId(req.params.fileId);
      const targetPath = path.join(uploadedVideosDir, fileId);
      if (fs.existsSync(targetPath)) {
        fs.unlinkSync(targetPath);
      }
      const remaining = readUploadedVideosIndex().filter((item) => item.fileId !== fileId);
      writeUploadedVideosIndex(remaining);
      return res.json({ ok: true, deletedId: fileId });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || 'Failed to delete video' });
    }
  });

  // 7. HTTP 206 Partial Content (Range) Video Streaming Endpoint for Large .mp4 / .mkv Files
  const LOCAL_VIDEO_MAX_BURST_BYTES = 12 * 1024 * 1024; // 12 MB adaptive chunks so open-ended Range requests never stall sockets
  app.get('/api/stream/uploaded-video/:fileId', (req, res) => {
    try {
      const fileId = sanitizeVideoFileId(req.params.fileId);
      if (!fileId) {
        return res.status(400).send('Invalid video ID');
      }
      const filePath = path.join(uploadedVideosDir, fileId);
      if (!fs.existsSync(filePath)) {
        return res.status(404).send('Uploaded video file not found');
      }

      const stat = fs.statSync(filePath);
      const fileSize = stat.size;
      const lower = fileId.toLowerCase();
      // Serve .mkv with video/mp4 or video/webm content-type compatibility so HTML5 <video> decodes H.264/AAC inside MKV container smoothly
      const contentType = lower.endsWith('.webm')
        ? 'video/webm'
        : lower.endsWith('.mov')
          ? 'video/quicktime'
          : 'video/mp4';

      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Content-Type, Accept-Ranges');
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'no-transform, public, max-age=3600');

      const range = req.headers.range;
      if (range) {
        const parsedRange = parseHttpRangeHeader(
          range,
          fileSize,
          req.query.full === '1' ? undefined : LOCAL_VIDEO_MAX_BURST_BYTES
        );
        if (!parsedRange) {
          res.writeHead(416, {
            'Content-Range': `bytes */${fileSize}`,
          });
          return res.end();
        }

        const { start, end } = parsedRange;
        const chunksize = end - start + 1;
        const fileStream = fs.createReadStream(filePath, {
          start,
          end,
          highWaterMark: 512 * 1024,
        });
        req.on('close', () => {
          try {
            fileStream.destroy();
          } catch {
            // ignore
          }
        });
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${fileSize}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': chunksize,
          'Content-Type': contentType,
        });
        pipeline(fileStream, res, () => {
          try {
            fileStream.destroy();
          } catch {
            // ignore
          }
        });
      } else {
        const initialStream = fs.createReadStream(filePath, { highWaterMark: 512 * 1024 });
        req.on('close', () => {
          try {
            initialStream.destroy();
          } catch {
            // ignore
          }
        });
        res.writeHead(200, {
          'Content-Length': fileSize,
          'Content-Type': contentType,
          'Accept-Ranges': 'bytes',
        });
        pipeline(initialStream, res, () => {
          try {
            initialStream.destroy();
          } catch {
            // ignore
          }
        });
      }
    } catch (err: any) {
      if (!res.headersSent) {
        res.status(500).send('Stream error: ' + (err?.message || 'Unknown error'));
      }
    }
  });

  // ============================================================================
  // OFFICIAL ANDROID APK HOSTING, CHUNKED UPLOAD & DIRECT BINARY DOWNLOAD
  // Backed by Master Admin auth (`verifyMasterAdmin`) + same-origin attachment stream
  // ============================================================================
  const uploadedApkDir = path.join(uploadsRootDir, 'apk');
  const uploadedApkTempDir = path.join(uploadedApkDir, 'tmp');
  const apkReleaseMetaFile = path.join(uploadsRootDir, 'apk_release.json');
  const CANONICAL_APK_FILENAME = 'AniVora-latest.apk';

  try {
    if (!fs.existsSync(uploadedApkDir)) fs.mkdirSync(uploadedApkDir, { recursive: true });
    if (!fs.existsSync(uploadedApkTempDir)) fs.mkdirSync(uploadedApkTempDir, { recursive: true });
  } catch (apkDirErr) {
    console.warn('Warning creating APK uploads directory:', apkDirErr);
  }

  interface StoredApkReleaseRecord {
    downloadUrl: string;
    relativeDownloadUrl: string;
    backupUrl: string;
    fileName: string;
    fileSize: string;
    fileSizeBytes: number;
    version: string;
    releaseNotes: string;
    storagePath: string;
    source: 'server' | 'firebase' | 'external';
    updatedAt: string;
    updatedByUid?: string;
    updatedByEmail?: string;
  }

  const readStoredApkRelease = (): StoredApkReleaseRecord | null => {
    try {
      if (!fs.existsSync(apkReleaseMetaFile)) return null;
      const raw = fs.readFileSync(apkReleaseMetaFile, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoredApkReleaseRecord>;
      if (!parsed || typeof parsed !== 'object') return null;
      return {
        downloadUrl: String(parsed.downloadUrl || '').trim(),
        relativeDownloadUrl: String(parsed.relativeDownloadUrl || '').trim(),
        backupUrl: String(parsed.backupUrl || '').trim(),
        fileName: String(parsed.fileName || CANONICAL_APK_FILENAME).trim() || CANONICAL_APK_FILENAME,
        fileSize: String(parsed.fileSize || '14.2 MB').trim() || '14.2 MB',
        fileSizeBytes: Math.max(0, Number(parsed.fileSizeBytes) || 0),
        version: String(parsed.version || '3.6.0').trim() || '3.6.0',
        releaseNotes: String(parsed.releaseNotes || '').trim(),
        storagePath: String(parsed.storagePath || 'releases/AniVora-latest.apk').trim(),
        source: parsed.source === 'firebase' || parsed.source === 'external' ? parsed.source : 'server',
        updatedAt: String(parsed.updatedAt || '').trim(),
        updatedByUid: parsed.updatedByUid ? String(parsed.updatedByUid).trim() : undefined,
        updatedByEmail: parsed.updatedByEmail ? String(parsed.updatedByEmail).trim() : undefined,
      };
    } catch {
      return null;
    }
  };

  const writeStoredApkRelease = (record: StoredApkReleaseRecord | null): void => {
    try {
      if (!record) {
        if (fs.existsSync(apkReleaseMetaFile)) {
          fs.unlinkSync(apkReleaseMetaFile);
        }
        return;
      }
      fs.writeFileSync(apkReleaseMetaFile, JSON.stringify(record, null, 2), 'utf8');
    } catch (err) {
      console.warn('Failed to persist apk_release.json:', err);
    }
  };

  const formatServerMb = (bytes: number): string => {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0.0 MB';
    const mb = bytes / (1024 * 1024);
    return mb >= 10 ? `${mb.toFixed(1)} MB` : `${Math.max(0.01, mb).toFixed(2)} MB`;
  };

  const hasHostedServerApkBinary = (): boolean => {
    const apkPath = path.join(uploadedApkDir, CANONICAL_APK_FILENAME);
    try {
      if (!fs.existsSync(apkPath)) return false;
      const st = fs.statSync(apkPath);
      return st.isFile() && st.size > 0;
    } catch {
      return false;
    }
  };

  // Public release status read for Landing Page & Admin status card
  app.get('/api/apk/release', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const stored = readStoredApkRelease();
    const binaryExists = hasHostedServerApkBinary();
    const baseUrl = resolvePublicBaseUrl(req);
    const canonicalRel = `/api/apk/download/${CANONICAL_APK_FILENAME}`;
    const canonicalUrl = baseUrl ? `${baseUrl}${canonicalRel}` : canonicalRel;

    if (!stored && !binaryExists) {
      return res.json({ ok: true, exists: false, binaryExists: false, release: null });
    }

    let finalSizeBytes = stored?.fileSizeBytes || 0;
    let finalSizeLabel = stored?.fileSize || '';
    if (binaryExists) {
      try {
        const st = fs.statSync(path.join(uploadedApkDir, CANONICAL_APK_FILENAME));
        if (st.size > 0 && finalSizeBytes === 0) {
          finalSizeBytes = st.size;
          finalSizeLabel = formatServerMb(st.size);
        }
      } catch {
        // ignore
      }
    }

    const effectiveDownloadUrl =
      stored?.downloadUrl && stored.downloadUrl.startsWith('https://')
        ? stored.downloadUrl
        : binaryExists
          ? canonicalUrl
          : stored?.downloadUrl || '';

    return res.json({
      ok: true,
      exists: Boolean(effectiveDownloadUrl || stored?.backupUrl || binaryExists),
      binaryExists,
      release: {
        downloadUrl: effectiveDownloadUrl,
        relativeDownloadUrl: binaryExists ? canonicalRel : stored?.relativeDownloadUrl || '',
        backupUrl: stored?.backupUrl || '',
        fileName: stored?.fileName || CANONICAL_APK_FILENAME,
        fileSize: finalSizeLabel || '14.2 MB',
        fileSizeBytes: finalSizeBytes,
        version: stored?.version || '3.6.0',
        releaseNotes: stored?.releaseNotes || '',
        storagePath: stored?.storagePath || 'releases/AniVora-latest.apk',
        source: stored?.source || (binaryExists ? 'server' : 'external'),
        updatedAt: stored?.updatedAt || new Date().toISOString(),
        updatedByUid: stored?.updatedByUid,
        updatedByEmail: stored?.updatedByEmail,
      },
    });
  });

  // 1. Initialize chunked .apk upload (Master Admin only)
  app.post('/api/apk/upload/init', verifyMasterAdmin, (req: VerifiedMasterRequest, res) => {
    try {
      const { fileName, fileSize } = req.body || {};
      const safeName =
        path.basename(String(fileName || CANONICAL_APK_FILENAME).trim()).replace(/[^a-zA-Z0-9._-]/g, '_') ||
        CANONICAL_APK_FILENAME;
      if (!safeName.toLowerCase().endsWith('.apk')) {
        return res.status(400).json({ ok: false, error: 'Only Android .apk packages are accepted.' });
      }
      const expectedSize = Math.max(0, Number(fileSize) || 0);
      if (expectedSize <= 0 || expectedSize > 1024 * 1024 * 1024) {
        return res.status(400).json({ ok: false, error: 'Invalid APK size (must be between 1 byte and 1 GB).' });
      }
      const uploadId = `apk-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.part`;
      const tempPath = path.join(uploadedApkTempDir, uploadId);
      fs.writeFileSync(tempPath, Buffer.alloc(0));
      return res.json({
        ok: true,
        uploadId,
        fileName: safeName,
        expectedSize,
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || 'Failed to initialize APK upload.' });
    }
  });

  // 2. Append binary .apk chunk (Master Admin only, up to 25MB per chunk)
  app.post(
    '/api/apk/upload/chunk',
    verifyMasterAdmin,
    express.raw({ type: ['application/octet-stream', 'application/vnd.android.package-archive', '*/*'], limit: '25mb' }),
    (req: VerifiedMasterRequest, res) => {
      try {
        const rawId = String(req.query.uploadId || req.headers['x-upload-id'] || '').trim();
        const uploadId = path.basename(rawId).replace(/[^a-zA-Z0-9._-]/g, '');
        if (!uploadId || !uploadId.startsWith('apk-') || !uploadId.endsWith('.part')) {
          return res.status(400).json({ ok: false, error: 'Missing or invalid uploadId.' });
        }
        const tempPath = path.join(uploadedApkTempDir, uploadId);
        if (!fs.existsSync(tempPath)) {
          return res.status(404).json({ ok: false, error: 'APK upload session expired or not found.' });
        }
        const chunkBuffer = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '');
        const rawOffset = req.query.offset ?? req.headers['x-upload-offset'];
        const parsedOffset = rawOffset !== undefined && rawOffset !== '' ? Number(rawOffset) : NaN;
        const currentStat = fs.statSync(tempPath);

        if (Number.isFinite(parsedOffset) && parsedOffset >= 0 && parsedOffset !== currentStat.size) {
          const fd = fs.openSync(tempPath, 'r+');
          try {
            fs.writeSync(fd, chunkBuffer, 0, chunkBuffer.length, parsedOffset);
          } finally {
            fs.closeSync(fd);
          }
        } else {
          fs.appendFileSync(tempPath, chunkBuffer);
        }

        const updatedStat = fs.statSync(tempPath);
        return res.json({
          ok: true,
          uploadId,
          chunkBytes: chunkBuffer.length,
          writtenBytes: updatedStat.size,
        });
      } catch (err: any) {
        return res.status(500).json({ ok: false, error: err?.message || 'Failed to write APK chunk.' });
      }
    }
  );

  // 3. Finalize APK upload, promote atomically to AniVora-latest.apk, and save release metadata
  app.post('/api/apk/upload/complete', verifyMasterAdmin, async (req: VerifiedMasterRequest, res) => {
    try {
      const { uploadId: rawId, fileName, version, releaseNotes, backupUrl } = req.body || {};
      const uploadId = path.basename(String(rawId || '').trim()).replace(/[^a-zA-Z0-9._-]/g, '');
      if (!uploadId || !uploadId.startsWith('apk-') || !uploadId.endsWith('.part')) {
        return res.status(400).json({ ok: false, error: 'Invalid APK uploadId.' });
      }
      const tempPath = path.join(uploadedApkTempDir, uploadId);
      if (!fs.existsSync(tempPath)) {
        return res.status(404).json({ ok: false, error: 'Uploaded APK staging file not found.' });
      }

      const st = fs.statSync(tempPath);
      if (!st.isFile() || st.size <= 0) {
        return res.status(400).json({ ok: false, error: 'Uploaded APK file is empty.' });
      }

      const finalPath = path.join(uploadedApkDir, CANONICAL_APK_FILENAME);
      const finalTmp = `${finalPath}.swap-${Date.now()}`;
      fs.renameSync(tempPath, finalTmp);
      if (fs.existsSync(finalPath)) {
        fs.unlinkSync(finalPath);
      }
      fs.renameSync(finalTmp, finalPath);

      try {
        for (const entry of fs.readdirSync(uploadedApkTempDir)) {
          if (entry.endsWith('.part')) {
            const p = path.join(uploadedApkTempDir, entry);
            const est = fs.statSync(p);
            if (Date.now() - est.mtimeMs > 15 * 60 * 1000) {
              fs.unlinkSync(p);
            }
          }
        }
      } catch {
        // ignore cleanup warnings
      }

      const baseUrl = resolvePublicBaseUrl(req);
      const relativeDownloadUrl = `/api/apk/download/${CANONICAL_APK_FILENAME}`;
      const fullDownloadUrl = baseUrl ? `${baseUrl}${relativeDownloadUrl}` : relativeDownloadUrl;
      const cleanFileName =
        path.basename(String(fileName || CANONICAL_APK_FILENAME).trim()).replace(/[^a-zA-Z0-9._-]/g, '_') ||
        CANONICAL_APK_FILENAME;
      const cleanVersion = String(version || '3.6.0').trim().slice(0, 40) || '3.6.0';
      const cleanNotes = String(releaseNotes || '').trim().slice(0, 4000);
      const cleanBackup = String(backupUrl || '').trim().slice(0, 2000);
      const fileSize = formatServerMb(st.size);
      const updatedAt = new Date().toISOString();

      const record: StoredApkReleaseRecord = {
        downloadUrl: fullDownloadUrl,
        relativeDownloadUrl,
        backupUrl: cleanBackup.startsWith('https://') ? cleanBackup : '',
        fileName: cleanFileName,
        fileSize,
        fileSizeBytes: st.size,
        version: cleanVersion,
        releaseNotes: cleanNotes,
        storagePath: `server:${relativeDownloadUrl}`,
        source: 'server',
        updatedAt,
        updatedByUid: req.masterAdmin?.uid,
        updatedByEmail: req.masterAdmin?.email,
      };
      writeStoredApkRelease(record);

      if (canUseAdminFirestore() && record.downloadUrl.startsWith('https://')) {
        void getAdminDb()
          .collection('app_config')
          .doc('latest_release')
          .set(
            {
              downloadUrl: record.downloadUrl,
              backupUrl: record.backupUrl,
              fileName: record.fileName,
              fileSize: record.fileSize,
              fileSizeBytes: record.fileSizeBytes,
              version: record.version,
              releaseNotes: record.releaseNotes,
              storagePath: record.storagePath,
              updatedAt: record.updatedAt,
              updatedByUid: record.updatedByUid || VERIFIED_OWNER_UID,
              updatedByEmail: record.updatedByEmail || 'taniyaop29@gmail.com',
            },
            { merge: true }
          )
          .catch((e) => markAdminFirestoreUnavailable(e));
      }

      return res.json({
        ok: true,
        release: record,
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || 'Failed to finalize APK upload.' });
    }
  });

  // 4. Save/sync release metadata from Firebase Storage upload or metadata edit (Master Admin only)
  app.post('/api/apk/release', verifyMasterAdmin, (req: VerifiedMasterRequest, res) => {
    try {
      const body = req.body || {};
      const existing = readStoredApkRelease();
      const baseUrl = resolvePublicBaseUrl(req);
      const binaryExists = hasHostedServerApkBinary();
      const canonicalRel = `/api/apk/download/${CANONICAL_APK_FILENAME}`;
      const canonicalFull = baseUrl ? `${baseUrl}${canonicalRel}` : canonicalRel;

      const rawDownload = String(body.downloadUrl ?? existing?.downloadUrl ?? '').trim();
      const safeDownload =
        rawDownload.startsWith('https://') || rawDownload.startsWith('/api/apk/download/')
          ? rawDownload
          : binaryExists
            ? canonicalFull
            : '';

      const record: StoredApkReleaseRecord = {
        downloadUrl: safeDownload,
        relativeDownloadUrl: binaryExists ? canonicalRel : existing?.relativeDownloadUrl || '',
        backupUrl: String(body.backupUrl ?? existing?.backupUrl ?? '').trim().startsWith('https://')
          ? String(body.backupUrl ?? existing?.backupUrl ?? '').trim().slice(0, 2000)
          : '',
        fileName:
          String(body.fileName || existing?.fileName || CANONICAL_APK_FILENAME).trim().slice(0, 180) ||
          CANONICAL_APK_FILENAME,
        fileSize: String(body.fileSize || existing?.fileSize || '14.2 MB').trim().slice(0, 40) || '14.2 MB',
        fileSizeBytes: Math.max(0, Number(body.fileSizeBytes ?? existing?.fileSizeBytes) || 0),
        version: String(body.version || existing?.version || '3.6.0').trim().slice(0, 40) || '3.6.0',
        releaseNotes: String(body.releaseNotes ?? existing?.releaseNotes ?? '').trim().slice(0, 4000),
        storagePath: String(body.storagePath || existing?.storagePath || 'releases/AniVora-latest.apk').trim(),
        source: safeDownload.includes('/api/apk/download/') ? 'server' : 'firebase',
        updatedAt: new Date().toISOString(),
        updatedByUid: req.masterAdmin?.uid,
        updatedByEmail: req.masterAdmin?.email,
      };
      writeStoredApkRelease(record);
      return res.json({ ok: true, release: record });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || 'Failed to update release metadata.' });
    }
  });

  // 5. Delete server-hosted APK binary & metadata (Master Admin only)
  app.delete('/api/apk/release', verifyMasterAdmin, (_req: VerifiedMasterRequest, res) => {
    try {
      const finalPath = path.join(uploadedApkDir, CANONICAL_APK_FILENAME);
      if (fs.existsSync(finalPath)) {
        fs.unlinkSync(finalPath);
      }
      writeStoredApkRelease(null);
      return res.json({ ok: true });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || 'Failed to delete server APK.' });
    }
  });

  // 6. Direct binary APK download endpoint (Attachment headers so browsers save .apk instead of previewing)
  app.get('/api/apk/download/:fileName', (req, res) => {
    try {
      const requested = path.basename(String(req.params.fileName || '').trim()).replace(/[^a-zA-Z0-9._-]/g, '');
      if (!requested || !requested.toLowerCase().endsWith('.apk')) {
        return res.status(400).json({ ok: false, error: 'Invalid APK filename requested.' });
      }
      const primaryPath = path.join(uploadedApkDir, requested);
      const fallbackCanonicalPath = path.join(uploadedApkDir, CANONICAL_APK_FILENAME);
      const targetPath = fs.existsSync(primaryPath)
        ? primaryPath
        : fs.existsSync(fallbackCanonicalPath)
          ? fallbackCanonicalPath
          : '';

      if (!targetPath) {
        return res.status(404).json({ ok: false, error: 'APK package has not been uploaded yet.' });
      }

      const st = fs.statSync(targetPath);
      if (!st.isFile() || st.size <= 0) {
        return res.status(404).json({ ok: false, error: 'APK package file is empty or unavailable.' });
      }

      const stored = readStoredApkRelease();
      const downloadName = (stored?.fileName || requested || CANONICAL_APK_FILENAME).replace(/[^a-zA-Z0-9._-]/g, '_');

      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Disposition, Content-Type');
      res.setHeader('Content-Type', 'application/vnd.android.package-archive');
      res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Accept-Ranges', 'bytes');

      const rangeHeader = req.headers.range;
      if (rangeHeader) {
        const parsedRange = parseHttpRangeHeader(rangeHeader, st.size, undefined);
        if (!parsedRange) {
          res.writeHead(416, { 'Content-Range': `bytes */${st.size}` });
          return res.end();
        }
        const { start, end } = parsedRange;
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${st.size}`,
          'Content-Length': end - start + 1,
        });
        if (req.method === 'HEAD') return res.end();
        const stream = fs.createReadStream(targetPath, { start, end, highWaterMark: 512 * 1024 });
        req.on('close', () => {
          try {
            stream.destroy();
          } catch {
            // ignore
          }
        });
        return pipeline(stream, res, () => {});
      }

      res.writeHead(200, { 'Content-Length': st.size });
      if (req.method === 'HEAD') return res.end();
      const stream = fs.createReadStream(targetPath, { highWaterMark: 512 * 1024 });
      req.on('close', () => {
        try {
          stream.destroy();
        } catch {
          // ignore
        }
      });
      return pipeline(stream, res, () => {});
    } catch (err: any) {
      if (!res.headersSent) {
        return res.status(500).json({ ok: false, error: err?.message || 'Failed to serve APK binary.' });
      }
      return undefined;
    }
  });

  // ============================================================================
  // STREAM BUFFER & READ-AHEAD ENGINE (KEEP-ALIVE POOLING + BOUNDED 36MB LRU CACHE)
  // ============================================================================
  const streamHttpAgent = new http.Agent({
    keepAlive: true,
    maxSockets: 64,
    keepAliveMsecs: 30000,
  });
  const streamHttpsAgent = new https.Agent({
    keepAlive: true,
    maxSockets: 64,
    keepAliveMsecs: 30000,
  });

  const STREAM_CACHE_MAX_BYTES = 64 * 1024 * 1024; // Hard 64 MB total ceiling across all cached blocks
  const STREAM_READAHEAD_BLOCK_BYTES = 2 * 1024 * 1024; // 2 MB aligned read-ahead blocks (multiple of 16 for AES-CTR)
  const STREAM_READAHEAD_BLOCKS_AHEAD = 3; // Pre-fetch up to 6 MB ahead on slow origins
  const STREAM_CACHE_TTL_MS = 6 * 60 * 1000;

  /**
   * RFC 9110 compliant HTTP Range header parser supporting:
   * - bytes=START-END
   * - bytes=START- (open-ended, bounded by maxBurstBytes if supplied)
   * - bytes=-SUFFIX (tail bytes, e.g. MP4 moov atoms at EOF)
   */
  function parseHttpRangeHeader(
    rawRange: string | undefined,
    totalSize: number,
    maxBurstBytes?: number
  ): { start: number; end: number } | null {
    if (!rawRange || !Number.isFinite(totalSize) || totalSize <= 0) return null;
    const match = rawRange.trim().match(/^bytes=(\d*)-(\d*)$/i);
    if (!match) return null;
    const rawStart = match[1];
    const rawEnd = match[2];

    let start = 0;
    let end = totalSize - 1;

    if (!rawStart && rawEnd) {
      const suffix = parseInt(rawEnd, 10);
      if (!Number.isFinite(suffix) || suffix <= 0) return null;
      start = Math.max(0, totalSize - suffix);
      end = totalSize - 1;
    } else if (rawStart) {
      start = parseInt(rawStart, 10);
      end = rawEnd ? parseInt(rawEnd, 10) : totalSize - 1;
    } else {
      return null;
    }

    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalSize) {
      return null;
    }
    end = Math.min(totalSize - 1, end);
    if (start > end) return null;

    if (maxBurstBytes && maxBurstBytes > 0 && end - start + 1 > maxBurstBytes) {
      end = Math.min(totalSize - 1, start + maxBurstBytes - 1);
    }
    return { start, end };
  }

  interface CachedStreamBlock {
    buffer: Buffer;
    contentType: string;
    fileSize?: number;
    expiresAt: number;
  }

  const streamChunkCache = new Map<string, CachedStreamBlock>();
  const inflightChunkPrefetches = new Set<string>();
  const extractPlaylistCache = new Map<string, { body: string; expiresAt: number }>();
  let streamChunkCacheTotalBytes = 0;

  function pruneExpiredStreamCache() {
    const now = Date.now();
    for (const [k, entry] of streamChunkCache.entries()) {
      if (entry.expiresAt <= now) {
        streamChunkCacheTotalBytes = Math.max(0, streamChunkCacheTotalBytes - entry.buffer.length);
        streamChunkCache.delete(k);
      }
    }
    for (const [k, entry] of extractPlaylistCache.entries()) {
      if (entry.expiresAt <= now) {
        extractPlaylistCache.delete(k);
      }
    }
  }

  function getCachedStreamBlock(key: string): CachedStreamBlock | null {
    const existing = streamChunkCache.get(key);
    if (!existing) return null;
    if (existing.expiresAt <= Date.now()) {
      streamChunkCacheTotalBytes = Math.max(0, streamChunkCacheTotalBytes - existing.buffer.length);
      streamChunkCache.delete(key);
      return null;
    }
    // Refresh LRU order
    streamChunkCache.delete(key);
    streamChunkCache.set(key, existing);
    return existing;
  }

  function setCachedStreamBlock(key: string, buffer: Buffer, contentType: string, fileSize?: number) {
    if (!buffer || buffer.length === 0 || buffer.length > 4 * 1024 * 1024) return;
    pruneExpiredStreamCache();

    const prev = streamChunkCache.get(key);
    if (prev) {
      streamChunkCacheTotalBytes = Math.max(0, streamChunkCacheTotalBytes - prev.buffer.length);
      streamChunkCache.delete(key);
    }

    while (
      streamChunkCache.size > 0 &&
      streamChunkCacheTotalBytes + buffer.length > STREAM_CACHE_MAX_BYTES
    ) {
      const oldestKey = streamChunkCache.keys().next().value;
      if (!oldestKey) break;
      const oldest = streamChunkCache.get(oldestKey);
      if (oldest) {
        streamChunkCacheTotalBytes = Math.max(0, streamChunkCacheTotalBytes - oldest.buffer.length);
      }
      streamChunkCache.delete(oldestKey);
    }

    streamChunkCache.set(key, {
      buffer,
      contentType,
      fileSize,
      expiresAt: Date.now() + STREAM_CACHE_TTL_MS,
    });
    streamChunkCacheTotalBytes += buffer.length;
  }

  function getAlignedStreamBlock(namespace: string, blockIndex: number): CachedStreamBlock | null {
    return getCachedStreamBlock(`${namespace}:blk:${blockIndex}`);
  }

  function setAlignedStreamBlock(
    namespace: string,
    blockIndex: number,
    buffer: Buffer,
    contentType: string,
    fileSize?: number
  ) {
    setCachedStreamBlock(`${namespace}:blk:${blockIndex}`, buffer, contentType, fileSize);
  }

  /**
   * Slices arbitrary [reqStart..reqEnd] byte requests out of cached 2 MB grid blocks so
   * browser <video> range requests hit RAM immediately even when byte boundaries shift.
   */
  function readFromAlignedCache(
    namespace: string,
    reqStart: number,
    reqEnd: number,
    knownFileSize?: number
  ): {
    buffer: Buffer;
    servedStart: number;
    servedEnd: number;
    contentType: string;
    fileSize?: number;
  } | null {
    if (reqStart < 0 || reqEnd < reqStart) return null;
    const firstBlockIdx = Math.floor(reqStart / STREAM_READAHEAD_BLOCK_BYTES);
    const firstEntry = getAlignedStreamBlock(namespace, firstBlockIdx);
    if (!firstEntry) return null;

    const effectiveTotal = knownFileSize || firstEntry.fileSize;
    const firstBlockStart = firstBlockIdx * STREAM_READAHEAD_BLOCK_BYTES;
    const offsetInFirst = reqStart - firstBlockStart;
    if (offsetInFirst >= firstEntry.buffer.length) return null;

    const slices: Buffer[] = [];
    let cursor = reqStart;
    let blockIdx = firstBlockIdx;
    const targetEnd = Math.min(reqEnd, reqStart + 8 * 1024 * 1024 - 1);

    while (cursor <= targetEnd) {
      const entry = blockIdx === firstBlockIdx ? firstEntry : getAlignedStreamBlock(namespace, blockIdx);
      if (!entry) break;
      const blkStart = blockIdx * STREAM_READAHEAD_BLOCK_BYTES;
      const blkOffset = cursor - blkStart;
      if (blkOffset < 0 || blkOffset >= entry.buffer.length) break;
      const remainingWanted = targetEnd - cursor + 1;
      const availableInBlk = entry.buffer.length - blkOffset;
      const take = Math.min(remainingWanted, availableInBlk);
      slices.push(entry.buffer.subarray(blkOffset, blkOffset + take));
      cursor += take;
      if (availableInBlk < STREAM_READAHEAD_BLOCK_BYTES && blockIdx * STREAM_READAHEAD_BLOCK_BYTES + entry.buffer.length < (effectiveTotal || Number.MAX_SAFE_INTEGER)) {
        break;
      }
      blockIdx += 1;
    }

    if (slices.length === 0) return null;
    const combined = slices.length === 1 ? slices[0] : Buffer.concat(slices);
    return {
      buffer: combined,
      servedStart: reqStart,
      servedEnd: reqStart + combined.length - 1,
      contentType: firstEntry.contentType,
      fileSize: effectiveTotal,
    };
  }

  /**
   * Breaks a streamed buffer [transferStart .. transferStart + len - 1] into complete 2 MB
   * aligned grid blocks (plus EOF tail block) so future sub-range hits succeed in RAM.
   */
  function cacheTransferAsAlignedBlocks(
    namespace: string,
    transferStart: number,
    fullBuf: Buffer,
    contentType: string,
    fileSize?: number
  ) {
    if (!fullBuf || fullBuf.length === 0) return;
    const transferEnd = transferStart + fullBuf.length - 1;
    const firstGridIdx = Math.ceil(transferStart / STREAM_READAHEAD_BLOCK_BYTES);
    const maxGridIdx = Math.floor(transferEnd / STREAM_READAHEAD_BLOCK_BYTES);

    for (let blkIdx = firstGridIdx; blkIdx <= maxGridIdx; blkIdx += 1) {
      const blkStart = blkIdx * STREAM_READAHEAD_BLOCK_BYTES;
      const expectedBlkEnd =
        fileSize && fileSize > 0
          ? Math.min(fileSize - 1, blkStart + STREAM_READAHEAD_BLOCK_BYTES - 1)
          : blkStart + STREAM_READAHEAD_BLOCK_BYTES - 1;
      if (transferEnd < expectedBlkEnd) continue;
      const sliceOffset = blkStart - transferStart;
      const sliceLen = expectedBlkEnd - blkStart + 1;
      if (sliceOffset >= 0 && sliceOffset + sliceLen <= fullBuf.length) {
        setAlignedStreamBlock(
          namespace,
          blkIdx,
          Buffer.from(fullBuf.subarray(sliceOffset, sliceOffset + sliceLen)),
          contentType,
          fileSize
        );
      }
    }
  }

  // ============================================================================
  // MEGA.NZ / MEGA.IO DIRECT STREAM PARSER & AES-128-CTR DECRYPTING PROXY
  // Supports: file/ID#KEY, embed/ID#KEY, #!ID!KEY, folder/FID#FKEY/file/ID, #F!FID!FKEY!ID
  // Features: Folder Node ECB Decryption, Attribute MIME Resolution, HEAD Probe,
  //           Adaptive 8MB HTTP 206 Range Chunks, Stale CDN Auto-Refresh Retry
  // ============================================================================
  const MEGA_NODE_TTL_MS = 8 * 60 * 1000;
  const MEGA_MAX_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB adaptive 206 chunks for zero-lag start & instant seek

  interface MegaParsedParams {
    fileId: string;
    key: string;
    folderId?: string;
  }

  interface MegaResolvedNode {
    g: string;
    s: number;
    aesKey: Buffer;
    nonce: Buffer;
    fileId: string;
    name: string;
    contentType: string;
    expiresAt: number;
  }

  const megaNodeCache = new Map<string, MegaResolvedNode>();

  function parseMegaParamsFromRequest(
    rawUrlParam?: string,
    rawIdParam?: string,
    rawKeyParam?: string,
    rawFolderIdParam?: string
  ): MegaParsedParams | null {
    const cleanId = (rawIdParam || '').trim();
    const cleanKey = (rawKeyParam || '').trim();
    const cleanFolderId = (rawFolderIdParam || '').trim();
    if ((cleanId || cleanFolderId) && cleanKey) {
      return {
        fileId: cleanId,
        key: cleanKey,
        ...(cleanFolderId ? { folderId: cleanFolderId } : {}),
      };
    }

    const candidate = (rawUrlParam || '').trim();
    if (!candidate) return null;

    if (candidate.includes('/api/stream/mega')) {
      try {
        const parsedUrl = new URL(candidate, 'http://localhost:3000');
        const qId = (parsedUrl.searchParams.get('id') || '').trim();
        const qKey = (parsedUrl.searchParams.get('key') || '').trim();
        const qFolder = (parsedUrl.searchParams.get('folderId') || '').trim();
        if ((qId || qFolder) && qKey) {
          return {
            fileId: qId,
            key: qKey,
            ...(qFolder ? { folderId: qFolder } : {}),
          };
        }
        const nested = (parsedUrl.searchParams.get('url') || '').trim();
        if (nested) {
          return parseMegaParamsFromRequest(nested);
        }
      } catch {
        // fall through
      }
    }

    // 1. Folder + File modern format: https://mega.nz/folder/FOLDER_ID#FOLDER_KEY/file/FILE_ID
    const folderFileMatch = candidate.match(
      /mega(?:\.co)?\.(?:nz|io)\/folder\/([a-zA-Z0-9_-]+)[#!]([a-zA-Z0-9_+/=-]+)(?:\/folder\/[a-zA-Z0-9_-]+)*\/file\/([a-zA-Z0-9_-]+)/i
    );
    if (folderFileMatch && folderFileMatch[1] && folderFileMatch[2] && folderFileMatch[3]) {
      return {
        folderId: folderFileMatch[1],
        key: folderFileMatch[2],
        fileId: folderFileMatch[3],
      };
    }

    // 2. Folder-only modern format: https://mega.nz/folder/FOLDER_ID#FOLDER_KEY
    const folderOnlyMatch = candidate.match(
      /mega(?:\.co)?\.(?:nz|io)\/folder\/([a-zA-Z0-9_-]+)[#!]([a-zA-Z0-9_+/=-]+)/i
    );
    if (folderOnlyMatch && folderOnlyMatch[1] && folderOnlyMatch[2]) {
      return {
        folderId: folderOnlyMatch[1],
        key: folderOnlyMatch[2],
        fileId: '',
      };
    }

    // 3. Legacy Folder format: https://mega.nz/#F!FOLDER_ID!FOLDER_KEY(!FILE_ID)?
    const folderLegacyMatch = candidate.match(
      /mega(?:\.co)?\.(?:nz|io)\/#F!([a-zA-Z0-9_-]+)[!#]([a-zA-Z0-9_+/=-]+)(?:[!#]([a-zA-Z0-9_-]+))?/i
    );
    if (folderLegacyMatch && folderLegacyMatch[1] && folderLegacyMatch[2]) {
      return {
        folderId: folderLegacyMatch[1],
        key: folderLegacyMatch[2],
        fileId: folderLegacyMatch[3] || '',
      };
    }

    // 4. Standard File / Embed format: https://mega.nz/file/FILE_ID#KEY or /embed/FILE_ID#KEY
    const modernMatch = candidate.match(
      /mega(?:\.co)?\.(?:nz|io)\/(?:file|embed)\/([a-zA-Z0-9_-]+)[#!]([a-zA-Z0-9_+/=-]+)/i
    );
    if (modernMatch && modernMatch[1] && modernMatch[2]) {
      return { fileId: modernMatch[1], key: modernMatch[2] };
    }

    // 5. Legacy File format: https://mega.nz/#!FILE_ID!KEY
    const legacyMatch = candidate.match(
      /mega(?:\.co)?\.(?:nz|io)\/#!([a-zA-Z0-9_-]+)[!#]([a-zA-Z0-9_+/=-]+)/i
    );
    if (legacyMatch && legacyMatch[1] && legacyMatch[2]) {
      return { fileId: legacyMatch[1], key: legacyMatch[2] };
    }

    return null;
  }

  function decodeMegaBase64Url(input: string): Buffer {
    let decoded = input.trim();
    try {
      if (decoded.includes('%')) decoded = decodeURIComponent(decoded);
    } catch {
      // ignore URI decode issues
    }
    const clean = decoded.replace(/ /g, '+').replace(/-/g, '+').replace(/_/g, '/');
    const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
    return Buffer.from(padded, 'base64');
  }

  function deriveMegaFileAesKeyAndNonce(rawKeyBuf: Buffer): {
    aesKey: Buffer;
    nonce: Buffer;
  } {
    if (rawKeyBuf.length < 24) {
      throw new Error('Invalid Mega.nz decryption key length.');
    }
    const aesKey = Buffer.alloc(16);
    if (rawKeyBuf.length >= 32) {
      for (let i = 0; i < 16; i++) {
        aesKey[i] = rawKeyBuf[i] ^ rawKeyBuf[i + 16];
      }
    } else {
      rawKeyBuf.copy(aesKey, 0, 0, 16);
    }
    const nonce = Buffer.from(rawKeyBuf.subarray(16, 24));
    return { aesKey, nonce };
  }

  function inferMimeTypeFromFileName(fileName: string): string {
    const lower = (fileName || '').toLowerCase();
    if (lower.endsWith('.webm')) return 'video/webm';
    if (lower.endsWith('.mkv')) return 'video/x-matroska';
    if (lower.endsWith('.mov')) return 'video/quicktime';
    if (lower.endsWith('.avi')) return 'video/x-msvideo';
    if (lower.endsWith('.ts') || lower.endsWith('.m2ts')) return 'video/mp2t';
    return 'video/mp4';
  }

  function decryptMegaAttributes(atBase64: unknown, aesKey: Buffer): { name: string } {
    if (typeof atBase64 !== 'string' || !atBase64.trim()) {
      return { name: 'anivora-mega-stream.mp4' };
    }
    try {
      const encBuf = decodeMegaBase64Url(atBase64);
      if (encBuf.length < 16 || encBuf.length % 16 !== 0) {
        return { name: 'anivora-mega-stream.mp4' };
      }
      const zeroIv = Buffer.alloc(16, 0);
      const decipher = crypto.createDecipheriv('aes-128-cbc', aesKey, zeroIv);
      decipher.setAutoPadding(false);
      const plainBuf = Buffer.concat([decipher.update(encBuf), decipher.final()]);
      const str = plainBuf.toString('utf8').replace(/\0+$/g, '');
      if (!str.startsWith('MEGA')) {
        return { name: 'anivora-mega-stream.mp4' };
      }
      const jsonStart = str.indexOf('{');
      const jsonEnd = str.lastIndexOf('}');
      if (jsonStart === -1 || jsonEnd <= jsonStart) {
        return { name: 'anivora-mega-stream.mp4' };
      }
      const parsed = JSON.parse(str.slice(jsonStart, jsonEnd + 1));
      const cleanName =
        typeof parsed?.n === 'string' && parsed.n.trim()
          ? parsed.n.trim().replace(/[^\w.\- ()[\]]+/g, '_')
          : 'anivora-mega-stream.mp4';
      return { name: cleanName };
    } catch {
      return { name: 'anivora-mega-stream.mp4' };
    }
  }

  function decryptMegaNodeKeyEcb(encryptedKeyStr: string, masterKey: Buffer): Buffer | null {
    const colonIdx = encryptedKeyStr.indexOf(':');
    const b64Part = colonIdx >= 0 ? encryptedKeyStr.slice(colonIdx + 1) : encryptedKeyStr;
    const encBuf = decodeMegaBase64Url(b64Part);
    if (encBuf.length !== 16 && encBuf.length !== 32) return null;
    const decipher = crypto.createDecipheriv('aes-128-ecb', masterKey, null);
    decipher.setAutoPadding(false);
    return Buffer.concat([decipher.update(encBuf), decipher.final()]);
  }

  async function resolveMegaNodeAndKey(
    parsed: MegaParsedParams,
    forceRefresh: boolean = false
  ): Promise<MegaResolvedNode> {
    const cacheKey = `${parsed.folderId || ''}|${parsed.fileId || ''}|${parsed.key}`;
    if (!forceRefresh) {
      const cached = megaNodeCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return cached;
      }
    } else {
      megaNodeCache.delete(cacheKey);
    }

    // Case A: Folder link (/folder/FOLDER_ID#FOLDER_KEY(/file/FILE_ID)?)
    if (parsed.folderId) {
      const folderKeyBuf = decodeMegaBase64Url(parsed.key).subarray(0, 16);
      if (folderKeyBuf.length < 16) {
        throw new Error('Invalid Mega.nz folder decryption key.');
      }

      const folderRes = await axios.post(
        `https://g.api.mega.co.nz/cs?id=${Math.floor(Math.random() * 1000000)}&n=${encodeURIComponent(parsed.folderId)}`,
        [{ a: 'f', c: 1, r: 1, ca: 1 }],
        {
          headers: { 'Content-Type': 'application/json' },
          timeout: 12000,
        }
      );

      const folderData = Array.isArray(folderRes.data) ? folderRes.data[0] : null;
      const nodes: any[] = Array.isArray(folderData?.f) ? folderData.f : [];
      if (nodes.length === 0) {
        const errCode = typeof folderData === 'number' ? folderData : -9;
        throw new Error(`Mega folder API returned error ${errCode}`);
      }

      const fileCandidates = nodes.filter((n) => n && n.t === 0 && typeof n.k === 'string');
      let selectedNode = parsed.fileId
        ? fileCandidates.find((n) => n.h === parsed.fileId)
        : undefined;

      if (!selectedNode) {
        // Auto-select largest video file inside the folder when no specific fileId is present
        let bestVideo: { node: any; size: number } | null = null;
        for (const cand of fileCandidates) {
          const decryptedRawKey = decryptMegaNodeKeyEcb(cand.k, folderKeyBuf);
          if (!decryptedRawKey || decryptedRawKey.length < 24) continue;
          const { aesKey } = deriveMegaFileAesKeyAndNonce(decryptedRawKey);
          const { name } = decryptMegaAttributes(cand.a, aesKey);
          if (/\.(mp4|mkv|webm|mov|m4v|avi)$/i.test(name)) {
            const sz = Number(cand.s) || 0;
            if (!bestVideo || sz > bestVideo.size) {
              bestVideo = { node: cand, size: sz };
            }
          }
        }
        selectedNode = bestVideo?.node || fileCandidates[0];
      }

      if (!selectedNode) {
        throw new Error('No playable video file found in this Mega folder.');
      }

      const fileRawKey = decryptMegaNodeKeyEcb(selectedNode.k, folderKeyBuf);
      if (!fileRawKey || fileRawKey.length < 24) {
        throw new Error('Could not decrypt Mega folder file key.');
      }
      const { aesKey, nonce } = deriveMegaFileAesKeyAndNonce(fileRawKey);
      const { name } = decryptMegaAttributes(selectedNode.a, aesKey);
      const contentType = inferMimeTypeFromFileName(name);

      const dlRes = await axios.post(
        `https://g.api.mega.co.nz/cs?id=${Math.floor(Math.random() * 1000000)}&n=${encodeURIComponent(parsed.folderId)}`,
        [{ a: 'g', g: 1, ssl: 2, n: selectedNode.h }],
        {
          headers: { 'Content-Type': 'application/json' },
          timeout: 12000,
        }
      );

      const dlPayload = Array.isArray(dlRes.data) ? dlRes.data[0] : null;
      if (!dlPayload || typeof dlPayload !== 'object' || typeof dlPayload.g !== 'string' || !dlPayload.s) {
        const errCode = typeof dlPayload === 'number' ? dlPayload : -1;
        throw new Error(`Mega folder file download API returned error code ${errCode}`);
      }

      const entry: MegaResolvedNode = {
        g: dlPayload.g,
        s: Number(dlPayload.s),
        aesKey,
        nonce,
        fileId: String(selectedNode.h),
        name,
        contentType,
        expiresAt: Date.now() + MEGA_NODE_TTL_MS,
      };
      megaNodeCache.set(cacheKey, entry);
      return entry;
    }

    // Case B: Direct public file link (/file/ID#KEY or #!ID!KEY)
    const rawKeyBuf = decodeMegaBase64Url(parsed.key);
    const { aesKey, nonce } = deriveMegaFileAesKeyAndNonce(rawKeyBuf);

    const apiRes = await axios.post(
      `https://g.api.mega.co.nz/cs?id=${Math.floor(Math.random() * 1000000)}`,
      [{ a: 'g', g: 1, ssl: 2, p: parsed.fileId }],
      {
        headers: { 'Content-Type': 'application/json' },
        timeout: 12000,
      }
    );

    const payload = Array.isArray(apiRes.data) ? apiRes.data[0] : null;
    if (!payload || typeof payload !== 'object' || typeof payload.g !== 'string' || !payload.s) {
      const errCode = typeof payload === 'number' ? payload : -1;
      throw new Error(`Mega API returned error code ${errCode}`);
    }

    const { name } = decryptMegaAttributes(payload.at, aesKey);
    const contentType = inferMimeTypeFromFileName(name);

    const entry: MegaResolvedNode = {
      g: payload.g,
      s: Number(payload.s),
      aesKey,
      nonce,
      fileId: parsed.fileId,
      name,
      contentType,
      expiresAt: Date.now() + MEGA_NODE_TTL_MS,
    };
    megaNodeCache.set(cacheKey, entry);
    return entry;
  }

  async function handleMegaStreamProxy(
    parsed: MegaParsedParams,
    req: express.Request,
    res: express.Response
  ) {
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type, Accept');
      return res.status(204).end();
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return res.status(405).end();
    }

    try {
      const forceRefresh = req.query.force === '1' || req.query.retry === '1';
      let nodeInfo = await resolveMegaNodeAndKey(parsed, forceRefresh);
      const fileSize = nodeInfo.s;

      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Content-Type, Accept-Ranges');
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'no-transform, public, max-age=3600');
      res.setHeader('Content-Disposition', `inline; filename="${nodeInfo.name.replace(/"/g, '')}"`);

      if (req.method === 'HEAD') {
        res.setHeader('Content-Type', nodeInfo.contentType);
        res.setHeader('Content-Length', String(fileSize));
        return res.status(200).end();
      }

      const rangeHeader = req.headers.range;
      let start = 0;
      let end = fileSize - 1;
      let isPartial = false;

      if (rangeHeader) {
        const parsedRange = parseHttpRangeHeader(
          rangeHeader,
          fileSize,
          req.query.full === '1' ? undefined : MEGA_MAX_CHUNK_BYTES
        );
        if (!parsedRange) {
          res.writeHead(416, {
            'Content-Range': `bytes */${fileSize}`,
          });
          return res.end();
        }
        start = parsedRange.start;
        end = parsedRange.end;
        isPartial = true;
      } else if (fileSize > MEGA_MAX_CHUNK_BYTES && req.query.full !== '1') {
        end = MEGA_MAX_CHUNK_BYTES - 1;
        isPartial = true;
      }

      const megaNamespace = `mega:${nodeInfo.fileId}`;

      // Background multi-block aligned read-ahead (up to 6 MB ahead) for stall-free MEGA playback
      const prefetchMegaAlignedBlock = (resolvedNode: MegaResolvedNode, blockIdx: number) => {
        const blkStart = blockIdx * STREAM_READAHEAD_BLOCK_BYTES;
        if (blkStart >= resolvedNode.s) return;
        const blkEnd = Math.min(resolvedNode.s - 1, blkStart + STREAM_READAHEAD_BLOCK_BYTES - 1);
        const ns = `mega:${resolvedNode.fileId}`;
        const inflightKey = `${ns}:blk:${blockIdx}`;
        if (getAlignedStreamBlock(ns, blockIdx) || inflightChunkPrefetches.has(inflightKey)) return;
        inflightChunkPrefetches.add(inflightKey);

        void (async () => {
          try {
            // 2 MB aligned blocks are exact multiples of 16 bytes -> clean CTR alignment
            const bIdx = BigInt(Math.floor(blkStart / 16));
            const bIv = Buffer.alloc(16);
            resolvedNode.nonce.copy(bIv, 0, 0, 8);
            bIv.writeBigUInt64BE(bIdx, 8);

            const upRes = await axios.get(`${resolvedNode.g}/${blkStart}-${blkEnd}`, {
              responseType: 'arraybuffer',
              timeout: 22000,
              httpAgent: streamHttpAgent,
              httpsAgent: streamHttpsAgent,
              validateStatus: (s) => s >= 200 && s < 400,
            });
            const dec = crypto.createDecipheriv('aes-128-ctr', resolvedNode.aesKey, bIv);
            const plain = Buffer.concat([dec.update(Buffer.from(upRes.data)), dec.final()]);
            setAlignedStreamBlock(ns, blockIdx, plain, resolvedNode.contentType, resolvedNode.s);
          } catch {
            // ignore background prefetch errors
          } finally {
            inflightChunkPrefetches.delete(inflightKey);
          }
        })();
      };

      const scheduleMegaBlockReadahead = (resolvedNode: MegaResolvedNode, nextByteOffset: number) => {
        if (nextByteOffset >= resolvedNode.s) return;
        const firstNextBlk = Math.floor(nextByteOffset / STREAM_READAHEAD_BLOCK_BYTES);
        for (let step = 0; step < STREAM_READAHEAD_BLOCKS_AHEAD; step += 1) {
          prefetchMegaAlignedBlock(resolvedNode, firstNextBlk + step);
        }
      };

      const alignedHit = readFromAlignedCache(megaNamespace, start, end, fileSize);
      if (alignedHit) {
        const hitLen = alignedHit.buffer.length;
        if (isPartial || alignedHit.servedEnd < fileSize - 1) {
          res.writeHead(206, {
            'Content-Range': `bytes ${alignedHit.servedStart}-${alignedHit.servedEnd}/${fileSize}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': hitLen,
            'Content-Type': nodeInfo.contentType,
          });
        } else {
          res.writeHead(200, {
            'Content-Length': fileSize,
            'Content-Type': nodeInfo.contentType,
            'Accept-Ranges': 'bytes',
          });
        }
        res.end(alignedHit.buffer);
        scheduleMegaBlockReadahead(nodeInfo, alignedHit.servedEnd + 1);
        return;
      }

      // Align start to 16-byte AES block boundary for CTR decryption
      const blockIndex = BigInt(Math.floor(start / 16));
      const alignedStart = Number(blockIndex * BigInt(16));
      const skipBytes = start - alignedStart;

      const iv = Buffer.alloc(16);
      nodeInfo.nonce.copy(iv, 0, 0, 8);
      iv.writeBigUInt64BE(blockIndex, 8);

      const fetchMegaChunkStream = async (gUrl: string) => {
        const upstreamUrl = `${gUrl}/${alignedStart}-${end}`;
        return axios.get(upstreamUrl, {
          responseType: 'stream',
          timeout: 18000,
          httpAgent: streamHttpAgent,
          httpsAgent: streamHttpsAgent,
          validateStatus: (status) => status >= 200 && status < 400,
        });
      };

      let upstreamRes: any = null;
      let lastMegaErr: any = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          if (attempt > 0) {
            // Re-resolve fresh MEGA CDN URL on transient 403/509/reset/timeout
            nodeInfo = await resolveMegaNodeAndKey(parsed, true);
          }
          upstreamRes = await fetchMegaChunkStream(nodeInfo.g);
          break;
        } catch (err: any) {
          lastMegaErr = err;
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
          }
        }
      }
      if (!upstreamRes) {
        throw lastMegaErr || new Error('MEGA CDN connection dropped across retries.');
      }

      const contentLength = end - start + 1;
      if (isPartial) {
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${fileSize}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': contentLength,
          'Content-Type': nodeInfo.contentType,
        });
      } else {
        res.writeHead(200, {
          'Content-Length': fileSize,
          'Content-Type': nodeInfo.contentType,
          'Accept-Ranges': 'bytes',
        });
      }

      const decipher = crypto.createDecipheriv('aes-128-ctr', nodeInfo.aesKey, iv);
      let remainingToSkip = skipBytes;
      const shouldCaptureForCache = contentLength <= MEGA_MAX_CHUNK_BYTES;
      const capturedChunks: Buffer[] = [];

      const alignStream = new Transform({
        highWaterMark: 512 * 1024,
        transform(chunk: Buffer, _encoding, callback) {
          if (remainingToSkip > 0) {
            if (chunk.length <= remainingToSkip) {
              remainingToSkip -= chunk.length;
              return callback();
            }
            const sliced = chunk.subarray(remainingToSkip);
            remainingToSkip = 0;
            if (shouldCaptureForCache) capturedChunks.push(sliced);
            return callback(null, sliced);
          }
          if (shouldCaptureForCache) capturedChunks.push(chunk);
          callback(null, chunk);
        },
      });

      const cleanup = () => {
        try {
          if (upstreamRes?.data && typeof upstreamRes.data.destroy === 'function') {
            upstreamRes.data.destroy();
          }
        } catch {
          // ignore
        }
        try {
          decipher.destroy();
          alignStream.destroy();
        } catch {
          // ignore
        }
      };

      req.on('close', cleanup);
      res.on('error', cleanup);

      alignStream.on('end', () => {
        if (shouldCaptureForCache && capturedChunks.length > 0) {
          cacheTransferAsAlignedBlocks(
            `mega:${nodeInfo.fileId}`,
            start,
            Buffer.concat(capturedChunks),
            nodeInfo.contentType,
            fileSize
          );
        }
        scheduleMegaBlockReadahead(nodeInfo, end + 1);
      });

      pipeline(upstreamRes.data, decipher, alignStream, res, (pipeErr) => {
        cleanup();
        if (pipeErr && !res.headersSent) {
          res.status(502).end();
        }
      });
    } catch (err: any) {
      if (!res.headersSent) {
        res.status(502).json({
          error: err?.message || 'Mega stream decryption proxy failed',
        });
      }
    }
  }

  function warmMegaInitialBlocks(resolved: MegaResolvedNode) {
    if (!resolved || !resolved.s || resolved.s <= 0) return;
    const ns = `mega:${resolved.fileId}`;
    const totalBlocks = Math.ceil(resolved.s / STREAM_READAHEAD_BLOCK_BYTES);
    const targets = new Set<number>([0]);
    if (totalBlocks > 1) targets.add(1);
    if (totalBlocks > 2) targets.add(totalBlocks - 1); // Tail moov atom block

    for (const blkIdx of targets) {
      const blkStart = blkIdx * STREAM_READAHEAD_BLOCK_BYTES;
      const blkEnd = Math.min(resolved.s - 1, blkStart + STREAM_READAHEAD_BLOCK_BYTES - 1);
      const inflightKey = `${ns}:blk:${blkIdx}`;
      if (getAlignedStreamBlock(ns, blkIdx) || inflightChunkPrefetches.has(inflightKey)) continue;
      inflightChunkPrefetches.add(inflightKey);
      void (async () => {
        try {
          const bIdx = BigInt(Math.floor(blkStart / 16));
          const bIv = Buffer.alloc(16);
          resolved.nonce.copy(bIv, 0, 0, 8);
          bIv.writeBigUInt64BE(bIdx, 8);
          const upRes = await axios.get(`${resolved.g}/${blkStart}-${blkEnd}`, {
            responseType: 'arraybuffer',
            timeout: 22000,
            httpAgent: streamHttpAgent,
            httpsAgent: streamHttpsAgent,
            validateStatus: (s) => s >= 200 && s < 400,
          });
          const dec = crypto.createDecipheriv('aes-128-ctr', resolved.aesKey, bIv);
          const plain = Buffer.concat([dec.update(Buffer.from(upRes.data)), dec.final()]);
          setAlignedStreamBlock(ns, blkIdx, plain, resolved.contentType, resolved.s);
        } catch {
          // ignore warmup errors
        } finally {
          inflightChunkPrefetches.delete(inflightKey);
        }
      })();
    }
  }

  app.get('/api/stream/archive-metadata', (_req, res) => {
    return res.status(410).json({ ok: false, error: 'Internet Archive metadata lookup disabled' });
  });

  app.get('/api/stream/mega/resolve', async (req, res) => {
    const parsed = parseMegaParamsFromRequest(
      typeof req.query.url === 'string' ? req.query.url : undefined,
      typeof req.query.id === 'string' ? req.query.id : undefined,
      typeof req.query.key === 'string' ? req.query.key : undefined,
      typeof req.query.folderId === 'string' ? req.query.folderId : undefined
    );

    if (!parsed || (!parsed.fileId && !parsed.folderId) || !parsed.key) {
      return res.status(400).json({
        ok: false,
        error: 'Missing Mega.nz file/folder ID or decryption key (#KEY).',
      });
    }

    const forceRefresh = req.query.force === '1' || req.query.retry === '1';

    try {
      const resolved = await resolveMegaNodeAndKey(parsed, forceRefresh);
      const qs = new URLSearchParams();
      if (parsed.folderId) qs.set('folderId', parsed.folderId);
      qs.set('id', resolved.fileId || parsed.fileId);
      qs.set('key', parsed.key);
      const queryStr = qs.toString();

      warmMegaInitialBlocks(resolved);

      return res.json({
        ok: true,
        streamType: 'mp4',
        fileId: resolved.fileId,
        folderId: parsed.folderId,
        fileName: resolved.name,
        fileSize: resolved.s,
        contentType: resolved.contentType,
        proxyUrl: `/api/stream/mega?${queryStr}`,
        blobProxyUrl: `/api/stream/blob-proxy?${queryStr}`,
      });
    } catch (err: any) {
      return res.status(502).json({
        ok: false,
        error: err?.message || 'Could not resolve Mega.nz stream node.',
      });
    }
  });

  app.all('/api/stream/mega', async (req, res) => {
    const parsed = parseMegaParamsFromRequest(
      typeof req.query.url === 'string' ? req.query.url : undefined,
      typeof req.query.id === 'string' ? req.query.id : undefined,
      typeof req.query.key === 'string' ? req.query.key : undefined,
      typeof req.query.folderId === 'string' ? req.query.folderId : undefined
    );

    if (!parsed || (!parsed.fileId && !parsed.folderId) || !parsed.key) {
      return res.status(400).json({
        error: 'Missing Mega.nz file/folder ID or decryption key (#KEY).',
      });
    }

    return handleMegaStreamProxy(parsed, req, res);
  });

  // ============================================================================
  // GOOGLE DRIVE DIRECT VIDEO STREAMING PROXY (VIRUS-SCAN BYPASS + HTTP 206 RANGE)
  // ============================================================================
  const gdriveTargetCache = new Map<
    string,
    {
      directUrl: string;
      cookieHeader: string;
      referer?: string;
      contentType: string;
      fileSize?: number;
      expiresAt: number;
    }
  >();

  function extractGoogleDriveFileId(rawUrl?: string, rawId?: string): string {
    const candidateId = (rawId || '').trim();
    if (candidateId && /^[a-zA-Z0-9_-]{10,}$/.test(candidateId)) {
      return candidateId;
    }
    const candidate = (rawUrl || '').trim();
    if (!candidate) return '';
    const match =
      candidate.match(/(?:drive|docs)\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i) ||
      candidate.match(/(?:drive|docs)\.google\.com\/open\?id=([a-zA-Z0-9_-]+)/i) ||
      candidate.match(/(?:drive|docs)\.google\.com\/uc\?(?:[^#]*&)?id=([a-zA-Z0-9_-]+)/i) ||
      candidate.match(/drive\.usercontent\.google\.com\/download\?(?:[^#]*&)?id=([a-zA-Z0-9_-]+)/i) ||
      candidate.match(/[?&]id=([a-zA-Z0-9_-]{10,})/i);
    return match?.[1] || '';
  }

  function mergeSetCookies(existing: string, setCookieHeaders?: string[] | string): string {
    const cookieMap = new Map<string, string>();
    for (const part of existing.split(';')) {
      const idx = part.indexOf('=');
      if (idx > 0) {
        const k = part.slice(0, idx).trim();
        const v = part.slice(idx + 1).trim();
        if (k) cookieMap.set(k, v);
      }
    }
    const list = Array.isArray(setCookieHeaders)
      ? setCookieHeaders
      : setCookieHeaders
        ? [setCookieHeaders]
        : [];
    for (const header of list) {
      const firstPart = String(header).split(';')[0] || '';
      const idx = firstPart.indexOf('=');
      if (idx > 0) {
        const k = firstPart.slice(0, idx).trim();
        const v = firstPart.slice(idx + 1).trim();
        if (k) cookieMap.set(k, v);
      }
    }
    return Array.from(cookieMap.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  function parseHtmlStreamToString(stream: NodeJS.ReadableStream, maxBytes = 524288): Promise<string> {
    return new Promise((resolve) => {
      const chunks: Buffer[] = [];
      let total = 0;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve(Buffer.concat(chunks).toString('utf8'));
      };
      stream.on('data', (chunk: Buffer) => {
        if (done) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        chunks.push(buf);
        if (total >= maxBytes) {
          try {
            if (typeof (stream as any).destroy === 'function') (stream as any).destroy();
          } catch {
            // ignore
          }
          finish();
        }
      });
      stream.on('end', finish);
      stream.on('error', finish);
    });
  }

  function buildGdriveConfirmedUrlFromHtml(html: string, fileId: string): string | null {
    const formTags = html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi);
    for (const fm of formTags) {
      const attrs = fm[1] || '';
      const isDownloadForm =
        /\bid\s*=\s*["']?download-form["']?/i.test(attrs) ||
        /drive\.usercontent\.google\.com\/download/i.test(attrs);
      if (!isDownloadForm) continue;
      const actionMatch = attrs.match(/\baction\s*=\s*["']([^"']+)["']/i);
      const actionUrl = (actionMatch?.[1] || 'https://drive.usercontent.google.com/download').replace(/&amp;/g, '&');
      const formBody = fm[2] || '';
      const urlObj = new URL(actionUrl, 'https://drive.usercontent.google.com');
      const inputTags = formBody.match(/<input\b[^>]*>/gi) || [];
      for (const tag of inputTags) {
        const nameM = tag.match(/\bname=["']([^"']+)["']/i);
        const valM = tag.match(/\bvalue=["']([^"']*)["']/i);
        if (nameM?.[1]) {
          urlObj.searchParams.set(nameM[1], valM?.[1] ?? '');
        }
      }
      if (!urlObj.searchParams.get('id')) urlObj.searchParams.set('id', fileId);
      if (!urlObj.searchParams.get('export')) urlObj.searchParams.set('export', 'download');
      if (!urlObj.searchParams.get('confirm')) urlObj.searchParams.set('confirm', 't');
      return urlObj.toString();
    }

    const directLinkMatch = html.match(/href=["'](https:\/\/(?:drive\.usercontent|drive|docs)\.google\.com\/(?:download|uc)[^"']+)["']/i);
    if (directLinkMatch && directLinkMatch[1]) {
      return directLinkMatch[1].replace(/&amp;/g, '&');
    }

    const confirmMatch = html.match(/confirm=([a-zA-Z0-9_-]+)/i);
    const uuidMatch = html.match(/uuid=([a-zA-Z0-9_-]+)/i);
    if (confirmMatch || uuidMatch) {
      const urlObj = new URL('https://drive.usercontent.google.com/download');
      urlObj.searchParams.set('id', fileId);
      urlObj.searchParams.set('export', 'download');
      urlObj.searchParams.set('confirm', confirmMatch?.[1] || 't');
      if (uuidMatch?.[1]) urlObj.searchParams.set('uuid', uuidMatch[1]);
      return urlObj.toString();
    }

    return null;
  }

  function unescapeJsString(raw: string): string {
    return raw
      .replace(/\\\\u003d/gi, '=')
      .replace(/\\\\u0026/gi, '&')
      .replace(/\\\\u002f/gi, '/')
      .replace(/\\u003d/gi, '=')
      .replace(/\\u0026/gi, '&')
      .replace(/\\u002f/gi, '/')
      .replace(/\\u003a/gi, ':')
      .replace(/\\u0025/gi, '%')
      .replace(/\\\//g, '/')
      .replace(/&amp;/g, '&');
  }

  function pickBestGdriveFmtStreamUrl(rawFmtMap: string): string | null {
    const cleaned = unescapeJsString(rawFmtMap);
    const entries = cleaned.split(',');
    const priorityItags = ['37', '22', '59', '18'];
    const byItag = new Map<string, string>();
    let firstValid = '';

    for (const item of entries) {
      const sep = item.indexOf('|');
      if (sep <= 0) continue;
      const itag = item.slice(0, sep).trim();
      let streamUrl = item.slice(sep + 1).trim();
      if (streamUrl.includes('%3A%2F%2F')) {
        try {
          streamUrl = decodeURIComponent(streamUrl);
        } catch {
          // ignore
        }
      }
      if (/^https?:\/\/[^"'\s<>]+googlevideo\.com\/videoplayback/i.test(streamUrl)) {
        if (!firstValid) firstValid = streamUrl;
        byItag.set(itag, streamUrl);
      }
    }

    for (const tag of priorityItags) {
      if (byItag.has(tag)) return byItag.get(tag) || null;
    }
    return firstValid || null;
  }

  async function extractGdrivePlaybackStreamFromInfo(
    fileId: string,
    initialCookies: string,
    browserUa: string
  ): Promise<{
    directUrl: string;
    cookieHeader: string;
    referer: string;
    contentType: string;
    fileSize?: number;
  } | null> {
    let cookieHeader = initialCookies;

    // Step A: Try Drive get_video_info endpoint (returns transcoded MP4 fmt_stream_map + DRIVE_STREAM cookie)
    try {
      const infoRes = await axios.get(
        `https://drive.google.com/get_video_info?docid=${encodeURIComponent(fileId)}`,
        {
          responseType: 'text',
          timeout: 12000,
          maxRedirects: 5,
          headers: {
            'User-Agent': browserUa,
            Accept: '*/*',
            Referer: `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view`,
            ...(cookieHeader ? { Cookie: cookieHeader } : {}),
          },
          validateStatus: (s) => s >= 200 && s < 400,
        }
      );
      cookieHeader = mergeSetCookies(cookieHeader, infoRes.headers['set-cookie']);
      if (typeof infoRes.data === 'string' && infoRes.data.includes('fmt_stream_map')) {
        const params = new URLSearchParams(infoRes.data);
        const fmtMap = params.get('fmt_stream_map') || params.get('url_encoded_fmt_stream_map') || '';
        const picked = fmtMap ? pickBestGdriveFmtStreamUrl(fmtMap) : null;
        if (picked) {
          const probe = await axios.get(picked, {
            responseType: 'stream',
            timeout: 12000,
            maxRedirects: 5,
            headers: {
              'User-Agent': browserUa,
              Range: 'bytes=0-1023',
              Referer: 'https://drive.google.com/',
              ...(cookieHeader ? { Cookie: cookieHeader } : {}),
            },
            validateStatus: (s) => s >= 200 && s < 400,
          });
          const ct = String(probe.headers['content-type'] || '').toLowerCase();
          try {
            probe.data?.destroy?.();
          } catch {
            // ignore
          }
          if (!ct.includes('text/html')) {
            const cr = String(probe.headers['content-range'] || '');
            const totalM = cr.match(/\/(\d+)$/);
            const fileSize = totalM?.[1] ? parseInt(totalM[1], 10) : undefined;
            return {
              directUrl: picked,
              cookieHeader,
              referer: 'https://drive.google.com/',
              contentType: ct.startsWith('video/') ? ct.split(';')[0] : 'video/mp4',
              fileSize: Number.isFinite(fileSize) ? fileSize : undefined,
            };
          }
        }
      }
    } catch {
      // Fall through to view/preview HTML scraping
    }

    // Step B: Scrape /file/d/ID/view and /preview HTML for fmt_stream_map or googlevideo playback URL
    const pageUrls = [
      `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/preview`,
      `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view`,
    ];

    for (const pageUrl of pageUrls) {
      try {
        const pageRes = await axios.get(pageUrl, {
          responseType: 'text',
          timeout: 12000,
          maxRedirects: 5,
          headers: {
            'User-Agent': browserUa,
            Accept: 'text/html,application/xhtml+xml,*/*',
            ...(cookieHeader ? { Cookie: cookieHeader } : {}),
          },
          validateStatus: (s) => s >= 200 && s < 400,
        });
        cookieHeader = mergeSetCookies(cookieHeader, pageRes.headers['set-cookie']);
        const html = typeof pageRes.data === 'string' ? pageRes.data : '';
        if (!html) continue;

        let candidateUrl: string | null = null;
        const fmtMatch =
          html.match(/["']fmt_stream_map["']\s*[,:]\s*["']([^"']+)["']/i) ||
          html.match(/fmt_stream_map=([^"'\s&]+)/i);
        if (fmtMatch?.[1]) {
          candidateUrl = pickBestGdriveFmtStreamUrl(fmtMatch[1]);
        }
        if (!candidateUrl) {
          const rawGvMatch = html.match(/https:\/\/[^"'\s\\<>]*googlevideo\.com(?:\/|\\u002f|\\\/)videoplayback[^"'\s<>]+/i);
          if (rawGvMatch?.[0]) {
            candidateUrl = unescapeJsString(rawGvMatch[0]);
          }
        }

        if (candidateUrl) {
          const probe = await axios.get(candidateUrl, {
            responseType: 'stream',
            timeout: 12000,
            maxRedirects: 5,
            headers: {
              'User-Agent': browserUa,
              Range: 'bytes=0-1023',
              Referer: 'https://drive.google.com/',
              ...(cookieHeader ? { Cookie: cookieHeader } : {}),
            },
            validateStatus: (s) => s >= 200 && s < 400,
          });
          const ct = String(probe.headers['content-type'] || '').toLowerCase();
          try {
            probe.data?.destroy?.();
          } catch {
            // ignore
          }
          if (!ct.includes('text/html')) {
            const cr = String(probe.headers['content-range'] || '');
            const totalM = cr.match(/\/(\d+)$/);
            const fileSize = totalM?.[1] ? parseInt(totalM[1], 10) : undefined;
            return {
              directUrl: candidateUrl,
              cookieHeader,
              referer: 'https://drive.google.com/',
              contentType: ct.startsWith('video/') ? ct.split(';')[0] : 'video/mp4',
              fileSize: Number.isFinite(fileSize) ? fileSize : undefined,
            };
          }
        }
      } catch {
        // continue
      }
    }

    return null;
  }

  async function resolveGoogleDriveStreamTarget(fileId: string): Promise<{
    directUrl: string;
    cookieHeader: string;
    referer?: string;
    contentType: string;
    fileSize?: number;
  }> {
    const cached = gdriveTargetCache.get(fileId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached;
    }

    const browserUa =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
    let cookieHeader = '';
    let blockedReason = '';

    const probeCandidates = [
      `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&authuser=0&confirm=t`,
      `https://docs.google.com/uc?export=download&id=${encodeURIComponent(fileId)}&confirm=t`,
      `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}&confirm=t`,
    ];

    for (const candidateUrl of probeCandidates) {
      let currentUrl = candidateUrl;
      for (let hop = 0; hop < 3; hop++) {
        try {
          let probeRes;
          try {
            probeRes = await axios.get(currentUrl, {
              responseType: 'stream',
              timeout: 15000,
              maxRedirects: 10,
              headers: {
                'User-Agent': browserUa,
                Accept: '*/*',
                Range: 'bytes=0-1023',
                ...(cookieHeader ? { Cookie: cookieHeader } : {}),
              },
              validateStatus: (status) => status >= 200 && status < 400,
            });
          } catch (rangeErr: any) {
            const st = rangeErr?.response?.status;
            if (st === 416 || st === 501 || st === 400) {
              probeRes = await axios.get(currentUrl, {
                responseType: 'stream',
                timeout: 15000,
                maxRedirects: 10,
                headers: {
                  'User-Agent': browserUa,
                  Accept: '*/*',
                  ...(cookieHeader ? { Cookie: cookieHeader } : {}),
                },
                validateStatus: (status) => status >= 200 && status < 400,
              });
            } else {
              throw rangeErr;
            }
          }

          cookieHeader = mergeSetCookies(cookieHeader, probeRes.headers['set-cookie']);
          const rawCt = String(probeRes.headers['content-type'] || '').toLowerCase();
          const finalUrl = String((probeRes.request as any)?.res?.responseUrl || currentUrl);

          if (!rawCt.includes('text/html')) {
            try {
              if (probeRes.data && typeof probeRes.data.destroy === 'function') {
                probeRes.data.destroy();
              }
            } catch {
              // ignore
            }

            let fileSize: number | undefined;
            const contentRange = String(probeRes.headers['content-range'] || '');
            const totalMatch = contentRange.match(/\/(\d+)$/);
            if (totalMatch && totalMatch[1]) {
              fileSize = parseInt(totalMatch[1], 10);
            } else if (probeRes.status === 200 && probeRes.headers['content-length']) {
              fileSize = parseInt(String(probeRes.headers['content-length']), 10);
            }

            const normalizedCt = rawCt.includes('webm')
              ? 'video/webm'
              : rawCt.includes('quicktime')
                ? 'video/quicktime'
                : rawCt.startsWith('video/')
                  ? rawCt.split(';')[0]
                  : 'video/mp4';

            const entry = {
              directUrl: finalUrl,
              cookieHeader,
              contentType: normalizedCt,
              fileSize: Number.isFinite(fileSize) ? fileSize : undefined,
              expiresAt: Date.now() + 10 * 60 * 1000,
            };
            gdriveTargetCache.set(fileId, entry);
            return entry;
          }

          const html = await parseHtmlStreamToString(probeRes.data);
          if (
            /quota exceeded|too many users|can't view or download this file|serviceLogin|you need access/i.test(
              html
            )
          ) {
            blockedReason = 'quota_or_private';
            break;
          }

          const confirmed = buildGdriveConfirmedUrlFromHtml(html, fileId);
          if (confirmed && confirmed !== currentUrl) {
            currentUrl = confirmed;
            continue;
          }
          break;
        } catch {
          break;
        }
      }
    }

    // Strategy 2 fallback: Extract Google Drive's direct MP4 playback stream from get_video_info / fmt_stream_map
    const playbackExtracted = await extractGdrivePlaybackStreamFromInfo(
      fileId,
      cookieHeader,
      browserUa
    );
    if (playbackExtracted) {
      const entry = {
        ...playbackExtracted,
        expiresAt: Date.now() + 10 * 60 * 1000,
      };
      gdriveTargetCache.set(fileId, entry);
      return entry;
    }

    throw new Error(
      blockedReason
        ? 'Google Drive file is private or download quota exceeded.'
        : 'Unable to extract direct stream from Google Drive file.'
    );
  }

  async function handleGdriveStreamProxy(
    fileId: string,
    req: express.Request,
    res: express.Response
  ) {
    const forceRefresh = req.query.force === '1' || req.query.retry === '1';
    const isBlobMode = req.query.blob === '1' || req.query.no_redirect === '1';
    if (forceRefresh) {
      gdriveTargetCache.delete(fileId);
    }
    const fallbackDirectUrl = `https://docs.google.com/uc?export=download&id=${encodeURIComponent(fileId)}&confirm=t`;

    try {
      const target = await resolveGoogleDriveStreamTarget(fileId);
      const browserUa =
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

      if (req.method === 'HEAD') {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Content-Type, Accept-Ranges');
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Content-Type', target.contentType || 'video/mp4');
        if (target.fileSize) {
          res.setHeader('Content-Length', String(target.fileSize));
        }
        return res.status(200).end();
      }

      const rawRangeHeader = isBlobMode ? undefined : req.headers.range;
      let effectiveRangeHeader = rawRangeHeader;
      let parsedStartByte: number | null = null;
      let parsedEndByte: number | null = null;

      if (rawRangeHeader && target.fileSize && target.fileSize > 0) {
        const parsedRange = parseHttpRangeHeader(
          rawRangeHeader,
          target.fileSize,
          req.query.full === '1' ? undefined : MEGA_MAX_CHUNK_BYTES
        );
        if (!parsedRange) {
          res.writeHead(416, {
            'Content-Range': `bytes */${target.fileSize}`,
          });
          return res.end();
        }
        parsedStartByte = parsedRange.start;
        parsedEndByte = parsedRange.end;
        effectiveRangeHeader = `bytes=${parsedStartByte}-${parsedEndByte}`;
      } else if (rawRangeHeader) {
        const rangeMatch = rawRangeHeader.match(/bytes=(\d+)-(\d+)/i);
        if (rangeMatch) {
          parsedStartByte = parseInt(rangeMatch[1], 10);
          parsedEndByte = parseInt(rangeMatch[2], 10);
        }
      }

      const gdriveNamespace = `gdrive:${fileId}`;
      const prefetchGdriveAlignedBlock = (blockIdx: number) => {
        if (!target.fileSize) return;
        const blkStart = blockIdx * STREAM_READAHEAD_BLOCK_BYTES;
        if (blkStart >= target.fileSize) return;
        const blkEnd = Math.min(target.fileSize - 1, blkStart + STREAM_READAHEAD_BLOCK_BYTES - 1);
        const inflightKey = `${gdriveNamespace}:blk:${blockIdx}`;
        if (getAlignedStreamBlock(gdriveNamespace, blockIdx) || inflightChunkPrefetches.has(inflightKey)) return;
        inflightChunkPrefetches.add(inflightKey);

        void (async () => {
          try {
            const up = await axios.get(target.directUrl, {
              responseType: 'arraybuffer',
              timeout: 22000,
              maxRedirects: 10,
              httpAgent: streamHttpAgent,
              httpsAgent: streamHttpsAgent,
              headers: {
                'User-Agent': browserUa,
                Accept: '*/*',
                Range: `bytes=${blkStart}-${blkEnd}`,
                ...(target.referer ? { Referer: target.referer } : {}),
                ...(target.cookieHeader ? { Cookie: target.cookieHeader } : {}),
              },
              validateStatus: (s) => s >= 200 && s < 400,
            });
            const uCt = String(up.headers['content-type'] || '').toLowerCase();
            if (!uCt.includes('text/html')) {
              setAlignedStreamBlock(
                gdriveNamespace,
                blockIdx,
                Buffer.from(up.data),
                target.contentType || 'video/mp4',
                target.fileSize
              );
            }
          } catch {
            // ignore background Drive pre-fetch failures
          } finally {
            inflightChunkPrefetches.delete(inflightKey);
          }
        })();
      };

      const scheduleGdriveReadahead = (nextByteOffset: number) => {
        if (!target.fileSize || nextByteOffset >= target.fileSize) return;
        const firstNextBlk = Math.floor(nextByteOffset / STREAM_READAHEAD_BLOCK_BYTES);
        for (let step = 0; step < STREAM_READAHEAD_BLOCKS_AHEAD; step += 1) {
          prefetchGdriveAlignedBlock(firstNextBlk + step);
        }
      };

      if (parsedStartByte !== null && parsedEndByte !== null) {
        const alignedHit = readFromAlignedCache(
          gdriveNamespace,
          parsedStartByte,
          parsedEndByte,
          target.fileSize
        );
        if (alignedHit) {
          const totalLen = target.fileSize || alignedHit.fileSize;
          res.writeHead(206, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Content-Type, Accept-Ranges',
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'no-transform, public, max-age=3600',
            'Content-Type': target.contentType || alignedHit.contentType || 'video/mp4',
            'Content-Length': String(alignedHit.buffer.length),
            ...(totalLen
              ? { 'Content-Range': `bytes ${alignedHit.servedStart}-${alignedHit.servedEnd}/${totalLen}` }
              : {}),
          });
          res.end(alignedHit.buffer);
          scheduleGdriveReadahead(alignedHit.servedEnd + 1);
          return;
        }
      }

      const openVerifiedGdriveStream = async (
        streamUrl: string,
        cookieHdr?: string,
        refHdr?: string
      ) => {
        const resp = await axios.get(streamUrl, {
          responseType: 'stream',
          timeout: 25000,
          maxRedirects: 10,
          httpAgent: streamHttpAgent,
          httpsAgent: streamHttpsAgent,
          headers: {
            'User-Agent': browserUa,
            Accept: '*/*',
            ...(refHdr ? { Referer: refHdr } : {}),
            ...(effectiveRangeHeader ? { Range: effectiveRangeHeader } : {}),
            ...(cookieHdr ? { Cookie: cookieHdr } : {}),
          },
          validateStatus: (status) => status >= 200 && status < 400,
        });
        const ct = String(resp.headers['content-type'] || '').toLowerCase();
        if (ct.includes('text/html')) {
          try {
            resp.data?.destroy?.();
          } catch {
            // ignore
          }
          throw new Error('Upstream Drive target returned HTML confirmation page.');
        }
        return resp;
      };

      let upstreamRes: any = null;
      const gdriveAttempts: Array<() => Promise<any>> = [
        () => openVerifiedGdriveStream(target.directUrl, target.cookieHeader, target.referer),
        async () => {
          gdriveTargetCache.delete(fileId);
          const refreshed = await resolveGoogleDriveStreamTarget(fileId);
          return openVerifiedGdriveStream(refreshed.directUrl, refreshed.cookieHeader, refreshed.referer);
        },
        () =>
          openVerifiedGdriveStream(
            `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&authuser=0&confirm=t`,
            target.cookieHeader,
            target.referer
          ),
        () => openVerifiedGdriveStream(fallbackDirectUrl, target.cookieHeader, target.referer),
      ];

      let lastGdriveErr: any = null;
      for (const tryOpen of gdriveAttempts) {
        try {
          upstreamRes = await tryOpen();
          if (upstreamRes) break;
        } catch (err: any) {
          lastGdriveErr = err;
        }
      }

      if (!upstreamRes) {
        gdriveTargetCache.delete(fileId);
        if (isBlobMode) {
          return res.status(502).json({
            error: lastGdriveErr?.message || 'Google Drive returned HTML instead of video stream.',
          });
        }
        return res.redirect(302, fallbackDirectUrl);
      }

      const responseHeaders: Record<string, string> = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Content-Type, Accept-Ranges',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-transform, public, max-age=3600',
        'Content-Type': target.contentType || 'video/mp4',
      };
      if (upstreamRes.headers['content-range']) {
        responseHeaders['Content-Range'] = String(upstreamRes.headers['content-range']);
      }
      if (upstreamRes.headers['content-length']) {
        responseHeaders['Content-Length'] = String(upstreamRes.headers['content-length']);
      }

      const statusCode = upstreamRes.status === 206 ? 206 : 200;
      res.writeHead(statusCode, responseHeaders);

      const shouldCacheGdriveChunk =
        statusCode === 206 &&
        parsedStartByte !== null &&
        parsedEndByte !== null &&
        parsedEndByte - parsedStartByte + 1 <= MEGA_MAX_CHUNK_BYTES;
      const gdriveCaptured: Buffer[] = [];

      const cleanup = () => {
        try {
          if (upstreamRes.data && typeof upstreamRes.data.destroy === 'function') {
            upstreamRes.data.destroy();
          }
        } catch {
          // ignore
        }
      };
      req.on('close', cleanup);
      res.on('error', cleanup);

      if (shouldCacheGdriveChunk && parsedStartByte !== null && parsedEndByte !== null) {
        upstreamRes.data.on('data', (chunk: Buffer) => {
          gdriveCaptured.push(chunk);
        });
        upstreamRes.data.on('end', () => {
          if (gdriveCaptured.length > 0) {
            cacheTransferAsAlignedBlocks(
              gdriveNamespace,
              parsedStartByte!,
              Buffer.concat(gdriveCaptured),
              target.contentType || 'video/mp4',
              target.fileSize
            );
          }
          scheduleGdriveReadahead(parsedEndByte! + 1);
        });
      } else if (statusCode === 206 && parsedEndByte !== null) {
        upstreamRes.data.on('end', () => {
          scheduleGdriveReadahead(parsedEndByte! + 1);
        });
      }

      pipeline(upstreamRes.data, res, (pipeErr) => {
        cleanup();
        if (pipeErr && !res.headersSent) {
          if (isBlobMode) res.status(502).end();
          else res.redirect(302, fallbackDirectUrl);
        }
      });
    } catch (err: any) {
      gdriveTargetCache.delete(fileId);
      if (!res.headersSent) {
        if (!isBlobMode && req.query.format !== 'json') {
          return res.redirect(302, fallbackDirectUrl);
        }
        res.status(502).json({
          error: err?.message || 'Google Drive direct stream proxy failed',
          fallbackUrl: fallbackDirectUrl,
        });
      }
    }
  }

  function normalizeVideoContentType(rawCt: string, targetUrl: string, magicHead?: Buffer): string {
    if (magicHead && magicHead.length >= 8) {
      // Matroska / WebM EBML magic header: 1A 45 DF A3 -> serve as video/webm for universal browser decoding
      if (magicHead[0] === 0x1a && magicHead[1] === 0x45 && magicHead[2] === 0xdf && magicHead[3] === 0xa3) {
        return 'video/webm';
      }
      // ISO-BMFF MP4 box header
      if (magicHead.toString('ascii', 4, 8) === 'ftyp') {
        return 'video/mp4';
      }
    }
    const clean = String(rawCt || '').split(';')[0].trim().toLowerCase();
    if (clean === 'video/x-matroska' || clean === 'audio/x-matroska') {
      return 'video/webm';
    }
    if (
      clean &&
      clean !== 'application/octet-stream' &&
      clean !== 'binary/octet-stream' &&
      !clean.includes('text/html') &&
      !clean.includes('application/json')
    ) {
      return clean;
    }
    const pathPart = targetUrl.split('?')[0].toLowerCase();
    if (pathPart.endsWith('.mkv') || pathPart.endsWith('.webm')) return 'video/webm';
    if (pathPart.endsWith('.m3u8')) return 'application/vnd.apple.mpegurl';
    return 'video/mp4';
  }

  function isHtmlOrErrorPayload(rawCt: string, sample?: Buffer): boolean {
    const cleanCt = String(rawCt || '').toLowerCase();
    if (
      cleanCt.includes('text/html') ||
      cleanCt.includes('application/json') ||
      cleanCt.includes('text/plain')
    ) {
      return true;
    }
    if (sample && sample.length > 0) {
      const prefix = sample.subarray(0, Math.min(256, sample.length)).toString('utf8').trimStart().toLowerCase();
      if (
        prefix.startsWith('<!doctype') ||
        prefix.startsWith('<html') ||
        prefix.startsWith('{"error"') ||
        prefix.startsWith('{"message"') ||
        prefix.includes('application is loading') ||
        prefix.includes('service unavailable')
      ) {
        return true;
      }
    }
    return false;
  }

  async function proxyStreamPassThrough(targetUrl: string, req: express.Request, res: express.Response) {
    if (!targetUrl) return res.status(400).json({ error: 'Missing target URL' });
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Range, Accept, Content-Type, Origin',
        'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Content-Type, Accept-Ranges',
      });
      return res.end();
    }

    try {
      const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range.trim() : '';
      let upstreamRes: any = null;
      let lastErr: any = null;

      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          upstreamRes = await axios.get(targetUrl, {
            method: req.method === 'HEAD' ? 'HEAD' : 'GET',
            responseType: 'stream',
            timeout: 35000,
            maxRedirects: 10,
            httpAgent: streamHttpAgent,
            httpsAgent: streamHttpsAgent,
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
              Accept: '*/*',
              Connection: 'keep-alive',
              ...(rangeHeader ? { Range: rangeHeader } : {}),
            },
            validateStatus: (s) => (s >= 200 && s < 400) || s === 416,
          });
          const rawCt = String(upstreamRes.headers['content-type'] || '');
          if (isHtmlOrErrorPayload(rawCt)) {
            upstreamRes.data?.destroy?.();
            throw new Error(`Upstream returned non-media content-type: ${rawCt}`);
          }
          break;
        } catch (err: any) {
          lastErr = err;
          if (attempt < 3) {
            await new Promise((r) => setTimeout(r, 800 * attempt));
          }
        }
      }

      if (!upstreamRes) {
        throw lastErr || new Error('Proxy stream upstream unreachable');
      }

      const upstreamCt = normalizeVideoContentType(String(upstreamRes.headers['content-type'] || ''), targetUrl);
      const responseHeaders: Record<string, string> = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Content-Type, Accept-Ranges',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-transform, public, max-age=3600',
        'Content-Type': upstreamCt,
      };
      if (upstreamRes.headers['content-range']) {
        responseHeaders['Content-Range'] = String(upstreamRes.headers['content-range']);
      }
      if (upstreamRes.headers['content-length']) {
        responseHeaders['Content-Length'] = String(upstreamRes.headers['content-length']);
      }

      const statusOut = upstreamRes.status === 206 ? 206 : upstreamRes.status === 416 ? 416 : 200;
      res.writeHead(statusOut, responseHeaders);
      if (req.method === 'HEAD' || statusOut === 416) {
        upstreamRes.data?.destroy?.();
        return res.end();
      }
      req.on('close', () => {
        try {
          upstreamRes.data?.destroy?.();
        } catch {
          // ignore
        }
      });
      upstreamRes.data.on('error', () => {
        try {
          if (!res.writableEnded) res.end();
        } catch {
          // ignore
        }
      });
      res.on('error', () => {
        try {
          upstreamRes.data?.destroy?.();
        } catch {
          // ignore
        }
      });
      pipeline(upstreamRes.data, res, () => {
        try {
          upstreamRes.data?.destroy?.();
        } catch {
          // ignore
        }
      });
    } catch (err: any) {
      if (!res.headersSent) {
        res.status(502).json({ error: err?.message || 'Proxy stream failed' });
      }
    }
  }

  app.get('/api/stream/gdrive/resolve', async (req, res) => {
    const fileId = typeof req.query.id === 'string' ? req.query.id : '';
    const directUrl = fileId ? `https://docs.google.com/uc?export=download&id=${encodeURIComponent(fileId)}&confirm=t` : '';
    return res.json({
      ok: true,
      streamType: 'mp4',
      fileId,
      targetUrl: directUrl,
      directDownloadUrl: directUrl,
    });
  });

  app.all('/api/stream/gdrive', async (req, res) => {
    const fileId = typeof req.query.id === 'string' ? req.query.id : '';
    const directUrl = fileId ? `https://docs.google.com/uc?export=download&id=${encodeURIComponent(fileId)}&confirm=t` : '';
    return proxyStreamPassThrough(directUrl, req, res);
  });

  app.all('/api/stream/blob-proxy', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const fileId = typeof req.query.id === 'string' ? req.query.id.trim() : '';
    const targetUrl = fileId ? `https://docs.google.com/uc?export=download&id=${encodeURIComponent(fileId)}&confirm=t` : rawUrl;
    return proxyStreamPassThrough(targetUrl, req, res);
  });

  app.get('/api/stream/extract/resolve', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    return res.json({
      ok: true,
      streamType: 'mp4',
      proxyUrl: rawUrl ? `/api/stream/extract?url=${encodeURIComponent(rawUrl)}` : '',
    });
  });

  app.all('/api/stream/extract', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    return proxyStreamPassThrough(rawUrl, req, res);
  });

  // ============================================================================
  // RENDER / TELEGRAM BOT DIRECT STREAM ACCELERATOR & AUTO-WAKE PROXY
  // Features:
  // 1. Active Render origin auto-wake pinger (polls through 502/503/HTML cold-starts up to ~48s)
  // 2. RAM-cached 2 MB head + 2-4 MB tail (MP4 moov atom & MKV Cues seek table) + 2 MB aligned LRU blocks
  // 3. Background 6 MB read-ahead prefetcher so .mkv / .mp4 streams never stall mid-playback
  // 4. Instant ffprobe header check + transparent fragmented-MP4 remux (?remux=1) for AC3/EAC3/HEVC MKVs
  // ============================================================================
  interface RenderStreamCacheEntry {
    url: string;
    namespace: string;
    totalSize: number;
    contentType: string;
    isMatroska: boolean;
    needsRemux: boolean;
    videoCodec: string;
    audioCodec: string;
    headBuffer: Buffer;
    tailStart: number;
    tailBuffer: Buffer;
    supportsRange: boolean;
    updatedAt: number;
  }

  const RENDER_HEAD_CACHE_BYTES = 512 * 1024; // 512 KB fast opening probe (EBML/Tracks/ftyp/mdat)
  const RENDER_DEFAULT_TAIL_BYTES = 1024 * 1024; // 1 MB EOF tail (MP4 moov & MKV Cues)
  const RENDER_MAX_TAIL_BYTES = 3 * 1024 * 1024;
  const RENDER_CHUNK_WINDOW_BYTES = 2 * 1024 * 1024; // 2 MB window (matches 2 MB aligned LRU blocks)
  const renderStreamCache = new Map<string, RenderStreamCacheEntry>();
  const renderWarmupInFlight = new Map<string, Promise<RenderStreamCacheEntry | null>>();
  const renderOriginLastAwake = new Map<string, number>();
  const renderOriginHealthInfo = new Map<string, { status: string; workersOnline?: number; checkedAt: number }>();
  const renderOriginWakePromises = new Map<string, Promise<boolean>>();
  const activeRenderForegroundTransfers = new Map<string, number>();
  const knownRenderStreamUrls = new Set<string>(['https://movies-storag.onrender.com/']);
  const renderStreamHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 32, keepAliveMsecs: 30000 });
  const renderStreamHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 32, keepAliveMsecs: 30000 });

  function buildRenderNamespace(targetUrl: string): string {
    return `render:${crypto.createHash('sha1').update(targetUrl).digest('hex').slice(0, 16)}`;
  }

  function extractOriginRoot(targetUrl: string): string {
    try {
      return new URL(targetUrl).origin;
    } catch {
      return '';
    }
  }

  async function wakeRenderOrigin(targetUrl: string, maxAttempts = 6): Promise<boolean> {
    const origin = extractOriginRoot(targetUrl);
    if (!origin) return true;
    const lastAwake = renderOriginLastAwake.get(origin) || 0;
    if (Date.now() - lastAwake < 90 * 1000) return true;

    const existingWake = renderOriginWakePromises.get(origin);
    if (existingWake) return existingWake;

    const wakeJob = (async (): Promise<boolean> => {
      try {
        // Probe lightweight /health first, then / to wake Render dyno before Range transfer
        const pingUrls = [`${origin}/health`, `${origin}/`];
        for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
          for (const pingUrl of pingUrls) {
            try {
              const res = await axios.get(pingUrl, {
                timeout: 12000,
                maxRedirects: 5,
                httpAgent: renderStreamHttpAgent,
                httpsAgent: renderStreamHttpsAgent,
                responseType: 'text',
                validateStatus: () => true,
              });
              const rawText = typeof res.data === 'string' ? res.data : JSON.stringify(res.data || '');
              const body = rawText.toLowerCase();
              const isRenderBooting =
                res.status === 502 ||
                res.status === 503 ||
                res.status === 504 ||
                res.status === 429 ||
                body.includes('application is loading') ||
                body.includes('waking up');
              if (!isRenderBooting && res.status > 0 && res.status < 500) {
                renderOriginLastAwake.set(origin, Date.now());
                try {
                  const parsed = JSON.parse(rawText);
                  if (parsed && typeof parsed === 'object') {
                    renderOriginHealthInfo.set(origin, {
                      status: String(parsed.status || 'ok'),
                      workersOnline:
                        typeof parsed.workers_online === 'number' ? parsed.workers_online : undefined,
                      checkedAt: Date.now(),
                    });
                  }
                } catch {
                  renderOriginHealthInfo.set(origin, {
                    status: 'ok',
                    checkedAt: Date.now(),
                  });
                }
                return true;
              }
            } catch {
              // keep polling while Render spins up
            }
          }
          if (attempt < maxAttempts) {
            await new Promise((r) => setTimeout(r, Math.min(3500, 1200 + attempt * 400)));
          }
        }
        return false;
      } finally {
        renderOriginWakePromises.delete(origin);
      }
    })();

    renderOriginWakePromises.set(origin, wakeJob);
    return wakeJob;
  }

  async function inspectMediaWithFfprobeBuffer(
    sampleBuf: Buffer,
    targetUrl: string
  ): Promise<{ isMatroska: boolean; needsRemux: boolean; videoCodec: string; audioCodec: string }> {
    const isEbml =
      sampleBuf.length >= 4 &&
      sampleBuf[0] === 0x1a &&
      sampleBuf[1] === 0x45 &&
      sampleBuf[2] === 0xdf &&
      sampleBuf[3] === 0xa3;
    const isMkvUrl = /\.mkv(?:$|\?)/i.test(targetUrl);
    const isMatroska = isEbml || isMkvUrl;

    if (!isMatroska) {
      return { isMatroska: false, needsRemux: false, videoCodec: '', audioCodec: '' };
    }

    return await new Promise((resolve) => {
      let stdout = '';
      let settled = false;
      const done = (result: { isMatroska: boolean; needsRemux: boolean; videoCodec: string; audioCodec: string }) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      const timer = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        done({ isMatroska: true, needsRemux: false, videoCodec: '', audioCodec: '' });
      }, 2500);

      let proc: ReturnType<typeof spawn>;
      try {
        proc = spawn(
          'ffprobe',
          ['-v', 'quiet', '-print_format', 'json', '-show_streams', '-i', 'pipe:0'],
          { stdio: ['pipe', 'pipe', 'ignore'] }
        );
      } catch {
        clearTimeout(timer);
        done({ isMatroska: true, needsRemux: false, videoCodec: '', audioCodec: '' });
        return;
      }

      proc.stdin?.on('error', () => {
        // ffprobe often closes stdin immediately after parsing EBML/moov headers -> suppress benign EPIPE
      });
      proc.stdout?.on('error', () => {});
      proc.stderr?.on('error', () => {});
      proc.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });
      proc.on('error', () => {
        clearTimeout(timer);
        done({ isMatroska: true, needsRemux: false, videoCodec: '', audioCodec: '' });
      });
      proc.on('close', () => {
        clearTimeout(timer);
        try {
          const parsed = JSON.parse(stdout || '{}');
          const streams: any[] = Array.isArray(parsed?.streams) ? parsed.streams : [];
          const vStream = streams.find((s) => s?.codec_type === 'video');
          const aStream = streams.find((s) => s?.codec_type === 'audio');
          const vCodec = String(vStream?.codec_name || '').toLowerCase();
          const pixFmt = String(vStream?.pix_fmt || '').toLowerCase();
          const aCodec = String(aStream?.codec_name || '').toLowerCase();

          const unsupportedVideo =
            Boolean(vCodec) &&
            (!['h264', 'vp8', 'vp9', 'av1'].includes(vCodec) || pixFmt.includes('10le') || pixFmt.includes('10be'));
          const unsupportedAudio =
            Boolean(aCodec) && !['aac', 'mp3', 'opus', 'vorbis', 'flac', 'pcm_s16le', 'pcm_f32le'].includes(aCodec);

          done({
            isMatroska: true,
            needsRemux: unsupportedVideo || unsupportedAudio,
            videoCodec: vCodec,
            audioCodec: aCodec,
          });
        } catch {
          done({ isMatroska: true, needsRemux: false, videoCodec: '', audioCodec: '' });
        }
      });

      try {
        const probeSlice = sampleBuf.subarray(0, Math.min(sampleBuf.length, 192 * 1024));
        if (proc.stdin && !proc.stdin.destroyed && proc.stdin.writable) {
          proc.stdin.end(probeSlice);
        }
      } catch {
        clearTimeout(timer);
        done({ isMatroska: true, needsRemux: false, videoCodec: '', audioCodec: '' });
      }
    });
  }

  function detectMp4MoovOffsetFromHead(headBuf: Buffer, totalSize: number): number | null {
    let offset = 0;
    while (offset + 8 <= headBuf.length) {
      let boxSize = headBuf.readUInt32BE(offset);
      const boxType = headBuf.toString('ascii', offset + 4, offset + 8);
      let headerSize = 8;
      if (boxSize === 1) {
        if (offset + 16 > headBuf.length) break;
        const bigSize = Number(headBuf.readBigUInt64BE(offset + 8));
        if (!Number.isFinite(bigSize) || bigSize < 16) break;
        boxSize = bigSize;
        headerSize = 16;
      } else if (boxSize === 0) {
        boxSize = totalSize - offset;
      }
      if (boxSize < headerSize) break;
      if (boxType === 'moov') {
        return offset;
      }
      if (boxType === 'mdat') {
        const afterMdat = offset + boxSize;
        if (afterMdat > offset && afterMdat < totalSize) {
          return afterMdat;
        }
        break;
      }
      offset += boxSize;
    }
    return null;
  }

  async function fetchRenderByteRangeWithRetry(
    targetUrl: string,
    start: number,
    end: number,
    maxAttempts = 6
  ): Promise<{ buffer: Buffer; totalSize: number; contentType: string; supportsRange: boolean }> {
    let lastErr: any = null;
    const origin = extractOriginRoot(targetUrl);

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        if (attempt === 2 && origin) {
          void wakeRenderOrigin(targetUrl);
        }

        const res = await axios.get<ArrayBuffer>(targetUrl, {
          responseType: 'arraybuffer',
          timeout: attempt === 1 ? 45000 : 60000,
          maxRedirects: 8,
          httpAgent: renderStreamHttpAgent,
          httpsAgent: renderStreamHttpsAgent,
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            Accept: 'video/webm,video/mp4,video/*;q=0.9,*/*;q=0.8',
            Connection: 'keep-alive',
            Range: `bytes=${start}-${end}`,
          },
          validateStatus: (s) => s === 200 || s === 206,
        });

        const rawCt = String(res.headers['content-type'] || '');
        const buffer = Buffer.from(res.data);

        // Reject Render "Application loading" HTML splash pages or JSON errors
        if (isHtmlOrErrorPayload(rawCt, buffer) || buffer.length === 0) {
          throw new Error(`Render origin returned waking/HTML payload (${rawCt || 'empty'})`);
        }

        if (origin) {
          renderOriginLastAwake.set(origin, Date.now());
        }

        const ct = normalizeVideoContentType(rawCt, targetUrl, buffer);
        let totalSize = 0;
        const cr = String(res.headers['content-range'] || '');
        const crMatch = cr.match(/bytes\s+(\d+)-(\d+)\/(\d+|\*)/i);
        if (crMatch?.[3] && crMatch[3] !== '*') {
          totalSize = parseInt(crMatch[3], 10);
        } else if (res.status === 200 && res.headers['content-length']) {
          totalSize = parseInt(String(res.headers['content-length']), 10) || buffer.length;
        }

        const supportsRange =
          res.status === 206 || String(res.headers['accept-ranges'] || '').toLowerCase().includes('bytes');

        return { buffer, totalSize, contentType: ct, supportsRange };
      } catch (err: any) {
        lastErr = err;
        if (attempt < maxAttempts) {
          const delayMs = Math.min(4000, 900 + attempt * 550);
          await new Promise((r) => setTimeout(r, delayMs));
        }
      }
    }
    throw lastErr || new Error('Render upstream unreachable after wake-up retries');
  }

  function prefetchRenderAlignedBlock(
    targetUrl: string,
    ns: string,
    blockIdx: number,
    totalSize: number,
    contentType: string
  ) {
    const blkStart = blockIdx * STREAM_READAHEAD_BLOCK_BYTES;
    if (blkStart >= totalSize) return;
    const blkEnd = Math.min(totalSize - 1, blkStart + STREAM_READAHEAD_BLOCK_BYTES - 1);
    const inflightKey = `${ns}:blk:${blockIdx}`;
    if (getAlignedStreamBlock(ns, blockIdx) || inflightChunkPrefetches.has(inflightKey)) return;
    inflightChunkPrefetches.add(inflightKey);

    void (async () => {
      try {
        const chunkRes = await fetchRenderByteRangeWithRetry(targetUrl, blkStart, blkEnd, 3);
        if (chunkRes.buffer.length > 0 && chunkRes.buffer.length <= 4 * 1024 * 1024) {
          setAlignedStreamBlock(ns, blockIdx, chunkRes.buffer, contentType, totalSize);
        }
      } catch {
        // ignore background read-ahead errors
      } finally {
        inflightChunkPrefetches.delete(inflightKey);
      }
    })();
  }

  function scheduleRenderBlockReadahead(
    targetUrl: string,
    ns: string,
    nextByteOffset: number,
    totalSize: number,
    contentType: string
  ) {
    if (!totalSize || nextByteOffset >= totalSize) return;
    // Never fire competing background prefetches while a foreground <video> request is actively streaming
    // (critical for 1-worker Render Telegram MTProto bots so foreground chunks don't starve).
    if ((activeRenderForegroundTransfers.get(ns) || 0) > 0) return;
    const firstNextBlk = Math.floor(nextByteOffset / STREAM_READAHEAD_BLOCK_BYTES);
    prefetchRenderAlignedBlock(targetUrl, ns, firstNextBlk, totalSize, contentType);
  }

  async function warmRenderTelegramStream(rawUrl: string): Promise<RenderStreamCacheEntry | null> {
    const targetUrl = (rawUrl || '').trim();
    if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) return null;

    knownRenderStreamUrls.add(targetUrl);
    if (knownRenderStreamUrls.size > 30) {
      const oldest = knownRenderStreamUrls.values().next().value;
      if (oldest) knownRenderStreamUrls.delete(oldest);
    }

    const existing = renderStreamCache.get(targetUrl);
    if (existing && Date.now() - existing.updatedAt < 45 * 60 * 1000 && existing.headBuffer.length > 0) {
      return existing;
    }

    const inFlight = renderWarmupInFlight.get(targetUrl);
    if (inFlight) return inFlight;

    const job = (async (): Promise<RenderStreamCacheEntry | null> => {
      try {
        // Trigger lightweight origin wake ping alongside initial head Range request
        void wakeRenderOrigin(targetUrl);

        const headReqEnd = RENDER_HEAD_CACHE_BYTES - 1;
        const headRes = await fetchRenderByteRangeWithRetry(targetUrl, 0, headReqEnd, 6);
        const totalSize = headRes.totalSize || headRes.buffer.length;
        const headBuffer =
          headRes.buffer.length > RENDER_HEAD_CACHE_BYTES
            ? headRes.buffer.subarray(0, RENDER_HEAD_CACHE_BYTES)
            : headRes.buffer;

        const ns = buildRenderNamespace(targetUrl);
        const probeInfo = await inspectMediaWithFfprobeBuffer(headBuffer, targetUrl);
        const effectiveCt = normalizeVideoContentType(headRes.contentType || '', targetUrl, headBuffer);

        if (headBuffer.length > 0 && headBuffer.length >= STREAM_READAHEAD_BLOCK_BYTES) {
          cacheTransferAsAlignedBlocks(ns, 0, headBuffer, effectiveCt, totalSize);
        }

        let tailStart = Math.max(0, totalSize - RENDER_DEFAULT_TAIL_BYTES);
        let tailBuffer: Buffer = Buffer.alloc(0);

        if (totalSize <= headBuffer.length) {
          tailStart = 0;
          tailBuffer = headBuffer;
        } else if (headRes.supportsRange) {
          const detectedMoov = !probeInfo.isMatroska ? detectMp4MoovOffsetFromHead(headBuffer, totalSize) : null;
          if (
            detectedMoov !== null &&
            detectedMoov > 0 &&
            detectedMoov < totalSize &&
            totalSize - detectedMoov <= RENDER_MAX_TAIL_BYTES
          ) {
            tailStart = Math.max(0, Math.min(detectedMoov, totalSize - RENDER_DEFAULT_TAIL_BYTES));
          }
        }

        const entry: RenderStreamCacheEntry = {
          url: targetUrl,
          namespace: ns,
          totalSize,
          contentType: effectiveCt,
          isMatroska: probeInfo.isMatroska,
          needsRemux: probeInfo.needsRemux,
          videoCodec: probeInfo.videoCodec,
          audioCodec: probeInfo.audioCodec,
          headBuffer,
          tailStart,
          tailBuffer,
          supportsRange: headRes.supportsRange,
          updatedAt: Date.now(),
        };

        if (renderStreamCache.size >= 8 && !renderStreamCache.has(targetUrl)) {
          const oldestKey = renderStreamCache.keys().next().value;
          if (oldestKey) renderStreamCache.delete(oldestKey);
        }
        renderStreamCache.set(targetUrl, entry);

        // Prefetch EOF tail (MP4 moov / MKV Cues) sequentially in background without saturating 1-worker MTProto bot
        if (totalSize > headBuffer.length && headRes.supportsRange) {
          void fetchRenderByteRangeWithRetry(targetUrl, tailStart, totalSize - 1, 3)
            .then((tailRes) => {
              if (tailRes.buffer.length > 0) {
                entry.tailBuffer = tailRes.buffer;
                entry.updatedAt = Date.now();
              }
            })
            .catch(() => {})
            .finally(() => {
              if (!probeInfo.needsRemux && (activeRenderForegroundTransfers.get(ns) || 0) === 0) {
                scheduleRenderBlockReadahead(targetUrl, ns, headBuffer.length, totalSize, effectiveCt);
              }
            });
        }

        return entry;
      } catch {
        return null;
      } finally {
        renderWarmupInFlight.delete(targetUrl);
      }
    })();

    renderWarmupInFlight.set(targetUrl, job);
    return job;
  }

  app.all('/api/stream/render-ping', async (req, res) => {
    const rawTarget =
      (typeof req.query.url === 'string' ? req.query.url.trim() : '') ||
      (typeof req.body?.url === 'string' ? req.body.url.trim() : '') ||
      'https://movies-storag.onrender.com/';
    const origin = extractOriginRoot(rawTarget) || 'https://movies-storag.onrender.com';
    const wantHealthCheck = req.query.health === '1' || req.query.wait === '1';

    if (/^https?:\/\//i.test(rawTarget) && rawTarget !== `${origin}/`) {
      knownRenderStreamUrls.add(rawTarget);
    }

    const lastAwake = renderOriginLastAwake.get(origin) || 0;
    let isRecentlyAwake = Date.now() - lastAwake < 90 * 1000;

    if (wantHealthCheck && !isRecentlyAwake) {
      try {
        isRecentlyAwake = await Promise.race<boolean>([
          wakeRenderOrigin(origin, 2),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3500)),
        ]);
      } catch {
        // non-fatal
      }
    } else {
      // Fire background wake-up ping without blocking caller
      void wakeRenderOrigin(origin);
    }

    if (
      /^https?:\/\/[^/]*\.onrender\.com\/stream\//i.test(rawTarget) &&
      !renderStreamCache.has(rawTarget) &&
      !renderWarmupInFlight.has(rawTarget)
    ) {
      void warmRenderTelegramStream(rawTarget);
    }

    const healthMeta = renderOriginHealthInfo.get(origin);
    return res.json({
      ok: true,
      origin,
      awake: isRecentlyAwake,
      warming: !isRecentlyAwake,
      healthStatus: healthMeta?.status || (isRecentlyAwake ? 'ok' : 'waking'),
      workersOnline: healthMeta?.workersOnline ?? null,
    });
  });

  app.all('/api/stream/render-warmup', async (req, res) => {
    const rawUrl =
      (typeof req.query.url === 'string' ? req.query.url.trim() : '') ||
      (typeof req.body?.url === 'string' ? req.body.url.trim() : '');
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
      return res.status(400).json({ ok: false, error: 'Missing valid stream URL' });
    }

    const waitMs = Math.min(
      25000,
      Math.max(3000, parseInt(String(req.query.waitMs || '12000'), 10) || 12000)
    );

    try {
      const existing = renderStreamCache.get(rawUrl);
      if (existing && Date.now() - existing.updatedAt < 45 * 60 * 1000 && existing.headBuffer.length > 0) {
        return res.json({
          ok: true,
          awake: true,
          totalSize: existing.totalSize,
          contentType: existing.contentType,
          isMatroska: existing.isMatroska,
          needsRemux: existing.needsRemux,
          videoCodec: existing.videoCodec,
          audioCodec: existing.audioCodec,
          headCachedBytes: existing.headBuffer.length,
          tailStart: existing.tailStart,
          tailCachedBytes: existing.tailBuffer.length,
          proxyUrl: `/api/stream/render-stream?url=${encodeURIComponent(rawUrl)}`,
          remuxUrl: `/api/stream/render-stream?url=${encodeURIComponent(rawUrl)}&remux=1`,
        });
      }

      const warmPromise = warmRenderTelegramStream(rawUrl);
      const entry = await Promise.race<RenderStreamCacheEntry | null | 'pending'>([
        warmPromise,
        new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), waitMs)),
      ]);

      if (entry && entry !== 'pending') {
        return res.json({
          ok: true,
          awake: true,
          totalSize: entry.totalSize,
          contentType: entry.contentType,
          isMatroska: entry.isMatroska,
          needsRemux: entry.needsRemux,
          videoCodec: entry.videoCodec,
          audioCodec: entry.audioCodec,
          headCachedBytes: entry.headBuffer.length,
          tailStart: entry.tailStart,
          tailCachedBytes: entry.tailBuffer.length,
          proxyUrl: `/api/stream/render-stream?url=${encodeURIComponent(rawUrl)}`,
          remuxUrl: `/api/stream/render-stream?url=${encodeURIComponent(rawUrl)}&remux=1`,
        });
      }

      return res.status(202).json({
        ok: true,
        awake: false,
        warming: true,
        proxyUrl: `/api/stream/render-stream?url=${encodeURIComponent(rawUrl)}`,
      });
    } catch (err: any) {
      return res.status(202).json({
        ok: true,
        awake: false,
        warming: true,
        error: err?.message || 'Warming up Render server',
        proxyUrl: `/api/stream/render-stream?url=${encodeURIComponent(rawUrl)}`,
      });
    }
  });

  // ============================================================================
  // RENDER HTML STREAM PAGE EXTRACTOR (/api/stream/render-resolve)
  // Detects whether a Render /stream/... or /watch/... URL returns an HTML player
  // page (e.g. NH DEVELOPER • HTTP 206 CLOUD STREAM) vs raw video bytes, and
  // extracts the real <video>/<source>/download stream URL cleanly so <video>
  // streams directly with zero proxy bottleneck.
  // ============================================================================
  interface RenderResolvedUrlEntry {
    streamUrl: string;
    downloadUrl: string;
    isHtml: boolean;
    contentType: string;
    updatedAt: number;
  }

  const renderResolvedUrlCache = new Map<string, RenderResolvedUrlEntry>();
  const renderResolveInFlight = new Map<string, Promise<{
    ok: boolean;
    awake: boolean;
    isHtml: boolean;
    streamUrl: string;
    downloadUrl: string;
    contentType: string;
    error?: string;
  }>>();

  function resolveRenderCandidateUrl(candidate: string, pageUrl: string): string {
    const cleaned = (candidate || '')
      .trim()
      .replace(/\\u002F/gi, '/')
      .replace(/\\u0026/gi, '&')
      .replace(/\\\//g, '/')
      .replace(/&amp;/gi, '&')
      .replace(/^["']|["']$/g, '');
    if (
      !cleaned ||
      cleaned === '#' ||
      /^(?:javascript:|data:|blob:|mailto:|about:)/i.test(cleaned)
    ) {
      return '';
    }
    try {
      const resolved = new URL(cleaned, pageUrl).toString();
      return /^https?:\/\//i.test(resolved) ? resolved : '';
    } catch {
      return '';
    }
  }

  function extractDirectVideoUrlFromRenderHtml(
    html: string,
    pageUrl: string,
    preferDownload = false
  ): { streamUrl: string; downloadUrl: string; isBooting: boolean } {
    if (!html || typeof html !== 'string') {
      return { streamUrl: '', downloadUrl: '', isBooting: false };
    }

    const streamCandidates: string[] = [];
    const downloadCandidates: string[] = [];

    const pushStream = (raw?: string) => {
      const abs = raw ? resolveRenderCandidateUrl(raw, pageUrl) : '';
      if (abs && !streamCandidates.includes(abs)) streamCandidates.push(abs);
    };
    const pushDownload = (raw?: string) => {
      const abs = raw ? resolveRenderCandidateUrl(raw, pageUrl) : '';
      if (abs && !downloadCandidates.includes(abs)) downloadCandidates.push(abs);
    };

    // 1. <video ... src="..."> and <source ... src="..."> tags (highest priority for playback)
    for (const m of html.matchAll(/<(?:video|source)[^>]+?(?:src|data-src)\s*=\s*["']([^"']+)["']/gi)) {
      pushStream(m[1]);
    }

    // 2. Copy Stream Link button / navigator.clipboard.writeText('...')
    for (const m of html.matchAll(/clipboard\.writeText\(\s*["']([^"']+)["']\s*\)/gi)) {
      pushStream(m[1]);
    }

    // 3. Inline JS / JSON video & stream keys
    for (const m of html.matchAll(
      /(?:streamUrl|stream_url|videoUrl|video_url|playUrl|play_url|mediaUrl|fileUrl|file_url|directUrl)\s*[:=]\s*["']([^"']+)["']/gi
    )) {
      pushStream(m[1]);
    }
    for (const m of html.matchAll(/(?:downloadUrl|download_url|dlUrl|dl_url)\s*[:=]\s*["']([^"']+)["']/gi)) {
      pushDownload(m[1]);
    }

    // 4. <meta property="og:video..."> tags
    for (const m of html.matchAll(
      /<meta[^>]+(?:property|name)\s*=\s*["'](?:og:video:secure_url|og:video:url|og:video|twitter:player:stream)["'][^>]+content\s*=\s*["']([^"']+)["']/gi
    )) {
      pushStream(m[1]);
    }

    // 5. Anchor links (Fast Direct Download, btn-dl, /dl/, /stream/, .mp4/.mkv/.webm/.m3u8)
    for (const m of html.matchAll(/<a\b([^>]+)>/gi)) {
      const attrs = m[1] || '';
      const hrefMatch = attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i);
      if (!hrefMatch?.[1]) continue;
      const href = hrefMatch[1];
      const looksLikeDl = /\bdownload\b|btn-dl|\/(?:dl|download)\//i.test(attrs) || /\/(?:dl|download)\//i.test(href);
      const looksLikeMedia =
        /\/stream\/[^/]+\/[^/\s"']+/i.test(href) ||
        /\.(?:mp4|mkv|webm|m3u8|mov|m4v)(?:$|[?#&])/i.test(href);
      if (looksLikeDl) {
        pushDownload(href);
      } else if (looksLikeMedia) {
        pushStream(href);
      }
    }

    // 6. Fallback sweep for explicit https://.../stream/... or .mp4/.mkv/.m3u8 URLs inside script/HTML
    for (const m of html.matchAll(
      /(https?:\/\/[^\s"'<>\\]+(?:\/stream\/[^\s"'<>\\]+|\.(?:mp4|mkv|webm|m3u8)(?:\?[^\s"'<>\\]*)?))/gi
    )) {
      if (m[1] && !/t\.me\/htmlmovievg/i.test(m[1])) {
        pushStream(m[1]);
      }
    }
    for (const m of html.matchAll(/(https?:\/\/[^\s"'<>\\]+\/dl\/[^\s"'<>\\]+)/gi)) {
      pushDownload(m[1]);
    }

    const normalizedPage = pageUrl.split('#')[0];
    const pickNonSelf = (list: string[]): string =>
      list.find((u) => u.split('#')[0] !== normalizedPage) || list[0] || '';

    const primaryStream = pickNonSelf(streamCandidates);
    const primaryDownload = pickNonSelf(downloadCandidates);
    const bestStream = preferDownload
      ? primaryDownload || primaryStream
      : primaryStream || primaryDownload;
    const bestDownload = primaryDownload || primaryStream;

    const lowerHtml = html.toLowerCase();
    const isBooting =
      !bestStream &&
      (lowerHtml.includes('application is loading') ||
        lowerHtml.includes('service is waking') ||
        lowerHtml.includes('waking up') ||
        lowerHtml.includes('bad gateway') ||
        lowerHtml.includes('cloudflare'));

    return {
      streamUrl: bestStream,
      downloadUrl: bestDownload,
      isBooting,
    };
  }

  function hasVideoBinaryMagicBytes(buf: Buffer): boolean {
    if (!buf || buf.length < 8) return false;
    // ISO MP4/MOV ftyp box
    if (buf.length >= 8 && buf.toString('ascii', 4, 8) === 'ftyp') return true;
    // Matroska / WebM EBML header
    if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return true;
    // HLS M3U8 playlist
    const headStr = buf.subarray(0, 64).toString('utf8').trimStart();
    if (headStr.startsWith('#EXTM3U')) return true;
    return false;
  }

  app.all('/api/stream/render-resolve', async (req, res) => {
    const rawInput =
      (typeof req.query.url === 'string' ? req.query.url.trim() : '') ||
      (typeof req.body?.url === 'string' ? req.body.url.trim() : '');
    if (!rawInput) {
      return res.status(400).json({ ok: false, error: 'Missing url parameter' });
    }

    const targetUrl = /^\/?stream\/[^/]+\/[^/\s]+/i.test(rawInput)
      ? `https://movies-storag.onrender.com${rawInput.startsWith('/') ? rawInput : `/${rawInput}`}`
      : rawInput;

    if (!/^https?:\/\//i.test(targetUrl)) {
      return res.status(400).json({ ok: false, error: 'Invalid http/https URL' });
    }

    const preferDownload = req.query.mode === 'download' || req.body?.mode === 'download';
    const forceRefresh = req.query.force === '1' || req.body?.force === '1';

    if (!forceRefresh) {
      const cached = renderResolvedUrlCache.get(targetUrl);
      if (cached && Date.now() - cached.updatedAt < 20 * 60 * 1000) {
        const chosen = preferDownload
          ? cached.downloadUrl || cached.streamUrl
          : cached.streamUrl || cached.downloadUrl;
        return res.json({
          ok: true,
          awake: true,
          isHtml: cached.isHtml,
          streamUrl: chosen,
          downloadUrl: cached.downloadUrl || chosen,
          contentType: cached.contentType,
          cached: true,
        });
      }
    }

    const inflightKey = `${targetUrl}:${preferDownload ? 'dl' : 'play'}`;
    let pending = renderResolveInFlight.get(inflightKey);
    if (!pending) {
      pending = (async () => {
        const origin = extractOriginRoot(targetUrl);
        if (origin) {
          void wakeRenderOrigin(targetUrl, 2);
        }

        const reqHeaders = {
          'User-Agent':
            'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Accept: 'text/html,application/xhtml+xml,video/*;q=0.9,*/*;q=0.8',
        };

        // 1. Fast HEAD probe first so direct MP4/MKV streams return immediately with zero body bytes read
        try {
          const headRes = await axios.head(targetUrl, {
            timeout: 11000,
            maxRedirects: 8,
            httpAgent: renderStreamHttpAgent,
            httpsAgent: renderStreamHttpsAgent,
            headers: reqHeaders,
            validateStatus: () => true,
          });
          const headCt = String(headRes.headers['content-type'] || '').toLowerCase();
          const finalHeadUrl = (headRes.request?.res?.responseUrl as string) || targetUrl;
          if (headRes.status >= 200 && headRes.status < 400) {
            if (
              headCt.startsWith('video/') ||
              headCt.includes('application/octet-stream') ||
              headCt.includes('mpegurl') ||
              headCt.startsWith('audio/')
            ) {
              const entry: RenderResolvedUrlEntry = {
                streamUrl: finalHeadUrl,
                downloadUrl: finalHeadUrl,
                isHtml: false,
                contentType: headCt || 'video/mp4',
                updatedAt: Date.now(),
              };
              renderResolvedUrlCache.set(targetUrl, entry);
              return {
                ok: true,
                awake: true,
                isHtml: false,
                streamUrl: finalHeadUrl,
                downloadUrl: finalHeadUrl,
                contentType: entry.contentType,
              };
            }
          }
        } catch {
          // Fall through to streaming GET probe
        }

        // 2. Streaming GET probe: inspect response content-type immediately; destroy stream on binary video,
        //    or read up to 256 KB of HTML when upstream serves an HTML stream player page.
        try {
          const getRes = await axios.get(targetUrl, {
            responseType: 'stream',
            timeout: 15000,
            maxRedirects: 8,
            httpAgent: renderStreamHttpAgent,
            httpsAgent: renderStreamHttpsAgent,
            headers: reqHeaders,
            validateStatus: () => true,
          });

          const status = getRes.status || 0;
          const rawCt = String(getRes.headers['content-type'] || '').toLowerCase();
          const finalUrl = (getRes.request?.res?.responseUrl as string) || targetUrl;

          if (status === 502 || status === 503 || status === 504 || status === 429) {
            getRes.data?.destroy?.();
            return {
              ok: false,
              awake: false,
              isHtml: true,
              streamUrl: '',
              downloadUrl: '',
              contentType: rawCt,
              error: `Render dyno waking up (HTTP ${status})`,
            };
          }

          if (
            status >= 200 &&
            status < 400 &&
            (rawCt.startsWith('video/') ||
              rawCt.includes('application/octet-stream') ||
              rawCt.includes('mpegurl') ||
              rawCt.startsWith('audio/'))
          ) {
            getRes.data?.destroy?.();
            const entry: RenderResolvedUrlEntry = {
              streamUrl: finalUrl,
              downloadUrl: finalUrl,
              isHtml: false,
              contentType: rawCt || 'video/mp4',
              updatedAt: Date.now(),
            };
            renderResolvedUrlCache.set(targetUrl, entry);
            return {
              ok: true,
              awake: true,
              isHtml: false,
              streamUrl: finalUrl,
              downloadUrl: finalUrl,
              contentType: entry.contentType,
            };
          }

          // Read up to 256 KB to sniff binary video headers vs HTML player page
          const chunks: Buffer[] = [];
          let totalRead = 0;
          await new Promise<void>((resolve) => {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              try {
                getRes.data?.destroy?.();
              } catch {
                // ignore
              }
              resolve();
            };
            getRes.data.on('data', (chunk: Buffer) => {
              const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
              chunks.push(buf);
              totalRead += buf.length;
              // Abort right away if first bytes prove binary video
              if (chunks.length === 1 && hasVideoBinaryMagicBytes(buf) && !rawCt.includes('text/html')) {
                finish();
                return;
              }
              if (totalRead >= 256 * 1024) {
                finish();
              }
            });
            getRes.data.on('end', finish);
            getRes.data.on('error', finish);
            setTimeout(finish, 10000);
          });

          const headSample = Buffer.concat(chunks);
          if (hasVideoBinaryMagicBytes(headSample) && !headSample.subarray(0, 128).toString('utf8').toLowerCase().includes('<html')) {
            const entry: RenderResolvedUrlEntry = {
              streamUrl: finalUrl,
              downloadUrl: finalUrl,
              isHtml: false,
              contentType: rawCt || 'video/mp4',
              updatedAt: Date.now(),
            };
            renderResolvedUrlCache.set(targetUrl, entry);
            return {
              ok: true,
              awake: true,
              isHtml: false,
              streamUrl: finalUrl,
              downloadUrl: finalUrl,
              contentType: entry.contentType,
            };
          }

          const htmlText = headSample.toString('utf8');
          const extracted = extractDirectVideoUrlFromRenderHtml(htmlText, finalUrl, preferDownload);
          if (extracted.streamUrl || extracted.downloadUrl) {
            const entry: RenderResolvedUrlEntry = {
              streamUrl: extracted.streamUrl || extracted.downloadUrl,
              downloadUrl: extracted.downloadUrl || extracted.streamUrl,
              isHtml: true,
              contentType: rawCt || 'text/html',
              updatedAt: Date.now(),
            };
            renderResolvedUrlCache.set(targetUrl, entry);
            const chosen = preferDownload ? entry.downloadUrl : entry.streamUrl;
            return {
              ok: true,
              awake: true,
              isHtml: true,
              streamUrl: chosen,
              downloadUrl: entry.downloadUrl,
              contentType: entry.contentType,
            };
          }

          if (extracted.isBooting) {
            return {
              ok: false,
              awake: false,
              isHtml: true,
              streamUrl: '',
              downloadUrl: '',
              contentType: rawCt || 'text/html',
              error: 'Render server waking up',
            };
          }

          return {
            ok: false,
            awake: status >= 200 && status < 500,
            isHtml: rawCt.includes('text/html') || /<!doctype|<html/i.test(htmlText),
            streamUrl: '',
            downloadUrl: '',
            contentType: rawCt,
            error: 'No direct video stream URL found inside HTML page',
          };
        } catch (err: any) {
          return {
            ok: false,
            awake: false,
            isHtml: false,
            streamUrl: '',
            downloadUrl: '',
            contentType: '',
            error: err?.message || 'Failed to inspect stream URL',
          };
        }
      })().finally(() => {
        renderResolveInFlight.delete(inflightKey);
      });
      renderResolveInFlight.set(inflightKey, pending);
    }

    const result = await pending;
    if (!result.awake && !result.ok) {
      return res.status(202).json(result);
    }
    return res.json(result);
  });

  // Lightweight SSRF-safe poster proxy for CORS-free client dominant color extraction (cached 24h)
  const posterProxyCache = new Map<string, { buf: Buffer; contentType: string; ts: number }>();
  app.get('/api/media/poster-proxy', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
      return res.status(400).send('Invalid poster URL');
    }

    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return res.status(400).send('Malformed poster URL');
    }

    const allowedHosts =
      /(?:^|\.)(?:drive\.google\.com|googleusercontent\.com|image\.tmdb\.org|ytimg\.com|archive\.org|anilist\.co|myanimelist\.net|kitsu\.io|imgur\.com|media-amazon\.com|imdb\.com)$/i;
    if (!allowedHosts.test(parsed.hostname)) {
      return res.status(403).send('Host not permitted for poster color proxy');
    }

    const cached = posterProxyCache.get(rawUrl);
    if (cached && Date.now() - cached.ts < 15 * 60 * 1000) {
      res.setHeader('Content-Type', cached.contentType);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.send(cached.buf);
    }

    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5000);
      const upstream = await fetch(rawUrl, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; AniVoraBot/1.0)',
          Accept: 'image/webp,image/avif,image/*,*/*;q=0.8',
        },
        signal: ctrl.signal,
      }).finally(() => clearTimeout(timer));

      if (!upstream.ok) {
        return res.status(upstream.status).send('Upstream image unavailable');
      }

      const contentType = upstream.headers.get('content-type') || 'image/jpeg';
      if (!contentType.toLowerCase().startsWith('image/')) {
        return res.status(415).send('Non-image content');
      }

      const arr = await upstream.arrayBuffer();
      const buf = Buffer.from(arr);
      if (buf.byteLength === 0 || buf.byteLength > 4 * 1024 * 1024) {
        return res.status(413).send('Poster too large');
      }

      if (posterProxyCache.size >= 40) {
        const oldest = posterProxyCache.keys().next().value;
        if (oldest) posterProxyCache.delete(oldest);
      }
      posterProxyCache.set(rawUrl, { buf, contentType, ts: Date.now() });

      res.setHeader('Content-Type', contentType);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.send(buf);
    } catch {
      return res.status(502).send('Failed to fetch poster');
    }
  });

  // CORS-free streaming download proxy for Web & Mobile (supports movies-storag.onrender.com, Google Drive, MP4/MKV/WebM)
  app.all('/api/download/video', async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Range, Accept, Content-Type, Origin',
        'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Content-Type, Content-Disposition, Accept-Ranges',
      });
      return res.end();
    }

    const rawInput = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const requestedName = typeof req.query.filename === 'string' ? req.query.filename.trim() : 'AniVora_Video.mp4';
    const safeFileName = (requestedName
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 80) || 'AniVora_Video')
      .replace(/\.(mp4|mkv|webm|mov)$/i, '') + '.mp4';

    if (!rawInput || !/^https?:\/\//i.test(rawInput)) {
      return res.status(400).json({ error: 'Missing valid target URL for download' });
    }

    // Normalize Google Drive share links to direct download URLs
    let targetUrl = rawInput;
    const driveMatch =
      rawInput.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i) ||
      rawInput.match(/drive\.google\.com\/(?:open|uc)\?(?:[^#]*&)?id=([a-zA-Z0-9_-]+)/i) ||
      rawInput.match(/docs\.google\.com\/uc\?(?:[^#]*&)?id=([a-zA-Z0-9_-]+)/i) ||
      rawInput.match(/drive\.usercontent\.google\.com\/download\?(?:[^#]*&)?id=([a-zA-Z0-9_-]+)/i);
    if (driveMatch?.[1]) {
      targetUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(driveMatch[1])}&export=download&authuser=0&confirm=t`;
    }

    const browserHeaders: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
      Accept: '*/*',
      ...(typeof req.headers.range === 'string' ? { Range: req.headers.range } : {}),
    };

    const isRenderHost = /onrender\.com/i.test(targetUrl);
    const maxAttempts = isRenderHost ? 4 : 2;
    let upstreamRes: any = null;
    let lastError: any = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        upstreamRes = await axios({
          method: req.method === 'HEAD' ? 'HEAD' : 'GET',
          url: targetUrl,
          responseType: 'stream',
          maxRedirects: 10,
          timeout: attempt === 1 ? 28000 : 50000,
          validateStatus: (status) => status >= 200 && status < 400,
          headers: browserHeaders,
        });

        // If Google Drive returned a virus-scan confirmation HTML page, extract confirm/uuid token & re-request
        const ctCheck = String(upstreamRes.headers?.['content-type'] || '').toLowerCase();
        if (driveMatch?.[1] && ctCheck.includes('text/html') && req.method !== 'HEAD') {
          const htmlChunks: Buffer[] = [];
          let htmlBytes = 0;
          await new Promise<void>((resolve) => {
            upstreamRes.data.on('data', (chunk: Buffer) => {
              if (htmlBytes < 120000) {
                htmlChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
                htmlBytes += chunk.length;
              }
            });
            upstreamRes.data.on('end', resolve);
            upstreamRes.data.on('error', resolve);
          });
          const htmlText = Buffer.concat(htmlChunks).toString('utf8');
          const uuidMatch = htmlText.match(/name="uuid"\s+value="([^"]+)"/i);
          const confirmMatch = htmlText.match(/name="confirm"\s+value="([^"]+)"/i);
          if (uuidMatch?.[1] || confirmMatch?.[1]) {
            const confirmVal = encodeURIComponent(confirmMatch?.[1] || 't');
            const uuidPart = uuidMatch?.[1] ? `&uuid=${encodeURIComponent(uuidMatch[1])}` : '';
            targetUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(driveMatch[1])}&export=download&confirm=${confirmVal}${uuidPart}`;
            upstreamRes = await axios({
              method: 'GET',
              url: targetUrl,
              responseType: 'stream',
              maxRedirects: 10,
              timeout: 45000,
              validateStatus: (status) => status >= 200 && status < 400,
              headers: browserHeaders,
            });
          } else {
            return res.status(422).json({
              error: 'Google Drive file requires public sharing access to download.',
            });
          }
        }
        break;
      } catch (err: any) {
        lastError = err;
        const status = err?.response?.status || 0;
        const shouldRetry =
          attempt < maxAttempts &&
          (status === 0 || status === 502 || status === 503 || status === 504 || err?.code === 'ECONNABORTED');
        if (!shouldRetry) break;
        await new Promise((resolve) => setTimeout(resolve, 1800 * attempt));
      }
    }

    if (!upstreamRes) {
      return res.status(502).json({
        error: 'Stream server is waking up or unavailable. Tap Retry to download.',
        detail: lastError?.message || 'Upstream fetch failed',
      });
    }

    let upstreamContentType = String(upstreamRes.headers?.['content-type'] || '').toLowerCase();
    // If non-Drive upstream returned an HTML stream player page (e.g. Render NH DEVELOPER page),
    // automatically extract the direct download / <video> URL and follow it!
    if (
      !driveMatch?.[1] &&
      upstreamContentType.includes('text/html') &&
      req.method !== 'HEAD'
    ) {
      const htmlChunks: Buffer[] = [];
      let htmlBytes = 0;
      await new Promise<void>((resolve) => {
        const done = () => {
          try {
            upstreamRes.data?.destroy?.();
          } catch {
            // ignore
          }
          resolve();
        };
        upstreamRes.data.on('data', (chunk: Buffer) => {
          if (htmlBytes < 262144) {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            htmlChunks.push(buf);
            htmlBytes += buf.length;
          }
          if (htmlBytes >= 262144) done();
        });
        upstreamRes.data.on('end', done);
        upstreamRes.data.on('error', done);
        setTimeout(done, 8000);
      });

      const finalHtmlUrl = (upstreamRes.request?.res?.responseUrl as string) || targetUrl;
      const htmlText = Buffer.concat(htmlChunks).toString('utf8');
      const extracted = extractDirectVideoUrlFromRenderHtml(htmlText, finalHtmlUrl, true);
      const nextDirectDl = extracted.downloadUrl || extracted.streamUrl;
      if (nextDirectDl && nextDirectDl !== targetUrl) {
        try {
          upstreamRes = await axios({
            method: 'GET',
            url: nextDirectDl,
            responseType: 'stream',
            maxRedirects: 10,
            timeout: 50000,
            validateStatus: (status) => status >= 200 && status < 400,
            headers: browserHeaders,
          });
          upstreamContentType = String(upstreamRes.headers?.['content-type'] || '').toLowerCase();
        } catch {
          // keep upstreamContentType check below
        }
      }
    }

    // Guard against HTML login/error pages pretending to be video
    if (
      (upstreamContentType.includes('text/html') || upstreamContentType.includes('application/json')) &&
      !/video\//i.test(upstreamContentType)
    ) {
      try {
        upstreamRes.data?.destroy?.();
      } catch {
        // ignore
      }
      return res.status(422).json({
        error: 'Source returned a webpage/error instead of a direct video file.',
      });
    }

    const finalContentType =
      upstreamContentType.startsWith('video/') || upstreamContentType === 'application/octet-stream'
        ? upstreamContentType
        : 'video/mp4';

    const responseHeaders: Record<string, string> = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Content-Type, Content-Disposition, Accept-Ranges',
      'Content-Type': finalContentType,
      'Content-Disposition': `attachment; filename="${safeFileName}"`,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    };

    if (upstreamRes.headers?.['content-length']) {
      responseHeaders['Content-Length'] = String(upstreamRes.headers['content-length']);
    }
    if (upstreamRes.headers?.['content-range']) {
      responseHeaders['Content-Range'] = String(upstreamRes.headers['content-range']);
    }

    res.writeHead(upstreamRes.status || 200, responseHeaders);

    if (req.method === 'HEAD') {
      try {
        upstreamRes.data?.destroy?.();
      } catch {
        // ignore
      }
      return res.end();
    }

    const cleanupUpstream = () => {
      try {
        upstreamRes.data?.destroy?.();
      } catch {
        // ignore
      }
    };

    req.on('close', cleanupUpstream);
    res.on('error', cleanupUpstream);

    pipeline(upstreamRes.data, res, () => {
      cleanupUpstream();
    });
  });

  app.all('/api/stream/render-stream', async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Range, Accept, Content-Type, Origin',
        'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Content-Type, Accept-Ranges',
      });
      return res.end();
    }

    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
      return res.status(400).json({ error: 'Missing valid target URL' });
    }

    knownRenderStreamUrls.add(rawUrl);

    const commonHeaders: Record<string, string> = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Content-Type, Accept-Ranges',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-transform, public, max-age=3600',
    };

    try {
      let entry = renderStreamCache.get(rawUrl) || null;
      if (!entry) {
        entry = await warmRenderTelegramStream(rawUrl);
      }

      // Live fragmented-MP4 remux mode (?remux=1) for MKVs using AC3/EAC3/DTS audio or HEVC/10-bit video
      if (req.query.remux === '1' && req.query.raw !== '1') {
        const localPort = req.socket?.localPort || Number(process.env.PORT) || 3000;
        const localSourceUrl = `http://127.0.0.1:${localPort}/api/stream/render-stream?url=${encodeURIComponent(rawUrl)}&raw=1&full=1`;
        const startSec = Number(req.query.start || 0);
        const canCopyVideo =
          entry?.videoCodec && ['h264'].includes(entry.videoCodec) && entry.isMatroska;

        const ffArgs: string[] = ['-hide_banner', '-loglevel', 'error'];
        if (Number.isFinite(startSec) && startSec > 0.5) {
          ffArgs.push('-ss', String(startSec));
        }
        ffArgs.push(
          '-reconnect',
          '1',
          '-reconnect_streamed',
          '1',
          '-reconnect_delay_max',
          '4',
          '-i',
          localSourceUrl,
          '-map',
          '0:v:0?',
          '-map',
          '0:a:0?',
          '-c:v',
          canCopyVideo ? 'copy' : 'libx264'
        );
        if (!canCopyVideo) {
          ffArgs.push('-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p');
        }
        ffArgs.push(
          '-c:a',
          'aac',
          '-b:a',
          '192k',
          '-ac',
          '2',
          '-movflags',
          'frag_keyframe+empty_moov+default_base_moof',
          '-f',
          'mp4',
          'pipe:1'
        );

        res.writeHead(200, {
          'Access-Control-Allow-Origin': '*',
          'Content-Type': 'video/mp4',
          'Cache-Control': 'no-cache',
        });

        if (req.method === 'HEAD') {
          return res.end();
        }

        const ffProc = spawn('ffmpeg', ffArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
        let clientClosed = false;
        const cleanupFfmpeg = () => {
          if (clientClosed) return;
          clientClosed = true;
          try {
            ffProc.kill('SIGKILL');
          } catch {
            // ignore
          }
        };
        ffProc.stdout?.on('error', cleanupFfmpeg);
        ffProc.stderr?.on('error', () => {});
        ffProc.stderr?.resume();
        req.on('close', cleanupFfmpeg);
        res.on('close', cleanupFfmpeg);
        res.on('error', cleanupFfmpeg);
        ffProc.on('error', () => {
          cleanupFfmpeg();
          if (!res.headersSent) res.status(502).end();
        });
        pipeline(ffProc.stdout, res, () => {
          cleanupFfmpeg();
        });
        return;
      }

      const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range.trim() : '';

      if (entry && entry.totalSize > 0) {
        const total = entry.totalSize;
        const ct = normalizeVideoContentType(entry.contentType || '', rawUrl, entry.headBuffer);
        const ns = entry.namespace || buildRenderNamespace(rawUrl);

        if (req.method === 'HEAD' && !rangeHeader) {
          res.writeHead(200, {
            ...commonHeaders,
            'Content-Type': ct,
            'Content-Length': String(total),
          });
          return res.end();
        }

        const maxBurst = req.query.full === '1' ? undefined : RENDER_CHUNK_WINDOW_BYTES;
        let start = 0;
        let end = total - 1;
        let hasExplicitRange = Boolean(rangeHeader);

        if (rangeHeader) {
          const parsedRange = parseHttpRangeHeader(rangeHeader, total, maxBurst);
          if (!parsedRange) {
            res.writeHead(416, {
              ...commonHeaders,
              'Content-Range': `bytes */${total}`,
            });
            return res.end();
          }
          start = parsedRange.start;
          end = parsedRange.end;
        } else if (req.query.full !== '1' && total > RENDER_CHUNK_WINDOW_BYTES) {
          end = RENDER_CHUNK_WINDOW_BYTES - 1;
        }

        // 1. Instant RAM hit for opening bytes (only for browser partial/Range requests, NEVER truncate &full=1!)
        if (req.query.full !== '1' && start < entry.headBuffer.length) {
          const sliceEnd = Math.min(end, entry.headBuffer.length - 1);
          const chunk = entry.headBuffer.subarray(start, sliceEnd + 1);
          if (hasExplicitRange || sliceEnd < total - 1) {
            res.writeHead(206, {
              ...commonHeaders,
              'Content-Type': ct,
              'Content-Range': `bytes ${start}-${sliceEnd}/${total}`,
              'Content-Length': String(chunk.length),
            });
          } else {
            res.writeHead(200, {
              ...commonHeaders,
              'Content-Type': ct,
              'Content-Length': String(total),
            });
          }
          if (req.method === 'HEAD') return res.end();
          res.end(chunk);
          return;
        }

        // 2. Instant RAM hit for EOF tail (MP4 moov atom & MKV Cues index)
        if (
          entry.tailBuffer.length > 0 &&
          start >= entry.tailStart &&
          start < entry.tailStart + entry.tailBuffer.length
        ) {
          const relStart = start - entry.tailStart;
          const tailMaxEnd = entry.tailStart + entry.tailBuffer.length - 1;
          const sliceEnd = Math.min(end, tailMaxEnd);
          const relEnd = sliceEnd - entry.tailStart;
          const chunk = entry.tailBuffer.subarray(relStart, relEnd + 1);
          res.writeHead(206, {
            ...commonHeaders,
            'Content-Type': ct,
            'Content-Range': `bytes ${start}-${sliceEnd}/${total}`,
            'Content-Length': String(chunk.length),
          });
          return req.method === 'HEAD' ? res.end() : res.end(chunk);
        }

        // 3. Instant RAM hit from 2 MB aligned LRU streamChunkCache (populated by read-ahead!)
        const alignedHit = readFromAlignedCache(ns, start, end, total);
        if (alignedHit) {
          res.writeHead(206, {
            ...commonHeaders,
            'Content-Type': ct,
            'Content-Range': `bytes ${alignedHit.servedStart}-${alignedHit.servedEnd}/${total}`,
            'Content-Length': String(alignedHit.buffer.length),
          });
          if (req.method === 'HEAD') return res.end();
          res.end(alignedHit.buffer);
          if (alignedHit.servedEnd + 1 < total && entry.supportsRange) {
            scheduleRenderBlockReadahead(rawUrl, ns, alignedHit.servedEnd + 1, total, ct);
          }
          return;
        }

        // 4. Mid-stream playback / seek: forward bounded Range request & populate aligned LRU cache
        const cappedEnd = Math.min(total - 1, Math.max(start, end));
        let upstreamRes: any = null;
        let lastErr: any = null;
        let fgCountIncremented = false;
        const releaseForegroundSlot = () => {
          if (!fgCountIncremented) return;
          fgCountIncremented = false;
          const curCount = activeRenderForegroundTransfers.get(ns) || 0;
          if (curCount <= 1) activeRenderForegroundTransfers.delete(ns);
          else activeRenderForegroundTransfers.set(ns, curCount - 1);
        };
        activeRenderForegroundTransfers.set(ns, (activeRenderForegroundTransfers.get(ns) || 0) + 1);
        fgCountIncremented = true;

        try {
          for (let attempt = 1; attempt <= 5; attempt += 1) {
            try {
              if (attempt === 2) {
                void wakeRenderOrigin(rawUrl);
              }
              upstreamRes = await axios.get(rawUrl, {
                method: req.method === 'HEAD' ? 'HEAD' : 'GET',
                responseType: 'stream',
                timeout: 90000,
                maxRedirects: 8,
                httpAgent: renderStreamHttpAgent,
                httpsAgent: renderStreamHttpsAgent,
                headers: {
                  'User-Agent':
                    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
                  Accept: 'video/webm,video/mp4,video/*;q=0.9,*/*;q=0.8',
                  Connection: 'keep-alive',
                  Range: `bytes=${start}-${cappedEnd}`,
                },
                validateStatus: (s) => s === 200 || s === 206,
              });
              const rawCt = String(upstreamRes.headers['content-type'] || '');
              if (isHtmlOrErrorPayload(rawCt)) {
                upstreamRes.data?.destroy?.();
                throw new Error(`Render returned waking HTML page (${rawCt})`);
              }
              break;
            } catch (err: any) {
              lastErr = err;
              if (attempt < 5) {
                await new Promise((r) => setTimeout(r, 700 * attempt));
              }
            }
          }
        } catch (err) {
          releaseForegroundSlot();
          throw err;
        }

        if (!upstreamRes) {
          releaseForegroundSlot();
          throw lastErr || new Error('Render stream upstream failed');
        }

        // Handle upstream ignoring Range (HTTP 200 full body when start > 0) without corrupting offsets
        if (upstreamRes.status === 200 && start > 0) {
          if (req.method === 'HEAD') {
            upstreamRes.data?.destroy?.();
            releaseForegroundSlot();
            res.writeHead(200, {
              ...commonHeaders,
              'Content-Type': ct,
              'Content-Length': String(total),
            });
            return res.end();
          }

          if (start <= 4 * 1024 * 1024) {
            let skipped = 0;
            let sentRemaining = cappedEnd - start + 1;
            const outHeaders: Record<string, string> = {
              ...commonHeaders,
              'Content-Type': ct,
              'Content-Range': `bytes ${start}-${cappedEnd}/${total}`,
              'Content-Length': String(sentRemaining),
            };
            res.writeHead(206, outHeaders);
            const skipAndLimit = new Transform({
              highWaterMark: 256 * 1024,
              transform(chunk: Buffer, _enc, cb) {
                let slice = chunk;
                if (skipped < start) {
                  const needSkip = start - skipped;
                  if (slice.length <= needSkip) {
                    skipped += slice.length;
                    return cb();
                  }
                  slice = slice.subarray(needSkip);
                  skipped += needSkip;
                }
                if (sentRemaining <= 0) {
                  upstreamRes.data?.destroy?.();
                  return cb();
                }
                if (slice.length > sentRemaining) {
                  slice = slice.subarray(0, sentRemaining);
                }
                sentRemaining -= slice.length;
                cb(null, slice);
                if (sentRemaining <= 0) {
                  upstreamRes.data?.destroy?.();
                }
              },
            });
            req.on('close', () => {
              releaseForegroundSlot();
              upstreamRes.data?.destroy?.();
              skipAndLimit.destroy();
            });
            pipeline(upstreamRes.data, skipAndLimit, res, () => {
              releaseForegroundSlot();
              try {
                upstreamRes.data?.destroy?.();
                skipAndLimit.destroy();
              } catch {
                // ignore
              }
            });
            return;
          }

          // Large seek when upstream refused Range -> return 200 from byte 0 cleanly
          res.writeHead(200, {
            ...commonHeaders,
            'Content-Type': ct,
            ...(upstreamRes.headers['content-length']
              ? { 'Content-Length': String(upstreamRes.headers['content-length']) }
              : {}),
          });
          req.on('close', () => {
            releaseForegroundSlot();
            upstreamRes.data?.destroy?.();
          });
          pipeline(upstreamRes.data, res, () => {
            releaseForegroundSlot();
            try {
              upstreamRes.data?.destroy?.();
            } catch {
              // ignore
            }
          });
          return;
        }

        const outHeaders: Record<string, string> = {
          ...commonHeaders,
          'Content-Type': ct,
        };

        let responseStart = start;
        let responseEnd = cappedEnd;
        let isPartial = upstreamRes.status === 206;

        if (isPartial && upstreamRes.headers['content-range']) {
          const crRaw = String(upstreamRes.headers['content-range']);
          outHeaders['Content-Range'] = crRaw;
          const m = crRaw.match(/bytes\s+(\d+)-(\d+)\//i);
          if (m?.[1] && m?.[2]) {
            responseStart = parseInt(m[1], 10);
            responseEnd = parseInt(m[2], 10);
          }
        } else if (isPartial) {
          outHeaders['Content-Range'] = `bytes ${start}-${cappedEnd}/${total}`;
        }

        const expectedLen = responseEnd - responseStart + 1;
        if (upstreamRes.headers['content-length']) {
          outHeaders['Content-Length'] = String(upstreamRes.headers['content-length']);
        } else if (isPartial && expectedLen > 0) {
          outHeaders['Content-Length'] = String(expectedLen);
        }

        res.writeHead(isPartial ? 206 : 200, outHeaders);
        if (req.method === 'HEAD') {
          upstreamRes.data?.destroy?.();
          releaseForegroundSlot();
          return res.end();
        }

        const shouldCapture = expectedLen > 0 && expectedLen <= RENDER_CHUNK_WINDOW_BYTES;
        const capturedChunks: Buffer[] = [];
        let capturedBytes = 0;
        let clientAborted = false;

        req.on('close', () => {
          clientAborted = true;
          releaseForegroundSlot();
          try {
            upstreamRes.data?.destroy?.();
          } catch {
            // ignore
          }
        });

        upstreamRes.data.on('data', (chunk: Buffer) => {
          if (shouldCapture && !clientAborted && capturedBytes + chunk.length <= RENDER_CHUNK_WINDOW_BYTES) {
            capturedChunks.push(chunk);
            capturedBytes += chunk.length;
          }
        });

        upstreamRes.data.on('end', () => {
          releaseForegroundSlot();
          if (!clientAborted && shouldCapture && capturedChunks.length > 0) {
            const fullBuf = Buffer.concat(capturedChunks);
            cacheTransferAsAlignedBlocks(ns, responseStart, fullBuf, ct, total);
          }
          if (!clientAborted && entry && entry.supportsRange && responseEnd + 1 < total) {
            scheduleRenderBlockReadahead(rawUrl, ns, responseEnd + 1, total, ct);
          }
        });

        pipeline(upstreamRes.data, res, () => {
          clientAborted = true;
          releaseForegroundSlot();
          try {
            upstreamRes.data?.destroy?.();
          } catch {
            // ignore
          }
        });
        return;
      }

      // Fallback direct passthrough if cache entry wasn't built
      return proxyStreamPassThrough(rawUrl, req, res);
    } catch (err: any) {
      if (!res.headersSent) {
        res.status(502).json({ error: err?.message || 'Render stream proxy failed' });
      }
    }
  });

  // Pre-warm primary Render storage origin on server startup & keep Render instance awake
  const DEFAULT_RENDER_WARM_ORIGINS = ['https://movies-storag.onrender.com/'];
  setTimeout(() => {
    for (const originUrl of DEFAULT_RENDER_WARM_ORIGINS) {
      void wakeRenderOrigin(originUrl);
    }
  }, 300);
  setInterval(() => {
    const pingedOrigins = new Set<string>();
    const allUrls = new Set<string>([
      ...DEFAULT_RENDER_WARM_ORIGINS,
      ...renderStreamCache.keys(),
      ...knownRenderStreamUrls,
    ]);
    for (const streamUrl of allUrls) {
      const origin = extractOriginRoot(streamUrl);
      if (origin && !pingedOrigins.has(origin)) {
        pingedOrigins.add(origin);
        axios
          .get(`${origin}/`, {
            timeout: 15000,
            httpAgent: renderStreamHttpAgent,
            httpsAgent: renderStreamHttpsAgent,
            validateStatus: () => true,
          })
          .catch(() => {});
      }
      if (/\/stream\//i.test(streamUrl)) {
        axios
          .get(streamUrl, {
            timeout: 15000,
            httpAgent: renderStreamHttpAgent,
            httpsAgent: renderStreamHttpsAgent,
            headers: { Range: 'bytes=0-63' },
            validateStatus: () => true,
          })
          .catch(() => {});
      }
    }
  }, 2.5 * 60 * 1000);

  // ============================================================================
  // LATE NIGHT NATIVE STREAM RESOLVER & HLS/MP4 RANGE PROXY
  // Extracts raw .m3u8 / .mp4 streams from web video links so LateNightVideoPlayer
  // plays 100% natively in-app with zero third-party logos, ads, or redirects.
  // ============================================================================
  const lnHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 64 });
  const lnHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 64 });
  const lnResolvedCache = new Map<string, { payload: any; expiresAt: number }>();

  const isSafeLateNightRemoteUrl = (raw?: string): boolean => {
    if (!raw || typeof raw !== 'string') return false;
    try {
      const u = new URL(raw.trim());
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
      const host = u.hostname.toLowerCase();
      if (
        host === 'localhost' ||
        host === '::1' ||
        host === '[::1]' ||
        host.endsWith('.local') ||
        host === 'metadata.google.internal' ||
        /^127\./.test(host) ||
        /^10\./.test(host) ||
        /^0\./.test(host) ||
        /^169\.254\./.test(host) ||
        /^192\.168\./.test(host) ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
      ) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  };

  const unescapeExtractedUrl = (raw: string, baseUrl: string): string => {
    let cleaned = String(raw || '')
      .trim()
      .replace(/\\u002F/gi, '/')
      .replace(/\\u0026/gi, '&')
      .replace(/\\\//g, '/')
      .replace(/&amp;/gi, '&')
      .replace(/^["']|["']$/g, '');
    if (!cleaned || cleaned.startsWith('data:') || cleaned.startsWith('blob:')) return '';
    if (cleaned.startsWith('//')) cleaned = `https:${cleaned}`;
    try {
      const abs = new URL(cleaned, baseUrl).toString();
      return isSafeLateNightRemoteUrl(abs) ? abs : '';
    } catch {
      return '';
    }
  };

  const buildLateNightProxyUrl = (mediaUrl: string, refererUrl?: string): string => {
    const qs = new URLSearchParams({ url: mediaUrl });
    if (refererUrl && isSafeLateNightRemoteUrl(refererUrl)) {
      qs.set('ref', refererUrl);
    }
    return `/api/stream/late-night/proxy?${qs.toString()}`;
  };

  const extractStreamsFromHtmlPage = (
    html: string,
    pageUrl: string
  ): {
    hlsUrl?: string;
    mp4Sources: Array<{ label: string; url: string }>;
    nestedIframeUrl?: string;
  } => {
    const mp4Map = new Map<string, string>();
    let hlsUrl = '';

    const addMp4 = (label: string, candidate?: string) => {
      if (!candidate) return;
      const abs = unescapeExtractedUrl(candidate, pageUrl);
      if (!abs) return;
      if (!mp4Map.has(label)) mp4Map.set(label, abs);
    };

    const setHls = (candidate?: string) => {
      if (!candidate || hlsUrl) return;
      const abs = unescapeExtractedUrl(candidate, pageUrl);
      if (abs) hlsUrl = abs;
    };

    // 1. xHamster window.initials JSON
    try {
      const initialsMatch =
        html.match(/window\.initials\s*=\s*(\{[\s\S]*?\})\s*;\s*<\/script>/i) ||
        html.match(/window\.initials\s*=\s*(\{[\s\S]*?\});/i);
      if (initialsMatch?.[1]) {
        const initials = JSON.parse(initialsMatch[1]);
        const sources =
          initials?.xplayerSettings?.sources ||
          initials?.videoModel?.sources ||
          initials?.videoEntity?.sources ||
          null;

        if (sources) {
          const hlsObj = sources.hls || sources.HLS;
          if (typeof hlsObj === 'string') {
            setHls(hlsObj);
          } else if (hlsObj && typeof hlsObj === 'object') {
            setHls(hlsObj.h264?.url || hlsObj.all?.url || hlsObj.av1?.url || hlsObj.url);
            Object.values(hlsObj).forEach((v: any) => {
              if (typeof v === 'string' && v.includes('.m3u8')) setHls(v);
              else if (v && typeof v === 'object' && typeof v.url === 'string') setHls(v.url);
            });
          }

          const stdMp4 = sources.standard?.mp4 || sources.mp4 || sources.standard?.h264;
          if (Array.isArray(stdMp4)) {
            stdMp4.forEach((item: any) => {
              if (item?.url) addMp4(String(item.quality || item.label || 'HD'), String(item.url));
            });
          } else if (stdMp4 && typeof stdMp4 === 'object') {
            Object.entries(stdMp4).forEach(([qKey, qVal]) => {
              if (typeof qVal === 'string') addMp4(qKey, qVal);
              else if (qVal && typeof qVal === 'object' && typeof (qVal as any).url === 'string') {
                addMp4(qKey, (qVal as any).url);
              }
            });
          }
        }
      }
    } catch {
      // fall through to regex extractors
    }

    // 2. XVideos / XNXX html5player helpers
    const xvHls = html.match(/setVideoHLS\(\s*['"]([^'"]+)['"]\s*\)/i);
    if (xvHls?.[1]) setHls(xvHls[1]);
    const xvHigh = html.match(/setVideoUrlHigh\(\s*['"]([^'"]+)['"]\s*\)/i);
    if (xvHigh?.[1]) addMp4('720p HD', xvHigh[1]);
    const xvLow = html.match(/setVideoUrlLow\(\s*['"]([^'"]+)['"]\s*\)/i);
    if (xvLow?.[1]) addMp4('360p', xvLow[1]);

    // 3. Pornhub mediaDefinitions JSON
    const phDefsMatch = html.match(/"mediaDefinitions"\s*:\s*(\[[\s\S]*?\])\s*,/i);
    if (phDefsMatch?.[1]) {
      try {
        const defs = JSON.parse(phDefsMatch[1]);
        if (Array.isArray(defs)) {
          for (const d of defs) {
            if (!d?.videoUrl) continue;
            const fmt = String(d.format || '').toLowerCase();
            if (fmt === 'hls' || String(d.videoUrl).includes('.m3u8')) setHls(String(d.videoUrl));
            else addMp4(String(d.quality ? `${d.quality}p` : 'HD'), String(d.videoUrl));
          }
        }
      } catch {
        // ignore JSON parse issues
      }
    }

    // 4. Meta og:video & HTML5 <video>/<source> tags
    const metaTags = html.matchAll(
      /<meta[^>]+(?:property|name)=["'](?:og:video:secure_url|og:video:url|og:video|twitter:player:stream)["'][^>]+content=["']([^"']+)["']/gi
    );
    for (const m of metaTags) {
      if (m?.[1]) {
        const u = m[1];
        if (u.toLowerCase().includes('.m3u8')) setHls(u);
        else if (/\.(?:mp4|webm|m4v)(\?|$)/i.test(u)) addMp4('HD', u);
      }
    }

    const sourceTags = html.matchAll(/<(?:video|source)[^>]+src=["']([^"']+)["']/gi);
    for (const m of sourceTags) {
      if (m?.[1]) {
        const u = m[1];
        if (u.toLowerCase().includes('.m3u8')) setHls(u);
        else addMp4('Direct', u);
      }
    }

    // 5. Generic JS/JSON escaped & unescaped .m3u8 and .mp4 URL sweep
    const rawM3u8Matches = html.matchAll(/(https?(?::\/\/|:\\\/\\\/)[^\s"'<>\\]+\.m3u8[^\s"'<>]*)/gi);
    for (const m of rawM3u8Matches) {
      if (m?.[1]) {
        setHls(m[1]);
        if (hlsUrl) break;
      }
    }

    const rawMp4Matches = html.matchAll(/(https?(?::\/\/|:\\\/\\\/)[^\s"'<>\\]+\.mp4[^\s"'<>]*)/gi);
    for (const m of rawMp4Matches) {
      const candidate = m?.[1];
      if (!candidate) continue;
      if (/(?:preview|thumb|sprite|trailer|teaser|_t\.mp4)/i.test(candidate)) continue;
      const qMatch = candidate.match(/(\d{3,4}p)/i);
      addMp4(qMatch ? qMatch[1] : `Stream ${mp4Map.size + 1}`, candidate);
      if (mp4Map.size >= 5) break;
    }

    // 6. Nested iframe candidate if no direct streams found
    let nestedIframeUrl: string | undefined;
    if (!hlsUrl && mp4Map.size === 0) {
      const iframeMatch = html.match(/<iframe[^>]+src=["']([^"']+)["']/i);
      if (iframeMatch?.[1]) {
        const abs = unescapeExtractedUrl(iframeMatch[1], pageUrl);
        if (abs && abs !== pageUrl) nestedIframeUrl = abs;
      }
    }

    const qualityRank = (label: string): number => {
      const n = parseInt(label.replace(/\D/g, ''), 10);
      return Number.isFinite(n) && n > 0 ? n : 500;
    };

    const mp4Sources = Array.from(mp4Map.entries())
      .map(([label, url]) => ({ label, url }))
      .sort((a, b) => qualityRank(b.label) - qualityRank(a.label));

    return { hlsUrl: hlsUrl || undefined, mp4Sources, nestedIframeUrl };
  };

  app.get('/api/stream/late-night/resolve', async (req, res) => {
    let rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const forceRefresh = req.query.force === '1';

    if (/<iframe[\s>]/i.test(rawUrl)) {
      const srcMatch = rawUrl.match(/\bsrc\s*=\s*["']([^"']+)["']/i);
      if (srcMatch?.[1]) rawUrl = srcMatch[1].trim();
    }

    if (!isSafeLateNightRemoteUrl(rawUrl)) {
      return res.status(400).json({ ok: false, error: 'Invalid or blocked stream URL.' });
    }

    if (!forceRefresh) {
      const cached = lnResolvedCache.get(rawUrl);
      if (cached && cached.expiresAt > Date.now()) {
        return res.json(cached.payload);
      }
    }

    const browserHeaders = (referer: string) => ({
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
      Referer: referer,
    });

    try {
      // Quick HEAD probe in case the URL is already a direct MP4/HLS binary stream
      try {
        const headRes = await axios.head(rawUrl, {
          timeout: 3500,
          maxRedirects: 5,
          httpAgent: lnHttpAgent,
          httpsAgent: lnHttpsAgent,
          headers: browserHeaders(new URL(rawUrl).origin + '/'),
          validateStatus: (s) => s >= 200 && s < 400,
        });
        const ct = String(headRes.headers['content-type'] || '').toLowerCase();
        const finalHeadUrl = (headRes.request?.res?.responseUrl as string) || rawUrl;
        if (
          ct.startsWith('video/') ||
          ct.includes('mpegurl') ||
          /\.(?:mp4|m3u8|webm|mkv|mov)(\?|$)/i.test(finalHeadUrl)
        ) {
          const isHls = ct.includes('mpegurl') || finalHeadUrl.toLowerCase().includes('.m3u8');
          const payload = {
            ok: true,
            streamType: isHls ? 'hls' : 'mp4',
            directUrl: finalHeadUrl,
            proxyUrl: buildLateNightProxyUrl(finalHeadUrl, rawUrl),
            qualities: [
              {
                label: isHls ? 'Auto' : 'HD',
                url: finalHeadUrl,
                proxyUrl: buildLateNightProxyUrl(finalHeadUrl, rawUrl),
              },
            ],
          };
          lnResolvedCache.set(rawUrl, { payload, expiresAt: Date.now() + 8 * 60_000 });
          return res.json(payload);
        }
      } catch {
        // Proceed to HTML extraction
      }

      // Build candidate page URLs (for xHamster, also try lighter /embed/<id> page cleanly)
      const candidates: string[] = [rawUrl];
      try {
        const u = new URL(rawUrl);
        if (/(?:^|\.)(?:xhamster\d*|xhaccess|xhwebsite)\./i.test(u.hostname)) {
          const videosMatch = u.pathname.match(/^\/videos\/([^/?#]+)/i);
          if (videosMatch?.[1]) {
            const slug = videosMatch[1].replace(/\/+$/, '');
            const parts = slug.split('-');
            const vidId = parts[parts.length - 1] || slug;
            const desktopHost = u.hostname.replace(/^(?:m|mobile)\./i, '');
            if (vidId) candidates.unshift(`https://${desktopHost}/embed/${encodeURIComponent(vidId)}`);
          }
        }
      } catch {
        // ignore URL helper error
      }

      let resolvedData: {
        hlsUrl?: string;
        mp4Sources: Array<{ label: string; url: string }>;
        pageReferer: string;
      } | null = null;

      for (const pageTarget of candidates) {
        try {
          const pageRes = await axios.get<string>(pageTarget, {
            timeout: 8500,
            maxRedirects: 8,
            responseType: 'text',
            httpAgent: lnHttpAgent,
            httpsAgent: lnHttpsAgent,
            headers: browserHeaders(new URL(pageTarget).origin + '/'),
            validateStatus: (s) => s >= 200 && s < 400,
          });
          const html = typeof pageRes.data === 'string' ? pageRes.data : '';
          const finalPageUrl = (pageRes.request?.res?.responseUrl as string) || pageTarget;
          if (!html) continue;

          const extracted = extractStreamsFromHtmlPage(html, finalPageUrl);
          if (extracted.hlsUrl || extracted.mp4Sources.length > 0) {
            resolvedData = {
              hlsUrl: extracted.hlsUrl,
              mp4Sources: extracted.mp4Sources,
              pageReferer: finalPageUrl,
            };
            break;
          }

          if (extracted.nestedIframeUrl && isSafeLateNightRemoteUrl(extracted.nestedIframeUrl)) {
            try {
              const nestedRes = await axios.get<string>(extracted.nestedIframeUrl, {
                timeout: 6500,
                maxRedirects: 6,
                responseType: 'text',
                httpAgent: lnHttpAgent,
                httpsAgent: lnHttpsAgent,
                headers: browserHeaders(finalPageUrl),
                validateStatus: (s) => s >= 200 && s < 400,
              });
              const nestedHtml = typeof nestedRes.data === 'string' ? nestedRes.data : '';
              const nestedFinalUrl =
                (nestedRes.request?.res?.responseUrl as string) || extracted.nestedIframeUrl;
              const nestedExtracted = extractStreamsFromHtmlPage(nestedHtml, nestedFinalUrl);
              if (nestedExtracted.hlsUrl || nestedExtracted.mp4Sources.length > 0) {
                resolvedData = {
                  hlsUrl: nestedExtracted.hlsUrl,
                  mp4Sources: nestedExtracted.mp4Sources,
                  pageReferer: nestedFinalUrl,
                };
                break;
              }
            } catch {
              // continue to next candidate
            }
          }
        } catch {
          // continue to next candidate
        }
      }

      if (!resolvedData || (!resolvedData.hlsUrl && resolvedData.mp4Sources.length === 0)) {
        return res.status(404).json({
          ok: false,
          error: 'Could not extract an in-app playable stream from this link.',
        });
      }

      const primaryDirect = resolvedData.hlsUrl || resolvedData.mp4Sources[0].url;
      const isHls = Boolean(resolvedData.hlsUrl) || primaryDirect.toLowerCase().includes('.m3u8');

      const qualities: Array<{ label: string; url: string; proxyUrl: string }> = [];
      if (resolvedData.hlsUrl) {
        qualities.push({
          label: 'Auto (HLS)',
          url: resolvedData.hlsUrl,
          proxyUrl: buildLateNightProxyUrl(resolvedData.hlsUrl, resolvedData.pageReferer),
        });
      }
      resolvedData.mp4Sources.forEach((src) => {
        qualities.push({
          label: src.label,
          url: src.url,
          proxyUrl: buildLateNightProxyUrl(src.url, resolvedData!.pageReferer),
        });
      });

      const payload = {
        ok: true,
        streamType: isHls ? 'hls' : 'mp4',
        directUrl: primaryDirect,
        proxyUrl: buildLateNightProxyUrl(primaryDirect, resolvedData.pageReferer),
        referer: resolvedData.pageReferer,
        qualities,
      };

      if (lnResolvedCache.size > 200) {
        const firstKey = lnResolvedCache.keys().next().value;
        if (firstKey) lnResolvedCache.delete(firstKey);
      }
      lnResolvedCache.set(rawUrl, { payload, expiresAt: Date.now() + 8 * 60_000 });
      return res.json(payload);
    } catch (err: any) {
      return res.status(502).json({
        ok: false,
        error: err?.message || 'Failed to resolve native stream.',
      });
    }
  });

  app.all('/api/stream/late-night/proxy', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const refUrl = typeof req.query.ref === 'string' ? req.query.ref.trim() : '';

    if (!isSafeLateNightRemoteUrl(rawUrl)) {
      return res.status(400).json({ error: 'Invalid target stream URL' });
    }

    const upstreamReferer = isSafeLateNightRemoteUrl(refUrl)
      ? refUrl
      : `${new URL(rawUrl).origin}/`;
    const isHlsPath = /\.m3u8(\?|$)/i.test(rawUrl.toLowerCase());

    try {
      const rangeHeader = req.headers.range;
      const upstreamRes = await axios.request({
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
        url: rawUrl,
        responseType: isHlsPath ? 'text' : 'stream',
        timeout: 20000,
        maxRedirects: 8,
        httpAgent: lnHttpAgent,
        httpsAgent: lnHttpsAgent,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Accept: '*/*',
          'Accept-Encoding': 'identity',
          Referer: upstreamReferer,
          ...(rangeHeader && !isHlsPath ? { Range: rangeHeader } : {}),
        },
        validateStatus: (s) => s >= 200 && s < 400,
      });

      const finalUpstreamUrl = (upstreamRes.request?.res?.responseUrl as string) || rawUrl;
      const ct = String(upstreamRes.headers['content-type'] || '').toLowerCase();

      // Rewrite HLS manifests so every variant playlist, key, and .ts segment routes cleanly through proxy
      if (isHlsPath || ct.includes('mpegurl')) {
        const manifestText =
          typeof upstreamRes.data === 'string'
            ? upstreamRes.data
            : await new Promise<string>((resolve) => {
                const chunks: Buffer[] = [];
                upstreamRes.data.on('data', (c: Buffer) => chunks.push(Buffer.from(c)));
                upstreamRes.data.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
                upstreamRes.data.on('error', () => resolve(''));
              });

        const rewritten = manifestText
          .split(/\r?\n/)
          .map((line) => {
            const trimmed = line.trim();
            if (!trimmed) return line;
            if (trimmed.startsWith('#')) {
              return line.replace(/URI="([^"]+)"/gi, (_m, uriVal) => {
                try {
                  const abs = new URL(uriVal, finalUpstreamUrl).toString();
                  return `URI="${buildLateNightProxyUrl(abs, upstreamReferer)}"`;
                } catch {
                  return `URI="${uriVal}"`;
                }
              });
            }
            try {
              const abs = new URL(trimmed, finalUpstreamUrl).toString();
              return buildLateNightProxyUrl(abs, upstreamReferer);
            } catch {
              return line;
            }
          })
          .join('\n');

        res.set({
          'Access-Control-Allow-Origin': '*',
          'Content-Type': 'application/vnd.apple.mpegurl',
          'Cache-Control': 'public, max-age=120',
        });
        return res.status(200).send(rewritten);
      }

      const headersOut: Record<string, string> = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Content-Type, Accept-Ranges',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-transform, public, max-age=3600',
        'Content-Type': String(upstreamRes.headers['content-type'] || 'video/mp4').split(';')[0],
      };
      if (upstreamRes.headers['content-range']) {
        headersOut['Content-Range'] = String(upstreamRes.headers['content-range']);
      }
      if (upstreamRes.headers['content-length']) {
        headersOut['Content-Length'] = String(upstreamRes.headers['content-length']);
      }

      res.writeHead(upstreamRes.status === 206 ? 206 : 200, headersOut);
      if (req.method === 'HEAD') {
        upstreamRes.data?.destroy?.();
        return res.end();
      }
      req.on('close', () => {
        upstreamRes.data?.destroy?.();
      });
      pipeline(upstreamRes.data, res, () => {
        try {
          upstreamRes.data?.destroy?.();
        } catch {
          // ignore
        }
      });
    } catch (err: any) {
      if (!res.headersSent) {
        res.status(502).json({ error: err?.message || 'Late Night proxy stream failed' });
      }
    }
  });

  const buildCompanionProxyUrl = (targetUrl: string): string =>
    `/api/stream/companion-proxy?url=${encodeURIComponent(targetUrl)}`;

  const isSafeCompanionProxyTarget = (rawUrl: string): boolean => {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    try {
      const parsed = new URL(rawUrl.trim());
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
      const host = parsed.hostname.toLowerCase();
      if (
        host === 'localhost' ||
        host === '127.0.0.1' ||
        host === '0.0.0.0' ||
        host.startsWith('10.') ||
        host.startsWith('192.168.') ||
        host.endsWith('.internal')
      ) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  };

  app.all('/api/stream/companion-proxy', async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.set({
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Range, Content-Type, Accept, Origin',
      });
      return res.status(204).end();
    }

    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!isSafeCompanionProxyTarget(rawUrl)) {
      return res.status(400).json({ error: 'Invalid companion stream target URL' });
    }

    const lowerTarget = rawUrl.toLowerCase();
    const isLikelyManifestOrSub =
      /\.m3u8(\?|$)/i.test(lowerTarget) ||
      /\/hls\//i.test(lowerTarget) ||
      /\/sub\//i.test(lowerTarget) ||
      /megacloud\.animanga\.fun\/proxy\?url=/i.test(lowerTarget);

    try {
      const rangeHeader = req.headers.range;
      const upstreamRes = await axios.request({
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
        url: rawUrl,
        responseType: isLikelyManifestOrSub ? 'arraybuffer' : 'stream',
        timeout: 20000,
        maxRedirects: 6,
        httpAgent: lnHttpAgent,
        httpsAgent: lnHttpsAgent,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Accept: '*/*',
          'Accept-Encoding': 'identity',
          Origin: 'https://player.vidzee.wtf',
          Referer: 'https://player.vidzee.wtf/',
          ...(rangeHeader && !isLikelyManifestOrSub ? { Range: rangeHeader } : {}),
        },
        validateStatus: (s) => s >= 200 && s < 400,
      });

      const finalUpstreamUrl = (upstreamRes.request?.res?.responseUrl as string) || rawUrl;
      const ct = String(upstreamRes.headers['content-type'] || '').toLowerCase();

      if (isLikelyManifestOrSub) {
        const buf = Buffer.isBuffer(upstreamRes.data)
          ? upstreamRes.data
          : Buffer.from(upstreamRes.data);
        const firstChunk = buf.subarray(0, 64).toString('utf8').trimStart();
        const isM3u8Content =
          firstChunk.startsWith('#EXTM3U') ||
          ct.includes('mpegurl') ||
          /\.m3u8(\?|$)/i.test(lowerTarget);

        if (isM3u8Content) {
          const manifestText = buf.toString('utf8');
          const rewritten = manifestText
            .split(/\r?\n/)
            .map((line) => {
              const trimmed = line.trim();
              if (!trimmed) return line;
              if (trimmed.startsWith('#')) {
                return line.replace(/URI="([^"]+)"/gi, (_m, uriVal) => {
                  try {
                    const abs = new URL(uriVal, finalUpstreamUrl).toString();
                    return `URI="${buildCompanionProxyUrl(abs)}"`;
                  } catch {
                    return `URI="${uriVal}"`;
                  }
                });
              }
              try {
                const abs = new URL(trimmed, finalUpstreamUrl).toString();
                return buildCompanionProxyUrl(abs);
              } catch {
                return line;
              }
            })
            .join('\n');

          res.set({
            'Access-Control-Allow-Origin': '*',
            'Content-Type': 'application/vnd.apple.mpegurl',
            'Cache-Control': 'public, max-age=60',
          });
          return res.status(200).send(rewritten);
        }

        if (/\/sub\//i.test(lowerTarget) || ct.includes('vtt') || ct.includes('text/')) {
          res.set({
            'Access-Control-Allow-Origin': '*',
            'Content-Type': ct || 'text/vtt; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
          });
          return res.status(200).send(buf);
        }

        res.set({
          'Access-Control-Allow-Origin': '*',
          'Content-Type': ct || 'video/mp2t',
          'Cache-Control': 'public, max-age=3600',
        });
        return res.status(200).send(buf);
      }

      const headersOut: Record<string, string> = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers':
          'Content-Length, Content-Range, Content-Type, Accept-Ranges',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-transform, public, max-age=3600',
        'Content-Type': String(upstreamRes.headers['content-type'] || 'video/mp2t').split(';')[0],
      };
      if (upstreamRes.headers['content-range']) {
        headersOut['Content-Range'] = String(upstreamRes.headers['content-range']);
      }
      if (upstreamRes.headers['content-length']) {
        headersOut['Content-Length'] = String(upstreamRes.headers['content-length']);
      }

      res.writeHead(upstreamRes.status === 206 ? 206 : 200, headersOut);
      if (req.method === 'HEAD') {
        upstreamRes.data?.destroy?.();
        return res.end();
      }
      req.on('close', () => {
        upstreamRes.data?.destroy?.();
      });
      pipeline(upstreamRes.data, res, () => {
        try {
          upstreamRes.data?.destroy?.();
        } catch {
          // ignore
        }
      });
    } catch (err: any) {
      if (!res.headersSent) {
        res.status(502).json({ error: err?.message || 'Companion stream proxy failed' });
      }
    }
  });


  const distPath = path.join(__dirname, 'dist');
  const distIndexHtml = path.join(distPath, 'index.html');

  if (process.env.NODE_ENV === 'production' && fs.existsSync(distIndexHtml)) {
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(distIndexHtml);
    });
  } else {
    app.get('/@vite/client', (_req, res) => {
      res.type('application/javascript').send(`
const sheetsMap = new Map();
if (typeof document !== 'undefined') {
  document.querySelectorAll('style[data-vite-dev-id]').forEach((el) => {
    sheetsMap.set(el.getAttribute('data-vite-dev-id'), el);
  });
}
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style && style.parentNode) {
    style.parentNode.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  const data = {};
  const noop = () => {};
  return {
    data,
    accept: noop,
    acceptExports: noop,
    dispose: noop,
    prune: noop,
    decline: noop,
    invalidate: noop,
    on: noop,
    off: noop,
    send: noop,
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + (hash || '');
}
export class ErrorOverlay extends HTMLElement {}
`);
    });

    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });

    app.use(vite.middlewares);
  }

  const port = process.env.PORT || 3000;
  const httpServer = app.listen(port, () => {
    console.log(`AniVora Server running at http://localhost:${port}`);
    logBootSecurityState();

    // Schedule daily sync at 3 AM
    cron.schedule('0 3 * * *', () => {
      syncMovies('automatic').catch(console.error);
    });
  });

  httpServer.on('clientError', (_err, socket) => {
    try {
      if (socket && !socket.destroyed) {
        socket.destroy();
      }
    } catch {
      // ignore socket teardown errors
    }
  });
}

startServer();
