package com.anivora.app;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.math.BigInteger;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicLong;
import java.io.RandomAccessFile;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.crypto.Cipher;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * Pure-Java HLS (.m3u8) downloader core. No Android APIs, so it can be unit tested on a PC.
 * Picks a quality variant and an audio rendition (by language), downloads all segments
 * (AES-128 and fMP4 init segments supported) and writes one playable file.
 */
public final class HlsDownloadCore {

    private static final Pattern ATTR = Pattern.compile("([A-Z0-9-]+)=(\"[^\"]*\"|[^,]*)");

    public static final class Variant {
        public final String uri;
        public final long bandwidth;
        public final int height;
        public final String audioGroup;

        Variant(String uri, long bandwidth, int height, String audioGroup) {
            this.uri = uri;
            this.bandwidth = bandwidth;
            this.height = height;
            this.audioGroup = audioGroup;
        }
    }

    public static final class Rendition {
        public final String groupId;
        public final String name;
        public final String language;
        public final String uri;
        public final boolean isDefault;

        Rendition(String groupId, String name, String language, String uri, boolean isDefault) {
            this.groupId = groupId;
            this.name = name;
            this.language = language;
            this.uri = uri;
            this.isDefault = isDefault;
        }
    }

    public static final class Master {
        public final List<Variant> variants = new ArrayList<Variant>();
        public final List<Rendition> audios = new ArrayList<Rendition>();
    }

    public static final class MediaPlaylist {
        public final List<String> segments = new ArrayList<String>();
        public String mapUri;
        public String keyMethod;
        public String keyUri;
        public String keyIvHex;
        public long mediaSequence;
    }

    public interface Progress {
        void onProgress(int done, int total);
    }

    public static class DownloadCancelled extends IOException {
        public DownloadCancelled() {
            super("CANCELLED");
        }
    }

    // ------------------------------------------------------------------ parsing

    static String unquote(String v) {
        if (v != null && v.length() >= 2 && v.startsWith("\"") && v.endsWith("\"")) {
            return v.substring(1, v.length() - 1);
        }
        return v;
    }

    static Map<String, String> attrs(String line) {
        Map<String, String> m = new HashMap<String, String>();
        Matcher mt = ATTR.matcher(line);
        while (mt.find()) {
            m.put(mt.group(1), unquote(mt.group(2)));
        }
        return m;
    }

    public static String resolve(String base, String ref) {
        try {
            return new URI(base).resolve(ref).toString();
        } catch (Exception e) {
            throw new IllegalArgumentException("Bad playlist URL: " + ref, e);
        }
    }

    public static Master parseMaster(String text, String baseUrl) {
        Master m = new Master();
        String[] lines = text.split("\\r?\\n");
        for (int i = 0; i < lines.length; i++) {
            String l = lines[i].trim();
            if (l.startsWith("#EXT-X-MEDIA:")) {
                Map<String, String> a = attrs(l.substring("#EXT-X-MEDIA:".length()));
                if ("AUDIO".equalsIgnoreCase(a.get("TYPE")) && a.get("URI") != null) {
                    m.audios.add(new Rendition(
                            a.get("GROUP-ID"), a.get("NAME"), a.get("LANGUAGE"),
                            resolve(baseUrl, a.get("URI")),
                            "YES".equalsIgnoreCase(a.get("DEFAULT"))));
                }
            } else if (l.startsWith("#EXT-X-STREAM-INF:")) {
                Map<String, String> a = attrs(l.substring("#EXT-X-STREAM-INF:".length()));
                String next = null;
                for (int j = i + 1; j < lines.length; j++) {
                    String t = lines[j].trim();
                    if (!t.isEmpty() && !t.startsWith("#")) {
                        next = t;
                        i = j;
                        break;
                    }
                }
                if (next == null) continue;
                int h = 0;
                String res = a.get("RESOLUTION");
                if (res != null && res.indexOf('x') > 0) {
                    try {
                        h = Integer.parseInt(res.substring(res.indexOf('x') + 1));
                    } catch (NumberFormatException ignored) {
                    }
                }
                long bw = 0;
                try {
                    bw = Long.parseLong(a.containsKey("BANDWIDTH") ? a.get("BANDWIDTH") : "0");
                } catch (NumberFormatException ignored) {
                }
                m.variants.add(new Variant(resolve(baseUrl, next), bw, h, a.get("AUDIO")));
            }
        }
        return m;
    }

    public static MediaPlaylist parseMedia(String text, String baseUrl) {
        MediaPlaylist p = new MediaPlaylist();
        String[] lines = text.split("\\r?\\n");
        for (String raw : lines) {
            String l = raw.trim();
            if (l.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
                try {
                    p.mediaSequence = Long.parseLong(l.substring("#EXT-X-MEDIA-SEQUENCE:".length()).trim());
                } catch (NumberFormatException ignored) {
                }
            } else if (l.startsWith("#EXT-X-MAP:")) {
                Map<String, String> a = attrs(l.substring("#EXT-X-MAP:".length()));
                if (a.get("URI") != null) p.mapUri = resolve(baseUrl, a.get("URI"));
            } else if (l.startsWith("#EXT-X-KEY:")) {
                Map<String, String> a = attrs(l.substring("#EXT-X-KEY:".length()));
                p.keyMethod = a.get("METHOD");
                if (a.get("URI") != null) p.keyUri = resolve(baseUrl, a.get("URI"));
                p.keyIvHex = a.get("IV");
            } else if (!l.isEmpty() && !l.startsWith("#")) {
                p.segments.add(resolve(baseUrl, l));
            }
        }
        return p;
    }

    // ------------------------------------------------------------- selection

    /** Highest variant at or below maxHeight (0 = no limit). Falls back to lowest if none fit. */
    public static Variant pickVariant(Master m, int maxHeight) {
        Variant best = null;
        for (Variant v : m.variants) {
            if (maxHeight > 0 && v.height > maxHeight) continue;
            if (best == null || v.height > best.height
                    || (v.height == best.height && v.bandwidth > best.bandwidth)) {
                best = v;
            }
        }
        if (best == null) {
            for (Variant v : m.variants) {
                if (best == null || v.height < best.height) best = v;
            }
        }
        return best;
    }

    /** Audio rendition for the variant's group, preferring the language (e.g. "hi"). Null = muxed audio. */
    public static Rendition pickAudio(Master m, String groupId, String langPref) {
        List<Rendition> pool = new ArrayList<Rendition>();
        for (Rendition r : m.audios) {
            if (groupId == null || groupId.equals(r.groupId)) pool.add(r);
        }
        if (pool.isEmpty()) return null;
        if (langPref != null) {
            String lp = langPref.toLowerCase();
            for (Rendition r : pool) {
                if (r.language != null && r.language.toLowerCase().startsWith(lp)) return r;
            }
            for (Rendition r : pool) {
                if (r.name != null && r.name.toLowerCase().contains(lp)) return r;
            }
        }
        for (Rendition r : pool) {
            if (r.isDefault) return r;
        }
        return pool.get(0);
    }

    // ------------------------------------------------------------- network

    static byte[] fetch(String url, String referer, String userAgent, Map<String, String> headers,
                        int retries, AtomicBoolean cancel) throws IOException {
        if (url == null) throw new IOException("Missing URL");
        IOException last = null;
        for (int attempt = 1; attempt <= retries; attempt++) {
            if (cancel != null && cancel.get()) throw new DownloadCancelled();
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setInstanceFollowRedirects(true);
                c.setConnectTimeout(15000);
                c.setReadTimeout(30000);
                if (userAgent != null) c.setRequestProperty("User-Agent", userAgent);
                if (referer != null) c.setRequestProperty("Referer", referer);
                if (headers != null) {
                    for (Map.Entry<String, String> e : headers.entrySet()) {
                        c.setRequestProperty(e.getKey(), e.getValue());
                    }
                }
                int code = c.getResponseCode();
                if (code >= 200 && code < 300) {
                    try (InputStream in = new BufferedInputStream(c.getInputStream());
                         ByteArrayOutputStream bo = new ByteArrayOutputStream()) {
                        byte[] buf = new byte[65536];
                        int n;
                        while ((n = in.read(buf)) != -1) {
                            if (cancel != null && cancel.get()) throw new DownloadCancelled();
                            bo.write(buf, 0, n);
                        }
                        return bo.toByteArray();
                    }
                }
                last = new IOException("HTTP " + code + " for " + url);
                if (code == 401 || code == 403 || code == 404 || code == 410) break; // not retryable
            } catch (IOException e) {
                if (e instanceof DownloadCancelled) throw e;
                last = e;
            } finally {
                if (c != null) c.disconnect();
            }
            try {
                Thread.sleep(1000L * attempt);
            } catch (InterruptedException ie) {
                Thread.currentThread().interrupt();
                throw new IOException("Interrupted");
            }
        }
        throw last != null ? last : new IOException("Fetch failed: " + url);
    }

    static byte[] ivFor(MediaPlaylist mp, int index) {
        byte[] iv = new byte[16];
        if (mp.keyIvHex != null) {
            String h = mp.keyIvHex.replaceFirst("^0[xX]", "");
            byte[] b = new BigInteger(h, 16).toByteArray();
            int copy = Math.min(16, b.length);
            System.arraycopy(b, b.length - copy, iv, 16 - copy, copy);
        } else {
            long seq = mp.mediaSequence + index;
            for (int i = 0; i < 8; i++) {
                iv[15 - i] = (byte) (seq >>> (8 * i));
            }
        }
        return iv;
    }

    static byte[] decryptAes128(byte[] data, byte[] key, byte[] iv) throws IOException {
        try {
            Cipher c = Cipher.getInstance("AES/CBC/PKCS5Padding");
            c.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), new IvParameterSpec(iv));
            return c.doFinal(data);
        } catch (Exception e) {
            throw new IOException("Segment decrypt failed", e);
        }
    }

    /**
     * Downloads a media playlist (one quality or one audio track) into outFile.
     * Writes to a .part file first and renames only when complete.
     * Returns total bytes written.
     */
    public static long downloadMedia(String playlistUrl, File outFile, String referer, String userAgent,
                                     Map<String, String> headers, int retries, AtomicBoolean cancel,
                                     Progress progress) throws IOException {
        String text = new String(fetch(playlistUrl, referer, userAgent, headers, retries, cancel),
                StandardCharsets.UTF_8);
        if (text.contains("#EXT-X-STREAM-INF")) {
            throw new IOException("Expected a media playlist but got a master playlist");
        }
        MediaPlaylist mp = parseMedia(text, playlistUrl);
        if (mp.segments.isEmpty()) throw new IOException("Playlist has no segments");

        byte[] key = null;
        if (mp.keyMethod != null && !"NONE".equalsIgnoreCase(mp.keyMethod)) {
            if (!"AES-128".equalsIgnoreCase(mp.keyMethod)) {
                throw new IOException("Unsupported encryption: " + mp.keyMethod);
            }
            key = fetch(mp.keyUri, referer, userAgent, headers, retries, cancel);
            if (key.length != 16) throw new IOException("Bad AES-128 key length");
        }

        File parent = outFile.getAbsoluteFile().getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs()) {
            throw new IOException("Cannot create folder");
        }
        File tmp = new File(outFile.getAbsolutePath() + ".part");
        long total = 0;
        try (OutputStream out = new BufferedOutputStream(new FileOutputStream(tmp))) {
            if (mp.mapUri != null) {
                byte[] init = fetch(mp.mapUri, referer, userAgent, headers, retries, cancel);
                out.write(init);
                total += init.length;
            }
            int n = mp.segments.size();
            for (int i = 0; i < n; i++) {
                if (cancel != null && cancel.get()) throw new DownloadCancelled();
                byte[] seg = fetch(mp.segments.get(i), referer, userAgent, headers, retries, cancel);
                if (key != null) seg = decryptAes128(seg, key, ivFor(mp, i));
                out.write(seg);
                total += seg.length;
                if (progress != null) progress.onProgress(i + 1, n);
            }
        } catch (IOException e) {
            tmp.delete();
            throw e;
        }
        if (total < 16384L) {
            tmp.delete();
            throw new IOException("Downloaded data too small (" + total + " bytes)");
        }
        if (outFile.exists() && !outFile.delete()) throw new IOException("Cannot replace existing file");
        if (!tmp.renameTo(outFile)) throw new IOException("Cannot finalize file");
        return total;
    }

    /** Reads a master playlist and returns it; works for media playlists too (empty variants). */
    public static Master loadMaster(String url, String referer, String userAgent, int retries) throws IOException {
        String text = new String(fetch(url, referer, userAgent, null, retries, null), StandardCharsets.UTF_8);
        return parseMaster(text, url);
    }

    // ------------------------------------------------------------- direct file download (mp4 etc.)

    public interface ByteProgress {
        void onBytes(long done, long total);
    }

    private static void backoff(int attempt) throws IOException {
        try {
            Thread.sleep(Math.min(15000L, 2000L * attempt));
        } catch (InterruptedException ie) {
            Thread.currentThread().interrupt();
            throw new IOException("Interrupted");
        }
    }

    /**
     * Downloads a direct video file (mp4/mkv) with resume: if the connection drops, the next
     * attempt asks for "Range: bytes=<already downloaded>-" and appends. Retries with backoff.
     * Returns the final file size.
     */
    public static long downloadDirect(String url, File outFile, String referer, String userAgent,
                                      Map<String, String> headers, int maxAttempts, AtomicBoolean cancel,
                                      ByteProgress progress) throws IOException {
        File parent = outFile.getAbsoluteFile().getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs()) {
            throw new IOException("Cannot create folder");
        }
        File tmp = new File(outFile.getAbsolutePath() + ".part");
        long total = -1;
        IOException last = null;

        for (int attempt = 1; attempt <= maxAttempts; attempt++) {
            if (cancel != null && cancel.get()) {
                tmp.delete();
                throw new DownloadCancelled();
            }
            long have = tmp.exists() ? tmp.length() : 0;
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setInstanceFollowRedirects(true);
                c.setConnectTimeout(15000);
                c.setReadTimeout(30000);
                if (userAgent != null) c.setRequestProperty("User-Agent", userAgent);
                if (referer != null) c.setRequestProperty("Referer", referer);
                if (headers != null) {
                    for (Map.Entry<String, String> e : headers.entrySet()) {
                        c.setRequestProperty(e.getKey(), e.getValue());
                    }
                }
                if (have > 0) c.setRequestProperty("Range", "bytes=" + have + "-");

                int code = c.getResponseCode();
                if (code == 416 && have > 0) {
                    // Requested range is past the end: the partial file is already complete
                    if (total < 0 || have >= total) {
                        if (!tmp.renameTo(outFile) && (!outFile.exists() || outFile.delete()) && !tmp.renameTo(outFile)) {
                            throw new IOException("Cannot finalize file");
                        }
                        return outFile.length();
                    }
                    tmp.delete();
                    have = 0;
                    continue;
                }
                boolean partial = code == 206;
                if (!partial && code != 200) {
                    last = new IOException("HTTP " + code);
                    if (code == 401 || code == 403 || code == 404 || code == 410) break;
                    backoff(attempt);
                    continue;
                }
                if (!partial) have = 0; // server ignored Range: start over

                String cl = c.getHeaderField("Content-Length");
                long remaining = -1;
                if (cl != null) {
                    try {
                        remaining = Long.parseLong(cl.trim());
                    } catch (NumberFormatException ignored) {
                    }
                }
                if (total < 0 && remaining >= 0) total = partial ? have + remaining : remaining;

                long written = 0;
                try (InputStream in = new BufferedInputStream(c.getInputStream(), 65536);
                     OutputStream out = new BufferedOutputStream(new FileOutputStream(tmp, have > 0), 65536)) {
                    byte[] buf = new byte[65536];
                    int n;
                    long lastReport = 0;
                    while ((n = in.read(buf)) != -1) {
                        if (cancel != null && cancel.get()) throw new DownloadCancelled();
                        out.write(buf, 0, n);
                        written += n;
                        long now = System.currentTimeMillis();
                        if (progress != null && now - lastReport >= 500) {
                            lastReport = now;
                            progress.onBytes(have + written, total);
                        }
                    }
                    out.flush();
                }
                if (progress != null) progress.onBytes(have + written, total);

                if (total > 0 && tmp.length() < total) {
                    throw new IOException("Connection ended early (" + tmp.length() + " of " + total + " bytes)");
                }
                if (tmp.length() < 16384L) {
                    throw new IOException("Downloaded data too small (" + tmp.length() + " bytes)");
                }
                if (outFile.exists() && !outFile.delete()) throw new IOException("Cannot replace existing file");
                if (!tmp.renameTo(outFile)) throw new IOException("Cannot finalize file");
                return outFile.length();
            } catch (DownloadCancelled e) {
                tmp.delete();
                throw e;
            } catch (IOException e) {
                last = e; // keep the .part file so the next attempt can resume
                if (attempt < maxAttempts) backoff(attempt);
            } finally {
                if (c != null) c.disconnect();
            }
        }
        throw last != null ? last : new IOException("Download failed");
    }

    // ------------------------------------------------------------- fast parallel download (Range)

    private static HttpURLConnection openConn(String url, String referer, String userAgent,
                                              Map<String, String> headers) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setInstanceFollowRedirects(true);
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        if (userAgent != null) c.setRequestProperty("User-Agent", userAgent);
        if (referer != null) c.setRequestProperty("Referer", referer);
        if (headers != null) {
            for (Map.Entry<String, String> e : headers.entrySet()) {
                c.setRequestProperty(e.getKey(), e.getValue());
            }
        }
        return c;
    }

    private static boolean stopped(AtomicBoolean cancel, AtomicBoolean stop) {
        return (cancel != null && cancel.get()) || (stop != null && stop.get());
    }

    /** Returns the full file size if the server supports Range requests, otherwise -1. */
    private static long probeTotal(String url, String referer, String userAgent, Map<String, String> headers) {
        HttpURLConnection c = null;
        try {
            c = openConn(url, referer, userAgent, headers);
            c.setRequestProperty("Range", "bytes=0-0");
            int code = c.getResponseCode();
            if (code == 206) {
                String cr = c.getHeaderField("Content-Range"); // e.g. "bytes 0-0/12345"
                if (cr != null && cr.contains("/")) {
                    return Long.parseLong(cr.substring(cr.lastIndexOf('/') + 1).trim());
                }
            }
            return -1;
        } catch (Exception e) {
            return -1;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /** Downloads bytes [start..end] into the file at the right position. Retries from where it stopped. */
    private static void downloadRange(String url, FileChannel ch, long start, long end, String referer,
                                      String userAgent, Map<String, String> headers, int maxAttempts,
                                      AtomicBoolean cancel, AtomicBoolean stop, AtomicLong doneBytes,
                                      AtomicLong lastReportMs, long total, ByteProgress progress) throws IOException {
        long pos = start;
        IOException last = null;
        for (int attempt = 1; attempt <= maxAttempts; attempt++) {
            if (stopped(cancel, stop)) throw new DownloadCancelled();
            HttpURLConnection c = null;
            try {
                c = openConn(url, referer, userAgent, headers);
                c.setRequestProperty("Range", "bytes=" + pos + "-" + end);
                int code = c.getResponseCode();
                if (code != 206) {
                    last = new IOException("HTTP " + code);
                    if (code == 401 || code == 403 || code == 404 || code == 410) break;
                    backoff(attempt);
                    continue;
                }
                try (InputStream in = new BufferedInputStream(c.getInputStream(), 65536)) {
                    byte[] buf = new byte[65536];
                    while (pos <= end) {
                        if (stopped(cancel, stop)) throw new DownloadCancelled();
                        int want = (int) Math.min(buf.length, end - pos + 1);
                        int n = in.read(buf, 0, want);
                        if (n == -1) break;
                        ByteBuffer bb = ByteBuffer.wrap(buf, 0, n);
                        while (bb.hasRemaining()) {
                            pos += ch.write(bb, pos);
                        }
                        long done = doneBytes.addAndGet(n);
                        long now = System.currentTimeMillis();
                        long prev = lastReportMs.get();
                        if (progress != null && now - prev >= 500 && lastReportMs.compareAndSet(prev, now)) {
                            progress.onBytes(done, total);
                        }
                    }
                }
                if (pos > end) return;
                throw new IOException("Range ended early at byte " + pos);
            } catch (DownloadCancelled e) {
                throw e;
            } catch (IOException e) {
                last = e;
                if (attempt < maxAttempts) backoff(attempt);
            } finally {
                if (c != null) c.disconnect();
            }
        }
        throw last != null ? last : new IOException("Range download failed");
    }

    /**
     * Fast download: splits the file into `parts` byte ranges downloaded at the same time
     * (several connections). Falls back to a normal single download when the server does not
     * support Range requests or the file is small. Returns the final file size.
     */
    public static long downloadParallel(String url, File outFile, String referer, String userAgent,
                                        Map<String, String> headers, int parts, int maxAttempts,
                                        AtomicBoolean cancel, ByteProgress progress) throws IOException {
        long total = probeTotal(url, referer, userAgent, headers);
        if (total < 4L * 1024 * 1024 || parts <= 1) {
            return downloadDirect(url, outFile, referer, userAgent, headers, maxAttempts, cancel, progress);
        }
        File parent = outFile.getAbsoluteFile().getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs()) throw new IOException("Cannot create folder");
        File tmp = new File(outFile.getAbsolutePath() + ".part");
        tmp.delete();

        AtomicBoolean stop = new AtomicBoolean(false);
        AtomicLong doneBytes = new AtomicLong(0);
        AtomicLong lastReportMs = new AtomicLong(0);
        RandomAccessFile raf = new RandomAccessFile(tmp, "rw");
        try {
            raf.setLength(total);
            FileChannel ch = raf.getChannel();
            ExecutorService pool = Executors.newFixedThreadPool(parts);
            List<Future<Void>> futures = new ArrayList<Future<Void>>();
            long partSize = (total + parts - 1) / parts;
            for (int i = 0; i < parts; i++) {
                final long s = i * partSize;
                final long e = Math.min(total - 1, s + partSize - 1);
                if (s > e) break;
                final String ref = referer;
                futures.add(pool.submit(new Callable<Void>() {
                    @Override
                    public Void call() throws Exception {
                        downloadRange(url, ch, s, e, ref, userAgent, headers, maxAttempts,
                                cancel, stop, doneBytes, lastReportMs, total, progress);
                        return null;
                    }
                }));
            }
            pool.shutdown();
            try {
                for (Future<Void> f : futures) {
                    f.get();
                }
            } catch (ExecutionException ee) {
                stop.set(true);
                Throwable cause = ee.getCause();
                if (cause instanceof DownloadCancelled) throw (DownloadCancelled) cause;
                throw new IOException(cause == null ? "Download failed" : cause.getMessage(), cause);
            } catch (InterruptedException ie) {
                stop.set(true);
                Thread.currentThread().interrupt();
                throw new IOException("Interrupted");
            } finally {
                stop.set(true);
                pool.shutdownNow();
            }
            if (cancel != null && cancel.get()) throw new DownloadCancelled();
            if (progress != null) progress.onBytes(total, total);
        } catch (DownloadCancelled e) {
            tmp.delete();
            throw e;
        } catch (IOException e) {
            tmp.delete();
            throw e;
        } finally {
            try {
                raf.close();
            } catch (IOException ignored) {
            }
        }
        if (outFile.exists() && !outFile.delete()) throw new IOException("Cannot replace existing file");
        if (!tmp.renameTo(outFile)) throw new IOException("Cannot finalize file");
        return outFile.length();
    }

    // ------------------------------------------------------------- self test

    public static void main(String[] args) throws Exception {
        String masterUrl = args[0];
        File outDir = new File(args[1]);
        int maxHeight = Integer.parseInt(args[2]);
        String langPref = args[3];
        String ua = "AniVora-HlsCore-Test/1.0";

        Master m = loadMaster(masterUrl, null, ua, 3);
        System.out.println("Variants: " + m.variants.size() + ", audio renditions: " + m.audios.size());
        Variant v = pickVariant(m, maxHeight);
        Rendition a = pickAudio(m, v.audioGroup, langPref);
        System.out.println("Picked video: " + v.uri + " (height " + v.height + ")");
        System.out.println("Picked audio: " + (a == null ? "muxed (none)" : a.name + " / " + a.language + " -> " + a.uri));

        long vb = downloadMedia(v.uri, new File(outDir, "video.ts"), null, ua, null, 3, null,
                (d, t) -> { if (d == t) System.out.println("video segments done: " + t); });
        System.out.println("video bytes: " + vb);
        if (a != null) {
            long ab = downloadMedia(a.uri, new File(outDir, "audio.ts"), null, ua, null, 3, null, null);
            System.out.println("audio bytes: " + ab);
        }

        // Negative test: missing playlist must fail with a clear error, not hang
        try {
            downloadMedia(masterUrl.replace("master.m3u8", "missing.m3u8"), new File(outDir, "x.ts"),
                    null, ua, null, 2, null, null);
            System.out.println("NEGATIVE TEST FAILED: no error for missing playlist");
        } catch (IOException expected) {
            System.out.println("negative test ok: " + expected.getMessage());
        }
    }
}
