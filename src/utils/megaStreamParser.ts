import { getBackendApiOrigin } from './apiBaseUrl';

export interface MegaVideoLinkInfo {
  fileId: string;
  key: string;
  folderId?: string;
  proxyStreamUrl: string;
  resolveApiUrl: string;
  embedUrl: string;
}

function getOrigin(): string {
  return getBackendApiOrigin();
}

function buildMegaProxyPaths(params: {
  fileId?: string;
  key: string;
  folderId?: string;
}): { proxyStreamUrl: string; resolveApiUrl: string } {
  const origin = getOrigin();
  const qs = new URLSearchParams();
  if (params.folderId) {
    qs.set('folderId', params.folderId);
  }
  if (params.fileId) {
    qs.set('id', params.fileId);
  }
  qs.set('key', params.key);
  const queryStr = qs.toString();
  return {
    proxyStreamUrl: `${origin}/api/stream/mega?${queryStr}`,
    resolveApiUrl: `${origin}/api/stream/mega/resolve?${queryStr}`,
  };
}

export function isMegaCloudUrl(rawUrl?: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const lower = rawUrl.trim().toLowerCase();
  return (
    lower.includes('/api/stream/mega') ||
    /mega(?:\.co)?\.(?:nz|io)/i.test(lower)
  );
}

/**
 * Parses any MEGA.nz / MEGA.io / MEGA.co.nz cloud link or internal proxy URL:
 * - https://mega.nz/file/FILE_ID#KEY
 * - https://mega.nz/embed/FILE_ID#KEY
 * - https://mega.nz/#!FILE_ID!KEY
 * - https://mega.nz/folder/FOLDER_ID#FOLDER_KEY/file/FILE_ID
 * - https://mega.nz/folder/FOLDER_ID#FOLDER_KEY
 * - https://mega.nz/#F!FOLDER_ID!FOLDER_KEY!FILE_ID
 * - /api/stream/mega?id=...&key=...(&folderId=...)
 */
export function parseMegaVideoLink(rawUrl?: string): MegaVideoLinkInfo | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  const origin = getOrigin();

  // 1. Existing /api/stream/mega or /api/stream/extract?url=mega...
  if (trimmed.includes('/api/stream/mega')) {
    try {
      const parsed = new URL(trimmed, origin || 'http://localhost:3000');
      const fileId = (parsed.searchParams.get('id') || '').trim();
      const key = (parsed.searchParams.get('key') || '').trim();
      const folderId = (parsed.searchParams.get('folderId') || '').trim() || undefined;
      if ((fileId || folderId) && key) {
        const { proxyStreamUrl, resolveApiUrl } = buildMegaProxyPaths({ fileId, key, folderId });
        return {
          fileId,
          key,
          folderId,
          proxyStreamUrl,
          resolveApiUrl,
          embedUrl: fileId ? `https://mega.nz/embed/${fileId}#${key}` : '',
        };
      }
      const nestedUrl = (parsed.searchParams.get('url') || '').trim();
      if (nestedUrl) {
        return parseMegaVideoLink(nestedUrl);
      }
    } catch {
      // fall through
    }
  }

  // 2. Folder + File modern format: https://mega.nz/folder/FOLDER_ID#FOLDER_KEY/file/FILE_ID
  const folderFileMatch = trimmed.match(
    /mega(?:\.co)?\.(?:nz|io)\/folder\/([a-zA-Z0-9_-]+)[#!]([a-zA-Z0-9_+/=-]+)(?:\/folder\/[a-zA-Z0-9_-]+)*\/file\/([a-zA-Z0-9_-]+)/i
  );
  if (folderFileMatch && folderFileMatch[1] && folderFileMatch[2] && folderFileMatch[3]) {
    const folderId = folderFileMatch[1];
    const key = folderFileMatch[2];
    const fileId = folderFileMatch[3];
    const { proxyStreamUrl, resolveApiUrl } = buildMegaProxyPaths({ fileId, key, folderId });
    return {
      fileId,
      key,
      folderId,
      proxyStreamUrl,
      resolveApiUrl,
      embedUrl: `https://mega.nz/folder/${folderId}#${key}/file/${fileId}`,
    };
  }

  // 3. Folder-only modern format: https://mega.nz/folder/FOLDER_ID#FOLDER_KEY
  const folderOnlyMatch = trimmed.match(
    /mega(?:\.co)?\.(?:nz|io)\/folder\/([a-zA-Z0-9_-]+)[#!]([a-zA-Z0-9_+/=-]+)/i
  );
  if (folderOnlyMatch && folderOnlyMatch[1] && folderOnlyMatch[2]) {
    const folderId = folderOnlyMatch[1];
    const key = folderOnlyMatch[2];
    const { proxyStreamUrl, resolveApiUrl } = buildMegaProxyPaths({ key, folderId });
    return {
      fileId: '',
      key,
      folderId,
      proxyStreamUrl,
      resolveApiUrl,
      embedUrl: `https://mega.nz/folder/${folderId}#${key}`,
    };
  }

  // 4. Legacy Folder format: https://mega.nz/#F!FOLDER_ID!FOLDER_KEY(!FILE_ID)?
  const folderLegacyMatch = trimmed.match(
    /mega(?:\.co)?\.(?:nz|io)\/#F!([a-zA-Z0-9_-]+)[!#]([a-zA-Z0-9_+/=-]+)(?:[!#]([a-zA-Z0-9_-]+))?/i
  );
  if (folderLegacyMatch && folderLegacyMatch[1] && folderLegacyMatch[2]) {
    const folderId = folderLegacyMatch[1];
    const key = folderLegacyMatch[2];
    const fileId = folderLegacyMatch[3] || '';
    const { proxyStreamUrl, resolveApiUrl } = buildMegaProxyPaths({
      fileId: fileId || undefined,
      key,
      folderId,
    });
    return {
      fileId,
      key,
      folderId,
      proxyStreamUrl,
      resolveApiUrl,
      embedUrl: fileId
        ? `https://mega.nz/folder/${folderId}#${key}/file/${fileId}`
        : `https://mega.nz/folder/${folderId}#${key}`,
    };
  }

  // 5. Modern File / Embed format: https://mega.nz/file/FILE_ID#KEY or /embed/FILE_ID#KEY
  const modernMatch = trimmed.match(
    /mega(?:\.co)?\.(?:nz|io)\/(?:file|embed)\/([a-zA-Z0-9_-]+)[#!]([a-zA-Z0-9_+/=-]+)/i
  );
  if (modernMatch && modernMatch[1] && modernMatch[2]) {
    const fileId = modernMatch[1];
    const key = modernMatch[2];
    const { proxyStreamUrl, resolveApiUrl } = buildMegaProxyPaths({ fileId, key });
    return {
      fileId,
      key,
      proxyStreamUrl,
      resolveApiUrl,
      embedUrl: `https://mega.nz/embed/${fileId}#${key}`,
    };
  }

  // 6. Legacy File format: https://mega.nz/#!FILE_ID!KEY
  const legacyMatch = trimmed.match(
    /mega(?:\.co)?\.(?:nz|io)\/#!([a-zA-Z0-9_-]+)[!#]([a-zA-Z0-9_+/=-]+)/i
  );
  if (legacyMatch && legacyMatch[1] && legacyMatch[2]) {
    const fileId = legacyMatch[1];
    const key = legacyMatch[2];
    const { proxyStreamUrl, resolveApiUrl } = buildMegaProxyPaths({ fileId, key });
    return {
      fileId,
      key,
      proxyStreamUrl,
      resolveApiUrl,
      embedUrl: `https://mega.nz/embed/${fileId}#${key}`,
    };
  }

  return null;
}
