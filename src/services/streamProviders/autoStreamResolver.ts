// ==========================================================
// DIRECT-ONLY STREAM RESOLUTION
// Resolves only direct playable stream candidates (Render storage,
// Firestore direct URLs, Archive.org direct MP4s, and authorized direct HTTP streams).
// Zero third-party embed servers or iframe scrapers.
// ==========================================================

import {
  extractArchiveOrgCandidates,
  extractCustomProviderCandidates,
  extractDirectStorageCandidates,
} from './adapters';
import {
  getCachedStreamProviders,
  getProviderSuccessRate,
  getWorkingHistoryForContent,
  isUrlInFailureCooldown,
} from './providerRegistryService';
import {
  ResolvedStreamCandidate,
  StreamProviderConfig,
  StreamResolutionRequest,
  StreamResolutionResult,
} from './types';

const RESOLUTION_CACHE_TTL_MS = 15 * 60 * 1000;
const RESOLUTION_CACHE_MAX_ENTRIES = 250;
const inFlightResolutions = new Map<string, Promise<StreamResolutionResult>>();
const resolutionCache = new Map<string, StreamResolutionResult>();

function setCachedResolution(contentKey: string, result: StreamResolutionResult): void {
  resolutionCache.delete(contentKey);
  resolutionCache.set(contentKey, result);
  while (resolutionCache.size > RESOLUTION_CACHE_MAX_ENTRIES) {
    const oldest = resolutionCache.keys().next().value;
    if (!oldest) break;
    resolutionCache.delete(oldest);
  }
}

export function buildContentResolutionKey(req: {
  animeId: string;
  mediaType: 'movie' | 'tv' | 'anime';
  seasonNumber?: number;
  episodeNumber?: number;
}): string {
  const s = Math.max(1, Number(req.seasonNumber) || 1);
  const e = Math.max(1, Number(req.episodeNumber) || 1);
  return `${req.animeId}:${req.mediaType}:s${s}e${e}`;
}

function qualityRankBonus(quality: string): number {
  const q = String(quality || '').toLowerCase();
  if (q.includes('4k') || q.includes('2160')) return 24;
  if (q.includes('1080')) return 20;
  if (q.includes('720')) return 14;
  if (q.includes('auto')) return 12;
  if (q.includes('480')) return 8;
  return 4;
}

export function isHindiPreferredText(text?: string): boolean {
  if (!text) return false;
  return /\b(hindi|hin|hi-in|dual[\s_-]*audio|multi[\s_-]*audio)\b|हिंदी|[?&](?:lang|audio|dub)=hi(?:ndi|n)?\b/i.test(
    text
  );
}

function scoreCandidate(
  candidate: ResolvedStreamCandidate,
  provider: StreamProviderConfig | undefined,
  workingHistoryUrl?: string
): number {
  let score = 500;

  if (
    workingHistoryUrl &&
    candidate.url.toLowerCase() === workingHistoryUrl.toLowerCase()
  ) {
    score += 180;
  }

  score += Math.max(0, 110 - candidate.priority * 10);

  const successRate = provider ? getProviderSuccessRate(provider) : 0.75;
  score += Math.round(successRate * 60);

  if (candidate.format === 'hls') score += 22;
  else if (candidate.format === 'mp4') score += 20;
  else if (candidate.format === 'dash') score += 10;

  if (
    isHindiPreferredText(candidate.language) ||
    isHindiPreferredText(candidate.providerName) ||
    isHindiPreferredText(candidate.url)
  ) {
    score += 45;
  }

  score += qualityRankBonus(candidate.quality);
  const latencyPenalty = Math.min(35, Math.round((candidate.latencyMs || 100) / 250));
  score -= latencyPenalty;

  return score;
}

function doesProviderSupportRequest(
  provider: StreamProviderConfig,
  req: StreamResolutionRequest
): boolean {
  if (!provider.enabled) return false;
  if (provider.kind === 'metadata-discovery') return false;
  if (req.mediaType === 'movie') return provider.supportsMovies;
  if (req.mediaType === 'anime') return provider.supportsAnime;
  return provider.supportsSeries;
}

export async function resolveAutoStreams(
  req: StreamResolutionRequest
): Promise<StreamResolutionResult> {
  const contentKey = buildContentResolutionKey(req);

  if (!req.forceRefresh) {
    const cached = resolutionCache.get(contentKey);
    if (cached && Date.now() - cached.resolvedAt < RESOLUTION_CACHE_TTL_MS) {
      return { ...cached, fromCache: true };
    }
    if (cached) {
      resolutionCache.delete(contentKey);
    }
  }

  const inflight = inFlightResolutions.get(contentKey);
  if (inflight && !req.forceRefresh) {
    return inflight;
  }

  const task = (async (): Promise<StreamResolutionResult> => {
    const providers = getCachedStreamProviders();
    const enabledStreamProviders = providers.filter((p) => doesProviderSupportRequest(p, req));
    const providerMap = new Map(providers.map((p) => [p.id, p]));

    const exactIds: { tmdbId?: number; imdbId?: string } = {
      tmdbId: req.tmdbId && Number(req.tmdbId) > 0 ? Number(req.tmdbId) : undefined,
      imdbId: req.imdbId && /^tt\d{5,}$/i.test(req.imdbId.trim()) ? req.imdbId.trim() : undefined,
    };

    const raceControllers = enabledStreamProviders.map(() =>
      typeof AbortController !== 'undefined' ? new AbortController() : null
    );
    const abortSlowerProviders = (winnerIdx?: number) => {
      raceControllers.forEach((ctrl, idx) => {
        if (ctrl && idx !== winnerIdx && !ctrl.signal.aborted) {
          try {
            ctrl.abort();
          } catch {
            // ignore abort errors
          }
        }
      });
    };

    const collectedCandidates: ResolvedStreamCandidate[] = [];

    const providerTasks = enabledStreamProviders.map(
      async (provider, idx): Promise<ResolvedStreamCandidate[]> => {
        const ctrl = raceControllers[idx];
        const reqWithSignal: StreamResolutionRequest =
          ctrl && !req.signal ? { ...req, signal: ctrl.signal } : req;
        try {
          let list: ResolvedStreamCandidate[] = [];
          switch (provider.kind) {
            case 'direct-storage':
              list = await extractDirectStorageCandidates(reqWithSignal, provider);
              break;
            case 'archive-org':
              list = await extractArchiveOrgCandidates(reqWithSignal, provider);
              break;
            case 'custom-http':
              list = await extractCustomProviderCandidates(reqWithSignal, provider, exactIds);
              break;
            default:
              list = [];
          }
          const valid = Array.isArray(list)
            ? list.filter((c) => c && c.url && !c.isFallbackEmbed)
            : [];
          if (valid.length > 0) {
            collectedCandidates.push(...valid);
            return valid;
          }
          throw new Error('no_valid_candidates');
        } catch (err) {
          throw err instanceof Error ? err : new Error('provider_failed');
        }
      }
    );

    // Parallel Fastest-Wins resolution via Promise.any + AbortController:
    // As soon as the fastest existing provider returns valid playable streams,
    // allow a brief 40ms micro-window for any already-resolved instant local candidates,
    // then immediately abort slower pending providers so playback starts with zero wait.
    if (providerTasks.length > 0) {
      try {
        const winnerPromise =
          typeof Promise.any === 'function'
            ? Promise.any(providerTasks)
            : new Promise<ResolvedStreamCandidate[]>((resolve, reject) => {
                let pending = providerTasks.length;
                let done = false;
                providerTasks.forEach((p) => {
                  p.then((val) => {
                    if (!done) {
                      done = true;
                      resolve(val);
                    }
                  }).catch(() => {
                    pending -= 1;
                    if (!done && pending <= 0) {
                      done = true;
                      reject(new Error('all_failed'));
                    }
                  });
                });
              });

        await winnerPromise;
        // Brief micro-tick so synchronous/instant direct-storage candidates join the ranked list
        await new Promise((r) => setTimeout(r, 25));
        abortSlowerProviders();
      } catch {
        // All providers returned empty; collectedCandidates stays empty
      }
    }

    const rawCandidates = collectedCandidates;

    const workingHistory = getWorkingHistoryForContent(contentKey);
    const dedupedByUrl = new Map<string, ResolvedStreamCandidate>();

    for (const cand of rawCandidates) {
      const urlKey = cand.url.trim().toLowerCase();
      if (!urlKey) continue;
      const inCooldown = !req.forceRefresh && isUrlInFailureCooldown(cand.url);
      const isVerifiedHistory = Boolean(
        workingHistory && workingHistory.url.toLowerCase() === urlKey
      );
      const provider = providerMap.get(cand.providerId);
      const computedScore =
        scoreCandidate(cand, provider, workingHistory?.url) - (inCooldown ? 300 : 0);

      const enriched: ResolvedStreamCandidate = {
        ...cand,
        playerMode: 'native',
        isFallbackEmbed: false,
        score: computedScore,
        isVerifiedHistory,
        status: inCooldown ? 'failed' : 'ready',
      };

      const existing = dedupedByUrl.get(urlKey);
      if (!existing || enriched.score > existing.score) {
        dedupedByUrl.set(urlKey, enriched);
      }
    }

    const rankedCandidates = Array.from(dedupedByUrl.values()).sort((a, b) => b.score - a.score);

    const result: StreamResolutionResult = {
      contentKey,
      candidates: rankedCandidates,
      tmdbId: exactIds.tmdbId,
      imdbId: exactIds.imdbId,
      resolvedAt: Date.now(),
      fromCache: false,
    };

    if (rankedCandidates.length > 0) {
      setCachedResolution(contentKey, result);
    }
    return result;
  })().finally(() => {
    inFlightResolutions.delete(contentKey);
  });

  inFlightResolutions.set(contentKey, task);
  return task;
}

export function clearStreamResolutionCache(contentKey?: string): void {
  if (contentKey) {
    resolutionCache.delete(contentKey);
  } else {
    resolutionCache.clear();
  }
}
