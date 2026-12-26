package com.anivora.app;

import android.app.Activity;
import android.net.Uri;
import android.widget.Toast;
import androidx.mediarouter.app.MediaRouteChooserDialog;
import com.google.android.gms.cast.MediaInfo;
import com.google.android.gms.cast.MediaLoadRequestData;
import com.google.android.gms.cast.MediaMetadata;
import com.google.android.gms.cast.framework.CastContext;
import com.google.android.gms.cast.framework.CastSession;
import com.google.android.gms.cast.framework.SessionManagerListener;
import com.google.android.gms.cast.framework.media.RemoteMediaClient;
import com.google.android.gms.common.ConnectionResult;
import com.google.android.gms.common.GoogleApiAvailability;

public final class AniVoraCast {
    private static volatile String url = "";
    private static volatile String title = "AniVora";
    private static volatile long positionMs = 0;
    private static boolean listening = false;

    public static void setMedia(String u, String t, double seconds) {
        url = u == null ? "" : u;
        title = t == null ? "AniVora" : t;
        positionMs = (long) (seconds * 1000);
    }

    /** false = caller should fall back to system screen mirroring */
    public static boolean show(final Activity activity) {
        if (url.isEmpty() || GoogleApiAvailability.getInstance()
                .isGooglePlayServicesAvailable(activity) != ConnectionResult.SUCCESS) return false;
        activity.runOnUiThread(() -> {
            try {
                CastContext context = CastContext.getSharedInstance(activity.getApplicationContext());
                if (!listening) {
                    context.getSessionManager().addSessionManagerListener(new Listener(), CastSession.class);
                    listening = true;
                }
                CastSession current = context.getSessionManager().getCurrentCastSession();
                if (current != null && current.isConnected()) {
                    load(current);
                    return;
                }
                MediaRouteChooserDialog dialog = new MediaRouteChooserDialog(
                        activity, androidx.appcompat.R.style.Theme_AppCompat_NoActionBar);
                dialog.setRouteSelector(context.getMergedSelector());
                dialog.show();
            } catch (Exception e) {
                Toast.makeText(activity, "Cast is not available", Toast.LENGTH_SHORT).show();
            }
        });
        return true;
    }

    private static void load(CastSession session) {
        RemoteMediaClient client = session.getRemoteMediaClient();
        if (client == null || url.isEmpty()) return;
        MediaMetadata meta = new MediaMetadata(MediaMetadata.MEDIA_TYPE_MOVIE);
        meta.putString(MediaMetadata.KEY_TITLE, title);
        String path = String.valueOf(Uri.parse(url).getPath()).toLowerCase();
        String type = path.endsWith(".m3u8") ? "application/x-mpegurl"
                : path.endsWith(".mpd") ? "application/dash+xml"
                : path.endsWith(".webm") ? "video/webm" : "video/mp4";
        MediaInfo info = new MediaInfo.Builder(url)
                .setStreamType(MediaInfo.STREAM_TYPE_BUFFERED)
                .setContentType(type).setMetadata(meta).build();
        client.load(new MediaLoadRequestData.Builder()
                .setMediaInfo(info).setAutoplay(true).setCurrentTime(positionMs).build());
    }

    private static final class Listener implements SessionManagerListener<CastSession> {
        @Override public void onSessionStarted(CastSession s, String id) { load(s); }
        @Override public void onSessionResumed(CastSession s, boolean suspended) {}
        @Override public void onSessionStarting(CastSession s) {}
        @Override public void onSessionStartFailed(CastSession s, int e) {}
        @Override public void onSessionResuming(CastSession s, String id) {}
        @Override public void onSessionResumeFailed(CastSession s, int e) {}
        @Override public void onSessionSuspended(CastSession s, int r) {}
        @Override public void onSessionEnding(CastSession s) {}
        @Override public void onSessionEnded(CastSession s, int e) {}
    }
}
