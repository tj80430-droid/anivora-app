package com.anivora.app;

import android.content.ContentResolver;
import android.webkit.CookieManager;
import android.content.ContentValues;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Background downloader for episodes and movies from the server.
 * - Direct files (mp4 etc.): resumable download (resumes after a dropped connection).
 * - HLS (.m3u8): downloads segments and saves one .ts file.
 * Finished files are saved to Movies/AniVora (gallery / Files app).
 */
public final class HlsDownloadBridge {

    public interface EventSink {
        void emit(JSONObject event);
    }

    private static final String UA = "Mozilla/5.0 (Linux; Android 13) AniVoraDownloader/2.0";
    private static final String FOLDER = "AniVora";

    private final ContentResolver resolver;
    private final File cacheDir;
    private final EventSink sink;
    private final ExecutorService exec = Executors.newFixedThreadPool(2);
    private final Map<String, AtomicBoolean> cancels = new ConcurrentHashMap<>();

    public HlsDownloadBridge(ContentResolver resolver, File cacheDir, EventSink sink) {
        this.resolver = resolver;
        this.cacheDir = cacheDir;
        this.sink = sink;
    }

    /** Called from JavaScript. Returns true when the download was queued. */
    public boolean start(String downloadId, String url, String fileName, int maxHeight, String langPref) {
        if (downloadId == null || downloadId.trim().isEmpty() || url == null) return false;
        String u = url.trim();
        if (!(u.startsWith("https://") || u.startsWith("http://"))) return false;
        final String id = downloadId.trim();
        final AtomicBoolean cancel = new AtomicBoolean(false);
        cancels.put(id, cancel);
        final String name = (fileName == null || fileName.trim().isEmpty()) ? "AniVora_Video" : fileName.trim();
        exec.execute(() -> run(id, u, name, maxHeight, langPref, cancel));
        return true;
    }

    public boolean cancel(String downloadId) {
        if (downloadId == null) return false;
        AtomicBoolean flag = cancels.get(downloadId.trim());
        if (flag == null) return false;
        flag.set(true);
        return true;
    }

    private void run(String id, String url, String fileName, int maxHeight, String langPref, AtomicBoolean cancel) {
        boolean isHls = url.toLowerCase(Locale.US).contains(".m3u8");
        File tmp = new File(cacheDir, id + (isHls ? ".part.ts" : ".part.mp4"));
        try {
            emit(id, "downloading", 0, 0, 0, false, "", "");
            if (isHls) {
                runHls(id, url, fileName, maxHeight, langPref, cancel, tmp);
            } else {
                runDirect(id, url, fileName, cancel, tmp);
            }
        } catch (HlsDownloadCore.DownloadCancelled e) {
            tmp.delete();
            emit(id, "cancelled", 0, 0, 0, false, "", "");
        } catch (Exception e) {
            // keep the .part file: the user can retry and it resumes
            emitError(id, e.getMessage() == null ? "Download failed" : e.getMessage());
        } finally {
            cancels.remove(id);
        }
    }

    /** Same session as the player: WebView cookies + the site's own Referer. */
    private static Map<String, String> sessionHeaders(String url) {
        Map<String, String> h = new HashMap<String, String>();
        try {
            String cookie = CookieManager.getInstance().getCookie(url);
            if (cookie != null && !cookie.isEmpty()) h.put("Cookie", cookie);
        } catch (Exception ignored) {
        }
        return h;
    }

    private static String originReferer(String url) {
        try {
            URI u = new URI(url);
            return u.getScheme() + "://" + u.getHost() + "/";
        } catch (Exception e) {
            return null;
        }
    }

    private void runDirect(String id, String url, String fileName, AtomicBoolean cancel, File tmp) throws Exception {
        long bytes = HlsDownloadCore.downloadParallel(url, tmp, originReferer(url), UA, sessionHeaders(url),
                4, 6, cancel, (done, total) -> {
                    int pct = total > 0 ? (int) Math.min(99, done * 100L / total) : 0;
                    emit(id, "downloading", pct, done, total, false, "", "");
                });
        String finalName = withExt(fileName, ".mp4");
        Uri uri = saveToMovies(tmp, finalName, "video/mp4");
        tmp.delete();
        emit(id, "completed", 100, bytes, bytes, true, uri.toString(), "");
    }

    private void runHls(String id, String url, String fileName, int maxHeight, String langPref,
                        AtomicBoolean cancel, File tmp) throws Exception {
        HlsDownloadCore.Master master = HlsDownloadCore.loadMaster(url, null, UA, 3);
        HlsDownloadCore.Variant variant = HlsDownloadCore.pickVariant(master, maxHeight);
        if (variant == null) throw new IOException("No video quality found in playlist");
        HlsDownloadCore.Rendition audio = HlsDownloadCore.pickAudio(master, variant.audioGroup, langPref);
        if (audio != null) {
            throw new IOException("This stream has separate audio tracks. Using in-app playback instead.");
        }
        long bytes = HlsDownloadCore.downloadMedia(variant.uri, tmp, null, UA, null, 3, cancel,
                (done, total) -> emit(id, "downloading", done * 100 / Math.max(1, total), 0, 0, false, "", ""));
        String finalName = withExt(fileName, ".ts");
        Uri uri = saveToMovies(tmp, finalName, "video/mp2t");
        tmp.delete();
        emit(id, "completed", 100, bytes, bytes, true, uri.toString(), "");
    }

    private static String withExt(String name, String ext) {
        String lower = name.toLowerCase(Locale.US);
        if (lower.endsWith(".mp4") || lower.endsWith(".ts") || lower.endsWith(".mkv")) return name;
        return name + ext;
    }

    private Uri saveToMovies(File src, String name, String mime) throws IOException {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentValues v = new ContentValues();
            v.put(MediaStore.Video.Media.DISPLAY_NAME, name);
            v.put(MediaStore.Video.Media.MIME_TYPE, mime);
            v.put(MediaStore.Video.Media.RELATIVE_PATH, Environment.DIRECTORY_MOVIES + "/" + FOLDER);
            v.put(MediaStore.Video.Media.IS_PENDING, 1);
            Uri uri = resolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, v);
            if (uri == null) throw new IOException("Could not create gallery entry");
            try (InputStream in = new FileInputStream(src);
                 OutputStream out = resolver.openOutputStream(uri)) {
                if (out == null) throw new IOException("Could not open gallery entry");
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
                out.flush();
            } catch (IOException e) {
                resolver.delete(uri, null, null);
                throw e;
            }
            ContentValues done = new ContentValues();
            done.put(MediaStore.Video.Media.IS_PENDING, 0);
            resolver.update(uri, done, null, null);
            return uri;
        }

        // Android 7-9 (minSdk is 24)
        File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES), FOLDER);
        if (!dir.exists() && !dir.mkdirs()) throw new IOException("Could not create Movies/" + FOLDER);
        File dest = new File(dir, name);
        try (InputStream in = new FileInputStream(src); OutputStream out = new FileOutputStream(dest)) {
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
            out.flush();
        }
        MediaScannerConnection.scanFile(null, new String[]{dest.getAbsolutePath()}, new String[]{mime}, null);
        return Uri.fromFile(dest);
    }

    private void emit(String id, String status, int progress, long downloaded, long total,
                      boolean savedToGallery, String nativeUri, String nativeFilePath) {
        try {
            JSONObject ev = new JSONObject();
            ev.put("downloadId", id);
            ev.put("status", status);
            ev.put("progress", progress);
            ev.put("downloadedBytes", downloaded);
            ev.put("totalBytes", total > 0 ? total : downloaded);
            ev.put("savedToGallery", savedToGallery);
            ev.put("storageFolder", "Movies/" + FOLDER);
            ev.put("nativeUri", nativeUri);
            ev.put("nativeFilePath", nativeFilePath);
            sink.emit(ev);
        } catch (Exception ignored) {
        }
    }

    private void emitError(String id, String message) {
        try {
            JSONObject ev = new JSONObject();
            ev.put("downloadId", id);
            ev.put("status", "failed");
            ev.put("error", message);
            sink.emit(ev);
        } catch (Exception ignored) {
        }
    }
}
