// ==========================================================
// KEYLESS WIKIPEDIA / WIKIMEDIA REST v1 BYPASS SERVICE
// Fetches Real Actor/Director Photos & Clean Movie Summaries
// Directly from https://en.wikipedia.org/api/rest_v1/page/summary/{Name}
// ==========================================================

export interface WikiCastProfile {
  id: string;
  name: string;
  role: string;
  photoUrl: string;
}

export interface WikiMovieEnrichment {
  cleanSynopsis?: string;
  director?: string;
  actors: string[];
}

const WIKI_PHOTO_CACHE_KEY = 'anivora_wiki_actor_photos_v2';
const inMemoryPhotoCache = new Map<string, string>();
const inFlightPhotoLookups = new Map<string, Promise<string>>();
const inMemoryMovieWikiCache = new Map<string, WikiMovieEnrichment | null>();
const inFlightMovieWikiLookups = new Map<string, Promise<WikiMovieEnrichment | null>>();

// Load cached actor photos from localStorage on init
if (typeof window !== 'undefined') {
  try {
    const raw = localStorage.getItem(WIKI_PHOTO_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        Object.entries(parsed).forEach(([k, v]) => {
          if (typeof v === 'string' && v.startsWith('http')) {
            inMemoryPhotoCache.set(k, v);
          }
        });
      }
    }
  } catch {
    // ignore storage errors
  }
}

function persistPhotoCache(): void {
  if (typeof window === 'undefined') return;
  try {
    const obj: Record<string, string> = {};
    inMemoryPhotoCache.forEach((v, k) => {
      if (v && !v.includes('ui-avatars.com')) {
        obj[k] = v;
      }
    });
    localStorage.setItem(WIKI_PHOTO_CACHE_KEY, JSON.stringify(obj));
  } catch {
    // ignore quota errors
  }
}

// Common Indian & International actor/director Wikipedia article slug overrides
const WIKIPEDIA_SLUG_OVERRIDES: Record<string, string> = {
  nithin: 'Nithiin',
  nithiin: 'Nithiin',
  'rashmika mandanna': 'Rashmika_Mandanna',
  'venky kudumula': 'Venky_Kudumula',
  'anant nag': 'Anant_Nag',
  'jisshu sengupta': 'Jisshu_Sengupta',
  'vennela kishore': 'Vennela_Kishore',
  'sampath raj': 'Sampath_Raj',
  'allu arjun': 'Allu_Arjun',
  'ram charan': 'Ram_Charan',
  'jr ntr': 'N._T._Rama_Rao_Jr.',
  'jr. ntr': 'N._T._Rama_Rao_Jr.',
  'n. t. rama rao jr.': 'N._T._Rama_Rao_Jr.',
  prabhas: 'Prabhas',
  yash: 'Yash_(actor)',
  nani: 'Nani_(actor)',
  vijay: 'Vijay_(actor)',
  'thalapathy vijay': 'Vijay_(actor)',
  'vijay sethupathi': 'Vijay_Sethupathi',
  'vijay deverakonda': 'Vijay_Deverakonda',
  suriya: 'Suriya',
  karthi: 'Karthi',
  dhanush: 'Dhanush',
  vikram: 'Vikram_(actor)',
  'chiyaan vikram': 'Vikram_(actor)',
  samantha: 'Samantha_Ruth_Prabhu',
  'samantha ruth prabhu': 'Samantha_Ruth_Prabhu',
  nayanthara: 'Nayanthara',
  'kajal aggarwal': 'Kajal_Aggarwal',
  tamannaah: 'Tamannaah_Bhatia',
  'tamannaah bhatia': 'Tamannaah_Bhatia',
  'pooja hegde': 'Pooja_Hegde',
  'anushka shetty': 'Anushka_Shetty',
  'ram pothineni': 'Ram_Pothineni',
  'ravi teja': 'Ravi_Teja',
  'mahesh babu': 'Mahesh_Babu',
  'pawan kalyan': 'Pawan_Kalyan',
  'chiranjeevi': 'Chiranjeevi',
  'nagarjuna': 'Nagarjuna_(actor)',
  'venkatesh': 'Venkatesh_(actor)',
  'nandamuri balakrishna': 'Nandamuri_Balakrishna',
  'bellamkonda sreenivas': 'Bellamkonda_Sreenivas',
  'bellamkonda sai sreenivas': 'Bellamkonda_Sreenivas',
  sharwanand: 'Sharwanand',
  'varun tej': 'Varun_Tej',
  'sai dharam tej': 'Sai_Durgha_Tej',
  gopichand: 'Gopichand_(actor)',
  'nitin': 'Nithiin',
  'nikhil siddhartha': 'Nikhil_Siddhartha',
  'adivi sesh': 'Adivi_Sesh',
  'naveen polishetty': 'Naveen_Polishetty',
  'dulquer salmaan': 'Dulquer_Salmaan',
  'fahadh faasil': 'Fahadh_Faasil',
  'prithviraj sukumaran': 'Prithviraj_Sukumaran',
  'tovino thomas': 'Tovino_Thomas',
  'mohanlal': 'Mohanlal',
  'mammootty': 'Mammootty',
  'sudeep': 'Sudeep',
  'kiccha sudeep': 'Sudeep',
  'upendra': 'Upendra_(actor)',
  'rishab shetty': 'Rishab_Shetty',
  'rakshit shetty': 'Rakshit_Shetty',
  'shah rukh khan': 'Shah_Rukh_Khan',
  'salman khan': 'Salman_Khan',
  'aamir khan': 'Aamir_Khan',
  'akshay kumar': 'Akshay_Kumar',
  'ajay devgn': 'Ajay_Devgn',
  'hrithik roshan': 'Hrithik_Roshan',
  'ranbir kapoor': 'Ranbir_Kapoor',
  'ranveer singh': 'Ranveer_Singh',
  'shahid kapoor': 'Shahid_Kapoor',
  'tiger shroff': 'Tiger_Shroff',
  'vidyut jammwal': 'Vidyut_Jammwal',
  'john abraham': 'John_Abraham',
  'amitabh bachchan': 'Amitabh_Bachchan',
  'deepika padukone': 'Deepika_Padukone',
  'alia bhatt': 'Alia_Bhatt',
  'katrina kaif': 'Katrina_Kaif',
  'shraddha kapoor': 'Shraddha_Kapoor',
  'kiara advani': 'Kiara_Advani',
  'kriti sanon': 'Kriti_Sanon',
  'srinidhi shetty': 'Srinidhi_Shetty',
  'sanjay dutt': 'Sanjay_Dutt',
  'raveena tandon': 'Raveena_Tandon',
  'shruti haasan': 'Shruti_Haasan',
  'kamal haasan': 'Kamal_Haasan',
  'rajinikanth': 'Rajinikanth',
  's. s. rajamouli': 'S._S._Rajamouli',
  'prashanth neel': 'Prashanth_Neel',
  'sukumar': 'Sukumar',
  'atlee': 'Atlee_(director)',
  'trivikram srinivas': 'Trivikram_Srinivas',
  'koratala siva': 'Koratala_Siva',
  'boyapati srinu': 'Boyapati_Srinu',
  'puri jagannadh': 'Puri_Jagannadh',
  'harish shankar': 'Harish_Shankar',
  'anil ravipudi': 'Anil_Ravipudi',
  'vamshi paidipally': 'Vamshi_Paidipally',
  'lokesh kanagaraj': 'Lokesh_Kanagaraj',
  'nelson dilipkumar': 'Nelson_Dilipkumar',
  'nag ashwin': 'Nag_Ashwin',
  'sandeep reddy vanga': 'Sandeep_Reddy_Vanga',
  'rohit shetty': 'Rohit_Shetty',
  'siddharth anand': 'Siddharth_Anand',
  'christopher nolan': 'Christopher_Nolan',
  'makoto shinkai': 'Makoto_Shinkai',
  'hayao miyazaki': 'Hayao_Miyazaki',
};

function buildFallbackAvatarUrl(name: string): string {
  return `https://ui-avatars.com/api/?name=${encodeURIComponent(name || 'Actor')}&background=1C1C1E&color=ffffff&bold=true`;
}

function normalizeDirectActorPhoto(url: string): string {
  if (!url || !url.startsWith('http')) return '';
  // Serve Wikimedia / TMDB CDN thumbnails directly (fast HTTP/2 + browser cache) without slow third-party proxies
  return url.replace(/^http:\/\//i, 'https://');
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 2400): Promise<any | null> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? window.setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: controller?.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    if (timer !== null) window.clearTimeout(timer);
  }
}

async function fetchSummaryJson(slugOrTitle: string): Promise<any | null> {
  const formatted = slugOrTitle.trim().replace(/\s+/g, '_');
  return fetchJsonWithTimeout(
    `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(formatted)}`,
    2200
  );
}

const SYNTHETIC_CAST_PATTERNS =
  /^(?:main cast|voice cast ensemble|anivora production team|series director|production crew|supporting cast|cast|unknown)$/i;

/**
 * Fetches real actor/director photo directly from Wikipedia REST v1 API
 * with in-flight deduplication, strict timeouts, and direct CDN thumbnails.
 */
export async function fetchWikipediaPersonPhoto(rawName: string): Promise<string> {
  const cleanName = String(rawName || '')
    .replace(/\(.*?\)/g, '')
    .replace(/[^a-zA-Z\s.'-]/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!cleanName || cleanName.length < 2 || SYNTHETIC_CAST_PATTERNS.test(cleanName) || /\blead$/i.test(cleanName)) {
    return '';
  }

  const lowerKey = cleanName.toLowerCase();
  const cached = inMemoryPhotoCache.get(lowerKey);
  if (cached !== undefined) return cached.includes('ui-avatars.com') ? '' : normalizeDirectActorPhoto(cached);

  const inFlight = inFlightPhotoLookups.get(lowerKey);
  if (inFlight) return inFlight;

  const lookupPromise = (async (): Promise<string> => {
    const primarySlug = WIKIPEDIA_SLUG_OVERRIDES[lowerKey] || cleanName.replace(/\s+/g, '_');

    // 1. Direct fast call to Wikipedia REST v1 summary
    const directData = await fetchSummaryJson(primarySlug);
    if (directData && directData.type !== 'disambiguation') {
      const thumb = directData?.thumbnail?.source || directData?.originalimage?.source;
      if (typeof thumb === 'string' && thumb.startsWith('http')) {
        const optimized = normalizeDirectActorPhoto(thumb);
        inMemoryPhotoCache.set(lowerKey, optimized);
        persistPhotoCache();
        return optimized;
      }
    }

    // 2. Single fast disambiguation check for _(actor) only if primary missed or disambiguated
    const actorSlug = `${cleanName.replace(/\s+/g, '_')}_(actor)`;
    if (actorSlug !== primarySlug) {
      const suffixedData = await fetchSummaryJson(actorSlug);
      if (suffixedData && suffixedData.type !== 'disambiguation') {
        const thumb = suffixedData?.thumbnail?.source || suffixedData?.originalimage?.source;
        if (typeof thumb === 'string' && thumb.startsWith('http')) {
          const optimized = normalizeDirectActorPhoto(thumb);
          inMemoryPhotoCache.set(lowerKey, optimized);
          persistPhotoCache();
          return optimized;
        }
      }
    }

    inMemoryPhotoCache.set(lowerKey, '');
    return '';
  })();

  inFlightPhotoLookups.set(lowerKey, lookupPromise);
  try {
    return await lookupPromise;
  } finally {
    inFlightPhotoLookups.delete(lowerKey);
  }
}

const WIKI_TITLE_STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'with', 'in', 'on', 'to', 'and', 'or', 'for', 'from', 'at', 'by', 'is', 'it', 'as', 'film', 'series', 'anime', 'tv',
]);

function doesWikiTitleMatch(candidateTitle: string | undefined, targetTitle: string): boolean {
  const norm = (s: string) =>
    String(s || '')
      .toLowerCase()
      .replace(/\([^)]*\)/g, ' ')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const c = norm(candidateTitle || '');
  const t = norm(targetTitle);
  if (!c || !t) return false;
  if (c === t || c.includes(t) || t.includes(c)) return true;
  const targetTokens = t
    .split(' ')
    .filter((w) => w.length >= 2 && !WIKI_TITLE_STOPWORDS.has(w));
  if (targetTokens.length === 0) return false;
  const candSet = new Set(c.split(' ').filter(Boolean));
  const matched = targetTokens.filter((w) => candSet.has(w)).length;
  return matched >= Math.ceil(targetTokens.length * 0.75);
}

/**
 * Fetches clean plot summary, director, and main cast names for a movie/show from Wikipedia REST API
 * without any API key.
 */
export async function fetchWikipediaMovieEnrichment(cleanTitle: string): Promise<WikiMovieEnrichment | null> {
  const title = String(cleanTitle || '').trim();
  if (!title || title.length < 2) return null;

  const cacheKey = `${title.toLowerCase()}:v2`;
  if (inMemoryMovieWikiCache.has(cacheKey)) {
    return inMemoryMovieWikiCache.get(cacheKey) ?? null;
  }

  const existing = inFlightMovieWikiLookups.get(cacheKey);
  if (existing) return existing;

  const parseFilmExtract = (extract: string): WikiMovieEnrichment | null => {
    if (!extract || typeof extract !== 'string' || extract.length < 30) return null;
    if (!/\b(?:film|movie|series|anime|directed|starring|stars|television)\b/i.test(extract)) {
      return null;
    }

    let director: string | undefined;
    const dirMatch = extract.match(
      /\b(?:directed\s+by|written\s+and\s+directed\s+by)\s+([A-Z][A-Za-z.]+(?:\s+[A-Z][A-Za-z.]+){0,3})/
    );
    if (dirMatch && dirMatch[1]) {
      director = dirMatch[1].replace(/\s+(?:and|while|who|under|produced).*$/i, '').trim();
    }

    const actors: string[] = [];
    const starsPatterns = [
      /\b(?:film\s+|it\s+|movie\s+)?(?:stars|starring|features)\s+([^.;]+?)(?:,\s*while\b|\s+in\s+(?:the\s+)?(?:lead|titular|main)\b|\.|$)/i,
      /\bwhile\s+([A-Z][^.;]+?)\s+play\s+(?:supporting|key|important|prominent)\s+roles/i,
    ];

    for (const pat of starsPatterns) {
      const m = extract.match(pat);
      if (m && m[1]) {
        const parts = m[1]
          .split(/,|\band\b/i)
          .map((p) =>
            p
              .replace(/\b(?:in\s+the\s+titular\s+role|in\s+lead\s+roles?|alongside|with|as\s+[A-Z][a-z]+)\b/gi, '')
              .trim()
          )
          .filter((p) => /^[A-Z][A-Za-z.\s'-]{2,35}$/.test(p));
        for (const actorName of parts) {
          if (!actors.includes(actorName)) {
            actors.push(actorName);
          }
        }
      }
    }

    return {
      cleanSynopsis: extract.trim(),
      director,
      actors: actors.slice(0, 8),
    };
  };

  const pending = (async (): Promise<WikiMovieEnrichment | null> => {
    // Query primary candidates in parallel (1 round trip instead of 3 sequential waits)
    const candidates = [`${title}_(film)`, `${title}_(TV_series)`, title];
    const summaries = await Promise.all(candidates.map((cand) => fetchSummaryJson(cand)));
    for (let i = 0; i < summaries.length; i++) {
      const data = summaries[i];
      if (
        data &&
        data.type !== 'disambiguation' &&
        typeof data.extract === 'string' &&
        doesWikiTitleMatch(data.title || candidates[i], title)
      ) {
        const parsed = parseFilmExtract(data.extract);
        if (parsed) {
          inMemoryMovieWikiCache.set(cacheKey, parsed);
          return parsed;
        }
      }
    }

    inMemoryMovieWikiCache.set(cacheKey, null);
    return null;
  })();

  inFlightMovieWikiLookups.set(cacheKey, pending);
  try {
    return await pending;
  } finally {
    inFlightMovieWikiLookups.delete(cacheKey);
  }
}

/**
 * Synchronously returns any already-cached actor photo (zero network delay).
 */
export function getCachedWikipediaPersonPhoto(rawName: string): string {
  const cleanName = String(rawName || '')
    .replace(/\(.*?\)/g, '')
    .replace(/[^a-zA-Z\s.'-]/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .toLowerCase();
  if (!cleanName) return '';
  const cached = inMemoryPhotoCache.get(cleanName);
  if (!cached || cached.includes('ui-avatars.com')) return '';
  return normalizeDirectActorPhoto(cached);
}

/**
 * Resolves a list of person names + roles into WikiCastProfile items with real TMDB/Wikipedia photos.
 * Uses bounded concurrency (max 4) and only queries Wikipedia for people missing a real photo.
 */
export async function resolveWikipediaCastProfiles(
  people: Array<{ name: string; role: string; photoUrl?: string; hasRealPhoto?: boolean }>,
  maxWikiLookups: number = 8
): Promise<WikiCastProfile[]> {
  const seen = new Set<string>();
  const uniquePeople: Array<{ name: string; role: string; photoUrl?: string; hasRealPhoto?: boolean }> = [];

  for (const p of people) {
    const cleanedName = String(p.name || '')
      .replace(/\b(?:lead\s+ensemble\s+cast|original\s+voice.*|official\s+feature.*|etc\.?)\b/gi, '')
      .trim();
    if (!cleanedName || cleanedName.length < 2) continue;
    const key = cleanedName.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    uniquePeople.push({
      name: cleanedName,
      role: p.role,
      photoUrl: p.photoUrl,
      hasRealPhoto: p.hasRealPhoto,
    });
  }

  const sliced = uniquePeople.slice(0, 20);
  const results: WikiCastProfile[] = sliced.map((person, idx) => ({
    id: `wiki-cast-${idx}-${person.name.toLowerCase().replace(/\s+/g, '-')}`,
    name: person.name,
    role: person.role,
    photoUrl:
      person.hasRealPhoto && person.photoUrl
        ? person.photoUrl
        : getCachedWikipediaPersonPhoto(person.name),
  }));

  const missingIndices: number[] = [];
  for (let i = 0; i < results.length; i++) {
    if (!results[i].photoUrl && missingIndices.length < maxWikiLookups) {
      missingIndices.push(i);
    }
  }

  if (missingIndices.length === 0) return results;

  let cursor = 0;
  const worker = async () => {
    while (cursor < missingIndices.length) {
      const idx = missingIndices[cursor++];
      const person = results[idx];
      if (!person) continue;
      const fetched = await fetchWikipediaPersonPhoto(person.name);
      if (fetched) {
        results[idx] = { ...person, photoUrl: fetched };
      }
    }
  };

  const concurrency = Math.min(4, missingIndices.length);
  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  return results;
}
