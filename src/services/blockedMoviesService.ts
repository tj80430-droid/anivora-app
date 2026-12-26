import { useEffect, useState } from 'react';
import { arrayUnion, doc, onSnapshot, setDoc } from 'firebase/firestore';
import { db } from '../firebase';

export const BLOCKED_MOVIES_COLLECTION = 'app_config';
export const BLOCKED_MOVIES_DOC_ID = 'blocked_movies';

const localOptimisticBlocked = new Set<number>();
let remoteBlocked = new Set<number>();
let combinedBlocked = new Set<number>();
const listeners = new Set<(blocked: ReadonlySet<number>) => void>();

const localOptimisticBlockedIds = new Set<string>();
let remoteBlockedIds = new Set<string>();
let combinedBlockedIds = new Set<string>();
const idListeners = new Set<(blockedIds: ReadonlySet<string>) => void>();

let unsubscribeSnapshot: (() => void) | null = null;
const pendingFirestoreWrites = new Set<number>();
const pendingFirestoreIdWrites = new Set<string>();

function normalizeBlockedId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

function rebuildAndEmit(): void {
  const next = new Set<number>();
  remoteBlocked.forEach((id) => next.add(id));
  localOptimisticBlocked.forEach((id) => next.add(id));

  let numbersChanged = next.size !== combinedBlocked.size;
  if (!numbersChanged) {
    next.forEach((id) => {
      if (!combinedBlocked.has(id)) numbersChanged = true;
    });
  }

  if (numbersChanged) {
    combinedBlocked = next;
    listeners.forEach((cb) => {
      try {
        cb(combinedBlocked);
      } catch {
        // ignore listener errors
      }
    });
  }

  const nextIds = new Set<string>();
  remoteBlockedIds.forEach((id) => nextIds.add(id));
  localOptimisticBlockedIds.forEach((id) => nextIds.add(id));

  let idsChanged = nextIds.size !== combinedBlockedIds.size;
  if (!idsChanged) {
    nextIds.forEach((id) => {
      if (!combinedBlockedIds.has(id)) idsChanged = true;
    });
  }

  if (idsChanged) {
    combinedBlockedIds = nextIds;
    idListeners.forEach((cb) => {
      try {
        cb(combinedBlockedIds);
      } catch {
        // ignore listener errors
      }
    });
  }
}

function ensureBlockedMoviesListener(): void {
  if (unsubscribeSnapshot) return;
  try {
    const docRef = doc(db, BLOCKED_MOVIES_COLLECTION, BLOCKED_MOVIES_DOC_ID);
    unsubscribeSnapshot = onSnapshot(
      docRef,
      (snap) => {
        const nextRemote = new Set<number>();
        const nextRemoteIds = new Set<string>();
        if (snap.exists()) {
          const data = snap.data() as { tmdbIds?: unknown; blockedIds?: unknown };
          if (Array.isArray(data?.tmdbIds)) {
            for (const raw of data.tmdbIds) {
              const n = Number(raw);
              if (Number.isInteger(n) && n > 0) {
                nextRemote.add(n);
              }
            }
          }
          if (Array.isArray(data?.blockedIds)) {
            for (const raw of data.blockedIds) {
              const norm = normalizeBlockedId(raw);
              if (norm) {
                nextRemoteIds.add(norm);
              }
            }
          }
        }
        remoteBlocked = nextRemote;
        remoteBlockedIds = nextRemoteIds;
        rebuildAndEmit();
      },
      () => {
        // Silent fallback on permission/network errors; local optimistic set remains active
      }
    );
  } catch {
    // ignore initialization error
  }
}

export function getBlockedTmdbIds(): ReadonlySet<number> {
  ensureBlockedMoviesListener();
  return combinedBlocked;
}

export function getBlockedMovieIds(): ReadonlySet<string> {
  ensureBlockedMoviesListener();
  return combinedBlockedIds;
}

export function isTmdbIdBlocked(tmdbId: number | string | undefined | null): boolean {
  ensureBlockedMoviesListener();
  const n = Number(tmdbId);
  if (!Number.isInteger(n) || n <= 0) return false;
  return combinedBlocked.has(n);
}

export function isMovieIdBlocked(id: string | undefined | null): boolean {
  ensureBlockedMoviesListener();
  const norm = normalizeBlockedId(id);
  if (!norm) return false;
  return combinedBlockedIds.has(norm);
}

export function subscribeBlockedMovies(
  listener: (blocked: ReadonlySet<number>) => void
): () => void {
  ensureBlockedMoviesListener();
  listeners.add(listener);
  listener(combinedBlocked);
  return () => {
    listeners.delete(listener);
  };
}

export function subscribeBlockedMovieIds(
  listener: (blockedIds: ReadonlySet<string>) => void
): () => void {
  ensureBlockedMoviesListener();
  idListeners.add(listener);
  listener(combinedBlockedIds);
  return () => {
    idListeners.delete(listener);
  };
}

export function useBlockedMovieTmdbIds(): ReadonlySet<number> {
  const [blocked, setBlocked] = useState<ReadonlySet<number>>(() => getBlockedTmdbIds());

  useEffect(() => {
    return subscribeBlockedMovies((next) => {
      setBlocked(next);
    });
  }, []);

  return blocked;
}

export function useBlockedMovieIds(): ReadonlySet<string> {
  const [blockedIds, setBlockedIds] = useState<ReadonlySet<string>>(() => getBlockedMovieIds());

  useEffect(() => {
    return subscribeBlockedMovieIds((next) => {
      setBlockedIds(next);
    });
  }, []);

  return blockedIds;
}

/**
 * Silent Background Auto-Removal of Broken Movies by numeric TMDB ID:
 * Immediately hides a broken movie locally across Home, Hero Banner, and Search,
 * and persists its numeric tmdbId to Firestore `app_config/blocked_movies` using `arrayUnion`
 * so all active users stop seeing it in real time — with zero error popups and zero manual buttons.
 */
export async function reportBrokenMovieTmdbId(
  tmdbId: number | string | undefined | null,
  meta?: { id?: string; title?: string }
): Promise<boolean> {
  const numericId = Number(tmdbId);
  const hasValidTmdb = Number.isInteger(numericId) && numericId > 0;

  if (hasValidTmdb) {
    ensureBlockedMoviesListener();
    // 1. Instant local removal so the movie disappears immediately from the UI
    localOptimisticBlocked.add(numericId);
    rebuildAndEmit();
  }

  if (typeof window !== 'undefined') {
    try {
      if (hasValidTmdb) {
        window.dispatchEvent(
          new CustomEvent('anivora-movie-blocked', { detail: { tmdbId: numericId } })
        );
      }
      if (meta?.id || meta?.title) {
        window.dispatchEvent(
          new CustomEvent('anivora-catalog-deleted', {
            detail: { id: meta.id, title: meta.title },
          })
        );
      }
    } catch {
      // ignore
    }
  }

  if (!hasValidTmdb) return false;

  // 2. Persist to Firestore `app_config/blocked_movies` (deduplicated)
  if (remoteBlocked.has(numericId) || pendingFirestoreWrites.has(numericId)) {
    return true;
  }
  pendingFirestoreWrites.add(numericId);
  try {
    await setDoc(
      doc(db, BLOCKED_MOVIES_COLLECTION, BLOCKED_MOVIES_DOC_ID),
      {
        tmdbIds: arrayUnion(numericId),
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );
    return true;
  } catch {
    // Non-blocking: local removal already took effect cleanly
    return false;
  } finally {
    pendingFirestoreWrites.delete(numericId);
  }
}

/**
 * Silent Background Auto-Removal of Broken Movies by string movie/archive ID:
 * Used for Internet Archive daily auto-posted movies and non-TMDB direct streams.
 */
export async function reportBrokenMovieId(
  movieIds: string | string[],
  meta?: { id?: string; title?: string; tmdbId?: number }
): Promise<boolean> {
  const rawList = Array.isArray(movieIds) ? movieIds : [movieIds];
  const normalizedIds = Array.from(
    new Set(rawList.map((entry) => normalizeBlockedId(entry)).filter((entry) => entry.length >= 2 && entry.length <= 190))
  );

  if (normalizedIds.length === 0) return false;

  ensureBlockedMoviesListener();
  for (const id of normalizedIds) {
    localOptimisticBlockedIds.add(id);
  }
  rebuildAndEmit();

  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(
        new CustomEvent('anivora-movie-blocked', { detail: { blockedIds: normalizedIds } })
      );
      if (meta?.id || meta?.title || normalizedIds[0]) {
        window.dispatchEvent(
          new CustomEvent('anivora-catalog-deleted', {
            detail: { id: meta?.id || normalizedIds[0], title: meta?.title },
          })
        );
      }
    } catch {
      // ignore
    }
  }

  const toPersist = normalizedIds.filter(
    (id) => !remoteBlockedIds.has(id) && !pendingFirestoreIdWrites.has(id)
  );
  if (toPersist.length === 0) {
    return true;
  }

  toPersist.forEach((id) => pendingFirestoreIdWrites.add(id));
  try {
    const payload: Record<string, unknown> = {
      blockedIds: arrayUnion(...toPersist),
      updatedAt: new Date().toISOString(),
    };
    const numericTmdb = Number(meta?.tmdbId);
    if (Number.isInteger(numericTmdb) && numericTmdb > 0) {
      payload.tmdbIds = arrayUnion(numericTmdb);
    }
    await setDoc(doc(db, BLOCKED_MOVIES_COLLECTION, BLOCKED_MOVIES_DOC_ID), payload, {
      merge: true,
    });
    return true;
  } catch {
    return false;
  } finally {
    toPersist.forEach((id) => pendingFirestoreIdWrites.delete(id));
  }
}

/**
 * Validates that a movie has an HD TMDB w500 poster URL.
 */
export function isValidTmdbW500Poster(posterUrl: unknown): boolean {
  if (typeof posterUrl !== 'string') return false;
  const trimmed = posterUrl.trim();
  return /^https:\/\/image\.tmdb\.org\/t\/p\/w500\/[A-Za-z0-9_.-]+\.(jpg|jpeg|png|webp)(\?.*)?$/i.test(
    trimmed
  );
}

/**
 * Detects any Internet Archive daily auto-post item or public-domain entry whose
 * `streamUrl` or `poster`/`posterUrl`/`bannerUrl` points to `archive.org`.
 * Preserves AniVora's original curated modern TMDB-backed catalog cleanly.
 */
export function isInternetArchiveAutoPostItem(item: any): boolean {
  if (!item || typeof item !== 'object') return false;
  const idLower = String(item.id || '').trim().toLowerCase();
  const sourceLower = String(item.source || '').trim().toLowerCase();
  if (
    Boolean(item.isDailyAutoMovie) ||
    idLower.startsWith('daily-ia-') ||
    sourceLower === 'internet-archive-daily'
  ) {
    return true;
  }

  const streamUrlLower = String(item.streamUrl || item.stream_url || '').trim().toLowerCase();
  if (streamUrlLower.includes('archive.org')) {
    return true;
  }

  const posterCombinedLower = [
    item.poster,
    item.posterUrl,
    item.poster_url,
    item.bannerUrl,
    item.banner_url,
  ]
    .map((v) => String(v || '').trim().toLowerCase())
    .join(' ');
  if (posterCombinedLower.includes('archive.org')) {
    return true;
  }

  // Reject any legacy archiveId entry that has no valid modern TMDB ID
  const numericTmdbId = Number(item.tmdbId);
  const hasValidNumericTmdbId = Number.isInteger(numericTmdbId) && numericTmdbId > 0;
  if (Boolean(item.archiveId) && !hasValidNumericTmdbId) {
    return true;
  }

  return false;
}

export const BIGG_BOSS_EXCLUDED_TMDB_IDS = new Set<number>([15065, 130754]);
const BIGG_BOSS_MATCH_REGEX = /(?:\bbigg?\s*boss\b|biggboss|bigg[-_]?boss)/i;

/**
 * Returns true if a query string or item belongs to any Bigg Boss / Bigg Boss OTT show
 * (e.g., "Bigg Boss", "Bigg Boss : Agnipariksha", "Bigg Boss OTT", etc.).
 */
export function isExcludedBiggBossItem(item: any): boolean {
  if (!item) return false;
  if (typeof item === 'string') {
    return BIGG_BOSS_MATCH_REGEX.test(item);
  }
  if (Boolean(item.isBiggBossShow)) return true;

  const tmdbNum = Number(item.tmdbId ?? item.tmdb_id) || 0;
  if (BIGG_BOSS_EXCLUDED_TMDB_IDS.has(tmdbNum)) {
    return true;
  }

  const combinedFields = [
    item.id,
    item.animeId,
    item.title,
    item.originalTitle,
    item.name,
    item.original_name,
    item.mediaTitle,
    item.subtitle,
    item.badge,
    item.category,
    item.tagline,
    item.description,
    item.groupTitle,
  ]
    .map((v) => String(v || '').trim())
    .filter(Boolean)
    .join(' ');

  if (!combinedFields) return false;
  return BIGG_BOSS_MATCH_REGEX.test(combinedFields);
}

/**
 * Pre-Display Validation Gate for catalog entries:
 * - Rejects all Internet Archive daily auto-post entries (`auto_daily_movies` / `archive.org` streamUrl or poster).
 * - Rejects all excluded Bigg Boss titles across feeds, OTT platforms, and search.
 * - Skips any movie whose tmdbId or string movie ID is in `app_config/blocked_movies`.
 * - Existing multi-episode series or direct-stream catalog items are preserved intact.
 * - For TMDB/movie catalog entries, strictly requires a valid numeric `tmdbId > 0`,
 *   a valid HD `w500` TMDB poster URL (`https://image.tmdb.org/t/p/w500/...`),
 *   and a valid stream or numeric TMDB ID for silent auto-embed playback.
 */
export function passesPreDisplayValidationGate(
  item: any,
  hasDirectStream: boolean,
  blockedSet?: ReadonlySet<number>,
  blockedIdSet?: ReadonlySet<string>
): boolean {
  if (!item || !item.id) return false;
  if (isInternetArchiveAutoPostItem(item)) return false;
  if (isExcludedBiggBossItem(item)) return false;

  const activeBlocked = blockedSet ?? getBlockedTmdbIds();
  const activeBlockedIds = blockedIdSet ?? getBlockedMovieIds();

  const normId = normalizeBlockedId(String(item.id));
  if (normId && activeBlockedIds.has(normId)) {
    return false;
  }

  const numericTmdbId = Number(item.tmdbId);
  const hasValidNumericTmdbId = Number.isInteger(numericTmdbId) && numericTmdbId > 0;

  if (hasValidNumericTmdbId && activeBlocked.has(numericTmdbId)) {
    return false;
  }

  const rawPoster = String(item.posterUrl || item.poster_url || item.poster || '').trim();
  if (!rawPoster) return false;

  // Preserve existing working direct-stream episodes/series/admin items intact
  const isMultiEpisodeSeries =
    Number(item.totalEpisodes || 0) > 1 ||
    String(item.type || '').toLowerCase().includes('series');
  if (hasDirectStream && isMultiEpisodeSeries) {
    return /^https:\/\//i.test(rawPoster);
  }

  // Standard movies: require valid numeric TMDB ID + HD w500 TMDB poster (or direct stream + valid HTTPS poster)
  if (hasValidNumericTmdbId && isValidTmdbW500Poster(rawPoster)) {
    return true;
  }

  // Verified Jikan API v4 anime entries (MAL ID + https poster; TMDB ID resolves dynamically or via merge)
  if (
    (Boolean(item.isJikanFeedItem) || String(item.id).startsWith('jikan-mal-')) &&
    Number(item.malId) > 0 &&
    /^https:\/\//i.test(rawPoster)
  ) {
    return true;
  }

  // Keep existing verified direct-stream movies with valid numeric TMDB ID and HTTPS poster
  if (hasDirectStream && hasValidNumericTmdbId && /^https:\/\//i.test(rawPoster)) {
    return true;
  }

  return false;
}
