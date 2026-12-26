import { GoogleAuthProvider, onAuthStateChanged, signInWithPopup, type User } from 'firebase/auth';
import { auth } from '../firebase';

export const SCOPES = ['https://www.googleapis.com/auth/drive.file'];

export const ANIVORA_DRIVE_FOLDER_NAME = 'AniVora_Assets';

export type DriveAssetCategory = 'hindi_posters' | 'posters' | 'banners' | 'notifications' | 'backups' | 'thumbnails';

export interface DriveAssetItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  createdTime?: string;
  webViewLink?: string;
  webContentLink?: string;
  thumbnailLink?: string;
  directImageUrl: string;
  category?: DriveAssetCategory;
}

// Strict in-memory token cache (never stored in localStorage or sessionStorage)
let isSigningInForDrive = false;
let cachedDriveAccessToken: string | null = null;
let cachedDriveFolderId: string | null = null;

onAuthStateChanged(auth, (user: User | null) => {
  if (!user && !isSigningInForDrive) {
    cachedDriveAccessToken = null;
    cachedDriveFolderId = null;
  }
});

export function setInMemoryDriveAccessToken(token: string | null): void {
  cachedDriveAccessToken = token;
}

export function getInMemoryDriveAccessToken(): string | null {
  return cachedDriveAccessToken;
}

/**
 * Authenticates with Google via Firebase Auth popup requesting `drive.file` scope
 * and caches the OAuth access token strictly in memory.
 */
export async function connectGoogleDriveAssets(): Promise<{ user: User; accessToken: string }> {
  try {
    isSigningInForDrive = true;
    const provider = new GoogleAuthProvider();
    for (const scope of SCOPES) {
      provider.addScope(scope);
    }
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Could not obtain Google Drive access token from sign-in.');
    }
    cachedDriveAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedDriveAccessToken };
  } catch (err: any) {
    const code = String(err?.code || '').toLowerCase();
    if (code.includes('popup-blocked')) {
      throw new Error(
        'Popup blocked by browser. Allow popups or open AniVora in a full browser tab to connect Google Drive.'
      );
    }
    if (code.includes('popup-closed-by-user') || code.includes('cancelled-popup-request')) {
      throw new Error('Google Drive sign-in was cancelled before finishing.');
    }
    if (code.includes('operation-not-supported') || code.includes('unauthorized-domain')) {
      throw new Error(
        'Google Drive OAuth popup is unavailable inside this embedded/APK window. Open the web URL in Chrome to upload directly to Drive.'
      );
    }
    throw err;
  } finally {
    isSigningInForDrive = false;
  }
}

export async function ensureDriveAccessToken(interactive = true): Promise<string> {
  if (cachedDriveAccessToken) {
    return cachedDriveAccessToken;
  }
  if (!interactive) {
    throw new Error('Google Drive is not connected yet. Click "Connect Google Drive" first.');
  }
  const { accessToken } = await connectGoogleDriveAssets();
  return accessToken;
}

/**
 * Converts any Google Drive file ID or link into a lightweight, direct CDN image/thumbnail URL
 * that renders with zero lag inside `<img>` tags without heavy local blobs.
 */
export function getDirectDriveImageUrl(fileId: string, maxWidth = 1000): string {
  const cleanId = fileId.trim();
  return `https://lh3.googleusercontent.com/d/${cleanId}=w${maxWidth}`;
}

export function getDirectDriveDownloadUrl(fileId: string): string {
  const cleanId = fileId.trim();
  return `https://drive.google.com/uc?export=view&id=${cleanId}`;
}

/**
 * Normalizes any image URL (Google Drive sharing links, TMDB originals, or heavy URLs)
 * into a lightweight, compressed CDN thumbnail URL for zero-lag rendering.
 */
export function normalizeCloudImageUrl(rawUrl: string | undefined | null, maxWidth = 600): string {
  if (!rawUrl) return '';
  const url = rawUrl.trim();
  if (!url) return '';

  // Convert heavy base64 data URLs or keep if tiny placeholder
  if (url.startsWith('data:image/')) {
    return url;
  }

  // Convert Google Drive `/file/d/<ID>/view` or `id=<ID>` links to fast lh3 CDN URLs
  const driveFileMatch =
    url.match(/\/file\/d\/([a-zA-Z0-9_-]{15,})/i) ||
    url.match(/[?&]id=([a-zA-Z0-9_-]{15,})/i) ||
    url.match(/googleusercontent\.com\/d\/([a-zA-Z0-9_-]{15,})/i);
  if (driveFileMatch && driveFileMatch[1]) {
    return getDirectDriveImageUrl(driveFileMatch[1], maxWidth);
  }

  // Downscale heavy TMDB `/original/` URLs on cards/thumbnails for zero-lag scrolling
  if (url.includes('image.tmdb.org/t/p/original/') && maxWidth <= 780) {
    const sizeToken = maxWidth <= 400 ? 'w342' : 'w500';
    return url.replace('/t/p/original/', `/t/p/${sizeToken}/`);
  }

  return url;
}

/**
 * Compresses an image file on the client before uploading to Google Drive
 * so uploads are fast and thumbnails never lag.
 */
export async function compressImageForCloudUpload(
  file: File,
  maxWidth = 1280,
  quality = 0.84
): Promise<Blob> {
  if (!file.type.startsWith('image/') || typeof document === 'undefined') {
    return file;
  }

  return new Promise<Blob>((resolve) => {
    const img = new Image();
    const objUrl = URL.createObjectURL(file);

    img.onload = () => {
      URL.revokeObjectURL(objUrl);
      let width = img.naturalWidth || img.width;
      let height = img.naturalHeight || img.height;

      if (width > maxWidth) {
        height = Math.round((height * maxWidth) / width);
        width = maxWidth;
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(file);
        return;
      }

      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob(
        (blob) => {
          resolve(blob || file);
        },
        'image/webp',
        quality
      );
    };

    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      resolve(file);
    };

    img.src = objUrl;
  });
}

/**
 * Finds or creates the `AniVora_Assets` folder in Google Drive.
 */
export async function getOrCreateAniVoraDriveFolder(accessToken?: string): Promise<string> {
  const token = accessToken || (await ensureDriveAccessToken(true));
  if (cachedDriveFolderId) {
    return cachedDriveFolderId;
  }

  const query = encodeURIComponent(
    `name = '${ANIVORA_DRIVE_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
  );
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${query}&fields=files(id,name)&pageSize=5`,
    {
      headers: { Authorization: `Bearer ${token}` },
    }
  );

  if (searchRes.status === 401) {
    cachedDriveAccessToken = null;
    throw new Error('Google Drive session expired. Please reconnect Google Drive.');
  }

  if (searchRes.ok) {
    const data = (await searchRes.json()) as { files?: Array<{ id: string; name: string }> };
    if (data.files && data.files.length > 0 && data.files[0].id) {
      cachedDriveFolderId = data.files[0].id;
      return cachedDriveFolderId;
    }
  }

  // Create `AniVora_Assets` folder
  const createRes = await fetch('https://www.googleapis.com/drive/v3/files?fields=id,name', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: ANIVORA_DRIVE_FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
    }),
  });

  if (!createRes.ok) {
    const errText = await createRes.text().catch(() => '');
    throw new Error(`Could not create ${ANIVORA_DRIVE_FOLDER_NAME} folder on Google Drive: ${errText}`);
  }

  const folder = (await createRes.json()) as { id: string };
  cachedDriveFolderId = folder.id;
  return folder.id;
}

/**
 * Makes a newly uploaded Drive asset publicly readable via link so any app user
 * can load the lightweight poster/banner/notification image without needing Drive login.
 */
async function makeDriveFilePublicReadable(fileId: string, token: string): Promise<void> {
  try {
    await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}/permissions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        role: 'reader',
        type: 'anyone',
      }),
    });
  } catch {
    // Non-fatal if workspace domain restricts public sharing; thumbnail/direct link still returned
  }
}

/**
 * Offloads an image or JSON backup file to Google Drive (`AniVora_Assets` folder)
 * using multipart upload and returns lightweight streamable/CDN URLs.
 */
export async function uploadAssetToGoogleDrive(
  fileOrBlob: File | Blob,
  options: {
    fileName: string;
    category: DriveAssetCategory;
    mimeType?: string;
    makePublic?: boolean;
    compressImage?: boolean;
  }
): Promise<DriveAssetItem> {
  const token = await ensureDriveAccessToken(true);
  const folderId = await getOrCreateAniVoraDriveFolder(token);

  let uploadBlob: Blob = fileOrBlob;
  let finalMime = options.mimeType || fileOrBlob.type || 'application/octet-stream';
  let safeName = options.fileName.replace(/[^a-zA-Z0-9._-]/g, '_');

  if (options.compressImage !== false && fileOrBlob instanceof File && fileOrBlob.type.startsWith('image/')) {
    const maxW = options.category === 'banners' ? 1600 : 900;
    uploadBlob = await compressImageForCloudUpload(fileOrBlob, maxW, 0.85);
    if (uploadBlob.type === 'image/webp' && !safeName.toLowerCase().endsWith('.webp')) {
      safeName = safeName.replace(/\.[a-zA-Z0-9]+$/, '') + '.webp';
      finalMime = 'image/webp';
    }
  }

  const prefixedName = `[${options.category.toUpperCase()}]_${Date.now()}_${safeName}`;
  const metadata = {
    name: prefixedName,
    mimeType: finalMime,
    parents: [folderId],
    description: `AniVora Cloud Offloaded Asset (${options.category})`,
  };

  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('file', uploadBlob, prefixedName);

  const uploadRes = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size,createdTime,webViewLink,webContentLink,thumbnailLink',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
      },
      body: form,
    }
  );

  if (uploadRes.status === 401) {
    cachedDriveAccessToken = null;
    throw new Error('Google Drive token expired. Please click "Connect Google Drive" and try again.');
  }

  if (!uploadRes.ok) {
    const errText = await uploadRes.text().catch(() => '');
    throw new Error(`Google Drive upload failed (${uploadRes.status}): ${errText}`);
  }

  const uploaded = (await uploadRes.json()) as {
    id: string;
    name: string;
    mimeType: string;
    size?: string;
    createdTime?: string;
    webViewLink?: string;
    webContentLink?: string;
    thumbnailLink?: string;
  };

  if (options.makePublic !== false) {
    await makeDriveFilePublicReadable(uploaded.id, token);
  }

  const maxW = options.category === 'banners' ? 1400 : 720;
  return {
    ...uploaded,
    category: options.category,
    directImageUrl: getDirectDriveImageUrl(uploaded.id, maxW),
  };
}

/**
 * Lists files inside the `AniVora_Assets` Google Drive folder.
 */
export async function listAniVoraDriveAssets(): Promise<DriveAssetItem[]> {
  const token = await ensureDriveAccessToken(false);
  const folderId = await getOrCreateAniVoraDriveFolder(token);

  const query = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${query}&orderBy=createdTime desc&pageSize=40&fields=files(id,name,mimeType,size,createdTime,webViewLink,webContentLink,thumbnailLink)`,
    {
      headers: { Authorization: `Bearer ${token}` },
    }
  );

  if (!res.ok) {
    throw new Error(`Failed to list Google Drive assets (${res.status})`);
  }

  const data = (await res.json()) as {
    files?: Array<{
      id: string;
      name: string;
      mimeType: string;
      size?: string;
      createdTime?: string;
      webViewLink?: string;
      webContentLink?: string;
      thumbnailLink?: string;
    }>;
  };

  return (data.files || []).map((f) => ({
    ...f,
    directImageUrl: getDirectDriveImageUrl(f.id, 800),
  }));
}

/**
 * Downloads a JSON backup file from `AniVora_Assets` on Google Drive.
 */
export async function downloadDriveBackupJson(fileId: string): Promise<string> {
  const token = await ensureDriveAccessToken(true);
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new Error(`Could not download backup from Google Drive (${res.status})`);
  }
  return await res.text();
}

/**
 * Deletes an asset from `AniVora_Assets` on Google Drive.
 * Callers MUST present a user confirmation dialog before invoking this function.
 */
export async function deleteAniVoraDriveAsset(fileId: string): Promise<void> {
  const token = await ensureDriveAccessToken(true);
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok && res.status !== 204) {
    throw new Error(`Failed to delete Google Drive asset (${res.status})`);
  }
}

/**
 * Sweeps heavy base64 payloads, bloated history caches, and oversized entries from localStorage
 * while strictly preserving essential lightweight state (`device_passes`, `guestId`, auth session,
 * verification scopes, and compact permanent vault references).
 */
export function pruneHeavyLocalStorageCaches(): { freedBytes: number; prunedKeys: string[] } {
  if (typeof window === 'undefined') return { freedBytes: 0, prunedKeys: [] };

  const ESSENTIAL_PREFIXES = [
    'anivora_device_pass',
    'anivora_device_id',
    'anivora_device_profile',
    'anivora_guest_device_claim',
    'anivora_guest_fp_claim',
    'anivora_acct_usage',
    'anivora_guest_session_id',
    'anivora_guest_uid',
    'anivora_guest_tracked',
    'anivora_user',
    'anivora_account_profiles',
    'anivora_jikan_char_avatars',
    'anivora_verified_admin_session',
    'anivora_owner_admin_session',
    'anivora_owner_pin_session',
    'anivora_timed_ad_gate',
    'anivora_theme_mode',
    'anivora_language',
    'anivora_parental_pin',
    'firebase:authUser',
  ];

  let freedBytes = 0;
  const prunedKeys: string[] = [];

  try {
    const keysToInspect: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k) keysToInspect.push(k);
    }

    for (const key of keysToInspect) {
      const isEssential = ESSENTIAL_PREFIXES.some((prefix) => key.startsWith(prefix));
      const rawVal = localStorage.getItem(key) || '';
      const byteLen = rawVal.length * 2;

      // 1. Remove obsolete feed cache snapshots or huge raw episode dumps (> 120KB)
      if (
        key === 'anivora_home_feed_cache_v1' ||
        key === 'anivora_home_feed_cache_v2' ||
        key === 'anivora_home_feed_cache_v3' ||
        (key.startsWith('anivora_local_episodes_') && byteLen > 120 * 1024)
      ) {
        localStorage.removeItem(key);
        freedBytes += byteLen;
        prunedKeys.push(key);
        continue;
      }

      // 2. Strip any embedded base64 data:image strings from cached JSON arrays so localStorage stays feather-light
      if (!isEssential && rawVal.includes('data:image/') && byteLen > 24 * 1024) {
        try {
          const stripped = rawVal.replace(/data:image\/[a-zA-Z0-9+.-]+;base64,[A-Za-z0-9+/=]{1000,}/g, '');
          localStorage.setItem(key, stripped);
          freedBytes += Math.max(0, byteLen - stripped.length * 2);
          prunedKeys.push(`${key} (base64 offloaded)`);
        } catch {
          // ignore
        }
      }

      // 3. Cap notifications & search history caches to 20 lightweight items
      if (key === 'anivora_notifications' && byteLen > 35 * 1024) {
        try {
          const parsed = JSON.parse(rawVal);
          if (Array.isArray(parsed) && parsed.length > 20) {
            const trimmed = JSON.stringify(parsed.slice(0, 20));
            localStorage.setItem(key, trimmed);
            freedBytes += Math.max(0, byteLen - trimmed.length * 2);
            prunedKeys.push('anivora_notifications (trimmed to 20)');
          }
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore storage access issues
  }

  return { freedBytes, prunedKeys };
}
