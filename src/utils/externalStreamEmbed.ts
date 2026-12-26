/**
 * External web video & embed URL normalization, classification, and watch->embed conversion.
 * Ensures external/web links (xHamster, Pornhub, XVideos, Dood, Streamtape, VidSrc, embeds, etc.)
 * route directly to smooth iframe playback instead of stalling in HTML5 <video> buffering loops.
 */

/**
 * Strips any sandbox attribute or sandbox restrictions from raw iframe HTML tags
 * to ensure embeds play smoothly with zero sandbox rejection errors.
 */
export function removeSandboxFromIframeHtml(htmlString?: string): string {
  if (!htmlString || typeof htmlString !== 'string') return '';
  return htmlString.replace(/\bsandbox(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, '');
}

export function extractIframeSrc(rawInput?: string): string {
  if (!rawInput || typeof rawInput !== 'string') return '';
  let trimmed = rawInput.trim();
  if (!trimmed) return '';

  if (/<iframe[\s>]/i.test(trimmed)) {
    // Strip sandbox attributes from the iframe HTML fragment before extracting src
    const cleanIframeHtml = removeSandboxFromIframeHtml(trimmed);
    const srcMatch =
      cleanIframeHtml.match(/\bsrc\s*=\s*["']([^"']+)["']/i) ||
      cleanIframeHtml.match(/\bsrc\s*=\s*([^\s>]+)/i);
    if (srcMatch?.[1]) {
      trimmed = srcMatch[1].trim();
    }
  }

  if (trimmed.startsWith('//')) {
    trimmed = `https:${trimmed}`;
  }

  return trimmed;
}

export function hasDirectVideoExtension(rawUrl?: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed, 'https://placeholder.local');
    const pathLower = (parsed.pathname || '').toLowerCase();
    if (/\.(mp4|m3u8|webm|mkv|mov|m4v|ts|mpd|ogg|ogv|flv|avi)(?:$|\/)/i.test(pathLower)) {
      return true;
    }
  } catch {
    // fallback regex check below
  }
  return /\.(mp4|m3u8|webm|mkv|mov|m4v|ts|mpd|ogg|ogv|flv|avi)(?:$|[?#&])/i.test(trimmed.toLowerCase());
}

export function isDedicatedDirectMediaUrl(rawUrl?: string): boolean {
  const clean = extractIframeSrc(rawUrl);
  if (!clean) return false;
  const lower = clean.toLowerCase();

  if (lower.startsWith('blob:')) return true;
  if (
    lower.includes('/api/stream/uploaded-video/') ||
    lower.includes('/api/stream/mega') ||
    lower.includes('/api/stream/gdrive') ||
    lower.includes('/api/stream/render-stream') ||
    lower.includes('/api/stream/late-night/proxy') ||
    lower.includes('onrender.com') ||
    /^\/stream\/[^/]+\/[^/]+/i.test(lower)
  ) {
    return true;
  }

  if (
    /^(?:https?:\/\/)?(?:drive|docs)\.google\.com\/(?:uc|file\/d\/|open\?)/i.test(lower) ||
    lower.includes('drive.usercontent.google.com') ||
    lower.includes('dl.dropboxusercontent.com') ||
    lower.includes('dropbox.com')
  ) {
    return true;
  }

  return hasDirectVideoExtension(clean);
}

const KNOWN_EMBED_OR_WEB_HOST_RE =
  /(?:^|\.)(?:xhamster\d*|xhaccess|xhwebsite|pornhub|pornhubpremium|xvideos\d*|xnxx\d*|eporner|spankbang|redtube|youporn|streamtape|dood|d000d|ds2play|doodstream|filemoon|mixdrop|vidhide|lulustream|voe\.sx|streamwish|dailymotion\.com|dai\.ly|vimeo\.com|streamable\.com|ok\.ru|vk\.com|tnaflix|txxx|hclips|upornia|beeg|youjizz|motherless|tube8|extremetube|keezmovies|vporn|drtuber|sunporno|empflix|nuvid|4tube|fapvid|cliphunter|sexvid|hqporner|sxyprn|ixxx|vjav|javgg|supjav|missav|avgle|jable|netflav|noodlemagazine)\./i;

export function convertWebPageToEmbedUrl(rawInput?: string): {
  url: string;
  isKnownEmbedOrWebHost: boolean;
} {
  const clean = extractIframeSrc(rawInput);
  if (!clean) return { url: '', isKnownEmbedOrWebHost: false };

  const lower = clean.toLowerCase();
  if (lower.startsWith('blob:') || lower.startsWith('/api/stream/')) {
    return { url: clean, isKnownEmbedOrWebHost: false };
  }

  // Direct .mp4 / .m3u8 / Google Drive / Dropbox always remain native direct streams
  if (isDedicatedDirectMediaUrl(clean)) {
    return { url: clean, isKnownEmbedOrWebHost: false };
  }

  if (!/^https?:\/\//i.test(clean)) {
    return { url: clean, isKnownEmbedOrWebHost: false };
  }

  try {
    const parsed = new URL(clean);
    const hostLower = parsed.hostname.toLowerCase();
    const desktopHost = parsed.hostname.replace(/^(?:m|mobile)\./i, '');
    const path = parsed.pathname || '/';
    const pathLower = path.toLowerCase();

    // 1. xHamster watch page -> embed URL (preserves mirror domain e.g. xhamster.com / xhamster19.com)
    if (/(?:^|\.)(?:xhamster\d*|xhaccess|xhwebsite)\./i.test(hostLower)) {
      if (pathLower.startsWith('/embed/') || pathLower.startsWith('/xembed')) {
        return {
          url: `https://${desktopHost}${path}${parsed.search}`,
          isKnownEmbedOrWebHost: true,
        };
      }
      const videosMatch = path.match(/^\/videos\/([^/?#]+)/i);
      if (videosMatch?.[1]) {
        const slug = videosMatch[1].replace(/\/+$/, '');
        const dashParts = slug.split('-');
        const videoId = dashParts[dashParts.length - 1] || slug;
        if (videoId) {
          return {
            url: `https://${desktopHost}/embed/${encodeURIComponent(videoId)}`,
            isKnownEmbedOrWebHost: true,
          };
        }
      }
      return { url: clean, isKnownEmbedOrWebHost: true };
    }

    // 2. Pornhub watch page -> embed URL
    if (/(?:^|\.)pornhub(?:premium)?\./i.test(hostLower)) {
      const viewkey = parsed.searchParams.get('viewkey');
      if (viewkey && !pathLower.startsWith('/embed/')) {
        return {
          url: `https://${desktopHost}/embed/${encodeURIComponent(viewkey)}`,
          isKnownEmbedOrWebHost: true,
        };
      }
      return { url: clean, isKnownEmbedOrWebHost: true };
    }

    // 3. XVideos watch page -> embedframe URL
    if (/(?:^|\.)xvideos\d*\./i.test(hostLower)) {
      if (!pathLower.startsWith('/embedframe/')) {
        const xvMatch = path.match(/^\/video\.?([a-zA-Z0-9]+)/i);
        if (xvMatch?.[1]) {
          return {
            url: `https://${desktopHost}/embedframe/${encodeURIComponent(xvMatch[1])}`,
            isKnownEmbedOrWebHost: true,
          };
        }
      }
      return { url: clean, isKnownEmbedOrWebHost: true };
    }

    // 4. Eporner watch page -> embed URL
    if (/(?:^|\.)eporner\./i.test(hostLower)) {
      const epMatch = path.match(/\/(?:video-|hd-porn\/)([a-zA-Z0-9]+)/i);
      if (epMatch?.[1] && !pathLower.startsWith('/embed/')) {
        return {
          url: `https://www.eporner.com/embed/${encodeURIComponent(epMatch[1])}/`,
          isKnownEmbedOrWebHost: true,
        };
      }
      return { url: clean, isKnownEmbedOrWebHost: true };
    }

    // 5. SpankBang watch page -> embed URL
    if (/(?:^|\.)spankbang\./i.test(hostLower)) {
      const sbMatch = path.match(/^\/([a-zA-Z0-9]+)\/video\//i);
      if (sbMatch?.[1]) {
        return {
          url: `https://${desktopHost}/${encodeURIComponent(sbMatch[1])}/embed/`,
          isKnownEmbedOrWebHost: true,
        };
      }
      return { url: clean, isKnownEmbedOrWebHost: true };
    }

    // 6. RedTube watch page -> embed URL
    if (/(?:^|\.)redtube\./i.test(hostLower)) {
      const rtMatch = path.match(/^\/(\d+)/);
      if (rtMatch?.[1] && !hostLower.startsWith('embed.')) {
        return {
          url: `https://embed.redtube.com/?id=${encodeURIComponent(rtMatch[1])}`,
          isKnownEmbedOrWebHost: true,
        };
      }
      return { url: clean, isKnownEmbedOrWebHost: true };
    }

    // 7. YouPorn watch page -> embed URL
    if (/(?:^|\.)youporn\./i.test(hostLower)) {
      const ypMatch = path.match(/^\/watch\/(\d+)/i);
      if (ypMatch?.[1]) {
        return {
          url: `https://www.youporn.com/embed/${encodeURIComponent(ypMatch[1])}/`,
          isKnownEmbedOrWebHost: true,
        };
      }
      return { url: clean, isKnownEmbedOrWebHost: true };
    }

    // 8. Streamtape /v/ -> /e/
    if (/(?:^|\.)streamtape\./i.test(hostLower)) {
      if (pathLower.startsWith('/v/')) {
        return {
          url: `https://${parsed.hostname}${path.replace(/^\/v\//i, '/e/')}`,
          isKnownEmbedOrWebHost: true,
        };
      }
      return { url: clean, isKnownEmbedOrWebHost: true };
    }

    // 9. Dailymotion watch -> player.html
    const dmMatch = clean.match(/(?:dailymotion\.com\/video\/|dai\.ly\/)([a-zA-Z0-9]+)/i);
    if (dmMatch?.[1]) {
      return {
        url: `https://geo.dailymotion.com/player.html?video=${dmMatch[1]}&autoplay=1&ui-logo=0`,
        isKnownEmbedOrWebHost: true,
      };
    }

    // 10. Vimeo watch -> player.vimeo.com
    const vimeoMatch = clean.match(/vimeo\.com\/(\d+)/i);
    if (vimeoMatch?.[1] && !hostLower.startsWith('player.vimeo.com')) {
      return {
        url: `https://player.vimeo.com/video/${vimeoMatch[1]}?autoplay=1`,
        isKnownEmbedOrWebHost: true,
      };
    }

    // 11. OK.ru watch -> videoembed
    const okMatch = clean.match(/ok\.ru\/video\/(\d+)/i);
    if (okMatch?.[1]) {
      return {
        url: `https://ok.ru/videoembed/${okMatch[1]}`,
        isKnownEmbedOrWebHost: true,
      };
    }

    // 12. Known external video hosts or explicit embed/webpage paths
    const isKnownHost = KNOWN_EMBED_OR_WEB_HOST_RE.test(hostLower);
    const hasEmbedPathHint =
      /\/(?:embed|embedframe|xembed|iframe|player|e)\//i.test(pathLower) ||
      /[?&]embed=1\b/i.test(parsed.search) ||
      /\.(?:html?|php|aspx)$/i.test(pathLower);

    if (isKnownHost || hasEmbedPathHint) {
      return { url: clean, isKnownEmbedOrWebHost: true };
    }
  } catch {
    // ignore URL constructor errors
  }

  return { url: clean, isKnownEmbedOrWebHost: false };
}

export function shouldPreferIframeEmbed(rawUrl?: string, explicitStreamType?: string): boolean {
  const clean = extractIframeSrc(rawUrl);
  if (!clean) return false;
  const lower = clean.toLowerCase();

  // Dedicated players handle YouTube, Telegram, and Nova HLS native multi-source streams separately
  if (/(?:youtube\.com|youtu\.be|t\.me\/|telegram\.me\/|anivora\.hindi\/)/i.test(lower)) {
    return false;
  }

  // Real direct media files / Drive / MEGA / HLS / Render / Archive always use native player
  if (isDedicatedDirectMediaUrl(clean) || hasDirectVideoExtension(clean)) {
    return false;
  }

  if (explicitStreamType === 'embed' && convertWebPageToEmbedUrl(clean).isKnownEmbedOrWebHost) {
    return true;
  }

  return convertWebPageToEmbedUrl(clean).isKnownEmbedOrWebHost;
}

const EMBED_ERROR_SIGNAL_RE =
  /(?:\b404\b|\b502\b|\b503\b|\b555\b|\b5003\b|NOT[\s_]*FOUND|EPISODE[\s_]*NOT[\s_]*FOUND|UNAVAILABLE|SELECTED[\s_]*SERVER[\s_]*IS[\s_]*UNAVAILABLE|NO[\s_]*VIDEO[\s_]*SOURCES|NO[\s_]*STREAMS?|FAILED[\s_]*TO[\s_]*LOAD|ERR_CONNECTION_TIMED_OUT|TIMED[\s_]*OUT|SANDBOX|EMBED_BLOCKED|IN[\s_-]*APP[\s_-]*BROWSER|UNSUPPORTED[\s_-]*BROWSER|NOT[\s_]*ALLOWED|REMOVE[\s_]*THE[\s_]*SANDBOX|RESTRICTED[\s_]*EMBED|MEDIA_ERR|FATAL_ERROR|PLAYBACK_ERROR|\bSTREAM_ERROR\b|\bPLAYER_ERROR\b)/i;

const EMBED_READY_SIGNAL_RE =
  /(?:PLAYER_TITLE|TV_INFO|PLAYER_UI|TV_STATE|MEDIA_DATA|PLAYER_EVENT|TIMEUPDATE|PLAYING|LOADED|\bREADY\b|\bPLAY\b|VIDRIFT:(?:UNPAUSED|PROGRESS|UI-VISIBLE|PROVIDERS|STATE))/i;

const EMBED_NON_PLAYING_EVENTS = new Set([
  'WAITING',
  'STALLED',
  'EMPTIED',
  'SUSPEND',
  'ABORT',
  'LOADSTART',
  'SEEKING',
  'RATECHANGE',
  'BUFFER',
  'BUFFERING',
  'LOADING',
  'FETCHING',
  'INIT',
  'SETUP',
  'METADATA',
  'IDLE',
]);

/**
 * Active clean embed players (BingeAPI, Nxsha, ZXCStream, GDrivePlayer) render
 * directly without requiring proprietary postMessage gates.
 */
export function isTelemetryGatedEmbedHost(_rawUrl?: string): boolean {
  return false;
}

/**
 * Legacy fetching-shell host detector retained for clean compatibility.
 */
export function isFetchingShellEmbedHost(_rawUrl?: string): boolean {
  return false;
}

/**
 * Classifies cross-origin iframe postMessage payloads into 'ready', 'error', or null
 * so the player can instantly confirm playback or auto-fallback when a source fails.
 */
export function classifyEmbedPostMessageSignal(data: unknown): 'ready' | 'error' | null {
  if (!data) return null;

  let payload: unknown = data;
  if (typeof data === 'string') {
    const trimmed = data.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        payload = JSON.parse(trimmed);
      } catch {
        payload = trimmed;
      }
    }
  }

  let combinedUpper = '';
  let explicitErrorFlag = false;
  let ignoreNonPlayingSignal = false;

  if (typeof payload === 'string') {
    combinedUpper = payload.toUpperCase();
  } else if (typeof payload === 'object' && payload !== null) {
    try {
      const obj = payload as Record<string, any>;
      const nested =
        obj.data && typeof obj.data === 'object' ? (obj.data as Record<string, any>) : null;
      const objEventObj =
        obj.event && typeof obj.event === 'object' ? (obj.event as Record<string, any>) : null;
      const nestedEventObj =
        nested?.event && typeof nested.event === 'object' ? (nested.event as Record<string, any>) : null;
      const objEventStr = objEventObj
        ? String(objEventObj.name || objEventObj.type || objEventObj.event || '')
        : String(obj.event || '');
      const nestedEventStr = nestedEventObj
        ? String(nestedEventObj.name || nestedEventObj.type || nestedEventObj.event || '')
        : String(nested?.event || '');

      const rawErrorVal =
        obj.error ?? nested?.error ?? objEventObj?.error ?? nestedEventObj?.error;
      if (typeof rawErrorVal === 'string' && rawErrorVal.trim().length > 0 && !/^(?:none|null|false|ok)$/i.test(rawErrorVal.trim())) {
        explicitErrorFlag = true;
      } else if (rawErrorVal === true) {
        explicitErrorFlag = true;
      }

      const outerTypeUpper = String(obj.type || '').trim().toUpperCase();
      const innerEventUpper = String(nestedEventStr || objEventStr || '').trim().toUpperCase();
      const eventOrType = String(objEventStr || obj.type || nestedEventStr || nested?.type || '')
        .trim()
        .toUpperCase();
      if (eventOrType === 'ERROR' || eventOrType === 'FATAL' || eventOrType === 'SOURCE_ERROR') {
        explicitErrorFlag = true;
      }

      if (outerTypeUpper === 'PLAYER_EVENT' || outerTypeUpper === 'PLAYER.EVENT' || innerEventUpper) {
        if (EMBED_NON_PLAYING_EVENTS.has(innerEventUpper)) {
          ignoreNonPlayingSignal = true;
        } else if (innerEventUpper === 'PAUSE') {
          const curTime = Number(nested?.currentTime ?? obj.currentTime ?? objEventObj?.position ?? 0);
          if (!Number.isFinite(curTime) || curTime <= 0.1) {
            ignoreNonPlayingSignal = true;
          }
        }
      }

      combinedUpper = [
        obj.type,
        objEventStr,
        objEventObj?.message,
        objEventObj?.code,
        obj.status,
        obj.state,
        obj.message,
        obj.code,
        typeof obj.error === 'string' ? obj.error : '',
        nested?.type,
        nestedEventStr,
        nestedEventObj?.message,
        nested?.status,
        nested?.state,
        nested?.message,
        nested?.code,
        typeof nested?.error === 'string' ? nested.error : '',
      ]
        .filter((v) => v !== undefined && v !== null && v !== '')
        .map((v) => String(v).toUpperCase())
        .join(' ');
    } catch {
      combinedUpper = '';
    }
  }

  if (explicitErrorFlag || (combinedUpper && EMBED_ERROR_SIGNAL_RE.test(combinedUpper))) {
    return 'error';
  }
  if (ignoreNonPlayingSignal) {
    return null;
  }
  if (combinedUpper && EMBED_READY_SIGNAL_RE.test(combinedUpper)) {
    return 'ready';
  }
  return null;
}
