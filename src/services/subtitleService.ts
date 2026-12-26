// AniVora Subtitle & Closed Caption Service
// Fetches, parses, and provides WebVTT subtitle tracks for Movies and TV Series

export interface SubtitleTrackItem {
  id: string;
  lang: string;
  label: string;
  url: string;
  isDefault?: boolean;
}

const subtitleBlobCache = new Map<string, string>();

/**
 * Converts standard SRT subtitle content to WebVTT format
 */
export function convertSrtToVtt(srtText: string): string {
  if (!srtText) return 'WEBVTT\n\n';
  if (srtText.trim().startsWith('WEBVTT')) return srtText;

  const normalized = srtText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const converted = normalized.replace(
    /(\d{2}:\d{2}:\d{2}),(\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2}),(\d{3})/g,
    '$1.$2 --> $3.$4'
  );

  return `WEBVTT\n\n${converted.trim()}\n`;
}

/**
 * Creates an in-memory Object URL for WebVTT content
 */
export function createVttBlobUrl(vttContent: string): string {
  try {
    const blob = new Blob([vttContent], { type: 'text/vtt;charset=utf-8' });
    return URL.createObjectURL(blob);
  } catch {
    return '';
  }
}

/**
 * Loads available subtitle tracks for a title
 */
export async function loadAvailableSubtitles(params: {
  attachedUrl?: string;
  tmdbId?: number;
  imdbId?: string;
  isSeries?: boolean;
  season?: number;
  episode?: number;
}): Promise<SubtitleTrackItem[]> {
  const tracks: SubtitleTrackItem[] = [];

  // 1. If media has an attached direct subtitle URL (from Firestore or curated data)
  if (params.attachedUrl && params.attachedUrl.trim()) {
    const url = params.attachedUrl.trim();
    tracks.push({
      id: 'attached-primary',
      lang: 'hi',
      label: 'हिन्दी (Hindi Sub)',
      url,
      isDefault: true,
    });
  }

  // 2. Fetch multi-language subtitles from OpenSubtitles Stremio index if IMDb ID is available
  const cleanImdb = (params.imdbId || '').trim();
  if (cleanImdb && /^tt\d+$/i.test(cleanImdb)) {
    try {
      const s = Math.max(1, Math.floor(Number(params.season) || 1));
      const e = Math.max(1, Math.floor(Number(params.episode) || 1));
      const queryPath = params.isSeries
        ? `series/${cleanImdb}:${s}:${e}.json`
        : `movie/${cleanImdb}.json`;
      const apiUrl = `https://opensubtitles-v3.strem.io/subtitles/${queryPath}`;

      const cacheKey = `sub-list:${queryPath}`;
      let subItems: Array<{ url: string; lang: string }> = [];

      const resp = await fetch(apiUrl, { signal: AbortSignal.timeout(3000) });
      if (resp.ok) {
        const data = await resp.json().catch(() => null);
        if (Array.isArray(data?.subtitles)) {
          subItems = data.subtitles;
        }
      }

      // Find Hindi track
      const hindiSub = subItems.find(
        (item) => item.lang === 'hin' || item.lang === 'hi' || item.lang === 'ind'
      );
      if (hindiSub && hindiSub.url) {
        tracks.push({
          id: 'opensub-hindi',
          lang: 'hi',
          label: 'हिन्दी (Hindi)',
          url: hindiSub.url,
          isDefault: true,
        });
      }

      // Find English track
      const engSub = subItems.find((item) => item.lang === 'eng' || item.lang === 'en');
      if (engSub && engSub.url) {
        tracks.push({
          id: 'opensub-english',
          lang: 'en',
          label: 'English',
          url: engSub.url,
          isDefault: tracks.length === 0,
        });
      }
    } catch {
      // Subtitle lookup timeout/failure is non-blocking
    }
  }

  return tracks;
}
