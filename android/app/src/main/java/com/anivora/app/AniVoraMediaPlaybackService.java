package com.anivora.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.drawable.Icon;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class AniVoraMediaPlaybackService extends Service {
    public static final String ACTION_UPDATE_MEDIA = "com.anivora.app.action.UPDATE_MEDIA";
    public static final String ACTION_UPDATE_POSITION = "com.anivora.app.action.UPDATE_POSITION";
    public static final String ACTION_CONTROL_PLAY = "com.anivora.app.action.CONTROL_PLAY";
    public static final String ACTION_CONTROL_PAUSE = "com.anivora.app.action.CONTROL_PAUSE";
    public static final String ACTION_CONTROL_PREV = "com.anivora.app.action.CONTROL_PREV";
    public static final String ACTION_CONTROL_NEXT = "com.anivora.app.action.CONTROL_NEXT";
    public static final String ACTION_CONTROL_STOP = "com.anivora.app.action.CONTROL_STOP";

    public static final String BROADCAST_MEDIA_ACTION = "com.anivora.app.MEDIA_CONTROL_ACTION";

    public static final String EXTRA_TITLE = "extra_title";
    public static final String EXTRA_ARTIST = "extra_artist";
    public static final String EXTRA_ALBUM = "extra_album";
    public static final String EXTRA_ARTWORK_URL = "extra_artwork_url";
    public static final String EXTRA_IS_PLAYING = "extra_is_playing";
    public static final String EXTRA_POSITION_MS = "extra_position_ms";
    public static final String EXTRA_DURATION_MS = "extra_duration_ms";

    public static final String EXTRA_CONTROL_ACTION = "extra_control_action";
    public static final String EXTRA_SEEK_POSITION_SEC = "extra_seek_position_sec";

    private static final String CHANNEL_ID = "anivora_media_playback_channel";
    private static final int NOTIFICATION_ID = 34021;
    private static final long SUPPORTED_PLAYBACK_ACTIONS =
            PlaybackState.ACTION_PLAY
                    | PlaybackState.ACTION_PAUSE
                    | PlaybackState.ACTION_PLAY_PAUSE
                    | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                    | PlaybackState.ACTION_SKIP_TO_NEXT
                    | PlaybackState.ACTION_SEEK_TO
                    | PlaybackState.ACTION_REWIND
                    | PlaybackState.ACTION_FAST_FORWARD
                    | PlaybackState.ACTION_STOP;

    private MediaSession mediaSession;
    private PowerManager.WakeLock wakeLock;
    private NotificationManager notificationManager;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService artworkExecutor = Executors.newSingleThreadExecutor();

    private String currentTitle = "AniVora Music";
    private String currentArtist = "AniVora";
    private String currentAlbum = "AniVora Music";
    private String currentArtworkUrl = "";
    private Bitmap currentArtworkBitmap = null;
    private Bitmap fallbackArtworkBitmap = null;
    private boolean currentPlaying = false;
    private long currentPositionMs = 0L;
    private long currentDurationMs = 0L;
    private boolean hasForegroundStarted = false;
    private volatile long artworkRequestToken = 0L;

    @Override
    public void onCreate() {
        super.onCreate();
        notificationManager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        createMediaChannel();
        initMediaSession();
        try {
            fallbackArtworkBitmap = BitmapFactory.decodeResource(getResources(), R.mipmap.ic_launcher);
        } catch (Exception ignored) {
            fallbackArtworkBitmap = null;
        }
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || intent.getAction() == null) {
            ensureForegroundSafe();
            return START_NOT_STICKY;
        }

        final String action = intent.getAction();
        if (ACTION_CONTROL_STOP.equals(action)) {
            dispatchActionToWeb("stop", -1.0);
            stopPlaybackAndService();
            return START_NOT_STICKY;
        }

        if (ACTION_CONTROL_PLAY.equals(action)) {
            currentPlaying = true;
            acquireWakeLock();
            updateSessionPlaybackState();
            ensureForegroundSafe();
            dispatchActionToWeb("play", -1.0);
            return START_NOT_STICKY;
        }

        if (ACTION_CONTROL_PAUSE.equals(action)) {
            currentPlaying = false;
            releaseWakeLock();
            updateSessionPlaybackState();
            ensureForegroundSafe();
            dispatchActionToWeb("pause", -1.0);
            return START_NOT_STICKY;
        }

        if (ACTION_CONTROL_PREV.equals(action)) {
            ensureForegroundSafe();
            dispatchActionToWeb("previoustrack", -1.0);
            return START_NOT_STICKY;
        }

        if (ACTION_CONTROL_NEXT.equals(action)) {
            ensureForegroundSafe();
            dispatchActionToWeb("nexttrack", -1.0);
            return START_NOT_STICKY;
        }

        if (ACTION_UPDATE_MEDIA.equals(action)) {
            String nextTitle = sanitizeLabel(intent.getStringExtra(EXTRA_TITLE), "AniVora Music");
            String nextArtist = sanitizeLabel(intent.getStringExtra(EXTRA_ARTIST), "AniVora");
            String nextAlbum = sanitizeLabel(intent.getStringExtra(EXTRA_ALBUM), "AniVora Music");
            String nextArtUrl = intent.getStringExtra(EXTRA_ARTWORK_URL);
            if (nextArtUrl == null) nextArtUrl = "";
            nextArtUrl = nextArtUrl.trim();

            boolean playing = intent.getBooleanExtra(EXTRA_IS_PLAYING, false);
            long posMs = Math.max(0L, intent.getLongExtra(EXTRA_POSITION_MS, 0L));
            long durMs = Math.max(0L, intent.getLongExtra(EXTRA_DURATION_MS, 0L));

            boolean artworkChanged = !nextArtUrl.equals(currentArtworkUrl);
            currentTitle = nextTitle;
            currentArtist = nextArtist;
            currentAlbum = nextAlbum;
            currentPlaying = playing;
            currentPositionMs = posMs;
            currentDurationMs = durMs;

            if (playing) {
                acquireWakeLock();
            } else {
                releaseWakeLock();
            }

            if (artworkChanged) {
                currentArtworkUrl = nextArtUrl;
                currentArtworkBitmap = null;
            }

            updateSessionMetadata();
            updateSessionPlaybackState();
            ensureForegroundSafe();

            if (artworkChanged && isSafeHttpsUrl(nextArtUrl)) {
                loadArtworkAsync(nextArtUrl);
            }
            return START_NOT_STICKY;
        }

        if (ACTION_UPDATE_POSITION.equals(action)) {
            boolean playing = intent.getBooleanExtra(EXTRA_IS_PLAYING, currentPlaying);
            long posMs = Math.max(0L, intent.getLongExtra(EXTRA_POSITION_MS, currentPositionMs));
            long durMs = Math.max(0L, intent.getLongExtra(EXTRA_DURATION_MS, currentDurationMs));

            boolean stateChanged = (playing != currentPlaying);
            boolean durationChanged = (durMs != currentDurationMs);

            currentPlaying = playing;
            currentPositionMs = posMs;
            currentDurationMs = durMs;

            if (playing) {
                acquireWakeLock();
            } else {
                releaseWakeLock();
            }

            if (durationChanged) {
                updateSessionMetadata();
            }
            updateSessionPlaybackState();

            if (!hasForegroundStarted || stateChanged) {
                ensureForegroundSafe();
            }
            return START_NOT_STICKY;
        }

        ensureForegroundSafe();
        return START_NOT_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        stopPlaybackAndService();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        releaseWakeLock();
        artworkExecutor.shutdownNow();
        if (mediaSession != null) {
            try {
                mediaSession.setActive(false);
                mediaSession.release();
            } catch (Exception ignored) {
            }
            mediaSession = null;
        }
        super.onDestroy();
    }

    private void initMediaSession() {
        mediaSession = new MediaSession(this, "AniVoraMusicSession");
        mediaSession.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() {
                currentPlaying = true;
                acquireWakeLock();
                updateSessionPlaybackState();
                postMediaNotification(true);
                dispatchActionToWeb("play", -1.0);
            }

            @Override
            public void onPause() {
                currentPlaying = false;
                releaseWakeLock();
                updateSessionPlaybackState();
                postMediaNotification(true);
                dispatchActionToWeb("pause", -1.0);
            }

            @Override
            public void onSkipToPrevious() {
                dispatchActionToWeb("previoustrack", -1.0);
            }

            @Override
            public void onSkipToNext() {
                dispatchActionToWeb("nexttrack", -1.0);
            }

            @Override
            public void onSeekTo(long pos) {
                long clamped = Math.max(0L, pos);
                if (currentDurationMs > 0L) {
                    clamped = Math.min(clamped, currentDurationMs);
                }
                currentPositionMs = clamped;
                updateSessionPlaybackState();
                dispatchActionToWeb("seekto", clamped / 1000.0);
            }

            @Override
            public void onFastForward() {
                dispatchActionToWeb("seekforward", -1.0);
            }

            @Override
            public void onRewind() {
                dispatchActionToWeb("seekbackward", -1.0);
            }

            @Override
            public void onStop() {
                dispatchActionToWeb("stop", -1.0);
                stopPlaybackAndService();
            }
        }, mainHandler);
        mediaSession.setActive(true);
    }

    private void updateSessionMetadata() {
        if (mediaSession == null) return;
        try {
            MediaMetadata.Builder builder = new MediaMetadata.Builder()
                    .putString(MediaMetadata.METADATA_KEY_TITLE, currentTitle)
                    .putString(MediaMetadata.METADATA_KEY_ARTIST, currentArtist)
                    .putString(MediaMetadata.METADATA_KEY_ALBUM, currentAlbum);
            if (currentDurationMs > 0L) {
                builder.putLong(MediaMetadata.METADATA_KEY_DURATION, currentDurationMs);
            }
            Bitmap art = currentArtworkBitmap != null ? currentArtworkBitmap : fallbackArtworkBitmap;
            if (art != null && !art.isRecycled()) {
                builder.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, art);
                builder.putBitmap(MediaMetadata.METADATA_KEY_ART, art);
                builder.putBitmap(MediaMetadata.METADATA_KEY_DISPLAY_ICON, art);
            }
            mediaSession.setMetadata(builder.build());
        } catch (Exception ignored) {
        }
    }

    private void updateSessionPlaybackState() {
        if (mediaSession == null) return;
        try {
            int state = currentPlaying ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED;
            float speed = currentPlaying ? 1.0f : 0.0f;
            PlaybackState playbackState = new PlaybackState.Builder()
                    .setActions(SUPPORTED_PLAYBACK_ACTIONS)
                    .setState(state, Math.max(0L, currentPositionMs), speed, SystemClock.elapsedRealtime())
                    .build();
            mediaSession.setPlaybackState(playbackState);
            if (!mediaSession.isActive()) {
                mediaSession.setActive(true);
            }
        } catch (Exception ignored) {
        }
    }

    private void createMediaChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && notificationManager != null) {
            try {
                NotificationChannel channel = new NotificationChannel(
                        CHANNEL_ID,
                        "AniVora Music Playback",
                        NotificationManager.IMPORTANCE_LOW
                );
                channel.setDescription("Lock-screen and notification bar controls for AniVora Music");
                channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                channel.setShowBadge(false);
                channel.setSound(null, null);
                notificationManager.createNotificationChannel(channel);
            } catch (Exception ignored) {
            }
        }
    }

    private Notification buildMediaNotification() {
        Intent openAppIntent = new Intent(this, MainActivity.class);
        openAppIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentIntent = PendingIntent.getActivity(this, 4010, openAppIntent, piFlags);

        PendingIntent prevIntent = createServicePendingIntent(ACTION_CONTROL_PREV, 4011, piFlags);
        PendingIntent playPauseIntent = createServicePendingIntent(
                currentPlaying ? ACTION_CONTROL_PAUSE : ACTION_CONTROL_PLAY,
                4012,
                piFlags
        );
        PendingIntent nextIntent = createServicePendingIntent(ACTION_CONTROL_NEXT, 4013, piFlags);
        PendingIntent stopIntent = createServicePendingIntent(ACTION_CONTROL_STOP, 4014, piFlags);

        Notification.Builder builder = (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);

        Notification.Action prevAction = new Notification.Action.Builder(
                Icon.createWithResource(this, android.R.drawable.ic_media_previous),
                "Previous",
                prevIntent
        ).build();

        Notification.Action playPauseAction = new Notification.Action.Builder(
                Icon.createWithResource(
                        this,
                        currentPlaying ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play
                ),
                currentPlaying ? "Pause" : "Play",
                playPauseIntent
        ).build();

        Notification.Action nextAction = new Notification.Action.Builder(
                Icon.createWithResource(this, android.R.drawable.ic_media_next),
                "Next",
                nextIntent
        ).build();

        Bitmap largeArt = currentArtworkBitmap != null ? currentArtworkBitmap : fallbackArtworkBitmap;

        builder.setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(currentTitle)
                .setContentText(currentArtist)
                .setSubText(currentAlbum)
                .setContentIntent(contentIntent)
                .setDeleteIntent(stopIntent)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setOngoing(currentPlaying)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .addAction(prevAction)
                .addAction(playPauseAction)
                .addAction(nextAction);

        if (largeArt != null && !largeArt.isRecycled()) {
            builder.setLargeIcon(largeArt);
        }

        if (mediaSession != null) {
            Notification.MediaStyle mediaStyle = new Notification.MediaStyle()
                    .setMediaSession(mediaSession.getSessionToken())
                    .setShowActionsInCompactView(0, 1, 2);
            builder.setStyle(mediaStyle);
        }

        return builder.build();
    }

    private PendingIntent createServicePendingIntent(String action, int requestCode, int flags) {
        Intent intent = new Intent(this, AniVoraMediaPlaybackService.class);
        intent.setAction(action);
        return PendingIntent.getService(this, requestCode, intent, flags);
    }

    private void ensureForegroundSafe() {
        Notification notification = buildMediaNotification();
        if (!hasForegroundStarted || currentPlaying) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    startForeground(
                            NOTIFICATION_ID,
                            notification,
                            ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                    );
                } else {
                    startForeground(NOTIFICATION_ID, notification);
                }
                hasForegroundStarted = true;
                return;
            } catch (Exception ignored) {
            }
        }
        if (notificationManager != null) {
            try {
                notificationManager.notify(NOTIFICATION_ID, notification);
            } catch (Exception ignored) {
            }
        }
    }

    private void postMediaNotification(boolean callForegroundIfPlaying) {
        if (callForegroundIfPlaying && currentPlaying) {
            ensureForegroundSafe();
            return;
        }
        if (notificationManager != null && hasForegroundStarted) {
            try {
                notificationManager.notify(NOTIFICATION_ID, buildMediaNotification());
            } catch (Exception ignored) {
            }
        }
    }

    private void stopPlaybackAndService() {
        currentPlaying = false;
        releaseWakeLock();
        if (mediaSession != null) {
            try {
                PlaybackState stopped = new PlaybackState.Builder()
                        .setActions(SUPPORTED_PLAYBACK_ACTIONS)
                        .setState(PlaybackState.STATE_STOPPED, 0L, 0.0f, SystemClock.elapsedRealtime())
                        .build();
                mediaSession.setPlaybackState(stopped);
                mediaSession.setActive(false);
            } catch (Exception ignored) {
            }
        }
        hasForegroundStarted = false;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
        } catch (Exception ignored) {
        }
        if (notificationManager != null) {
            try {
                notificationManager.cancel(NOTIFICATION_ID);
            } catch (Exception ignored) {
            }
        }
        stopSelf();
    }

    private void dispatchActionToWeb(String actionName, double seekPosSec) {
        try {
            Intent intent = new Intent(BROADCAST_MEDIA_ACTION);
            intent.setPackage(getPackageName());
            intent.putExtra(EXTRA_CONTROL_ACTION, actionName);
            if (seekPosSec >= 0.0) {
                intent.putExtra(EXTRA_SEEK_POSITION_SEC, seekPosSec);
            }
            sendBroadcast(intent);
        } catch (Exception ignored) {
        }
    }

    private void loadArtworkAsync(final String urlString) {
        final long token = ++artworkRequestToken;
        artworkExecutor.execute(() -> {
            Bitmap loaded = fetchScaledArtwork(urlString);
            if (loaded == null) return;
            mainHandler.post(() -> {
                if (token != artworkRequestToken || !urlString.equals(currentArtworkUrl)) {
                    if (!loaded.isRecycled()) {
                        loaded.recycle();
                    }
                    return;
                }
                currentArtworkBitmap = loaded;
                updateSessionMetadata();
                postMediaNotification(false);
            });
        });
    }

    private Bitmap fetchScaledArtwork(String startUrl) {
        String target = startUrl;
        for (int hops = 0; hops < 3; hops++) {
            if (!isSafeHttpsUrl(target)) {
                return null;
            }
            HttpURLConnection conn = null;
            InputStream stream = null;
            try {
                URL url = new URL(target);
                conn = (HttpURLConnection) url.openConnection();
                conn.setConnectTimeout(4500);
                conn.setReadTimeout(6000);
                conn.setInstanceFollowRedirects(false);
                conn.setRequestProperty("User-Agent", "Mozilla/5.0 AniVora/3.4");
                int code = conn.getResponseCode();
                if (code >= 300 && code < 400) {
                    String nextLoc = conn.getHeaderField("Location");
                    if (nextLoc == null || nextLoc.trim().isEmpty()) {
                        return null;
                    }
                    URL resolved = new URL(url, nextLoc.trim());
                    target = resolved.toString();
                    continue;
                }
                if (code < 200 || code >= 300) {
                    return null;
                }
                stream = new BufferedInputStream(conn.getInputStream());
                ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                byte[] chunk = new byte[8192];
                int total = 0;
                int read;
                while ((read = stream.read(chunk)) != -1) {
                    total += read;
                    if (total > 4 * 1024 * 1024) {
                        return null;
                    }
                    buffer.write(chunk, 0, read);
                }
                byte[] bytes = buffer.toByteArray();
                BitmapFactory.Options bounds = new BitmapFactory.Options();
                bounds.inJustDecodeBounds = true;
                BitmapFactory.decodeByteArray(bytes, 0, bytes.length, bounds);
                int maxDim = Math.max(bounds.outWidth, bounds.outHeight);
                int sampleSize = 1;
                while (maxDim / sampleSize > 512) {
                    sampleSize *= 2;
                }
                BitmapFactory.Options decodeOpts = new BitmapFactory.Options();
                decodeOpts.inSampleSize = Math.max(1, sampleSize);
                return BitmapFactory.decodeByteArray(bytes, 0, bytes.length, decodeOpts);
            } catch (Exception ignored) {
                return null;
            } finally {
                try {
                    if (stream != null) stream.close();
                } catch (Exception ignored) {
                }
                if (conn != null) conn.disconnect();
            }
        }
        return null;
    }

    // AudioFocus is managed directly by Chromium WebView's HTML5 <audio> pipeline.
    // Requesting AUDIOFOCUS_GAIN here would compete with WebView audio and self-pause playback.

    private void acquireWakeLock() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "AniVora:MusicPlaybackWakeLock");
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire(6L * 60L * 60L * 1000L);
            }
        } catch (Exception ignored) {
        }
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Exception ignored) {
        }
    }

    private static String sanitizeLabel(String raw, String fallback) {
        if (raw == null) return fallback;
        String trimmed = raw.trim();
        return trimmed.isEmpty() ? fallback : trimmed;
    }

    private static boolean isSafeHttpsUrl(String rawUrl) {
        if (rawUrl == null) return false;
        String trimmed = rawUrl.trim();
        if (trimmed.isEmpty() || trimmed.length() > 4096) return false;
        try {
            Uri parsed = Uri.parse(trimmed);
            if (!"https".equalsIgnoreCase(parsed.getScheme())) {
                return false;
            }
            String host = parsed.getHost();
            if (host == null || host.trim().isEmpty()) {
                return false;
            }
            String lowerHost = host.trim().toLowerCase(Locale.US);
            if ("localhost".equals(lowerHost)
                    || "127.0.0.1".equals(lowerHost)
                    || "0.0.0.0".equals(lowerHost)
                    || "::1".equals(lowerHost)
                    || lowerHost.endsWith(".local")
                    || lowerHost.startsWith("10.")
                    || lowerHost.startsWith("192.168.")
                    || lowerHost.startsWith("169.254.")
                    || lowerHost.matches("^172\\.(1[6-9]|2[0-9]|3[0-1])\\..*")) {
                return false;
            }
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }
}
