import { Anime, Episode, Movie } from '../types';

export type BulkImportTargetType = 'anime' | 'movie' | 'episode';
export type DetectedBulkFormat = 'empty' | 'json' | 'links' | 'csv';

export interface ParsedBulkEpisodeRow {
  seasonNumber: number;
  episodeNumber: number;
  hasExplicitEpisodeNumber?: boolean;
  title: string;
  duration: string;
  thumbnailUrl: string;
  videoUrl: string;
  audioLanguage: string;
  quality: Episode['quality'];
}

export interface BulkParseResult<T> {
  format: DetectedBulkFormat;
  items: T[];
  skipped: number;
}

const STREAM_URL_LINE_REGEX = /^https?:\/\/\S+$/i;
const TITLE_PIPE_URL_REGEX = /^(.+?)\s*[|｜]\s*(https?:\/\/\S+)$/i;

/**
 * Cleanly strips leading label prefixes such as "Name:", "Title:", "Series:", "Anime:",
 * "Series Name:", "Anime Title:", etc. while preserving colons inside the actual title
 * (e.g. "Name: Bleach: Thousand-Year Blood War" -> "Bleach: Thousand-Year Blood War").
 */
export function stripTitleLabelPrefix(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  let s = raw.trim();
  for (let i = 0; i < 3; i++) {
    const cleaned = s
      .replace(
        /^\s*(?:(?:series|anime|movie|show|episode|season)\s+)?(?:name|title)\s*[:\-–=]+\s*/i,
        ''
      )
      .replace(/^\s*(?:series|anime)\s*[:\-–=]+\s*/i, '')
      .trim();
    if (!cleaned || cleaned === s) break;
    s = cleaned;
  }
  return s;
}

/**
 * Checks if a candidate title or field is a corrupted JSON/CSV fragment
 * (such as `{"id": 19`, `"id":19`, `[{"id"`, etc.).
 * Never rejects valid anime/series titles or strings prefixed with "Name:" / "Title:".
 */
export function isMalformedJsonFragmentTitle(raw?: string | null): boolean {
  if (!raw || typeof raw !== 'string') return true;
  const s = stripTitleLabelPrefix(raw);
  if (!s) return true;
  if (
    s.startsWith('{') ||
    s.startsWith('[') ||
    s.startsWith('}') ||
    s.startsWith(']') ||
    /^["'](?:id|title|name|url|videoUrl|streamUrl|posterUrl|poster|genres)["']\s*:/i.test(s) ||
    /\{\s*["']?id["']?\s*[:=]/i.test(s) ||
    /"id"\s*:/i.test(s)
  ) {
    return true;
  }
  if ((s.includes('{') && !s.includes('}')) || (s.includes('}') && !s.includes('{'))) {
    return true;
  }
  return false;
}

/**
 * Derives a clean, readable title from a direct video/stream URL when no explicit title is provided.
 */
export function deriveTitleFromStreamUrl(rawUrl: string, fallbackIndex: number): string {
  try {
    const parsed = new URL(rawUrl.trim());
    const segments = parsed.pathname.split('/').filter(Boolean);
    const lastSegment = decodeURIComponent(segments[segments.length - 1] || '');
    const withoutExt = lastSegment.replace(/\.(?:mp4|m3u8|mkv|webm|mov|m4v|ts|avi)$/i, '');
    const cleaned = withoutExt
      .replace(/[._+-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length >= 2 && !/^[a-f0-9-]{24,}$/i.test(cleaned)) {
      return cleaned.slice(0, 80);
    }
    const hostLabel = parsed.hostname.replace(/^www\./i, '');
    return `Stream ${fallbackIndex} (${hostLabel})`;
  } catch {
    return `Stream ${fallbackIndex}`;
  }
}

export function detectBulkInputFormat(rawInput: string): DetectedBulkFormat {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return 'empty';
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) return 'json';

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) return 'empty';

  const linkLinesCount = lines.filter(
    (line) => /https?:\/\/\S+/i.test(line)
  ).length;
  if (linkLinesCount > 0 && linkLinesCount >= lines.length / 2) {
    return 'links';
  }

  return 'csv';
}

function stripTrailingCommasFromJson(raw: string): string {
  return raw.replace(/,\s*([}\]])/g, '$1');
}

function tryParseJsonPayload(rawInput: string): any[] {
  const trimmed = rawInput.trim();
  const candidates: string[] = [trimmed, stripTrailingCommasFromJson(trimmed)];

  // Handle newline-delimited or concatenated JSON objects: `{...}\n{...}`
  if (trimmed.startsWith('{') && !trimmed.endsWith('}') === false) {
    const wrapped = `[${trimmed.replace(/\}\s*,?\s*\{/g, '},{')}]`;
    candidates.push(wrapped, stripTrailingCommasFromJson(wrapped));
  }

  let parsed: any = undefined;
  let lastError: unknown = null;
  for (const candidate of candidates) {
    try {
      parsed = JSON.parse(candidate);
      break;
    } catch (err) {
      lastError = err;
    }
  }

  if (parsed === undefined) {
    throw new Error(
      `Invalid JSON input: ${lastError instanceof Error ? lastError.message : 'Unable to parse JSON'}. Please check brackets/quotes.`
    );
  }

  if (Array.isArray(parsed)) {
    return parsed;
  }

  if (parsed && typeof parsed === 'object') {
    const wrappedArray =
      parsed.items ||
      parsed.data ||
      parsed.results ||
      parsed.movies ||
      parsed.moviesList ||
      parsed.anime ||
      parsed.animeList ||
      parsed.episodes;
    if (Array.isArray(wrappedArray)) {
      return wrappedArray;
    }
    return [parsed];
  }

  throw new Error('JSON input must be an object or array of objects.');
}

/**
 * RFC-4180 compliant CSV parser handling quoted fields with commas and escaped quotes ("").
 */
export function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  const text = csvText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const nextChar = text[i + 1];

    if (inQuotes) {
      if (char === '"' && nextChar === '"') {
        currentField += '"';
        i++;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        currentField += char;
      }
    } else {
      if (char === '"') {
        inQuotes = true;
      } else if (char === ',') {
        currentRow.push(currentField.trim());
        currentField = '';
      } else if (char === '\n') {
        currentRow.push(currentField.trim());
        if (currentRow.some((cell) => cell.length > 0)) {
          rows.push(currentRow);
        }
        currentRow = [];
        currentField = '';
      } else {
        currentField += char;
      }
    }
  }

  currentRow.push(currentField.trim());
  if (currentRow.some((cell) => cell.length > 0)) {
    rows.push(currentRow);
  }

  return rows;
}

function isCsvHeaderRow(row: string[], targetType: BulkImportTargetType): boolean {
  if (!row || row.length === 0) return false;
  const joined = row.map((c) => c.toLowerCase().trim());
  if (targetType === 'episode') {
    return (
      (joined[0] === 'season' || joined[0] === 'seasonnumber') &&
      (joined[1] === 'episode' || joined[1] === 'episodenumber')
    );
  }
  return (
    joined[0] === 'title' ||
    joined[0] === 'name' ||
    (joined.includes('title') && (joined.includes('posterurl') || joined.includes('description') || joined.includes('videourl')))
  );
}

function parseListField(val: any, fallback: string[]): string[] {
  if (Array.isArray(val)) {
    const list = val.map((v) => String(v || '').trim()).filter(Boolean);
    return list.length > 0 ? list : fallback;
  }
  if (typeof val === 'string' && val.trim()) {
    const list = val
      .split(/[;|]/)
      .map((v) => v.trim())
      .filter(Boolean);
    return list.length > 0 ? list : fallback;
  }
  return fallback;
}

function extractVideoUrlFromObject(obj: Record<string, any>): string {
  const candidates = [
    obj.videoUrl,
    obj.video_url,
    obj.streamUrl,
    obj.stream_url,
    obj.url,
    obj.link,
    obj.src,
    obj.file,
    obj.embedUrl,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim();
  }
  if (Array.isArray(obj.servers)) {
    for (const s of obj.servers) {
      if (s && typeof s.url === 'string' && s.url.trim()) return s.url.trim();
    }
  }
  return '';
}

function resolveObjectTitle(obj: Record<string, any>, fallbackIndex: number, videoUrl: string): string {
  const candidates = [obj.title, obj.name, obj.movieName, obj.animeTitle, obj.label];
  for (const c of candidates) {
    if (typeof c === 'string') {
      const stripped = stripTitleLabelPrefix(c);
      if (stripped && !isMalformedJsonFragmentTitle(stripped)) {
        return stripped;
      }
    }
  }
  if (videoUrl) {
    return deriveTitleFromStreamUrl(videoUrl, fallbackIndex);
  }
  return '';
}

export function parseBulkAnimeInput(rawInput: string): BulkParseResult<Anime> {
  const format = detectBulkInputFormat(rawInput);
  if (format === 'empty') return { format, items: [], skipped: 0 };

  const now = Date.now();
  const items: Anime[] = [];
  let skipped = 0;

  if (format === 'json') {
    const rawObjects = tryParseJsonPayload(rawInput);
    rawObjects.forEach((raw, idx) => {
      if (!raw || typeof raw !== 'object') {
        skipped++;
        return;
      }
      const videoUrl = extractVideoUrlFromObject(raw);
      const title = resolveObjectTitle(raw, idx + 1, videoUrl);
      if (!title || isMalformedJsonFragmentTitle(title)) {
        skipped++;
        return;
      }
      const posterUrl = String(
        raw.posterUrl || raw.poster_url || raw.poster || raw.image || raw.thumbnailUrl || raw.thumbnail || ''
      ).trim();
      const bannerUrl = String(
        raw.bannerUrl || raw.backdropUrl || raw.backdrop_url || raw.banner || posterUrl
      ).trim();

      items.push({
        id:
          typeof raw.id === 'string' && raw.id.trim() && !isMalformedJsonFragmentTitle(raw.id)
            ? raw.id.trim()
            : `anime-${now}-${idx + 1}`,
        title,
        description: String(raw.description || raw.overview || raw.synopsis || `${title} — Streaming on AniVora.`).trim(),
        posterUrl,
        bannerUrl,
        rating: Number(raw.rating) > 0 ? Number(raw.rating) : 4.8,
        releaseYear: Number(raw.releaseYear || raw.year) > 1900 ? Number(raw.releaseYear || raw.year) : 2025,
        genres: parseListField(raw.genres, ['Action', 'Fantasy']),
        totalSeasons: Number(raw.totalSeasons || raw.seasons) >= 1 ? Number(raw.totalSeasons || raw.seasons) : 1,
        totalEpisodes: Number(raw.totalEpisodes || raw.episodes) >= 1 ? Number(raw.totalEpisodes || raw.episodes) : 12,
        audioLanguages: parseListField(raw.audioLanguages || raw.languages, ['Japanese', 'Hindi Dub', 'English Sub']),
        videoUrl,
        category: typeof raw.category === 'string' ? raw.category.trim() : 'Anime',
        type: (raw.type as Anime['type']) || 'TV Series',
        tmdbId: Number(raw.tmdbId) > 0 ? Number(raw.tmdbId) : undefined,
        isFeatured: raw.isFeatured ?? true,
        isTrending: raw.isTrending ?? true,
        isPopular: raw.isPopular ?? true,
        published: raw.published ?? true,
        isAdminPost: true,
      });
    });
    return { format, items, skipped };
  }

  if (format === 'links') {
    const lines = rawInput
      .trim()
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    lines.forEach((line, idx) => {
      const pipeMatch = line.match(TITLE_PIPE_URL_REGEX);
      const url = pipeMatch ? pipeMatch[2].trim() : line;
      const title = pipeMatch ? pipeMatch[1].trim() : deriveTitleFromStreamUrl(url, idx + 1);
      if (!url || !/^https?:\/\//i.test(url) || isMalformedJsonFragmentTitle(title)) {
        skipped++;
        return;
      }
      items.push({
        id: `anime-${now}-${idx + 1}`,
        title,
        description: `${title} — Direct Stream`,
        posterUrl: '',
        bannerUrl: '',
        rating: 4.8,
        releaseYear: 2025,
        genres: ['Anime', 'Action'],
        totalSeasons: 1,
        totalEpisodes: 1,
        audioLanguages: ['Hindi Dub', 'Japanese'],
        videoUrl: url,
        category: 'Anime',
        type: 'TV Series',
        isFeatured: true,
        isTrending: true,
        isPopular: true,
        published: true,
        isAdminPost: true,
      });
    });
    return { format, items, skipped };
  }

  // CSV format
  const rows = parseCsvRows(rawInput);
  if (rows.length === 0) return { format, items: [], skipped: 0 };
  const startIdx = isCsvHeaderRow(rows[0], 'anime') ? 1 : 0;

  for (let i = startIdx; i < rows.length; i++) {
    const parts = rows[i];
    if (!parts || parts.length === 0) {
      skipped++;
      continue;
    }
    // Single column URL row inside CSV input
    if (parts.length === 1 && STREAM_URL_LINE_REGEX.test(parts[0])) {
      const url = parts[0];
      items.push({
        id: `anime-${now}-${i + 1}`,
        title: deriveTitleFromStreamUrl(url, items.length + 1),
        description: 'Direct Stream',
        posterUrl: '',
        bannerUrl: '',
        rating: 4.8,
        releaseYear: 2025,
        genres: ['Action', 'Fantasy'],
        totalSeasons: 1,
        totalEpisodes: 1,
        audioLanguages: ['Hindi Dub', 'English'],
        videoUrl: url,
        isFeatured: true,
        isTrending: true,
        isPopular: true,
        published: true,
        isAdminPost: true,
      });
      continue;
    }

    const title = (parts[0] || '').trim();
    if (!title || isMalformedJsonFragmentTitle(title)) {
      skipped++;
      continue;
    }

    items.push({
      id: `anime-${now}-${i + 1}`,
      title,
      description: parts[1] || `${title} description.`,
      posterUrl: parts[2] || '',
      bannerUrl: parts[3] || parts[2] || '',
      rating: parts[4] && Number(parts[4]) > 0 ? Number(parts[4]) : 4.8,
      releaseYear: parts[5] && Number(parts[5]) > 1900 ? Number(parts[5]) : 2025,
      genres: parseListField(parts[6], ['Action', 'Fantasy']),
      totalSeasons: parts[7] && Number(parts[7]) >= 1 ? Number(parts[7]) : 1,
      totalEpisodes: parts[8] && Number(parts[8]) >= 1 ? Number(parts[8]) : 12,
      audioLanguages: parseListField(parts[9], ['Japanese', 'Hindi Dub', 'English Sub']),
      videoUrl: parts[10] || '',
      isFeatured: true,
      isTrending: true,
      isPopular: true,
      published: true,
      isAdminPost: true,
    });
  }

  if (items.length === 0 && skipped > 0 && /[{[]|"id"\s*:/.test(rawInput)) {
    throw new Error('Malformed JSON detected inside CSV input. Please paste valid JSON `[{...}]` or clean CSV rows.');
  }

  return { format, items, skipped };
}

export function parseBulkMoviesInput(rawInput: string): BulkParseResult<Movie> {
  const format = detectBulkInputFormat(rawInput);
  if (format === 'empty') return { format, items: [], skipped: 0 };

  const now = Date.now();
  const items: Movie[] = [];
  let skipped = 0;

  if (format === 'json') {
    const rawObjects = tryParseJsonPayload(rawInput);
    rawObjects.forEach((raw, idx) => {
      if (!raw || typeof raw !== 'object') {
        skipped++;
        return;
      }
      const videoUrl = extractVideoUrlFromObject(raw);
      const title = resolveObjectTitle(raw, idx + 1, videoUrl);
      if (!title || isMalformedJsonFragmentTitle(title)) {
        skipped++;
        return;
      }
      const posterUrl = String(
        raw.posterUrl || raw.poster_url || raw.poster || raw.image || raw.thumbnailUrl || raw.thumbnail || ''
      ).trim();
      const bannerUrl = String(
        raw.bannerUrl || raw.backdropUrl || raw.backdrop_url || raw.banner || posterUrl
      ).trim();

      items.push({
        id:
          typeof raw.id === 'string' && raw.id.trim() && !isMalformedJsonFragmentTitle(raw.id)
            ? raw.id.trim()
            : `movie-${now}-${idx + 1}`,
        title,
        description: String(raw.description || raw.overview || raw.synopsis || `${title} — Full Stream on AniVora.`).trim(),
        posterUrl,
        bannerUrl,
        rating: Number(raw.rating) > 0 ? Number(raw.rating) : 4.8,
        releaseYear: Number(raw.releaseYear || raw.year) > 1900 ? Number(raw.releaseYear || raw.year) : 2025,
        duration: String(raw.duration || '1h 55m').trim(),
        videoUrl,
        audioLanguages: parseListField(raw.audioLanguages || raw.languages, ['Hindi Dub', 'English']),
        genres: parseListField(raw.genres, ['Action', 'Movie']),
        category: typeof raw.category === 'string' ? raw.category.trim() : undefined,
        tmdbId: Number(raw.tmdbId) > 0 ? Number(raw.tmdbId) : undefined,
        published: raw.published ?? true,
        isApproved: true,
        isPopular: true,
        isTrending: true,
        isAdminPost: true,
      });
    });
    return { format, items, skipped };
  }

  if (format === 'links') {
    const lines = rawInput
      .trim()
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    lines.forEach((line, idx) => {
      const pipeMatch = line.match(TITLE_PIPE_URL_REGEX);
      const url = pipeMatch ? pipeMatch[2].trim() : line;
      const title = pipeMatch ? pipeMatch[1].trim() : deriveTitleFromStreamUrl(url, idx + 1);
      if (!url || !/^https?:\/\//i.test(url) || isMalformedJsonFragmentTitle(title)) {
        skipped++;
        return;
      }
      items.push({
        id: `movie-${now}-${idx + 1}`,
        title,
        description: `${title} — Direct Stream`,
        posterUrl: '',
        bannerUrl: '',
        rating: 4.8,
        releaseYear: 2025,
        duration: 'Full Stream',
        videoUrl: url,
        audioLanguages: ['Hindi Dub', 'English'],
        genres: ['Action', 'Movie'],
        published: true,
        isApproved: true,
        isPopular: true,
        isTrending: true,
        isAdminPost: true,
      });
    });
    return { format, items, skipped };
  }

  const rows = parseCsvRows(rawInput);
  if (rows.length === 0) return { format, items: [], skipped: 0 };
  const startIdx = isCsvHeaderRow(rows[0], 'movie') ? 1 : 0;

  for (let i = startIdx; i < rows.length; i++) {
    const parts = rows[i];
    if (!parts || parts.length === 0) {
      skipped++;
      continue;
    }
    if (parts.length === 1 && STREAM_URL_LINE_REGEX.test(parts[0])) {
      const url = parts[0];
      items.push({
        id: `movie-${now}-${i + 1}`,
        title: deriveTitleFromStreamUrl(url, items.length + 1),
        description: 'Direct Stream',
        posterUrl: '',
        bannerUrl: '',
        rating: 4.8,
        releaseYear: 2025,
        duration: 'Full Stream',
        videoUrl: url,
        audioLanguages: ['Hindi Dub', 'English'],
        genres: ['Action', 'Movie'],
        published: true,
        isApproved: true,
        isPopular: true,
        isTrending: true,
        isAdminPost: true,
      });
      continue;
    }

    const title = (parts[0] || '').trim();
    if (!title || isMalformedJsonFragmentTitle(title)) {
      skipped++;
      continue;
    }

    items.push({
      id: `movie-${now}-${i + 1}`,
      title,
      description: parts[1] || `${title} — Full Stream`,
      posterUrl: parts[2] || '',
      bannerUrl: parts[3] || parts[2] || '',
      rating: parts[4] && Number(parts[4]) > 0 ? Number(parts[4]) : 4.8,
      releaseYear: parts[5] && Number(parts[5]) > 1900 ? Number(parts[5]) : 2025,
      duration: parts[6] || '1h 55m',
      videoUrl: parts[7] || '',
      audioLanguages: parseListField(parts[8], ['Hindi Dub', 'English']),
      genres: parseListField(parts[9], ['Action', 'Movie']),
      published: true,
      isApproved: true,
      isPopular: true,
      isTrending: true,
      isAdminPost: true,
    });
  }

  if (items.length === 0 && skipped > 0 && /[{[]|"id"\s*:/.test(rawInput)) {
    throw new Error('Malformed JSON detected inside CSV input. Please paste valid JSON `[{...}]` or clean CSV rows.');
  }

  return { format, items, skipped };
}

function parseNumericEpisodeField(rawVal: unknown, fallbackNum: number): number {
  if (typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal >= 1) {
    return Math.floor(rawVal);
  }
  if (typeof rawVal === 'string') {
    const trimmed = rawVal.trim();
    if (/^\d{1,4}$/.test(trimmed)) {
      const n = parseInt(trimmed, 10);
      if (n >= 1) return n;
    }
    const m =
      trimmed.match(/s\d{1,2}\s*[-_.]?\s*e(\d{1,4})\b/i) ||
      trimmed.match(/\b(?:episode|ep)\s*[-_.:#]*\s*(\d{1,4})\b/i) ||
      trimmed.match(/(\d{1,4})/);
    if (m && m[1]) {
      const n = parseInt(m[1], 10);
      if (n >= 1) return n;
    }
  }
  return fallbackNum;
}

export function parseBulkEpisodesInput(rawInput: string): BulkParseResult<ParsedBulkEpisodeRow> {
  const trimmedInput = String(rawInput || '').trim();
  if (!trimmedInput) return { format: 'empty', items: [], skipped: 0 };

  const format = detectBulkInputFormat(trimmedInput);

  if (format === 'json') {
    const items: ParsedBulkEpisodeRow[] = [];
    const usedSeqKeys = new Set<string>();
    let skipped = 0;
    try {
      const rawObjects = tryParseJsonPayload(trimmedInput);
      rawObjects.forEach((raw, idx) => {
        if (!raw || typeof raw !== 'object') {
          skipped++;
          return;
        }
        const videoUrl = extractVideoUrlFromObject(raw);
        if (!videoUrl || !/^(?:https?:\/\/|\/api\/stream\/)/i.test(videoUrl)) {
          skipped++;
          return;
        }
        const seasonNum = parseNumericEpisodeField(raw.seasonNumber || raw.season, 1);
        const hasExplicitEp = Boolean(
          raw.episodeNumber !== undefined || raw.episode !== undefined || raw.ep !== undefined
        );
        let epNum = parseNumericEpisodeField(raw.episodeNumber || raw.episode || raw.ep, idx + 1);
        while (usedSeqKeys.has(`s${seasonNum}e${epNum}`)) {
          epNum++;
        }
        usedSeqKeys.add(`s${seasonNum}e${epNum}`);

        const title = resolveObjectTitle(raw, epNum, videoUrl) || `Episode ${epNum}`;
        if (isMalformedJsonFragmentTitle(title)) {
          skipped++;
          return;
        }
        items.push({
          seasonNumber: seasonNum,
          episodeNumber: epNum,
          hasExplicitEpisodeNumber: hasExplicitEp,
          title,
          duration: String(raw.duration || '24m').trim(),
          thumbnailUrl: String(raw.thumbnailUrl || raw.thumbnail || raw.posterUrl || '').trim(),
          videoUrl,
          audioLanguage: String(raw.audioLanguage || raw.language || 'Hindi Dub').trim(),
          quality: (raw.quality as Episode['quality']) || '1080p',
        });
      });
      return { format, items, skipped };
    } catch {
      // If JSON parsing fails, fall through to line-based parsing below
    }
  }

  // Universal Line-by-Line Parser for Links, Pipes, Dashes, Colons, and CSV Rows
  const items: ParsedBulkEpisodeRow[] = [];
  const usedSeqKeys = new Set<string>();
  let skipped = 0;

  const rawLines = trimmedInput
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  rawLines.forEach((line, lineIndex) => {
    // 1. Check for standard CSV header
    if (lineIndex === 0 && isCsvHeaderRow([line], 'episode')) {
      return;
    }

    // 2. Extract any HTTP/HTTPS or local /api/stream/ video URL on this line
    const urlMatch =
      line.match(/(https?:\/\/[^\s"'<>\]\)]+|\/api\/stream\/[^\s"'<>\]\)]+)/i) ||
      line.match(/(https?:\/\/[^\s"',]+)/i);
    if (!urlMatch || !urlMatch[1]) {
      skipped++;
      return;
    }

    const videoUrl = urlMatch[1].replace(/[),.;]+$/, '').trim();
    if (!/^(?:https?:\/\/|\/api\/stream\/)/i.test(videoUrl)) {
      skipped++;
      return;
    }

    // 3. Extract text around the URL to derive title, season, and episode number
    const textWithoutUrl = line.replace(videoUrl, '').trim();
    const cleanRemainder = textWithoutUrl
      .replace(/^["'\s,|:;-]+|["'\s,|:;-]+$/g, '')
      .trim();

    let seasonNum = 1;
    let epNum = items.length + 1;
    let candidateTitle = '';

    // Check for explicit S01E05, Season 1 Episode 5, Ep 5, or leading "05."/"5)" numbering (avoid years like 2024/1080p)
    const explicitSeMatch =
      cleanRemainder.match(/s(?:eason)?\s*(\d{1,2})\s*[-_. ]*\s*(?:e(?:p(?:isode)?)?|#)\s*(\d{1,4})\b/i) ||
      cleanRemainder.match(/\b(?:episode|ep)\s*[-_.:#]*\s*(\d{1,4})\b/i) ||
      cleanRemainder.match(/^\s*(\d{1,3})\s*[.):\-–]\s*/);

    let hasExplicitEp = false;
    if (explicitSeMatch) {
      hasExplicitEp = true;
      if (explicitSeMatch.length >= 3 && explicitSeMatch[2]) {
        seasonNum = Math.max(1, parseInt(explicitSeMatch[1], 10));
        epNum = Math.max(1, parseInt(explicitSeMatch[2], 10));
      } else if (explicitSeMatch[1]) {
        epNum = Math.max(1, parseInt(explicitSeMatch[1], 10));
      }
    } else {
      // Check URL filename for explicit S01E05 or Ep05 pattern as secondary hint
      const urlSeMatch =
        videoUrl.match(/[/_.-]s(\d{1,2})e(\d{1,4})\b/i) ||
        videoUrl.match(/[/_.-](?:ep|episode)[_-]?(\d{1,4})\b/i);
      if (urlSeMatch) {
        hasExplicitEp = true;
        if (urlSeMatch.length >= 3 && urlSeMatch[2]) {
          seasonNum = Math.max(1, parseInt(urlSeMatch[1], 10));
          epNum = Math.max(1, parseInt(urlSeMatch[2], 10));
        } else if (urlSeMatch[1]) {
          epNum = Math.max(1, parseInt(urlSeMatch[1], 10));
        }
      }
    }

    // Never allow two separate posted links to overwrite each other at the same (season, episode) key
    while (usedSeqKeys.has(`s${seasonNum}e${epNum}`)) {
      epNum++;
    }
    usedSeqKeys.add(`s${seasonNum}e${epNum}`);

    if (cleanRemainder && !isMalformedJsonFragmentTitle(cleanRemainder)) {
      // Check if delimiter separated (e.g. "Episode 1 | ...", "Episode 1, ...")
      const titleParts = cleanRemainder.split(/[|｜,;]/).map((p) => p.trim()).filter(Boolean);
      candidateTitle = stripTitleLabelPrefix(titleParts[0] || cleanRemainder);
    }

    if (!candidateTitle) {
      candidateTitle = `Episode ${epNum}`;
    }

    // Ensure candidateTitle is clean
    if (isMalformedJsonFragmentTitle(candidateTitle)) {
      candidateTitle = `Episode ${epNum}`;
    }

    items.push({
      seasonNumber: seasonNum,
      episodeNumber: epNum,
      hasExplicitEpisodeNumber: hasExplicitEp,
      title: candidateTitle,
      duration: '24m',
      thumbnailUrl: '',
      videoUrl,
      audioLanguage: 'Hindi Dub',
      quality: '1080p',
    });
  });

  return { format: items.length > 0 ? (format === 'json' ? 'json' : 'links') : format, items, skipped };
}
